/**
 * The person's own instructions for answers, typed in the side panel: one text for every
 * application and one per application. Kept in chrome.storage.local under "notes"; they go to the
 * app only with a fill or a rewrite of an answer. Pure, so vitest loads it without chrome.*.
 */

/** MAX_GUIDANCE in the app's src/server/answers/draft.ts */
export const MAX_GUIDANCE = 4000
/** Applications whose notes are kept; the oldest go first. */
export const MAX_NOTED = 100

/**
 * What an application's notes are filed under: the listed offer the tab came from, else the
 * page's address without its query, so the steps of one form share their notes.
 */
export function noteKey(jobId, url) {
  if (typeof jobId === "string" && jobId) return `job:${jobId}`
  try {
    const parsed = new URL(String(url))
    if (!/^https?:$/.test(parsed.protocol)) return null
    return `url:${parsed.origin}${parsed.pathname}`.slice(0, 400)
  } catch (_error) {
    return null
  }
}

function clean(text) {
  return String(text == null ? "" : text).trim()
}

/** The stored notes in a known shape, whatever the storage held. */
export function readNotes(stored) {
  const notes = stored && typeof stored === "object" ? stored : {}
  const byKey = notes.byKey && typeof notes.byKey === "object" ? notes.byKey : {}
  return { all: clean(notes.all).slice(0, MAX_GUIDANCE), byKey: { ...byKey } }
}

/** The notes with one text changed; `key` null changes the text for every application. */
export function writeNote(stored, key, text, now) {
  const notes = readNotes(stored)
  const value = clean(text).slice(0, MAX_GUIDANCE)
  if (key == null) return { ...notes, all: value }
  if (value) notes.byKey[key] = { text: value, at: now }
  else delete notes.byKey[key]
  const kept = Object.entries(notes.byKey)
    .sort((a, b) => (b[1].at || 0) - (a[1].at || 0))
    .slice(0, MAX_NOTED)
  return { all: notes.all, byKey: Object.fromEntries(kept) }
}

/** What goes to the app with a fill: the text for every application, then this one's. */
export function guidanceFor(stored, key) {
  const notes = readNotes(stored)
  const own = key && notes.byKey[key] ? clean(notes.byKey[key].text) : ""
  return [notes.all, own].filter(Boolean).join("\n\n").slice(0, MAX_GUIDANCE)
}
