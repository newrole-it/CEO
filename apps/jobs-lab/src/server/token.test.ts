import { describe, expect, it } from "vitest"
import { authorized, searchApiEnabled } from "./token"

const env = { JOB_SEARCH_TOKEN: "s3cret-token" } as unknown as NodeJS.ProcessEnv

function request(header?: string) {
  return new Request("http://127.0.0.1:43125/api/status", {
    headers: header === undefined ? {} : { authorization: header },
  })
}

describe("search API token", () => {
  it("is disabled when the token is unset or blank", () => {
    expect(searchApiEnabled({} as NodeJS.ProcessEnv)).toBe(false)
    expect(searchApiEnabled({ JOB_SEARCH_TOKEN: "  " } as unknown as NodeJS.ProcessEnv)).toBe(false)
    expect(searchApiEnabled(env)).toBe(true)
  })

  it("refuses everything when disabled", () => {
    expect(authorized(request("Bearer "), {} as NodeJS.ProcessEnv)).toBe(false)
    expect(authorized(request("Bearer undefined"), {} as NodeJS.ProcessEnv)).toBe(false)
  })

  it("refuses a missing header, another scheme and a wrong token", () => {
    expect(authorized(request(), env)).toBe(false)
    expect(authorized(request("s3cret-token"), env)).toBe(false)
    expect(authorized(request("Basic s3cret-token"), env)).toBe(false)
    expect(authorized(request("Bearer wrong"), env)).toBe(false)
    expect(authorized(request("Bearer s3cret-tokeN"), env)).toBe(false)
    expect(authorized(request("Bearer s3cret-token-longer"), env)).toBe(false)
  })

  it("accepts the right token", () => {
    expect(authorized(request("Bearer s3cret-token"), env)).toBe(true)
  })
})
