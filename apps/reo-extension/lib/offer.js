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
const MAX_FACT = 300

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
      if (company && title && shownOnPage(doc, title)) return { company, title }
    }
  }
  return null
}

const MAX_OFFER_TEXT = 12000
/** Shorter than this is a teaser, not an offer to write a CV for (MIN_TEXT in the app). */
export const MIN_OFFER_TEXT = 200

function tidy(text) {
  return String(text == null ? "" : text)
    .replace(/[ \t\u00a0]+/g, " ")
    .replace(/\s*\n\s*/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
}

/** A JobPosting's description is HTML; read as text in a document that never runs or loads it. */
function htmlText(html) {
  try {
    const parsed = new DOMParser().parseFromString(String(html), "text/html")
    for (const node of parsed.querySelectorAll("script, style")) node.remove()
    for (const node of parsed.querySelectorAll("br, p, li, div, h1, h2, h3, h4, tr"))
      node.append("\n")
    return tidy(parsed.body?.textContent)
  } catch (_error) {
    return ""
  }
}

/**
 * The text of the offer on the page the person has open, for the CV written for it: the
 * description of the page's own JobPosting, else the page's main part, else the whole page.
 * Read from the document as it is; nothing is clicked, expanded or fetched.
 */
export function offerText(doc) {
  for (const script of doc.querySelectorAll("script[type='application/ld+json']")) {
    let data
    try {
      data = JSON.parse(script.textContent)
    } catch (_error) {
      continue
    }
    for (const posting of postingsIn(data)) {
      if (!clean(posting.title) || !shownOnPage(doc, clean(posting.title))) continue
      const text = typeof posting.description === "string" ? htmlText(posting.description) : ""
      if (text.length >= MIN_OFFER_TEXT) return text.slice(0, MAX_OFFER_TEXT)
    }
  }
  const main = doc.querySelector("main, [role='main'], article") || doc.body
  const text = tidy(main ? main.innerText || main.textContent : "")
  return text.slice(0, MAX_OFFER_TEXT)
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
