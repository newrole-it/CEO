/**
 * The list frame: on a page of offers, one checkbox per card and a bar "Add selected (n)" that
 * sends the ticked offers to the app. The extension clicks only its own checkbox and bar; it
 * never clicks, types into or dispatches events on the page's own elements.
 */
import { adapterFor } from "./boards/index.js"
import { localeOf, translator } from "./copy.js"
import { pluralKind } from "./i18n.js"
import { linkedInJobId } from "./offer.js"

const CHUNK = 25
const DEBOUNCE_MS = 300
const CODES = ["queued", "ready", "maybe-ready", "needs-text", "applied", "invalid"]
/** What POST /api/ext/apply-list takes; a longer card would make it refuse the whole batch. */
const MAX_TITLE = 200
const MAX_COMPANY = 120

function defaultSend(message) {
  return chrome.runtime.sendMessage(message)
}

export function startPick({ doc = document, send = defaultSend, href } = {}) {
  const locale = localeOf(navigator.language)
  const t = translator(locale)
  const hrefNow = () => (typeof href === "function" ? href() : (href ?? doc.location.href))
  /** The board of the address now; LinkedIn moves between pages without a load, so asked again. */
  const boardNow = () => {
    try {
      return adapterFor(new URL(hrefNow()))
    } catch (_error) {
      return null
    }
  }
  let adapter = boardNow()
  const onLinkedIn = /(^|\.)linkedin\.com$/.test(doc.location?.hostname ?? "")
  if ((!adapter && !onLinkedIn) || !doc.body) return null

  /** Ticked offers by URL, for the life of the tab. */
  const ticks = new Map()
  let handled = new WeakSet()
  const boxes = new Map()
  /** Offers the app has but without a text: their text comes from the pane the person opens. */
  const needText = new Set()
  /** The offer open in the pane last time, and the one whose text was already sent from it. */
  let lastOpen = null
  let triedUrl = null
  let reading = false
  let sending = false
  /** The address the apply list was last asked for: asked again only when LinkedIn moves on. */
  let listedAt = null

  const bar = doc.createElement("button")
  bar.type = "button"
  bar.setAttribute("data-nr-bar", "")
  bar.style.cssText =
    "position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:2147483000;" +
    "padding:10px 18px;border:0;border-radius:999px;background:#5b3df5;color:#fff;" +
    "font:600 14px system-ui,sans-serif;box-shadow:0 4px 16px rgba(0,0,0,.3);cursor:pointer;display:none"
  isolate(bar)
  doc.body.appendChild(bar)

  function renderBar(note) {
    const n = ticks.size
    const text = note ?? t(`pick.add.${pluralKind(n, locale)}`, { n })
    // Write only what changed: a write is a mutation the observer would see.
    if (bar.textContent !== text) bar.textContent = text
    const display = n > 0 || note ? "" : "none"
    if (bar.style.display !== display) bar.style.display = display
    if (bar.disabled !== sending) bar.disabled = sending
  }

  function label(el, text) {
    let node = el.querySelector(":scope > [data-nr-pick-label]")
    if (!node) {
      node = doc.createElement("span")
      node.setAttribute("data-nr-pick-label", "")
      isolate(node)
      node.style.cssText =
        "position:absolute;top:8px;right:8px;z-index:2147483000;padding:2px 8px;border-radius:6px;" +
        "background:#fff;color:#222;border:1px solid #bbb;font:12px system-ui,sans-serif"
      el.appendChild(node)
    }
    if (node.textContent !== text) node.textContent = text
  }

  /** The page's card handlers must not react to a click on our own nodes. */
  function isolate(node) {
    for (const name of ["click", "mousedown", "pointerdown"]) {
      node.addEventListener(name, (event) => event.stopPropagation())
    }
  }

  function decorate(card) {
    const { el, url, title, company } = card
    if (handled.has(el)) return
    handled.add(el)
    // A copy of a decorated card (a re-render, a clone) carries our nodes without our listeners.
    for (const stale of el.querySelectorAll("[data-nr-pick], [data-nr-pick-label]")) stale.remove()
    if (doc.defaultView?.getComputedStyle(el).position === "static") el.style.position = "relative"
    const box = doc.createElement("input")
    box.type = "checkbox"
    box.setAttribute("data-nr-pick", "")
    isolate(box)
    box.checked = ticks.has(url)
    box.style.cssText =
      "position:absolute;top:8px;left:8px;z-index:2147483000;width:18px;height:18px;cursor:pointer"
    box.addEventListener("change", () => {
      if (box.checked) ticks.set(url, { url, title, company })
      else ticks.delete(url)
      renderBar()
    })
    el.appendChild(box)
    boxes.set(url, box)
  }

  function scan() {
    adapter = boardNow()
    if (!adapter) leaveList()
    if (adapter) for (const card of adapter.cards(doc)) decorate(card)
    renderBar()
    if (adapter?.openOffer && hrefNow() !== listedAt) {
      listedAt = hrefNow()
      void askList()
    }
    void readOpen()
  }

  /**
   * LinkedIn offers on the list that still need their text, added in this tab or any other, before
   * a reload or not: their text comes from the pane when the person opens one. Asked when the frame
   * starts and when LinkedIn moves to another address, not on every change of the page.
   */
  async function askList() {
    let rows = null
    try {
      const reply = await send({ type: "applyList" })
      rows = reply?.ok ? reply.data?.rows : null
    } catch (_error) {
      rows = null
    }
    if (!Array.isArray(rows)) return
    for (const row of rows) {
      const id = row?.state === "needs-text" ? linkedInJobId(String(row.url ?? "")) : null
      if (id) needText.add(`https://www.linkedin.com/jobs/view/${id}/`)
    }
    void readOpen()
  }

  /**
   * Moved to a page that is no list (feed, profile): nothing ticked or waiting for text belongs
   * here. Ticks do survive a move between two list pages (pagination, a new search): the ticked
   * offers are the person's choice, not the page's.
   */
  function leaveList() {
    ticks.clear()
    boxes.clear()
    needText.clear()
    lastOpen = null
    triedUrl = null
    handled = new WeakSet()
    for (const node of doc.querySelectorAll("[data-nr-pick], [data-nr-pick-label]")) node.remove()
  }

  function mark(url, text) {
    if (!adapter) return
    for (const card of adapter.cards(doc)) if (card.url === url) label(card.el, text)
  }

  /**
   * An offer on the list without a text, open in the pane the person opened themselves: its text
   * goes to the app when the pane shows it whole, else the card asks to expand it. Only reads.
   */
  async function readOpen() {
    if (!adapter?.openOffer || reading || needText.size === 0) return
    let offer = null
    try {
      offer = adapter.openOffer(doc, hrefNow())
    } catch (_error) {
      offer = null
    }
    if (offer?.url !== lastOpen) {
      lastOpen = offer?.url ?? null
      triedUrl = null
    }
    if (!offer || !needText.has(offer.url)) return
    if (!offer.whole) {
      mark(offer.url, t("pick.expand"))
      return
    }
    if (triedUrl === offer.url) return
    triedUrl = offer.url
    reading = true
    try {
      let code = null
      try {
        const reply = await send({ type: "applyText", locale, url: offer.url, text: offer.text })
        code = reply?.ok ? reply.data?.code : null
      } catch (_error) {
        code = null
      }
      if (code === "queued" || code === "ready") {
        needText.delete(offer.url)
        mark(offer.url, t(`pick.code.${code}`))
      } else if (code === "too-short" || code === "not-on-list") {
        mark(offer.url, t(`pick.code.${code}`))
      } else {
        mark(offer.url, t("pick.limited"))
      }
    } finally {
      reading = false
    }
  }

  bar.addEventListener("click", async () => {
    if (sending || ticks.size === 0) return
    sending = true
    renderBar()
    const items = [...ticks.values()]
    try {
      for (let from = 0; from < items.length; from += CHUNK) {
        const chunk = items.slice(from, from + CHUNK)
        let results = null
        try {
          const reply = await send({
            type: "applyAdd",
            locale,
            items: chunk.map(({ url, title, company }) => ({
              url,
              title: title?.slice(0, MAX_TITLE),
              company: company?.slice(0, MAX_COMPANY),
            })),
          })
          results = reply?.ok ? reply.data?.results : null
        } catch (_error) {
          results = null
        }
        if (!Array.isArray(results)) {
          for (const item of chunk) mark(item.url, t("pick.limited"))
          continue
        }
        for (const result of results) {
          if (!CODES.includes(result?.code)) {
            // An answer this version does not know: keep the tick, say it did not work.
            if (result?.url) mark(result.url, t("pick.code.invalid"))
            continue
          }
          mark(result.url, t(`pick.code.${result.code}`))
          if (result.code === "needs-text") needText.add(result.url)
          else needText.delete(result.url)
          ticks.delete(result.url)
          const box = boxes.get(result.url)
          if (box) box.checked = false
        }
      }
    } finally {
      sending = false
      renderBar()
    }
    void readOpen()
  })

  let timer = null
  const ours = (node) =>
    node.nodeType === 1 &&
    (node.hasAttribute("data-nr-pick") ||
      node.hasAttribute("data-nr-pick-label") ||
      node.hasAttribute("data-nr-bar"))
  const observer = new MutationObserver((records) => {
    // Our own checkboxes, labels and bar are mutations too; reacting to them would never stop.
    const foreign = records.some(
      (record) =>
        ![...record.addedNodes, ...record.removedNodes].every(ours) ||
        (record.addedNodes.length === 0 && record.removedNodes.length === 0)
    )
    if (!foreign) return
    if (timer) clearTimeout(timer)
    timer = setTimeout(scan, DEBOUNCE_MS)
  })
  observer.observe(doc.body, { childList: true, subtree: true })
  scan()
  return { scan, stop: () => observer.disconnect() }
}
