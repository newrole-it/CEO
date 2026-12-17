import type { LookupAddress, LookupOptions } from "dns"
import { lookup } from "dns/promises"
import { isIP } from "net"
import { Agent } from "undici"
import type { Reader } from "./source-policies"
import { assertSourcePolicy } from "./source-policy"
import { assertPublicAddresses, assertSafeUrl, UnsafeUrlError } from "./url-safety"

/**
 * Every request to the outside: public addresses only (resolved once and pinned, so a redirect or a
 * second lookup cannot reach a private one), the source policy, a size cap, retries, and one
 * request per second per host. createSafeFetch binds what the host application decides: its
 * User-Agent, and whether the pace is shared between processes.
 */

export type HttpResponse = {
  url: string
  status: number
  body: string
  contentType: string
  headers?: Record<string, string>
}

export type HttpClient = {
  get: (
    url: string,
    opts?: {
      maxBytes?: number
      accept?: string
      timeoutMs?: number
      headers?: Record<string, string>
      encoding?: "utf8" | "base64"
      /** Whom the read is for; the crawler by default. It follows redirects. */
      reader?: Reader
    }
  ) => Promise<HttpResponse>
  post: (
    url: string,
    body: string,
    opts?: {
      maxBytes?: number
      accept?: string
      timeoutMs?: number
      headers?: Record<string, string>
    }
  ) => Promise<HttpResponse>
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>

export type SafeFetchConfig = {
  /** Sent with every request; it should say who reads and why */
  userAgent: () => string
  /** Throws an UnsafeUrlError for a URL that may not be read; the source policy by default */
  policy?: (url: URL, reader: Reader) => void
  /**
   * Reserves the host's next slot in a pace every process shares and returns the delay to wait,
   * or null to pace in this process only. A throw also falls back to the in-process pace.
   */
  reserveSlot?: (host: string, intervalMs: number) => Promise<number | null>
}

export type SafeFetchOptions = {
  method?: "GET" | "POST"
  body?: string
  maxBytes?: number
  accept?: string
  timeoutMs?: number
  headers?: Record<string, string>
  encoding?: "utf8" | "base64"
  reader?: Reader
  fetchImpl?: FetchLike
  lookupImpl?: LookupFn
  redirectCount?: number
  minIntervalMs?: number
}

export type SafeFetch = (rawUrl: string, options?: SafeFetchOptions) => Promise<HttpResponse>

type LookupFn = (hostname: string) => Promise<string[]>

const nextHostSlot = new Map<string, number>()
/** One request per second per host, across every process (host-pace.ts). robots.txt Crawl-delay can only raise it. */
const MIN_INTERVAL_MS = 1_000
const HOST_INTERVAL_MS: Record<string, number> = {}
const MAX_RETRIES = 3

export function noteHostInterval(host: string, ms: number): void {
  const current = HOST_INTERVAL_MS[host] ?? MIN_INTERVAL_MS
  HOST_INTERVAL_MS[host] = Math.max(current, ms)
}

const defaultLookup: LookupFn = async (hostname) => {
  const records = await lookup(hostname, { all: true, verbatim: true })
  return records.map((record) => record.address)
}

async function waitForHost(
  host: string,
  minIntervalMs: number,
  reserveSlot: SafeFetchConfig["reserveSlot"]
): Promise<void> {
  const interval = HOST_INTERVAL_MS[host] ?? minIntervalMs
  if (interval <= 0) return
  if (reserveSlot) {
    try {
      // Shared by every process; the in-memory slot below is the fallback.
      const delay = await reserveSlot(host, interval)
      if (delay != null) {
        if (delay > 0) await sleep(delay)
        return
      }
    } catch {}
  }
  const now = Date.now()
  const slot = nextHostSlot.get(host) ?? now
  const start = Math.max(now, slot)
  nextHostSlot.set(host, start + interval)
  const delay = start - now
  if (delay > 0) await sleep(delay)
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** Node 22 asks for every address (`options.all`). A bare string is then read as an address list and the connect fails. */
export function pinnedLookup(address: string) {
  const family = isIP(address) || 4
  return (
    _hostname: string,
    options: LookupOptions,
    callback: (
      error: NodeJS.ErrnoException | null,
      address: string | LookupAddress[],
      family?: number
    ) => void
  ) => {
    if (options.all) {
      callback(null, [{ address, family }])
      return
    }
    callback(null, address, family)
  }
}

function pinAgent(address: string): Agent {
  return new Agent({
    connect: {
      // LookupFunction types only the single-address callback. Node 22 sets options.all.
      lookup: pinnedLookup(address) as never,
    },
  })
}

/**
 * The body, up to maxBytes. Past the cap a page is refused, or, with `cut`, kept cut at the cap: an
 * error page only says why the request failed, and its status must reach the caller.
 */
async function readCappedBytes(
  response: Response,
  maxBytes: number,
  cut = false
): Promise<Uint8Array> {
  const reader = response.body?.getReader()
  if (!reader) return new Uint8Array()
  const chunks: Uint8Array[] = []
  let total = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    if (!value) continue
    if (total + value.byteLength > maxBytes) {
      await reader.cancel()
      if (!cut) throw new UnsafeUrlError("Response exceeded the size cap")
      chunks.push(value.subarray(0, maxBytes - total))
      total = maxBytes
      break
    }
    total += value.byteLength
    chunks.push(value)
  }
  const merged = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }
  return merged
}

