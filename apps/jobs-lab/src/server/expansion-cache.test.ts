import { describe, expect, it, vi } from "vitest"
import type { LlmClient } from "@newrole/job-index/llm"
import type {
  QueryExpansion,
  QueryExpansionInput,
} from "@newrole/job-index/matching/query-expansion.schema"
import { bindingLlm, createExpansionCache } from "./expansion-cache"

type Source = "llm" | "example" | "minimal"
const fakeLlm = {} as LlmClient

function expansionOf(tag: string): QueryExpansion {
  return { tag } as unknown as QueryExpansion
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const answer = (tag: string, source: Source) => ({
  expansion: expansionOf(tag),
  source,
  tokenInput: 0,
  tokenOutput: 0,
})

const flush = () => new Promise((r) => setTimeout(r, 0))

function setup() {
  const pending: ReturnType<typeof deferred<ReturnType<typeof answer>>>[] = []
  const resolve = vi.fn((_input: QueryExpansionInput, llm: LlmClient | null) => {
    if (!llm) return Promise.resolve(answer("example", "example"))
    const d = deferred<ReturnType<typeof answer>>()
    pending.push(d)
    return d.promise
  })
  const cache = createExpansionCache({ resolve, llm: () => fakeLlm, max: 2 })
  return { resolve, cache, pending }
}

describe("the expansion cache", () => {
  it("first get answers without the model", async () => {
    const { cache, resolve } = setup()
    const got = await cache.get({ phrase: "Backend" })
    expect(got.source).toBe("example")
    expect(resolve).toHaveBeenCalledWith({ phrase: "Backend" }, null)
  })

  it("second get uses the model expansion once it resolved", async () => {
    const { cache, pending } = setup()
    await cache.get({ phrase: "Backend" })
    pending[0].resolve(answer("model", "llm"))
    await flush()
    const got = await cache.get({ phrase: "  backend ", locationHint: undefined })
    expect(got.source).toBe("llm")
    expect(got.expansion).toEqual(expansionOf("model"))
  })

  it("one background call per key", async () => {
    const { cache, resolve } = setup()
    await cache.get({ phrase: "Backend" })
    await cache.get({ phrase: "backend" })
    expect(resolve.mock.calls.filter(([, llm]) => llm).length).toBe(1)
  })

  it("failure is not cached", async () => {
    const { cache, pending, resolve } = setup()
    await cache.get({ phrase: "Backend" })
    pending[0].reject(new Error("boom"))
    await flush()
    const got = await cache.get({ phrase: "Backend" })
    expect(got.source).toBe("example")
    expect(resolve.mock.calls.filter(([, llm]) => llm).length).toBe(2)
  })

  it("oldest key is dropped past max", async () => {
    const { cache, pending } = setup()
    for (const phrase of ["aa", "bb", "cc"]) {
      await cache.get({ phrase })
      pending[pending.length - 1].resolve(answer(phrase, "llm"))
      await flush()
    }
    expect((await cache.get({ phrase: "cc" })).source).toBe("llm")
    expect((await cache.get({ phrase: "bb" })).source).toBe("llm")
    expect((await cache.get({ phrase: "aa" })).source).toBe("example")
  })
})

describe("bindingLlm", () => {
  it("binds the engine before it creates the client, on every call", () => {
    const order: string[] = []
    const llm = bindingLlm(
      () => order.push("bind"),
      () => {
        order.push("create")
        return fakeLlm
      }
    )
    expect(llm()).toBe(fakeLlm)
    llm()
    expect(order).toEqual(["bind", "create", "bind", "create"])
  })

  it("does not create a client when binding throws", () => {
    const create = vi.fn(() => fakeLlm)
    const llm = bindingLlm(() => {
      throw new Error("no db")
    }, create)
    expect(() => llm()).toThrow("no db")
    expect(create).not.toHaveBeenCalled()
  })
})
