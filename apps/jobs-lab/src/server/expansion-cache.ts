import { createLlmClient, type LlmClient } from "@newrole/job-index/llm"
import { resolveExpansion } from "@newrole/job-index/matching/live"
import { labDb } from "./engine"
import type {
  QueryExpansion,
  QueryExpansionInput,
} from "@newrole/job-index/matching/query-expansion.schema"

type Source = "llm" | "example" | "minimal"
type Answer = { expansion: QueryExpansion; source: Source }

export type ExpansionStore = { cached: Map<string, Answer>; inFlight: Set<string> }
export type ExpansionCache = { get(input: QueryExpansionInput): Promise<Answer> }

/**
 * The phrase expansion for the listing, never waiting for the model: a cached model expansion when
 * there is one, otherwise the instant one (checked example or minimal), while the model's is
 * fetched in the background, once per key, for the next call.
 */
export function createExpansionCache(deps: {
  resolve: (
    input: QueryExpansionInput,
    llm: LlmClient | null
  ) => ReturnType<typeof resolveExpansion>
  llm: () => LlmClient | null
  max?: number
  /** The data to keep across module instances; the functions are never kept. */
  store?: ExpansionStore
}): ExpansionCache {
  const max = deps.max ?? 200
  const cached = deps.store?.cached ?? new Map<string, Answer>()
  const inFlight = deps.store?.inFlight ?? new Set<string>()

  function keyOf(input: QueryExpansionInput): string {
    const norm = (value: string | undefined) => (value ?? "").trim().toLowerCase()
    return JSON.stringify([norm(input.phrase), norm(input.locationHint)])
  }

  function startBackground(key: string, input: QueryExpansionInput) {
    if (inFlight.has(key)) return
    inFlight.add(key)
    void (async () => {
      try {
        const resolved = await deps.resolve(input, deps.llm())
        if (resolved.source === "llm") {
          cached.delete(key)
          cached.set(key, { expansion: resolved.expansion, source: "llm" })
          while (cached.size > max) cached.delete(cached.keys().next().value as string)
        }
      } catch (error) {
        // The phrase is the person's filter: log the kind of error only.
        console.warn(
          "jobs lab: background expansion failed:",
          error instanceof Error ? error.name : typeof error
        )
      } finally {
        inFlight.delete(key)
      }
    })()
  }

  return {
    async get(input) {
      const key = keyOf(input)
      const hit = cached.get(key)
      if (hit) return hit
      startBackground(key, input)
      const instant = await deps.resolve(input, null)
      return { expansion: instant.expansion, source: instant.source }
    },
  }
}

/** An llm getter that binds the engine in this module instance before it creates the client. */
export function bindingLlm(
  bind: () => unknown,
  create: () => LlmClient | null
): () => LlmClient | null {
  return () => {
    bind()
    return create()
  }
}

// Only the data (cached expansions, in-flight keys) lives on globalThis, so Next's dev hot reload
// keeps it; the functions are built per module instance, so none is a stale closure over an old,
// unbound copy of the engine. The llm getter binds the engine in this instance first.
const globalForCache = globalThis as unknown as { labExpansionStore?: ExpansionStore }
const store = (globalForCache.labExpansionStore ??= {
  cached: new Map(),
  inFlight: new Set(),
})

export const expansionCache: ExpansionCache = createExpansionCache({
  resolve: resolveExpansion,
  llm: bindingLlm(labDb, createLlmClient),
  store,
})
