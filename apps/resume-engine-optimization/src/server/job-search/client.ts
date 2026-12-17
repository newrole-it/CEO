import { createHmac } from "node:crypto"
import { z } from "zod"
import type { SearchFilters } from "src/shared/offer-search"

/**
 * newrole.it's HTTP client for the jobs lab's search API (apps/jobs-lab/src/app/api). It imports
 * nothing from the lab: the schemas below mirror the lab's replies. The lab receives the accepted
 * filters, a locale and an opaque requester id, never a name, an e-mail, a CV or profile text.
 */

/**
 * What is sent. The lab's own LabFilters is the same shape with looser strings (level, currency)
 * and a refinement (roles or skills), so a SearchFilters always fits; the lab answers 400 when
 * both lists are empty.
 */
export type LabFilters = SearchFilters

/** A posting's link as newrole.it reads it next: an http(s) URL, never javascript: or data:. */
export const PostingUrl = z
  .string()
  .max(2048)
  .url()
  // zod runs this after a failed .url() too, so the value may not parse
  .refine((value) => URL.canParse(value) && /^https?:$/.test(new URL(value).protocol), {
    message: "http(s) only",
  })

const LabMatch = z.object({
  url: PostingUrl,
  title: z.string(),
  company: z.string(),
  viaIntermediary: z.boolean(),
  location: z.string().nullable(),
  workMode: z.enum(["remote", "hybrid", "onsite", "unknown"]),
  countries: z.array(z.string()),
  seniority: z.string().nullable(),
  salaryMin: z.number().nullable(),
  salaryMax: z.number().nullable(),
  salaryCurrency: z.string().nullable(),
  payListed: z.boolean(),
  publishedAt: z.string().nullable(),
  firstSeenAt: z.string(),
  jobStatus: z.enum(["ACTIVE", "POSSIBLY_CLOSED"]),
  score: z.number(),
  band: z.string(),
  reason: z.string(),
  lines: z.array(z.object({ kind: z.string(), text: z.string() })),
})
export type LabMatch = z.infer<typeof LabMatch>

const LabRunSchema = z.object({
  status: z.enum(["queued", "running", "succeeded", "failed"]),
  phase: z.string(),
  progress: z.number(),
  matches: z.array(LabMatch),
})
export type LabRun = z.infer<typeof LabRunSchema>

const LabStatusSchema = z.object({
  activeOffers: z.number(),
  possiblyClosed: z.number(),
  companies: z.number(),
  boardsIndexed: z.number(),
  boardsInCatalog: z.number(),
  lastCrawlAt: z.string().nullable(),
})
export type LabStatus = z.infer<typeof LabStatusSchema>

const BrowseMatch = LabMatch.extend({ id: z.string(), remoteRegions: z.array(z.string()) })
export type BrowseMatch = z.infer<typeof BrowseMatch>

/** The lab's POST /api/browse reply (apps/jobs-lab/src/server/browse.ts BrowseReply). */
const BrowseReplySchema = z.object({
  country: z.string().nullable(),
  expansion: z.enum(["llm", "example", "minimal"]),
  total: z.number(),
  matches: z.array(BrowseMatch),
})
export type BrowseReply = z.infer<typeof BrowseReplySchema>

const StartReply = z.object({ runId: z.string(), started: z.boolean() })

/**
 * lab-not-found: the lab answered 404 to a read, a run it does not know for this requester (the
 * lab was reset or the run erased). Callers can start again instead of reporting a failure.
 */
export type LabErrorCode =
  "lab-unreachable" | "lab-auth" | "lab-failed" | "lab-bad-reply" | "lab-not-found"

export class LabError extends Error {
  constructor(readonly code: LabErrorCode) {
    super(code)
    this.name = code
  }
}

export type LabConfig = { url: string; token: string }

/** The switch: the feature exists only when both JOB_SEARCH_URL and JOB_SEARCH_TOKEN are set. */
export function jobSearchConfig(
  env: Record<string, string | undefined> = process.env
): LabConfig | null {
  const url = env.JOB_SEARCH_URL?.trim().replace(/\/+$/, "")
  const token = env.JOB_SEARCH_TOKEN?.trim()
  return url && token ? { url, token } : null
}

/**
 * An opaque id the lab knows a person by: HMAC-SHA256 of the user id keyed by the token, 32 hex
 * chars. A new token gives every person a new id, orphaning what the lab holds under the old one
 * (.env.example says so next to JOB_SEARCH_TOKEN).
 */
export function requesterId(userId: number, secret: string): string {
  return createHmac("sha256", secret).update(String(userId)).digest("hex").slice(0, 32)
}

const TIMEOUT_MS = 15_000

export function createLabClient(config: LabConfig, fetchImpl: typeof fetch = fetch) {
  async function call(path: string, init: RequestInit = {}, notFound?: LabErrorCode) {
    let response: Response
    try {
      response = await fetchImpl(`${config.url}${path}`, {
        ...init,
        headers: {
          ...(init.body ? { "content-type": "application/json" } : {}),
          authorization: `Bearer ${config.token}`,
        },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      })
    } catch {
      throw new LabError("lab-unreachable")
    }
    if (response.status === 401) throw new LabError("lab-auth")
    if (response.status === 404 && notFound) throw new LabError(notFound)
    if (!response.ok) throw new LabError("lab-failed")
    return response
  }

  async function parsed<T>(response: Response, schema: z.ZodType<T>): Promise<T> {
    let body: unknown
    try {
      body = await response.json()
    } catch {
      throw new LabError("lab-bad-reply")
    }
    const result = schema.safeParse(body)
    if (!result.success) throw new LabError("lab-bad-reply")
    return result.data
  }

  return {
    async start(requester: string, locale: string, filters: LabFilters) {
      const response = await call("/api/search", {
        method: "POST",
        body: JSON.stringify({ requester, locale, filters }),
      })
      return parsed(response, StartReply)
    },
    /** The whole index scored against the filters at once; no requester, nothing is kept. */
    async browse(locale: string, filters: LabFilters): Promise<BrowseReply> {
      const response = await call("/api/browse", {
        method: "POST",
        body: JSON.stringify({ locale, filters }),
      })
      return parsed(response, BrowseReplySchema)
    },
    async read(requester: string, runId: string): Promise<LabRun> {
      const response = await call(
        `/api/search/${encodeURIComponent(runId)}?requester=${encodeURIComponent(requester)}`,
        {},
        "lab-not-found"
      )
      return parsed(response, LabRunSchema)
    },
    async status(): Promise<LabStatus> {
      return parsed(await call("/api/status"), LabStatusSchema)
    },
    async erase(requester: string): Promise<void> {
      await call(`/api/requester/${encodeURIComponent(requester)}`, { method: "DELETE" })
    },
  }
}

export type LabClient = ReturnType<typeof createLabClient>
