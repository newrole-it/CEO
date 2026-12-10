/**
 * Service worker: the only place that talks to the app and holds the token. Content scripts ask
 * it through messages and never see the token. See apps/resume-engine-optimization/docs/product/plan-aplikacje.md §5.3 and §5.4.
 */
import { isGmail, parseMailDate, readOpenMail } from "./gmail.js"
import { localeOf, translator } from "./copy.js"
import { linkedInJobId, statusLine } from "./offer.js"
import { guidanceFor, noteKey } from "./notes.js"

const DEFAULT_APP = "http://127.0.0.1:43123"
const LOCAL_APPS = [DEFAULT_APP, "http://localhost:43123"]
const ALL_SITES = "https://*/*"
const ALL_SITES_SCRIPT = "newrole-all-sites"
const OFFER_SITES_SCRIPT = "newrole-offer-all-sites"
const PAIR_SCRIPT = "newrole-pair"
/** Ids the same scripts had before the rename to newrole.it, removed in case they are still registered. */
const LEGACY_SCRIPTS = ["nowarola-all-sites", "nowarola-offer-all-sites", "nowarola-pair"]
const CONTENT_FILE = "content-scripts/content.js"
const OFFER_FILE = "content-scripts/offer.js"
const PAIR_FILE = "content-scripts/pair.js"
const OFFER_FACTS = ["company", "title", "pageTitle", "siteName"]
/** Statuses on the icon, by statusTone in src/shared/applications.ts */
const TONE_COLORS = {
  neutral: "#5b3df5",
  progress: "#5b3df5",
  late: "#3f28b8",
  success: "#0b7a52",
  danger: "#c8281c",
  muted: "#6b6b80",
}

// ---------------------------------------------------------------------- settings

async function settings() {
  const stored = await chrome.storage.local.get([
    "token",
    "apiBase",
    "autoTrack",
    "offerCheck",
    "linkedinAuto",
    "linkedinSlug",
    "autoFill",
  ])
  return {
    token: stored.token || null,
    apiBase: stored.apiBase || DEFAULT_APP,
    // Both local addresses are the same app; only an https address is a real choice.
    customBase: Boolean(stored.apiBase) && !LOCAL_APPS.includes(stored.apiBase),
    autoTrack: stored.autoTrack !== false,
    /** Say on an open offer whether the person already applied, and the status */
    offerCheck: stored.offerCheck !== false,
    /** Audit the person's own LinkedIn profile whenever they open it */
    linkedinAuto: stored.linkedinAuto !== false,
    /** The profile slug of the last audited profile: how the page is known to be theirs */
    linkedinSlug: stored.linkedinSlug || null,
    /** Fill the form by itself when the tab came from an offer on the apply list */
    autoFill: stored.autoFill !== false,
  }
}

