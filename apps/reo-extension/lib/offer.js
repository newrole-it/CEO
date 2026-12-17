/**
 * What the open page says about the offer on it, for the check whether the person already applied.
 * Plain DOM, no chrome.*, so a jsdom test runs it as well as the content script. Nothing here
 * clicks or loads more.
 */
import { clean, fold, knownAts } from "./form.js"
import { COPY } from "./copy.js"
import { formatDate } from "./i18n.js"

const LINKEDIN_HOST = /(^|\.)linkedin\.com$/
const LINKEDIN_VIEW = /\/jobs\/view\/(?:[^/]*-)?(\d+)\/?$/
/** Seen in LinkedIn's public offer page, 2026-10-31. The signed-in page has not been checked. */
const LINKEDIN_ROLE = ".top-card-layout__title"
const LINKEDIN_COMPANY = ".topcard__org-name-link"
/**
 * The offer's text on LinkedIn signed in: the first expandable text box, under the "Informacje o
 * ofercie pracy" heading, holds the whole text (the "more" button only unclamps it). Seen in a
 * saved search page with ?currentJobId= and the Polish interface, 2026-12; the /jobs/view/ page
 * and other languages are not checked. Later boxes are about the company.
 */
const LINKEDIN_TEXT = "[data-testid='expandable-text-box']"
const MAX_FACT = 300
/** The most text sent for one offer: what the app accepts (confirmOfferInput) */
const MAX_TEXT = 60_000
const BLOCKS = new Set([
  "P",
  "DIV",
  "LI",
  "UL",
  "OL",
  "SECTION",
  "ARTICLE",
  "TABLE",
  "TR",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
])
const SKIPPED = new Set(["SCRIPT", "STYLE", "BUTTON", "NOSCRIPT", "TEMPLATE", "SVG"])

/** The offer a LinkedIn address shows: /jobs/view/…-123, or ?currentJobId=123 on any job list. */
export function linkedInJobId(href) {
  try {
    const url = new URL(href)
    if (!LINKEDIN_HOST.test(url.hostname)) return null
    const current = url.searchParams.get("currentJobId")
    if (current && /^\d+$/.test(current)) return current
    return LINKEDIN_VIEW.exec(url.pathname)?.[1] ?? null
  } catch (_error) {
    return null
  }
}

function postingsIn(value) {
  if (Array.isArray(value)) return value.flatMap(postingsIn)
  if (!value || typeof value !== "object") return []
  if (value["@graph"]) return postingsIn(value["@graph"])
  const types = Array.isArray(value["@type"]) ? value["@type"] : [value["@type"]]
  return types.includes("JobPosting") ? [value] : []
}

/** A single-page site can leave the first offer's data behind while it shows another offer. */
function shownOnPage(doc, title) {
  const wanted = fold(title)
  if (fold(doc.title).includes(wanted)) return true
  return Array.from(doc.querySelectorAll("h1")).some((heading) => {
    const text = fold(heading.textContent)
    return text.length >= 3 && (text.includes(wanted) || wanted.includes(text))
  })
}

/** The text of an element as a person reads it: one line per paragraph and list item. */
export function blockText(root) {
  const parts = []
  const walk = (node) => {
    if (node.nodeType === 3) {
      parts.push(node.nodeValue)
      return
    }
    if (node.nodeType !== 1) return
    const tag = node.tagName.toUpperCase()
    if (SKIPPED.has(tag)) return
    if (tag === "BR") {
      parts.push("\n")
      return
    }
    const block = BLOCKS.has(tag)
    if (block) parts.push("\n")
    if (tag === "LI") parts.push("- ")
    for (const child of node.childNodes) walk(child)
    if (block) parts.push("\n")
  }
  walk(root)
  return parts
    .join("")
    .replace(/[ \t\u00a0]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{2,}/g, "\n")
    .trim()
}

/** HTML from a JobPosting's description, as text; parsed in an inert document, never run. */
function htmlText(html) {
  if (typeof html !== "string" || !html.trim()) return ""
  const parsed = new DOMParser().parseFromString(html, "text/html")
  return blockText(parsed.body)
}

