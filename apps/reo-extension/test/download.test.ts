// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest"
import { downloadCv } from "../lib/download.js"

const created = vi.fn(() => "blob:nr-1")
const revoked = vi.fn()

function stubUrl() {
  ;(URL as unknown as { createObjectURL: unknown }).createObjectURL = created
  ;(URL as unknown as { revokeObjectURL: unknown }).revokeObjectURL = revoked
}

afterEach(() => {
  vi.useRealTimers()
  created.mockClear()
  revoked.mockClear()
  vi.restoreAllMocks()
})

describe("downloadCv", () => {
  it("asks for the CV, saves it through a temporary anchor and revokes the address", async () => {
    stubUrl()
    const pdf = "%PDF-1.4 test"
    const send = vi.fn(async () => ({
      ok: true,
      data: { base64: btoa(pdf), name: "Jan_Kowalski_CV.pdf", type: "application/pdf" },
    }))
    const clicked: HTMLAnchorElement[] = []
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
      this: HTMLAnchorElement
    ) {
      clicked.push(this)
    })
    vi.useFakeTimers()
    const result = await downloadCv("cv1", send)
    expect(result).toEqual({ ok: true })
    expect(send).toHaveBeenCalledWith({ type: "cv", id: "cv1" })
    expect(clicked).toHaveLength(1)
    expect(clicked[0].download).toBe("Jan_Kowalski_CV.pdf")
    expect(clicked[0].getAttribute("href")).toBe("blob:nr-1")
    const blob = (created.mock.calls[0] as unknown as [Blob])[0]
    expect(blob.type).toBe("application/pdf")
    expect(blob.size).toBe(pdf.length)
    expect(revoked).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1000)
    expect(revoked).toHaveBeenCalledWith("blob:nr-1")
    expect(document.querySelector("a[download]")).toBeNull()
  })

  it("returns not ok and creates no anchor when the CV does not come", async () => {
    stubUrl()
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click")
    const make = vi.spyOn(document, "createElement")
    for (const reply of [{ ok: false, error: "offline" }, { ok: true, data: {} }, undefined]) {
      expect(
        await downloadCv(
          "cv1",
          vi.fn(async () => reply)
        )
      ).toEqual({ ok: false })
    }
    expect(await downloadCv("cv1", vi.fn().mockRejectedValue(new Error("gone")))).toEqual({
      ok: false,
    })
    expect(make).not.toHaveBeenCalledWith("a")
    expect(click).not.toHaveBeenCalled()
    expect(created).not.toHaveBeenCalled()
  })
})