const SLUG = /^[A-Za-z0-9%._~-]{1,120}$/
const LINKEDIN_PROFILE = /^https:\/\/www\.linkedin\.com\/in\/([^/?#]+)\/?(?:[?#].*)?$/

function linkedInSlug(url) {
  const match = LINKEDIN_PROFILE.exec(String(url || ""))
  return match ? match[1] : null
}

function isLinkedIn(url) {
  return /^https:\/\/www\.linkedin\.com\//.test(String(url || ""))
}

/** An app address the extension may call: the local app, or any https site with permission. */
function cleanBase(value) {
  try {
    const url = new URL(String(value).trim())
    if (LOCAL_APPS.includes(url.origin) || url.protocol === "https:") return url.origin
  } catch (_error) {}
  return null
}

// ---------------------------------------------------------------------- API

async function api(path, init = {}, as = "json") {
  const { token, apiBase } = await settings()
  if (!token) return { ok: false, status: 0, error: "not-connected" }
  let response
  try {
    response = await fetch(`${apiBase}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(init.body ? { "Content-Type": "application/json" } : {}),
      },
    })
  } catch (_error) {
    return { ok: false, status: 0, error: "offline" }
  }
  if (!response.ok) {
    const body = await response.json().catch(() => null)
    return { ok: false, status: response.status, error: body?.error || `HTTP ${response.status}` }
  }
  if (as === "pdf") return { ok: true, status: response.status, response }
  return { ok: true, status: response.status, data: await response.json() }
}

function toBase64(buffer) {
  const bytes = new Uint8Array(buffer)
  let binary = ""
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  }
  return btoa(binary)
}

/** A PDF from the app, as base64 for the content script to attach. */
async function pdfFile(path, fallbackName) {
  const result = await api(path, {}, "pdf")
  if (!result.ok) return result
  const name = decodeURIComponent(result.response.headers.get("X-Cv-Name") || fallbackName)
  const buffer = await result.response.arrayBuffer()
  return { ok: true, data: { base64: toBase64(buffer), name, type: "application/pdf" } }
}

function cvFile(id) {
  const query = id ? `?id=${encodeURIComponent(id)}` : ""
  return pdfFile(`/api/ext/cv${query}`, "CV.pdf")
}

/** The cover letter a fill started, by the id the app gave it. */
function letterPath(path, id) {
  return `${path}?id=${encodeURIComponent(String(id || "").slice(0, 100))}`
}

// ---------------------------------------------------------------------- badge

function isWebUrl(url) {
  return typeof url === "string" && /^https?:/i.test(url)
}

async function setBadge(tabId, applied) {
  await chrome.action.setBadgeBackgroundColor({ tabId, color: "#5b3df5" }).catch(() => undefined)
  await chrome.action.setBadgeText({ tabId, text: applied ? "✓" : "" }).catch(() => undefined)
}

/** The profile score on the tab's icon; green from 80, amber under 60. */
async function setScoreBadge(tabId, score, slug) {
  const color = score >= 80 ? "#0b7a52" : score >= 60 ? "#5b3df5" : "#b45309"
  await chrome.action.setBadgeBackgroundColor({ tabId, color }).catch(() => undefined)
  await chrome.action.setBadgeText({ tabId, text: String(score) }).catch(() => undefined)
  if (!chrome.storage.session) return
  await chrome.storage.session.set({ [`score:${tabId}`]: { slug, score } }).catch(() => undefined)
}

/** LinkedIn pages never get the "applied" check; a profile tab keeps the score it was given. */
async function linkedInBadge(tabId, url) {
  const slug = linkedInSlug(url)
  const key = `score:${tabId}`
  const stored = chrome.storage.session
    ? await chrome.storage.session.get(key).catch(() => ({}))
    : {}
  const kept = stored[key]
  if (slug && kept && kept.slug === slug) return setScoreBadge(tabId, kept.score, slug)
  return setBadge(tabId, false)
}

/** ✓ in the colour of the status; a dot for another role at this company; else nothing. */
async function setOfferBadge(tabId, data) {
  const applied = data?.applied
  const text = applied ? "✓" : data?.sameCompany?.length ? "•" : ""
  const color = applied ? TONE_COLORS[applied.tone] || TONE_COLORS.neutral : TONE_COLORS.muted
  // The service worker draws nothing itself; the icon's tooltip is in the browser's language.
  const locale = localeOf(navigator.language)
  const t = translator(locale)
  const title = text ? t("notice.badge.title", { line: statusLine(data, t, locale) }) : ""
  await chrome.action.setBadgeBackgroundColor({ tabId, color }).catch(() => undefined)
  await chrome.action.setBadgeText({ tabId, text }).catch(() => undefined)
  await chrome.action.setTitle({ tabId, title }).catch(() => undefined)
}

/** Offers are left to the script on the page: it asks with the company and role it read there. */
async function updateBadge(tabId, url) {
  const { token, apiBase } = await settings()
  if (!token || !isWebUrl(url) || url.startsWith(apiBase)) return setBadge(tabId, false)
  if (isLinkedIn(url) && !linkedInJobId(url)) return linkedInBadge(tabId, url)
}

function statusPath(offer) {
  const query = new URLSearchParams({ url: String(offer?.url || "") })
  for (const name of OFFER_FACTS) {
    if (offer?.[name]) query.set(name, String(offer[name]))
  }
  return `/api/ext/status?${query}`
}

// ---------------------------------------------------------------------- dynamic scripts

async function syncScript(id, wanted, definition) {
  const found = await chrome.scripting.getRegisteredContentScripts({ ids: [id] })
  if (wanted && !found.length)
    await chrome.scripting.registerContentScripts([{ id, ...definition }])
  if (!wanted && found.length) await chrome.scripting.unregisterContentScripts({ ids: [id] })
}

/** The form script and the offer check on every https site, once the person allowed it. */
async function syncAllSites() {
  const wanted = await chrome.permissions.contains({ origins: [ALL_SITES] })
  await syncScript(ALL_SITES_SCRIPT, wanted, {
    matches: [ALL_SITES],
    js: [CONTENT_FILE],
    runAt: "document_idle",
    allFrames: true,
  })
  await syncScript(OFFER_SITES_SCRIPT, wanted, {
    matches: [ALL_SITES],
    js: [OFFER_FILE],
    runAt: "document_idle",
  })
}

/** Pairing on a self-hosted app address; the two local addresses are in the manifest. */
async function syncPairScript() {
  const { apiBase, customBase } = await settings()
  const origin = `${apiBase}/*`
  const wanted = customBase && (await chrome.permissions.contains({ origins: [origin] }))
  await syncScript(PAIR_SCRIPT, false, {})
  if (wanted) {
    await syncScript(PAIR_SCRIPT, true, {
      matches: [`${apiBase}/connect/extension*`, `${apiBase}/setup*`],
      js: [PAIR_FILE],
      runAt: "document_start",
    })
  }
}

/** Removes scripts an older version registered under LEGACY_SCRIPTS, so a page does not get both. */
async function dropLegacyScripts() {
  const found = await chrome.scripting.getRegisteredContentScripts({ ids: LEGACY_SCRIPTS })
  if (found.length)
    await chrome.scripting.unregisterContentScripts({ ids: found.map((script) => script.id) })
}

async function syncScripts() {
  await dropLegacyScripts().catch((error) => console.warn("legacy scripts", error))
  await syncAllSites().catch((error) => console.warn("all sites script", error))
  await syncPairScript().catch((error) => console.warn("pair script", error))
}

// ---------------------------------------------------------------------- on-demand injection

async function inject(tabId) {
  const files = [CONTENT_FILE]
  try {
    await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files })
  } catch (_error) {
    await chrome.scripting.executeScript({ target: { tabId }, files })
  }
}

/** Asks the LinkedIn script in the tab to audit the profile; the manifest already injects it. */
async function auditInTab(tabId) {
  try {
    const answer = await chrome.tabs.sendMessage(tabId, { type: "nr:linkedin" })
    return answer || { ok: false, error: "not-profile" }
  } catch (_error) {
    return { ok: false, error: "not-profile" }
  }
}

/** Runs a content action in the active tab, injecting the script when the page has none yet. */
async function runInTab(tabId, type) {
  try {
    await inject(tabId)
  } catch (_error) {
    return { ok: false, error: "restricted" }
  }
  try {
    const answer = await chrome.tabs.sendMessage(tabId, { type })
    return answer || { ok: false, error: "no-form" }
  } catch (_error) {
    return { ok: false, error: "no-form" }
  }
}

// ---------------------------------------------------------------------- Gmail

/**
 * Reads the message open in the Gmail tab and asks the app what it says. Only after a click in
 * the popup: activeTab is what lets the script in, and only this once.
 */
async function readMailInTab(tabId) {
  const tab = await chrome.tabs.get(tabId).catch(() => null)
  if (!isGmail(tab?.url)) return { ok: false, error: "not-gmail" }
  let read
  try {
    const [first] = await chrome.scripting.executeScript({ target: { tabId }, func: readOpenMail })
    read = first?.result
  } catch (_error) {
    return { ok: false, error: "restricted" }
  }
  if (!read?.ok) return { ok: false, error: read?.error || "no-mail" }
  const { date, fromSelection, ...rest } = read.mail
  const mail = { ...rest, receivedAt: parseMailDate(date) }
  const result = await api("/api/ext/mail", { method: "POST", body: JSON.stringify(mail) })
  if (!result.ok) return result
  // The popup sends the same message back with the person's choice; the text stays behind.
  const { text: _text, ...kept } = mail
  return { ok: true, data: result.data, mail: kept, fromSelection }
}

// ---------------------------------------------------------------------- toast after navigation

/** A submission usually navigates away; the next page in the tab shows what the old one could not. */
async function rememberToast(tabId, application) {
  if (tabId == null || !chrome.storage.session) return
  await chrome.storage.session.set({ [`toast:${tabId}`]: application }).catch(() => undefined)
}

async function takeToast(tabId) {
  if (tabId == null || !chrome.storage.session) return null
  const key = `toast:${tabId}`
  const stored = await chrome.storage.session.get(key).catch(() => ({}))
  if (stored[key]) await chrome.storage.session.remove(key).catch(() => undefined)
  return stored[key] || null
}

// ---------------------------------------------------------------------- the offer a tab came from

/** A hint about where a tab came from is dropped after this long. */
const HINT_MAX_AGE_MS = 2 * 60 * 60 * 1000
const hintKey = (tabId) => `hint:${tabId}`

async function readHint(tabId) {
  if (tabId == null || !chrome.storage.session) return null
  const key = hintKey(tabId)
  const stored = await chrome.storage.session.get(key).catch(() => ({}))
  const hint = stored[key]
  if (!hint) return null
  if (Date.now() - hint.at > HINT_MAX_AGE_MS) {
    await chrome.storage.session.remove(key).catch(() => undefined)
    return null
  }
  return hint
}

async function writeHint(tabId, hint) {
  if (tabId == null || !chrome.storage.session) return
  if (hint) await chrome.storage.session.set({ [hintKey(tabId)]: hint }).catch(() => undefined)
  else await chrome.storage.session.remove(hintKey(tabId)).catch(() => undefined)
}

/**
 * The listed offer a tab shows. Only the apply list's own offers count: the answer of the
 * apply-list route decides, so a page cannot name an offer the person did not list.
 */
async function rememberApplyFrom(tabId, jobId) {
  if (typeof jobId !== "string" || !jobId) return writeHint(tabId, null)
  const list = await api("/api/ext/apply-list")
  // The app not answering says nothing about the offer: keep what the tab had.
  if (!list.ok) return undefined
  const listed = (list.data?.rows ?? []).some((row) => row.jobId === jobId)
  return writeHint(tabId, listed ? { jobId, at: Date.now() } : null)
}

// ---------------------------------------------------------------------- the side panel

/** What the side panel shows about a tab; dropped when the tab closes. */
const tabKey = (tabId) => `tab:${tabId}`
const focusKey = (tabId) => `focus:${tabId}`
const TAB_STAGES = ["form", "filled", "sent"]

function short(value, max) {
  return typeof value === "string" ? value.slice(0, max) : ""
}

/**
 * Where a tab's application stands, for the side panel's list: kept in chrome.storage.session,
 * which the panel reads and watches. The content script cannot write there itself.
 */
async function writeTabState(tabId, update) {
  if (tabId == null || !chrome.storage.session) return
  const hint = await readHint(tabId)
  const key = tabKey(tabId)
  const stored = await chrome.storage.session.get(key).catch(() => ({}))
  const next = {
    ...(stored[key] || {}),
    ...update,
    jobId: hint ? hint.jobId : null,
    at: Date.now(),
  }
  await chrome.storage.session.set({ [key]: next }).catch(() => undefined)
}

async function forgetTab(tabId) {
  if (tabId == null || !chrome.storage.session) return
  await chrome.storage.session.remove([tabKey(tabId), focusKey(tabId)]).catch(() => undefined)
}

/** The person's instructions for the application a tab shows (lib/notes.js). */
async function guidanceOf(tabId, url) {
  const [hint, stored] = await Promise.all([readHint(tabId), chrome.storage.local.get("notes")])
  return guidanceFor(stored.notes, noteKey(hint ? hint.jobId : null, url))
}

/**
 * Opens the side panel next to a tab. Chrome allows it only in answer to the person's click
 * ("This may only be called in response to a user action", read 2026-12-10):
 * https://developer.chrome.com/docs/extensions/reference/api/sidePanel
 */
async function openPanel(tabId) {
  if (tabId == null || !chrome.sidePanel?.open) return { ok: false, error: "no-panel" }
  try {
    await chrome.sidePanel.open({ tabId })
    return { ok: true }
  } catch (_error) {
    return { ok: false, error: "no-panel" }
  }
}

// ---------------------------------------------------------------------- messages

/**
 * The popup, or the options page, which runs in a tab. Content scripts share the extension's id,
 * so a tab only counts when the sender's own address is inside the extension.
 */
function fromExtensionPage(sender) {
  if (sender.id !== chrome.runtime.id) return false
  if (!sender.tab) return true
  return typeof sender.url === "string" && sender.url.startsWith(chrome.runtime.getURL(""))
}

function isPairingPath(path) {
  return path.startsWith("/connect/extension") || path === "/setup" || path.startsWith("/setup/")
}

async function fromPairingPage(sender) {
  if (fromExtensionPage(sender)) return true
  const { apiBase, customBase } = await settings()
  try {
    const url = new URL(sender.url)
    const allowed = customBase ? [apiBase] : LOCAL_APPS
    return allowed.includes(url.origin) && isPairingPath(url.pathname)
  } catch (_error) {
    return false
  }
}

async function handle(message, sender) {
  const tabId = sender.tab?.id
  switch (message?.type) {
    case "config": {
      const {
        token,
        apiBase,
        autoTrack,
        offerCheck,
        customBase,
        linkedinAuto,
        linkedinSlug,
        autoFill,
      } = await settings()
      return {
        ok: true,
        data: {
          connected: Boolean(token),
          apiBase,
          autoTrack,
          offerCheck,
          customBase,
          linkedinAuto,
          linkedinSlug,
          autoFill,
        },
      }
    }
    case "linkedinAudit": {
      const result = await api("/api/ext/linkedin-profile", {
        method: "POST",
        body: JSON.stringify({
          sections: message.sections,
          force: Boolean(message.force),
          profileUrl: message.profileUrl,
          // The language of the audit's notes: the panel's, which is the browser's.
          locale: localeOf(message.locale ?? navigator.language),
        }),
      })
      if (!result.ok) return result
      const slug = typeof message.slug === "string" && SLUG.test(message.slug) ? message.slug : null
      if (tabId != null) await setScoreBadge(tabId, result.data.audit.score, slug)
      // From now on this slug is the person's own profile, however the page looks.
      if (slug) await chrome.storage.local.set({ linkedinSlug: slug }).catch(() => undefined)
      return result
    }
    case "linkedinLatest":
      return api(
        `/api/ext/linkedin-profile?locale=${localeOf(message.locale ?? navigator.language)}`
      )
    case "linkedinTab":
      if (!fromExtensionPage(sender)) return { ok: false, error: "forbidden" }
      return auditInTab(message.tabId)
    case "me":
      return api("/api/ext/me")
    case "fill": {
      const hint = await readHint(tabId)
      const guidance = await guidanceOf(tabId, message.page?.url)
      return api("/api/ext/fill", {
        method: "POST",
        body: JSON.stringify({
          page: message.page,
          fields: message.fields,
          ...(hint ? { jobHint: hint.jobId } : {}),
          ...(guidance ? { guidance } : {}),
        }),
      })
    }
    case "answer": {
      // One field written again the way the person asked in the side panel.
      const guidance = await guidanceOf(tabId, message.page?.url)
      return api("/api/ext/answer", {
        method: "POST",
        body: JSON.stringify({
          page: message.page,
          field: message.field,
          instruction: message.instruction,
          current: message.current,
          ...(guidance ? { guidance } : {}),
        }),
      })
    }
    case "autoFill": {
      // A form fills by itself only in a tab that came from an offer the person put on the list.
      const [{ autoFill, token }, hint] = await Promise.all([settings(), readHint(tabId)])
      return { ok: true, data: { auto: Boolean(token && autoFill && hint) } }
    }
    case "tabState": {
      if (tabId == null) return { ok: false, error: "forbidden" }
      const hint = await readHint(tabId)
      await writeTabState(tabId, {
        stage: TAB_STAGES.includes(message.stage) ? message.stage : "form",
        drafts: Number(message.drafts) || 0,
        empty: Number(message.empty) || 0,
        company: short(message.company, 160),
        title: short(message.title, 200),
        noteKey: noteKey(hint ? hint.jobId : null, message.url),
      })
      return { ok: true }
    }
    case "fieldFocus": {
      if (tabId == null || !chrome.storage.session) return { ok: false, error: "forbidden" }
      const focus = message.key
        ? { key: short(message.key, 300), label: short(message.label, 500), at: Date.now() }
        : null
      if (focus) await chrome.storage.session.set({ [focusKey(tabId)]: focus })
      else await chrome.storage.session.remove(focusKey(tabId))
      return { ok: true }
    }
    case "openPanel":
      return openPanel(tabId)
    case "applyOpen": {
      // "Apply" on a row of the side panel's list: the offer in a new tab that knows its offer.
      if (!fromExtensionPage(sender)) return { ok: false, error: "forbidden" }
      if (!isWebUrl(message.url)) return { ok: false, error: "restricted" }
      const tab = await chrome.tabs.create({ url: message.url })
      await rememberApplyFrom(tab.id, message.jobId)
      return { ok: true, data: { tabId: tab.id } }
    }
    case "applyFrom":
      // The offer page says which listed offer this tab shows; null says it shows none.
      if (tabId == null) return { ok: false, error: "forbidden" }
      await rememberApplyFrom(tabId, message.jobId)
      return { ok: true }
    case "submitted": {
      const result = await api("/api/ext/submitted", {
        method: "POST",
        body: JSON.stringify({ page: message.page, job: message.job, fields: message.fields }),
      })
      if (result.ok && tabId != null) {
        await setBadge(tabId, true)
        await rememberToast(tabId, result.data.application)
        await writeTabState(tabId, {
          stage: "sent",
          drafts: 0,
          empty: 0,
          company: short(result.data.application?.company, 160),
          title: short(result.data.application?.title, 200),
        })
      }
      return result
    }
    case "status":
      return api(statusPath({ url: message.url }))
    case "addOffer":
      // The popup's "add this offer": the app reads the posting and keeps it for the person.
      if (!fromExtensionPage(sender)) return { ok: false, error: "forbidden" }
      if (!isWebUrl(message.url)) return { ok: false, error: "restricted" }
      return api("/api/ext/offer", {
        method: "POST",
        body: JSON.stringify({ url: message.url }),
      })
    case "offerFit": {
      // Is the open offer the person's, the match of its CV, and the steps of a run that is going.
      const query = new URLSearchParams({ url: String(message.url || "") })
      if (message.jobId) query.set("jobId", String(message.jobId))
      return api(`/api/ext/tailor?${query}`)
    }
    case "tailorOffer":
      // "Dopasuj CV" on the open offer: the app adds it and starts tailoring; offerFit follows it.
      if (!isWebUrl(message.url)) return { ok: false, error: "restricted" }
      return api("/api/ext/tailor", {
        method: "POST",
        body: JSON.stringify({ url: message.url, locale: message.locale }),
      })
    case "applyAdd":
      return api("/api/ext/apply-list", {
        method: "POST",
        body: JSON.stringify({
          items: message.items,
          locale: localeOf(message.locale ?? navigator.language),
        }),
      })
    case "applyText":
      return api("/api/ext/apply-list/text", {
        method: "POST",
        body: JSON.stringify({
          url: message.url,
          text: message.text,
          locale: localeOf(message.locale ?? navigator.language),
        }),
      })
    case "applyList":
      return api("/api/ext/apply-list")
    case "applyRemove":
      return api(`/api/ext/apply-list?jobId=${encodeURIComponent(String(message.jobId ?? ""))}`, {
        method: "DELETE",
      })
    case "applyAnyway":
      return api("/api/ext/apply-list/anyway", {
        method: "POST",
        body: JSON.stringify({
          jobId: message.jobId,
          locale: localeOf(message.locale ?? navigator.language),
        }),
      })
    case "offerStatus": {
      const result = await api(statusPath(message.offer))
      if (tabId != null) await setOfferBadge(tabId, result.ok ? result.data : null)
      return result
    }
    case "offerLeft":
      if (tabId != null) {
        await setOfferBadge(tabId, null)
        await linkedInBadge(tabId, sender.tab.url)
      }
      return { ok: true }
    case "cv":
      return cvFile(message.id)
    case "letter":
      return api(letterPath("/api/ext/letter", message.id))
    case "letterFile":
      return pdfFile(letterPath("/api/ext/letter/file", message.id), "Cover_Letter.pdf")
    case "takeToast":
      return { ok: true, data: await takeToast(tabId) }
    case "setToken": {
      if (!(await fromPairingPage(sender))) return { ok: false, error: "forbidden" }
      const token = String(message.token || "").trim()
      if (!/^nr_[A-Za-z0-9_-]{20,100}$/.test(token)) return { ok: false, error: "invalid-token" }
      const { customBase } = await settings()
      const update = { token }
      // Paired from the other local address: use the one the person really opens.
      if (!customBase && LOCAL_APPS.includes(message.origin)) update.apiBase = message.origin
      await chrome.storage.local.set(update)
      return { ok: true }
    }
    case "openOptions":
      await chrome.runtime.openOptionsPage()
      return { ok: true }
    case "clearToken":
      if (!fromExtensionPage(sender)) return { ok: false, error: "forbidden" }
      await chrome.storage.local.remove("token")
      return { ok: true }
    case "setApiBase": {
      if (!fromExtensionPage(sender)) return { ok: false, error: "forbidden" }
      const base = cleanBase(message.apiBase)
      if (!base) return { ok: false, error: "invalid-url" }
      await chrome.storage.local.set({ apiBase: base })
      await syncPairScript().catch(() => undefined)
      return { ok: true, data: { apiBase: base } }
    }
    case "fillTab":
    case "saveTab":
      if (!fromExtensionPage(sender)) return { ok: false, error: "forbidden" }
      return runInTab(message.tabId, message.type === "fillTab" ? "nr:fill" : "nr:save")
    case "mailTab":
      if (!fromExtensionPage(sender)) return { ok: false, error: "forbidden" }
      return readMailInTab(message.tabId)
    case "useMail":
      if (!fromExtensionPage(sender)) return { ok: false, error: "forbidden" }
      return api("/api/ext/mail/use", {
        method: "POST",
        body: JSON.stringify({
          mail: message.mail,
          applicationId: message.applicationId,
          status: message.status || null,
          signal: message.signal,
          reader: message.reader,
          evidence: message.evidence ?? null,
        }),
      })
    default:
      return { ok: false, error: "unknown-message" }
  }
}

// ---------------------------------------------------------------------- start

/** The first run continues in the app. chrome.tabs.create needs no permission. */
async function openSetup() {
  const { apiBase } = await settings()
  await chrome.tabs.create({ url: `${apiBase}/setup?ext=installed` })
}

/** Chrome only wakes a service worker for listeners added in its first turn: keep this synchronous. */
export function startBackground() {
  // Without the "tabs" permission Chrome only reveals tab.url where the extension has host access
  // and on pages the person opened it on.
  chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
    if (change.status === "complete" && tab.url) void updateBadge(tabId, tab.url)
  })
  chrome.tabs.onActivated.addListener(({ tabId }) => {
    chrome.tabs.get(tabId).then(
      (tab) => {
        if (tab.url) void updateBadge(tabId, tab.url)
      },
      () => undefined
    )
  })

  // A tab the offer's tab opened (the portal's Apply button, a link to the company's form) starts
  // with the same hint. openerTabId needs no permission: Chrome's tabs reference lists only url,
  // title, favIconUrl and pendingUrl as needing "tabs" or host permissions (checked 2026-12-06):
  // https://developer.chrome.com/docs/extensions/reference/api/tabs
  chrome.tabs.onCreated.addListener((tab) => {
    if (tab.openerTabId == null) return
    void readHint(tab.openerTabId).then((hint) => (hint ? writeHint(tab.id, hint) : undefined))
  })
  chrome.tabs.onRemoved.addListener((tabId) => {
    void writeHint(tabId, null)
    void forgetTab(tabId)
  })

  chrome.runtime.onInstalled.addListener(({ reason }) => {
    void syncScripts()
    if (reason === "install") void openSetup().catch((error) => console.warn("setup tab", error))
  })
  chrome.runtime.onStartup.addListener(() => void syncScripts())
  chrome.permissions.onAdded.addListener(() => void syncScripts())
  chrome.permissions.onRemoved.addListener(() => void syncScripts())

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (sender.id !== chrome.runtime.id) return false
    handle(message, sender).then(sendResponse, (error) =>
      sendResponse({ ok: false, error: error instanceof Error ? error.message : String(error) })
    )
    return true
  })
}