/** Company and role from schema.org JobPosting: justjoin.it, No Fluff Jobs, many career pages. */
export function jobPosting(doc) {
  for (const script of doc.querySelectorAll("script[type='application/ld+json']")) {
    let data
    try {
      data = JSON.parse(script.textContent)
    } catch (_error) {
      continue
    }
    for (const posting of postingsIn(data)) {
      const organization = posting.hiringOrganization
      const company = clean(typeof organization === "string" ? organization : organization?.name)
      const title = clean(posting.title)
      if (company && title && shownOnPage(doc, title))
        return { company, title, description: posting.description }
    }
  }
  return null
}

/**
 * LinkedIn's markup is not an API, so the window title backs it up. "Rola | Firma | LinkedIn" is an
 * assumption, not confirmed on a signed-in page; it only fits what the tracker stored from one. If
 * it is wrong nothing matches here, and the address still works.
 */
export function linkedInFacts(doc) {
  const title = clean(doc.querySelector(LINKEDIN_ROLE)?.textContent)
  const company = clean(doc.querySelector(LINKEDIN_COMPANY)?.textContent)
  if (title && company) return { company, title }
  const parts = clean(doc.title)
    .replace(/^\(\d+\+?\)\s*/, "")
    .split(/\s+\|\s+/)
  return parts.length === 3 && /linkedin/i.test(parts[2])
    ? { company: parts[1], title: parts[0] }
    : null
}

/** What to ask about this page; null where nothing is asked: LinkedIn pages that are no offers. */
export function readOffer(doc, href) {
  const hostname = new URL(href).hostname
  const onLinkedIn = LINKEDIN_HOST.test(hostname)
  if (onLinkedIn && !linkedInJobId(href)) return null
  const facts = jobPosting(doc) ?? (onLinkedIn ? linkedInFacts(doc) : null)
  if (facts) {
    return {
      url: href,
      company: facts.company.slice(0, MAX_FACT),
      title: facts.title.slice(0, MAX_FACT),
    }
  }
  // A window title means something only where the page is known to be about a job.
  if (!knownAts(hostname)) return { url: href }
  const site = clean(doc.querySelector("meta[property='og:site_name']")?.getAttribute("content"))
  return {
    url: href,
    pageTitle: clean(doc.title).slice(0, MAX_FACT),
    ...(site ? { siteName: site.slice(0, MAX_FACT) } : {}),
  }
}

/**
 * The offer as the person sees it, for "Dopasuj CV" only: read when they click, never while they
 * browse. Company and role as readOffer finds them, and the offer's text: the JobPosting's
 * description, else LinkedIn's text box. Null when the page shows no offer.
 */
export function screenOffer(doc, href) {
  const offer = readOffer(doc, href)
  if (!offer) return null
  const onLinkedIn = LINKEDIN_HOST.test(new URL(href).hostname)
  const posting = jobPosting(doc)
  const box = onLinkedIn ? doc.querySelector(LINKEDIN_TEXT) : null
  const text = (htmlText(posting?.description) || (box ? blockText(box) : "")).slice(0, MAX_TEXT)
  return {
    ...(offer.company ? { company: offer.company } : {}),
    ...(offer.title ? { title: offer.title } : {}),
    ...(text ? { text } : {}),
  }
}

/** One offer per key: LinkedIn shows it under many addresses, others under path and query. */
export function offerKey(href) {
  const id = linkedInJobId(href)
  if (id) return `linkedin:${id}`
  const url = new URL(href)
  return `${url.pathname}${url.search}`
}

/**
 * An application's status in the language of `t`, from its code. The app's own label stays for a
 * status this extension does not know, and for a closed application from an app that does not yet
 * say which stage it reached.
 */
export function statusText(application, t) {
  const { status, closedAtStage, statusLabel } = application
  const key = `status.${status}`
  if (!(key in COPY.pl)) return statusLabel || status || ""
  const after = `status.closedAfter.${status}`
  if (after in COPY.pl) {
    if (closedAtStage === undefined && statusLabel) return statusLabel
    if (closedAtStage && `status.${closedAtStage}` in COPY.pl) {
      return t(after, { stage: t(`status.${closedAtStage}`) })
    }
  }
  return t(key)
}

/** The answer in one line, for the popup, the form panel and the icon's tooltip. */
export function statusLine(data, t, locale) {
  const applied = data?.applied
  if (applied) {
    return t(applied.match === "role" ? "notice.badge.probably" : "notice.badge.applied", {
      date: formatDate(applied.appliedAt, locale),
      status: statusText(applied, t),
    })
  }
  const other = data?.sameCompany?.[0]
  if (other) return t("notice.badge.company", { title: other.title, status: statusText(other, t) })
  return ""
}
