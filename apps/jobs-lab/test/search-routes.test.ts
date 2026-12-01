import "./only-test-db"
import assert from "node:assert/strict"
import { test } from "node:test"
import { POST } from "../src/app/api/search/route"
import { GET } from "../src/app/api/search/[runId]/route"
import { DELETE } from "../src/app/api/requester/[id]/route"

// Only the answers that come before the database: the routes call labDb(), which these tests never
// reach (it would bind the lab's own database, not the test one).
const token = "test-search-token"
const requester = "requester_0123456789"

function request(url: string, init: RequestInit & { auth?: string } = {}) {
  const headers = new Headers(init.headers)
  if (init.auth !== undefined) headers.set("authorization", init.auth)
  return new Request(`http://127.0.0.1:43125${url}`, { ...init, headers })
}

const params = <T>(value: T) => ({ params: Promise.resolve(value) })

async function withToken<T>(value: string | undefined, body: () => Promise<T>): Promise<T> {
  const before = process.env.JOB_SEARCH_TOKEN
  if (value === undefined) delete process.env.JOB_SEARCH_TOKEN
  else process.env.JOB_SEARCH_TOKEN = value
  try {
    return await body()
  } finally {
    if (before === undefined) delete process.env.JOB_SEARCH_TOKEN
    else process.env.JOB_SEARCH_TOKEN = before
  }
}

test("without JOB_SEARCH_TOKEN every search route is 404", async () => {
  await withToken(undefined, async () => {
    const auth = `Bearer ${token}`
    assert.equal((await POST(request("/api/search", { method: "POST", auth }))).status, 404)
    assert.equal(
      (await GET(request(`/api/search/x?requester=${requester}`, { auth }), params({ runId: "x" })))
        .status,
      404
    )
    assert.equal(
      (
        await DELETE(request(`/api/requester/${requester}`, { method: "DELETE", auth }), {
          params: Promise.resolve({ id: requester }),
        })
      ).status,
      404
    )
  })
})

test("without the right bearer token every search route is 401", async () => {
  await withToken(token, async () => {
    for (const auth of [undefined, "Bearer wrong", token]) {
      const post = await POST(request("/api/search", { method: "POST", auth }))
      assert.equal(post.status, 401)
      assert.deepEqual(await post.json(), { error: "unauthorized" })
      const get = await GET(
        request(`/api/search/x?requester=${requester}`, { auth }),
        params({ runId: "x" })
      )
      assert.equal(get.status, 401)
      const del = await DELETE(request(`/api/requester/${requester}`, { method: "DELETE", auth }), {
        params: Promise.resolve({ id: requester }),
      })
      assert.equal(del.status, 401)
    }
  })
})

test("a malformed request is 400 with a code", async () => {
  await withToken(token, async () => {
    const auth = `Bearer ${token}`
    const notJson = await POST(request("/api/search", { method: "POST", auth, body: "{" }))
    assert.equal(notJson.status, 400)
    assert.deepEqual(await notJson.json(), { code: "bad-request" })
    const short = await POST(
      request("/api/search", {
        method: "POST",
        auth,
        body: JSON.stringify({ requester: "short", locale: "pl", filters: {} }),
      })
    )
    assert.equal(short.status, 400)
    assert.deepEqual(await short.json(), { code: "bad-request" })
    const get = await GET(request("/api/search/x?requester=bad", { auth }), params({ runId: "x" }))
    assert.equal(get.status, 400)
    const del = await DELETE(request("/api/requester/bad", { method: "DELETE", auth }), {
      params: Promise.resolve({ id: "bad" }),
    })
    assert.equal(del.status, 400)
  })
})
