/**
 * justjoin.it results list. Class names on the page are generated, so cards are found by
 * structure: every link to /job-offer/<slug>, then the widest ancestor that holds only that one
 * offer. Sources: test/fixtures/justjoin-list.html (saved 2026-12-06).
 */
const OFFER = /^https:\/\/justjoin\.it\/job-offer\/[^/?#]+/

function offerUrl(link) {
  const href = link.getAttribute("href") || ""
  const match = OFFER.exec(href)
  return match ? match[0] : null
}

function clean(text) {
  const value = String(text ?? "")
    .replace(/\s+/g, " ")
    .trim()
  return value || null
}

function offerLinks(root) {
  return [...root.querySelectorAll('a[href*="/job-offer/"]')].filter((link) => offerUrl(link))
}

/** The widest ancestor of a link whose links all point to the same offer. */
function cardAround(link, url, limit) {
  let card = link
  for (let hops = 0; hops < 12; hops += 1) {
    const parent = card.parentElement
    if (!parent || parent === limit || parent.tagName === "BODY") break
    const urls = new Set(offerLinks(parent).map(offerUrl))
    if (urls.size > 1) break
    card = parent
  }
  return card
}

export const justjoin = {
  id: "justjoin",
  matches: (url) => url.hostname === "justjoin.it" || url.hostname.endsWith(".justjoin.it"),
  cards(root) {
    const seen = new Set()
    const out = []
    for (const link of offerLinks(root)) {
      const url = offerUrl(link)
      const el = cardAround(link, url, root)
      if (seen.has(el)) continue
      seen.add(el)
      const heading = el.querySelector("h1, h2, h3, h4")
      const title =
        clean(heading?.textContent) ??
        clean((link.getAttribute("title") || "").replace(/^View offer\s+/i, ""))
      const company = clean(el.querySelector("img[alt]")?.getAttribute("alt"))
      out.push({ el, url, title, company })
    }
    return out
  },
}
