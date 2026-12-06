/**
 * LinkedIn jobs search (the "jobs/search-results" page). Sources: test/fixtures/linkedin-list.html
 * (saved 2026-12-06, Polish interface, class names generated).
 *
 * Cards are [role=button][componentkey="job-card-component-ref-<id>"]; the id is the LinkedIn job
 * id and a card has no link of its own, so the address is built: /jobs/view/<id>/. The open offer
 * is the one in currentJobId (the address, or the page's own links); its description is the
 * [data-testid=expandable-text-box] under the heading "Informacje o ofercie pracy" / "About the
 * job". The "… więcej" button in it is a CSS clamp (aria-hidden): the whole text is in the page.
 * This reads the page the person opened; it never clicks, scrolls or loads anything.
 */
import { linkedInJobId } from "../offer.js"

const CARD = '[role="button"][componentkey^="job-card-component-ref-"]'
const CARD_KEY = /^job-card-component-ref-(\d+)$/
const BOX = '[data-testid="expandable-text-box"]'
const MORE = '[data-testid="expandable-text-button"]'
/** The heading of the offer's description; the other expandable boxes on the page are company texts. */
// i18n-ignore: reads LinkedIn's own heading, in the person's language of the page.
const ABOUT = /^\s*(informacje o ofercie pracy|about the job)\s*$/i
const MIN_WHOLE = 200
const MAX_TEXT = 60000
const BLOCKS = "p, li, br, div, h1, h2, h3, h4, h5, h6, tr"

function clean(text) {
  const value = String(text ?? "")
    .replace(/\s+/g, " ")
    .trim()
  return value || null
}

function jobIdOf(card) {
  return CARD_KEY.exec(card.getAttribute("componentkey") || "")?.[1] ?? null
}

const viewUrl = (id) => `https://www.linkedin.com/jobs/view/${id}/`

function cards(root) {
  const out = []
  const seen = new Set()
  for (const el of root.querySelectorAll(CARD)) {
    const id = jobIdOf(el)
    if (!id || seen.has(id)) continue
    seen.add(id)
    const lines = el.querySelectorAll("p")
    // The title is said twice: for screen readers with a note, and visibly (aria-hidden).
    const title = clean(
      lines[0]?.querySelector('[aria-hidden="true"]')?.textContent ?? lines[0]?.textContent
    )
    out.push({ el, url: viewUrl(id), title, company: clean(lines[1]?.textContent) })
  }
  return out
}

/** The offer open in the pane: the address says which, else the page's own links do. */
function openId(doc) {
  const fromAddress = linkedInJobId(doc.location?.href ?? "")
  if (fromAddress) return fromAddress
  for (const link of doc.querySelectorAll('a[href*="currentJobId="]')) {
    const id = linkedInJobId(new URL(link.getAttribute("href"), "https://www.linkedin.com/").href)
    if (id) return id
  }
  return null
}

/** The description box in the section under the "about the job" heading. */
function descriptionBox(doc) {
  const heading = [...doc.querySelectorAll("h2")].find((h) => ABOUT.test(h.textContent))
  if (!heading) return null
  let section = heading.parentElement
  for (let hops = 0; section && hops < 8; hops += 1) {
    const box = section.querySelector(BOX)
    if (box) return box
    section = section.parentElement
  }
  return null
}

/** The box's own words: paragraphs and list items on their own lines, the "… więcej" button left out. */
function ownText(box) {
  const copy = box.cloneNode(true)
  for (const more of copy.querySelectorAll(MORE)) more.remove()
  for (const block of copy.querySelectorAll(BLOCKS)) block.append("\n")
  return String(copy.textContent ?? "")
    .replace(/[ \t\f\v ]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
}

function openOffer(doc) {
  const id = openId(doc)
  if (!id) return null
  const box = descriptionBox(doc)
  if (!box) return null
  const text = ownText(box).slice(0, MAX_TEXT)
  const card = cards(doc).find((entry) => entry.url === viewUrl(id))
  return {
    url: viewUrl(id),
    title: card?.title ?? null,
    company: card?.company ?? null,
    text,
    whole: text.length >= MIN_WHOLE && !/(…|\.\.\.)$/.test(text),
  }
}

export const linkedin = {
  id: "linkedin",
  matches: (url) =>
    (url.hostname === "www.linkedin.com" || url.hostname === "linkedin.com") &&
    url.pathname.startsWith("/jobs/"),
  cards,
  openOffer,
}
