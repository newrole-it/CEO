import { describe, expect, it } from "vitest"
import { LabError } from "src/server/job-search/client"
import { OfferSearchError } from "src/server/offer-search/errors"
import { NotFoundError } from "src/shared/errors"
import { ListingUrlInput, codeOf, withCode } from "./listing-codes"

describe("codeOf", () => {
  it("maps off and running, and every lab code", () => {
    expect(codeOf(new OfferSearchError("off"))).toBe("off")
    expect(codeOf(new OfferSearchError("running"))).toBe("running")
    expect(codeOf(new OfferSearchError("not-listed"))).toBe("not-listed")
    for (const code of [
      "lab-unreachable",
      "lab-auth",
      "lab-failed",
      "lab-bad-reply",
      "lab-not-found",
    ] as const) {
      expect(codeOf(new LabError(code))).toBe(code)
    }
  })
  it("leaves other errors without a code", () => {
    expect(codeOf(new OfferSearchError("not-found"))).toBeNull()
    expect(codeOf(new Error("boom"))).toBeNull()
  })
})

describe("withCode", () => {
  it("answers { code } and never the message", async () => {
    expect(await withCode(() => Promise.reject(new OfferSearchError("off")))).toEqual({
      code: "off",
    })
    expect(await withCode(() => Promise.reject(new LabError("lab-failed")))).toEqual({
      code: "lab-failed",
    })
    expect(await withCode(() => Promise.reject(new OfferSearchError("not-listed")))).toEqual({
      code: "not-listed",
    })
  })
  it("passes a value through, turns not-found into NotFoundError, rethrows the rest", async () => {
    expect(await withCode(() => ({ started: true }))).toEqual({ started: true })
    await expect(
      withCode(() => Promise.reject(new OfferSearchError("not-found")))
    ).rejects.toBeInstanceOf(NotFoundError)
    await expect(withCode(() => Promise.reject(new Error("boom")))).rejects.toThrow("boom")
  })
})

describe("ListingUrlInput", () => {
  it("accepts http(s) links", () => {
    expect(ListingUrlInput.safeParse({ url: "https://a.com/job/1" }).success).toBe(true)
    expect(ListingUrlInput.safeParse({ url: "http://a.com/x" }).success).toBe(true)
  })
  it("rejects other schemes, non-urls and links over 2048", () => {
    expect(ListingUrlInput.safeParse({ url: "javascript:alert(1)" }).success).toBe(false)
    expect(ListingUrlInput.safeParse({ url: "ftp://a.com/x" }).success).toBe(false)
    expect(ListingUrlInput.safeParse({ url: "nope" }).success).toBe(false)
    expect(ListingUrlInput.safeParse({ url: `https://a.com/${"x".repeat(2048)}` }).success).toBe(
      false
    )
  })
})