async function readCapped(
  response: Response,
  maxBytes: number,
  encoding?: "utf8" | "base64",
  cut = false
): Promise<string> {
  const bytes = await readCappedBytes(response, maxBytes, cut)
  if (encoding === "base64") return Buffer.from(bytes).toString("base64")
  return new TextDecoder("utf-8", { fatal: false }).decode(bytes)
}

function responseHeaders(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {}
  headers.forEach((value, key) => {
    out[key.toLowerCase()] = value
  })
  return out
}

export function createSafeFetch(config: SafeFetchConfig): SafeFetch {
  const policy = config.policy ?? assertSourcePolicy
  return async function safeFetch(rawUrl, options) {
    const maxBytes = options?.maxBytes ?? Number(process.env.FETCH_MAX_BYTES || 1_500_000)
    const timeoutMs = options?.timeoutMs ?? Number(process.env.FETCH_TIMEOUT_MS || 15_000)
    const fetchImpl = options?.fetchImpl ?? fetch
    const lookupImpl = options?.lookupImpl ?? defaultLookup
    const redirectCount = options?.redirectCount ?? 0
    const minIntervalMs = options?.minIntervalMs ?? (options?.fetchImpl ? 0 : MIN_INTERVAL_MS)
    if (redirectCount > 3) throw new UnsafeUrlError("Too many redirects")

    const url = assertSafeUrl(rawUrl)
    policy(url, options?.reader ?? "crawler")
    const addresses = await lookupImpl(url.hostname)
    assertPublicAddresses(addresses)
    const agent = options?.fetchImpl ? undefined : pinAgent(addresses[0])

    let lastError: unknown
    try {
      for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
        try {
          await waitForHost(url.hostname, minIntervalMs, config.reserveSlot)
          const response = await fetchImpl(url.toString(), {
            method: options?.method ?? "GET",
            redirect: "manual",
            body: options?.body,
            headers: {
              Accept: options?.accept ?? "application/json, text/html;q=0.8, */*;q=0.1",
              "User-Agent": config.userAgent(),
              ...options?.headers,
            },
            signal: AbortSignal.timeout(timeoutMs),
            ...(agent ? { dispatcher: agent } : {}),
          } as RequestInit)
          // A 304 answers a conditional request: the caller keeps what it has, nothing to follow.
          if (response.status >= 300 && response.status < 400 && response.status !== 304) {
            const location = response.headers.get("location")
            if (!location) throw new UnsafeUrlError("Redirect missing location")
            const next = new URL(location, url)
            const sameHost = next.hostname.toLowerCase() === url.hostname.toLowerCase()
            // Await so a rejected redirect is handled before finally closes the agent.
            return await safeFetch(next.toString(), {
              ...options,
              body: sameHost ? options?.body : undefined,
              method: sameHost ? options?.method : "GET",
              headers: sameHost ? options?.headers : undefined,
              redirectCount: redirectCount + 1,
              // Only the caller's own fetchImpl: passing the resolved global fetch would make the
              // next hop skip pinAgent, and that hop's host could re-resolve to a private address.
              fetchImpl: options?.fetchImpl,
              lookupImpl,
              minIntervalMs,
            })
          }
          if (response.status === 429 || response.status >= 500) {
            const retryAfter = Number(response.headers.get("retry-after"))
            const wait =
              Number.isFinite(retryAfter) && retryAfter > 0 && retryAfter < 30
                ? retryAfter * 1000
                : 400 * 2 ** attempt
            if (attempt === MAX_RETRIES) {
              const body = await readCapped(
                response,
                Math.min(maxBytes, 20_000),
                options?.encoding,
                true
              )
              return {
                url: url.toString(),
                status: response.status,
                body,
                contentType: response.headers.get("content-type") ?? "",
                headers: responseHeaders(response.headers),
              }
            }
            await sleep(wait)
            continue
          }
          const body = await readCapped(response, maxBytes, options?.encoding)
          return {
            url: response.url || url.toString(),
            status: response.status,
            body,
            contentType: response.headers.get("content-type") ?? "",
            headers: responseHeaders(response.headers),
          }
        } catch (error) {
          lastError = error
          if (error instanceof UnsafeUrlError) throw error
          if (attempt === MAX_RETRIES) break
          await sleep(400 * 2 ** attempt)
        }
      }
    } finally {
      await agent?.close()
    }
    throw lastError instanceof Error ? lastError : new Error("Fetch failed")
  }
}

export function httpClientOf(safeFetch: SafeFetch): HttpClient {
  return {
    get: (url, opts) => safeFetch(url, opts),
    post: (url, body, opts) => safeFetch(url, { ...opts, method: "POST", body }),
  }
}
