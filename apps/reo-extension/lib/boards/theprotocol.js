/**
 * theprotocol.it results list. Each card is one link, a[data-test="list-item-offer"], to
 * /szczegoly/praca/<slug>,oferta,<uuid>?s=...&searchId=...; the card address drops the query.
 * Sources: test/fixtures/theprotocol-list.html (saved 2026-12-06): 53 such links, each with
 * h2[data-test="text-jobTitle"] and div[data-test="text-employerName"].
 */
const OFFER = /^\/szczegoly\/praca\/[^/?#]+,oferta,[0-9a-f-]{36}/i

function clean(text) {
  const value = String(text ?? "")
    .replace(/\s+/g, " ")
    .trim()
  return value || null
}

export const theprotocol = {
  id: "theprotocol",
  matches: (url) => url.hostname === "theprotocol.it" || url.hostname.endsWith(".theprotocol.it"),
  cards(root) {
    const seen = new Set()
    const out = []
    for (const link of root.querySelectorAll('a[href*="/szczegoly/praca/"]')) {
      const match = OFFER.exec(link.getAttribute("href") || "")
      if (!match) continue
      const url = `https://theprotocol.it${match[0]}`
      // The same offer can be listed twice (53 links, 50 offers in the fixture): the first one counts.
      if (seen.has(url)) continue
      seen.add(url)
      out.push({
        el: link,
        url,
        title: clean(link.querySelector('[data-test="text-jobTitle"]')?.textContent),
        company: clean(link.querySelector('[data-test="text-employerName"]')?.textContent),
      })
    }
    return out
  },
}
