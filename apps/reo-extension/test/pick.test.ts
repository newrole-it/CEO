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

describe("startPick edge cases", () => {
  const ok = (message: { items: { url: string }[] }, code = "queued") => ({
    ok: true,
    data: { results: message.items.map((item) => ({ url: item.url, code })) },
  })
  const tick = (n: number) =>
    boxes()
      .slice(0, n)
      .forEach((box) => box.click())
  const bar = () => document.querySelector<HTMLButtonElement>("[data-nr-bar]")!
  const labels = () =>
    [...document.querySelectorAll("[data-nr-pick-label]")].map((n) => n.textContent)

  it("stops rescanning when the page does not change", async () => {
    const spy = vi.spyOn(adapter(), "cards")
    startPick({ href: HREF, send: vi.fn() })
    tick(2)
    await flush()
    await flush()
    spy.mockClear()
    await flush()
    await flush()
    expect(spy).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it("recovers when send rejects: label, ticks kept, bar usable again", async () => {
    const send = vi.fn().mockRejectedValueOnce(new Error("Extension context invalidated"))
    send.mockImplementation(async (m) => ok(m))
    startPick({ href: HREF, send })
    tick(2)
    bar().click()
    await vi.waitFor(() => expect(labels()).toHaveLength(2))
    expect(labels()[0]).toBe(COPY.en["pick.limited"])
    expect(boxes().filter((b) => b.checked)).toHaveLength(2)
    expect(bar().disabled).toBe(false)
    bar().click()
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2))
    await vi.waitFor(() => expect(labels()[0]).toBe(COPY.en["pick.code.queued"]))
  })

  it("labels a failed reply and a reply without results, keeping the ticks", async () => {
    for (const reply of [
      { ok: false, error: "HTTP 500" },
      { ok: true, data: {} },
    ]) {
      document.body.innerHTML = bodyHtml
      const send = vi.fn(async () => reply)
      startPick({ href: HREF, send })
      tick(2)
      bar().click()
      await vi.waitFor(() => expect(labels()).toHaveLength(2))
      expect(labels()[0]).toBe(COPY.en["pick.limited"])
      expect(boxes().filter((b) => b.checked)).toHaveLength(2)
    }
  })

  it("sends more than 25 ticks in chunks of at most 25, keeping the ticks of a failed chunk", async () => {
    const total = adapter().cards(document).length
    expect(total).toBeGreaterThan(26)
    let call = 0
    const send = vi.fn(async (m: { items: { url: string }[] }) => {
      call += 1
      return call === 2 ? { ok: false } : ok(m)
    })
    startPick({ href: HREF, send })
    tick(total)
    bar().click()
    await vi.waitFor(() => expect(bar().disabled).toBe(false))
    const sizes = send.mock.calls.map((c) => (c[0] as { items: unknown[] }).items.length)
    expect(sizes.length).toBe(Math.ceil(total / 25))
    expect(Math.max(...sizes)).toBeLessThanOrEqual(25)
    expect(sizes.reduce((a, b) => a + b, 0)).toBe(total)
    expect(boxes().filter((b) => b.checked)).toHaveLength(sizes[1])
  })

  it("keeps the tick and labels an unknown code as invalid", async () => {
    const send = vi.fn(async (m: { items: { url: string }[] }) => ok(m, "from-the-future"))
    startPick({ href: HREF, send })
    tick(1)
    bar().click()
    await vi.waitFor(() => expect(labels()).toHaveLength(1))
    expect(labels()[0]).toBe(COPY.en["pick.code.invalid"])
    expect(boxes()[0].checked).toBe(true)
  })

  it("does not let clicks on its own checkbox reach the page", () => {
    startPick({ href: HREF, send: vi.fn() })
    const seen = vi.fn()
    document.body.addEventListener("click", seen)
    boxes()[0].click()
    expect(seen).not.toHaveBeenCalled()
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

describe("theprotocol adapter", () => {
  const LIST = "https://theprotocol.it/filtry/backend;sp"
  const page = readFileSync(join(__dirname, "fixtures", "theprotocol-list.html"), "utf8")

  it("finds the cards, with the address stripped of its query", () => {
    document.body.innerHTML = page.slice(page.indexOf("<body"), page.indexOf("</body>"))
    const found = adapterFor(new URL(LIST))
    expect(found?.id).toBe("theprotocol")
    const cards = found!.cards(document)
    // 53 links in the saved page, 50 different offers
    expect(cards).toHaveLength(50)
    for (const card of cards) {
      expect(card.url).toMatch(
        /^https:\/\/theprotocol\.it\/szczegoly\/praca\/[^/?#]+,oferta,[0-9a-f-]{36}$/
      )
      expect(card.title).toBeTruthy()
    }
    expect(new Set(cards.map((card) => card.url)).size).toBe(cards.length)
  })

  it("does not take other hosts", () => {
    expect(adapterFor(new URL("https://example.com/filtry/x"))).toBeNull()
  })
})

describe("linkedin adapter", () => {
  const LI = "https://www.linkedin.com/jobs/search-results/?currentJobId=4492943331&keywords=x"
  const page = readFileSync(join(__dirname, "fixtures", "linkedin-list.html"), "utf8")
  const OPEN = "https://www.linkedin.com/jobs/view/4492943331/"
  const box = () => document.querySelector<HTMLElement>("[data-testid=expandable-text-box]")!
  const bar = () => document.querySelector<HTMLButtonElement>("[data-nr-bar]")!
  const labels = () =>
    [...document.querySelectorAll("[data-nr-pick-label]")].map((n) => n.textContent)
  const needsText = (m: { items: { url: string }[] }) => ({
    ok: true,
    data: { results: m.items.map((item) => ({ url: item.url, code: "needs-text" })) },
  })
  const answer = (code: string) => (message: { type: string; items?: { url: string }[] }) =>
    message.type === "applyAdd"
      ? needsText(message as { items: { url: string }[] })
      : { ok: true, data: { code } }
  const texts = (send: ReturnType<typeof vi.fn>) =>
    send.mock.calls
      .map((c) => c[0] as { type: string; url: string; text: string })
      .filter((m) => m.type === "applyText")
  const tickOpen = () => {
    const card = adapterFor(new URL(LI))!
      .cards(document)
      .find((c) => c.url === OPEN)!
    card.el.querySelector<HTMLInputElement>("[data-nr-pick]")!.click()
  }

  beforeEach(() => {
    document.body.innerHTML = page.slice(page.indexOf("<body"), page.indexOf("</body>"))
  })

  it("cards carry canonical URLs", () => {
    const cards = adapterFor(new URL(LI))!.cards(document)
    expect(adapterFor(new URL(LI))?.id).toBe("linkedin")
    expect(cards).toHaveLength(25)
    for (const card of cards)
      expect(card.url).toMatch(/^https:\/\/www\.linkedin\.com\/jobs\/view\/\d+\/$/)
    expect(new Set(cards.map((card) => card.url)).size).toBe(25)
    expect(cards[0]).toMatchObject({ url: OPEN, title: "GenAI Architect", company: "Xebia" })
    expect(adapterFor(new URL("https://www.linkedin.com/in/jan-kowalski/"))).toBeNull()
  })

  it("reads the open offer from the pane, whole, without the show-more button", () => {
    const offer = adapterFor(new URL(LI))!.openOffer!(document, LI)!
    expect(offer).toMatchObject({
      url: OPEN,
      title: "GenAI Architect",
      company: "Xebia",
      whole: true,
    })
    expect(offer.text.startsWith("Xebia is a global AI-first")).toBe(true)
    expect(offer.text).toContain("Recruitment Process:")
    expect(offer.text).not.toContain("więcej")
    expect(offer.text.length).toBeGreaterThan(3000)
    expect(offer.text.length).toBeLessThanOrEqual(60000)
  })

  it("the open offer's text goes to the app when whole", async () => {
    const send = vi.fn(async (m: { type: string }) => answer("queued")(m))
    startPick({ href: LI, send })
    tickOpen()
    bar().click()
    await vi.waitFor(() => expect(texts(send)).toHaveLength(1))
    const sent = texts(send)[0] as unknown as Record<string, unknown>
    expect(sent.url).toBe(OPEN)
    expect(sent.text).toBe(adapterFor(new URL(LI))!.openOffer!(document, LI)!.text)
    expect(sent.locale).toBe("en")
    await vi.waitFor(() => expect(labels()).toContain(COPY.en["pick.code.queued"]))
    await flush()
    await flush()
    expect(texts(send)).toHaveLength(1)
  })

  it("does not send the text of an offer that was not ticked", async () => {
    const send = vi.fn(async (m: { type: string }) => answer("queued")(m))
    startPick({ href: LI, send })
    const other = adapterFor(new URL(LI))!.cards(document)[1]
    other.el.querySelector<HTMLInputElement>("[data-nr-pick]")!.click()
    bar().click()
    await vi.waitFor(() => expect(labels()).toHaveLength(1))
    await flush()
    expect(texts(send)).toHaveLength(0)
  })

  it("a collapsed description is not sent; the card says to expand it", async () => {
    const short = "Xebia is a global AI-first engineering partner."
    for (const text of [short, `${short.repeat(8)} …`]) {
      document.body.innerHTML = page.slice(page.indexOf("<body"), page.indexOf("</body>"))
      const el = box()
      const button = el.querySelector("[data-testid=expandable-text-button]")!
      el.textContent = text
      el.appendChild(button)
      expect(adapterFor(new URL(LI))!.openOffer!(document, LI)!.whole).toBe(false)
      const send = vi.fn(async (m: { type: string }) => answer("queued")(m))
      startPick({ href: LI, send })
      tickOpen()
      bar().click()
      await vi.waitFor(() => expect(labels()).toContain(COPY.en["pick.expand"]))
      expect(texts(send)).toHaveLength(0)
    }
  })

  it("sends the text once the person expands the description", async () => {
    const full = box().cloneNode(true) as HTMLElement
    const el = box()
    const button = el.querySelector("[data-testid=expandable-text-button]")!
    el.textContent = "Short teaser text …"
    el.appendChild(button)
    const send = vi.fn(async (m: { type: string }) => answer("ready")(m))
    startPick({ href: LI, send })
    tickOpen()
    bar().click()
    await vi.waitFor(() => expect(labels()).toContain(COPY.en["pick.expand"]))
    el.replaceWith(full)
    await flush()
    await vi.waitFor(() => expect(texts(send)).toHaveLength(1))
    await vi.waitFor(() => expect(labels()).toContain(COPY.en["pick.code.ready"]))
  })

  it("forgets ticks and the bar after moving to a page that is no list, starts fresh on a list", async () => {
    let where = LI
    const send = vi.fn(async (m: { type: string }) => answer("queued")(m))
    startPick({ href: () => where, send })
    tickOpen()
    expect(bar().style.display).toBe("")
    where = "https://www.linkedin.com/feed/"
    const list = document.body.innerHTML
    const own = bar()
    document.body.innerHTML = "<main>feed</main>"
    document.body.append(own)
    await flush()
    expect(own.style.display).toBe("none")
    expect(document.querySelectorAll("[data-nr-pick]")).toHaveLength(0)
    where = LI
    const swap = document.createElement("div")
    swap.innerHTML = list
    document.body.append(swap)
    await flush()
    expect(document.querySelectorAll("[data-nr-pick]")).toHaveLength(25)
    expect(document.querySelectorAll<HTMLInputElement>("[data-nr-pick]:checked")).toHaveLength(0)
    expect(own.style.display).toBe("none")
  })

  it("keeps the ticks between two list pages", async () => {
    let where = LI
    startPick({ href: () => where, send: vi.fn() })
    tickOpen()
    where = "https://www.linkedin.com/jobs/search-results/?start=25"
    document.body.appendChild(document.createElement("div"))
    await flush()
    expect(bar().style.display).toBe("")
  })

  it("an address without currentJobId names no open offer, whatever the page's links say", async () => {
    const bare = "https://www.linkedin.com/jobs/search-results/?keywords=x"
    expect(document.querySelectorAll('a[href*="currentJobId="]').length).toBeGreaterThan(0)
    expect(adapterFor(new URL(bare))!.openOffer!(document, bare)).toBeNull()
    expect(adapterFor(new URL(OPEN))!.openOffer!(document, OPEN)?.url).toBe(OPEN)
    const send = vi.fn(async (m: { type: string }) => answer("queued")(m))
    startPick({ href: bare, send })
    tickOpen()
    bar().click()
    await vi.waitFor(() => expect(labels()).toHaveLength(1))
    await flush()
    expect(texts(send)).toHaveLength(0)
  })

  it("a fresh tab sends the text of a listed offer that needs it, once", async () => {
    const lists: unknown[] = []
    const send = vi.fn(async (m: { type: string }) => {
      if (m.type === "applyList") {
        lists.push(m)
        return {
          ok: true,
          data: {
            rows: [
              { jobId: "j1", url: OPEN, state: "needs-text" },
              { jobId: "j2", url: "https://www.linkedin.com/jobs/view/1/", state: "ready" },
            ],
          },
        }
      }
      return { ok: true, data: { code: "queued" } }
    })
    startPick({ href: LI, send })
    await vi.waitFor(() => expect(texts(send)).toHaveLength(1))
    expect(texts(send)[0].url).toBe(OPEN)
    await vi.waitFor(() => expect(labels()).toContain(COPY.en["pick.code.queued"]))
    document.body.appendChild(document.createElement("div"))
    await flush()
    await flush()
    expect(texts(send)).toHaveLength(1)
    expect(lists).toHaveLength(1)
  })

  it("asks for the list again after LinkedIn moves to another address, not on every change", async () => {
    let where = "https://www.linkedin.com/jobs/search-results/?keywords=x"
    const kinds: string[] = []
    const send = vi.fn(async (m: { type: string }) => {
      kinds.push(m.type)
      if (m.type === "applyList") {
        return { ok: true, data: { rows: [{ jobId: "j1", url: OPEN, state: "needs-text" }] } }
      }
      return { ok: true, data: { code: "queued" } }
    })
    startPick({ href: () => where, send })
    await flush()
    document.body.appendChild(document.createElement("div"))
    await flush()
    expect(kinds.filter((k) => k === "applyList")).toHaveLength(1)
    expect(texts(send)).toHaveLength(0)
    where = LI
    document.body.appendChild(document.createElement("div"))
    await flush()
    await vi.waitFor(() => expect(texts(send)).toHaveLength(1))
    expect(kinds.filter((k) => k === "applyList")).toHaveLength(2)
  })

  it("cuts a long title and company to what the app takes", async () => {
    const card = adapterFor(new URL(LI))!.cards(document)[0].el
    const [titleLine, companyLine] = card.querySelectorAll("p")
    const title = titleLine.querySelector('[aria-hidden="true"]') ?? titleLine
    title.textContent = "T".repeat(300)
    companyLine.textContent = "C".repeat(200)
    const send = vi.fn(async (m: { type: string }) => answer("queued")(m))
    startPick({ href: LI, send })
    card.querySelector<HTMLInputElement>("[data-nr-pick]")!.click()
    bar().click()
    await vi.waitFor(() => expect(send.mock.calls.some((c) => c[0].type === "applyAdd")).toBe(true))
    const add = send.mock.calls.map((c) => c[0]).find((m) => m.type === "applyAdd") as unknown as {
      items: { title: string; company: string }[]
    }
    expect(add.items[0].title).toBe("T".repeat(200))
    expect(add.items[0].company).toBe("C".repeat(120))
  })

  it("nothing on linkedin is clicked", async () => {
    const own = (node: unknown) =>
      node instanceof Element &&
      (node.hasAttribute("data-nr-pick") || node.hasAttribute("data-nr-bar"))
    const clicks: unknown[] = []
    const events: unknown[] = []
    const click = HTMLElement.prototype.click
    const dispatch = EventTarget.prototype.dispatchEvent
    vi.spyOn(HTMLElement.prototype, "click").mockImplementation(function (this: HTMLElement) {
      clicks.push(this)
      return click.call(this)
    })
    vi.spyOn(EventTarget.prototype, "dispatchEvent").mockImplementation(function (
      this: EventTarget,
      event: Event
    ) {
      events.push(this)
      return dispatch.call(this, event)
    })
    const send = vi.fn(async (m: { type: string }) => answer("queued")(m))
    startPick({ href: LI, send })
    tickOpen()
    bar().click()
    await vi.waitFor(() => expect(texts(send)).toHaveLength(1))
    await flush()
    expect(clicks.length).toBeGreaterThan(0)
    expect(clicks.filter((node) => !own(node))).toEqual([])
    expect(events.filter((node) => !own(node))).toEqual([])
  })
})
