// @vitest-environment jsdom
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { COPY } from "../lib/copy.js"
import { adapterFor } from "../lib/boards/index.js"
import { startPick } from "../lib/pick.js"

const HREF = "https://justjoin.it/job-offers/all-locations"
const html = readFileSync(join(__dirname, "fixtures", "justjoin-list.html"), "utf8")
const bodyHtml = html
  .slice(html.indexOf("<body"), html.indexOf("</body>"))
  .replace(/^<body[^>]*>/, "")

const adapter = () => adapterFor(new URL(HREF))!
const boxes = () => [...document.querySelectorAll<HTMLInputElement>("[data-nr-pick]")]
const flush = async () => {
  await Promise.resolve()
  vi.advanceTimersByTime(300)
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(navigator, "language", "get").mockReturnValue("en-GB")
  document.body.innerHTML = bodyHtml
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe("justjoin adapter", () => {
  it("finds the cards", () => {
    const cards = adapter().cards(document)
    expect(cards.length).toBeGreaterThanOrEqual(5)
    for (const card of cards) {
      expect(card.url).toMatch(/^https:\/\/justjoin\.it\/job-offer\//)
      expect(card.title).toBeTruthy()
    }
    expect(new Set(cards.map((card) => card.url)).size).toBe(cards.length)
  })
})

describe("startPick", () => {
  it("adds one checkbox per card, also for cards added later", async () => {
    startPick({ href: HREF, send: vi.fn() })
    const count = adapter().cards(document).length
    expect(boxes()).toHaveLength(count)
    const first = adapter().cards(document)[0].el
    first.parentElement!.appendChild(first.cloneNode(true))
    await flush()
    expect(boxes()).toHaveLength(count + 1)
    document.body.appendChild(document.createElement("div"))
    await flush()
    expect(boxes()).toHaveLength(count + 1)
  })

  it("keeps ticks across a re-render", async () => {
    startPick({ href: HREF, send: vi.fn() })
    boxes()[0].click()
    boxes()[1].click()
    const list = adapter().cards(document)[0].el.parentElement!
    list.replaceWith(list.cloneNode(true))
    await flush()
    expect(boxes().filter((box) => box.checked)).toHaveLength(2)
    expect(boxes()[0].checked).toBe(true)
    expect(boxes()[1].checked).toBe(true)
  })

  it("sends the ticked cards from the bar and labels each by its code", async () => {
    const send = vi.fn(async (message: { items: { url: string }[] }) => ({
      ok: true,
      data: { results: message.items.map((item) => ({ url: item.url, code: "queued" })) },
    }))
    startPick({ href: HREF, send })
    const bar = document.querySelector<HTMLButtonElement>("[data-nr-bar]")!
    expect(bar.style.display).toBe("none")
    for (const box of boxes().slice(0, 3)) box.click()
    expect(bar.textContent).toBe("Add selected offers (3)")
    bar.click()
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1))
    const message = send.mock.calls[0][0] as unknown as {
      type: string
      locale: string
      items: Record<string, unknown>[]
    }
    expect(message.type).toBe("applyAdd")
    expect(message.locale).toBe("en")
    expect(message.items).toHaveLength(3)
    for (const item of message.items)
      expect(Object.keys(item).sort()).toEqual(["company", "title", "url"])
    await vi.waitFor(() =>
      expect(document.querySelectorAll("[data-nr-pick-label]")).toHaveLength(3)
    )
    expect(document.querySelector("[data-nr-pick-label]")!.textContent).toBe(
      COPY.en["pick.code.queued"]
    )
  })
})

describe("copy", () => {
  it("has the pick keys in both languages", () => {
    for (const dictionary of [COPY.pl, COPY.en]) {
      for (const key of [
        "pick.add.one",
        "pick.add.few",
        "pick.add.many",
        "pick.code.queued",
        "pick.code.ready",
        "pick.code.maybe-ready",
        "pick.code.needs-text",
        "pick.code.applied",
        "pick.code.invalid",
        "pick.limited",
      ]) {
        expect((dictionary as Record<string, string>)[key], key).toBeTruthy()
      }
    }
  })
})
