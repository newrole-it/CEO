/**
 * Side panel: the application in the open tab (its form's fields and the drafts to check), a chat
 * that takes the person's instructions for one field or for the whole application, and every
 * application in progress with the tab it is open in. It talks to the page's script
 * (lib/content.js) through chrome.tabs.sendMessage and to the app through the service worker;
 * what the tabs are doing it reads from chrome.storage.session, where the service worker keeps it.
 */
import { COPY, localeOf, translator } from "./copy.js"
import { downloadCv } from "./download.js"
import { applyCopy } from "./i18n.js"
import { noteKey, readNotes, writeNote } from "./notes.js"

/** How often the panel asks for the apply list while an offer on it is waiting or running */
const APPLY_POLL_MS = 5000
/** Tab changes arrive in bursts; one redraw answers them all */
const REFRESH_MS = 150
const MAX_CHAT = 60
const SAVED_MS = 1500

const locale = localeOf(navigator.language)
const t = translator(locale)

const $ = (id) => document.getElementById(id)
const ask = (message) => chrome.runtime.sendMessage(message)

const state = {
  base: "http://127.0.0.1:43123",
  /** The active tab of this window: { id, url } */
  tab: null,
  /** The form as the page's script describes it: { fields, job, filled }, or null */
  view: null,
  /** What the service worker keeps about the active tab */
  tabState: null,
  hint: null,
  /** The field the next message is about: { key, label } */
  picked: null,
  noteKey: null,
  chat: [],
  busy: false,
  rows: [],
  /** Every tab with an application form, by tab id */
  tabs: {},
  draw: 0,
}

let refreshTimer = null
let applyTimer = null
let savedTimer = null

function show(id, visible) {
  $(id).classList.toggle("hidden", !visible)
}

function node(tag, className, text) {
  const el = document.createElement(tag)
  if (className) el.className = className
  if (text != null) el.textContent = text
  return el
}

/** The text of a code the panel knows, else a general one. A server's sentence is never shown. */
function problem(result) {
  if (result?.status === 401 || result?.error === "not-connected") return t("conn.not-connected")
  if (result?.status === 429) return t("fit.limited")
  const key = `side.err.${result?.error}`
  return t(key in COPY.pl ? key : "side.err.failed")
}

async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
  return tab?.id == null ? null : { id: tab.id, url: tab.url || "" }
}

async function sessionGet(keys) {
  if (!chrome.storage.session) return {}
  return chrome.storage.session.get(keys).catch(() => ({}))
}

/** Asks the page's script; a tab without it, or without a form, answers null. */
async function askTab(message) {
  if (!state.tab) return null
  try {
    return (await chrome.tabs.sendMessage(state.tab.id, message)) || null
  } catch (_error) {
    return null
  }
}

// ---------------------------------------------------------------------- chat

const chatKey = () => (state.noteKey ? `chat:${state.noteKey}` : null)

async function loadChat() {
  const key = chatKey()
  const stored = key ? await sessionGet(key) : {}
  state.chat = Array.isArray(stored[key]) ? stored[key] : []
}

function drawChat() {
  const list = $("chat")
  list.replaceChildren(
    ...state.chat.map((message) => {
      const item = node(
        "li",
        `${message.role === "me" ? "me" : "it"}${message.tone === "err" ? " err" : ""}`,
        message.text
      )
      if (message.quote) item.append(node("blockquote", "", message.quote))
      return item
    })
  )
  list.scrollTop = list.scrollHeight
}

async function addChat(message) {
  state.chat = [...state.chat, message].slice(-MAX_CHAT)
  drawChat()
  const key = chatKey()
  if (key && chrome.storage.session)
    await chrome.storage.session.set({ [key]: state.chat }).catch(() => undefined)
}

// ---------------------------------------------------------------------- notes

async function storedNotes() {
  const stored = await chrome.storage.local.get("notes")
  return readNotes(stored.notes)
}

async function drawNotes() {
  const notes = await storedNotes()
  // Never over what the person is typing.
  if (document.activeElement !== $("notesAll")) $("notesAll").value = notes.all
  if (document.activeElement !== $("notesOwn")) {
    $("notesOwn").value = state.noteKey ? (notes.byKey[state.noteKey]?.text ?? "") : ""
  }
  $("notesOwn").disabled = !state.noteKey
}

async function saveNote(key, text) {
  const stored = await chrome.storage.local.get("notes")
  await chrome.storage.local.set({ notes: writeNote(stored.notes, key, text, Date.now()) })
}

/** A chat message kept as an instruction: added under what the notes already say. */
async function appendNote(key, text) {
  const notes = await storedNotes()
  const before = key == null ? notes.all : (notes.byKey[key]?.text ?? "")
  await saveNote(key, before ? `${before}\n${text}` : text)
}

function flashSaved() {
  show("notesSaved", true)
  clearTimeout(savedTimer)
  savedTimer = setTimeout(() => show("notesSaved", false), SAVED_MS)
}

// ---------------------------------------------------------------------- this tab

function pick(field) {
  state.picked = field ? { key: field.key, label: field.label } : null
  drawPicked()
  drawFields()
}

function drawPicked() {
  const picked = state.picked
  show("picked", Boolean(picked))
  $("pickedLabel").textContent = picked ? t("side.picked", { label: picked.label }) : ""
  $("chatInput").placeholder = t(
    picked ? "side.chat.placeholder.field" : "side.chat.placeholder.all"
  )
  // "For every application" makes no sense for one field of one form.
  show("alwaysBox", !picked)
}

function fieldItem(field) {
  const tone = field.source === "ai" ? " draft" : field.value ? " filled" : ""
  const on = state.picked?.key === field.key ? " on" : ""
  const item = node("li")
  const button = node("button", `field-item${tone}${on}`)
  button.type = "button"
  button.append(node("span", "label", field.label))
  if (field.value) button.append(node("span", "value", field.value))
  button.addEventListener("click", () => {
    pick(field)
    void askTab({ type: "nr:show", key: field.key })
    $("chatInput").focus()
  })
  item.append(button)
  return item
}

function drawFields() {
  const fields = state.view?.fields ?? []
  const drafts = fields.filter((field) => field.source === "ai" && field.value)
  const empty = fields.filter((field) => !field.value && field.required)
  const rest = fields.filter((field) => !drafts.includes(field) && !empty.includes(field))
  show("fields", fields.length > 0)
  $("drafts").replaceChildren(...drafts.map(fieldItem))
  $("draftsTitle").textContent = t("side.fields.drafts", { n: drafts.length })
  show("draftsTitle", drafts.length > 0)
  $("empty").replaceChildren(...empty.map(fieldItem))
  $("emptyTitle").textContent = t("side.fields.empty", { n: empty.length })
  show("emptyTitle", empty.length > 0)
  $("rest").replaceChildren(...rest.map(fieldItem))
  $("restTitle").textContent = t("side.fields.rest", { n: rest.length })
  show("restBox", rest.length > 0)
}

function drawTab() {
  const view = state.view
  const job = view?.job?.company ? view.job : state.tabState?.company ? state.tabState : null
  const row = state.hint ? state.rows.find((item) => item.jobId === state.hint.jobId) : null
  const name = job || row
  $("tabName").textContent = name
    ? t("fit.offer", { company: name.company, title: name.title })
    : ""
  show("tabName", Boolean(name))
  const note = !view
    ? "side.tab.noForm"
    : state.tabState?.stage === "sent"
      ? "side.tab.sent"
      : view.filled
        ? "side.tab.filled"
        : "side.tab.form"
  $("tabNote").textContent = t(note)
  $("fill").textContent = t(view?.filled ? "side.fill.again" : "side.fill")
  $("fill").disabled = state.busy
  $("chatSend").disabled = state.busy
  drawFields()
  drawPicked()
}

/** Reads the active tab again: its form from the page, the rest from the service worker. */
async function refreshTab() {
  const draw = (state.draw += 1)
  const tab = await activeTab()
  const changed = tab?.id !== state.tab?.id
  state.tab = tab
  const stored = tab ? await sessionGet([`tab:${tab.id}`, `hint:${tab.id}`, `focus:${tab.id}`]) : {}
  const view = await askTab({ type: "nr:state" })
  if (draw !== state.draw) return
  state.view = view?.ok ? view : null
  state.tabState = tab ? (stored[`tab:${tab.id}`] ?? null) : null
  state.hint = tab ? (stored[`hint:${tab.id}`] ?? null) : null
  const key = state.tabState?.noteKey ?? (tab ? noteKey(state.hint?.jobId, tab.url) : null)
  const moved = changed || key !== state.noteKey
  state.noteKey = key
  // The field the person clicked into on the page; a field of another tab is not this form's.
  const focus = tab ? stored[`focus:${tab.id}`] : null
  const known = (field) => state.view?.fields.some((item) => item.key === field.key)
  if (changed) state.picked = null
  if (focus?.key && known(focus) && focus.at !== state.focusAt) {
    state.focusAt = focus.at
    state.picked = { key: focus.key, label: focus.label }
  }
  if (state.picked && !known(state.picked)) state.picked = null
  if (moved) {
    await loadChat()
    drawChat()
  }
  drawTab()
  await drawNotes()
}

async function fillTab() {
  if (!state.tab || state.busy) return
  state.busy = true
  drawTab()
  // The service worker puts the script on the page first, when the page has none yet.
  const result = await ask({ type: "fillTab", tabId: state.tab.id })
  state.busy = false
  if (!result?.ok) await addChat({ role: "it", tone: "err", text: problem(result) })
  await refreshTab()
}

/** One message: about the picked field, or an instruction for the application or for all. */
async function sendChat() {
  const input = $("chatInput")
  const text = input.value.trim()
  if (!text || state.busy) return
  input.value = ""
  state.busy = true
  drawTab()
  await addChat({ role: "me", text })
  try {
    if (state.picked) await rewriteField(state.picked, text)
    else await instruct(text)
  } finally {
    state.busy = false
    await refreshTab()
  }
}

async function rewriteField(field, instruction) {
  const result = await askTab({ type: "nr:rework", key: field.key, instruction })
  if (!result?.ok) {
    const text = result ? problem(result) : t("side.err.no-field")
    return addChat({ role: "it", tone: "err", text })
  }
  return addChat({
    role: "it",
    text: t("side.chat.rewritten", { label: field.label }),
    quote: result.value,
  })
}

async function instruct(text) {
  const always = $("always").checked
  const key = always ? null : state.noteKey
  if (!always && !key) return addChat({ role: "it", tone: "err", text: t("side.err.no-page") })
  await appendNote(key, text)
  await drawNotes()
  // The drafts already in the form are written again with the new instruction.
  const result = state.view ? await askTab({ type: "nr:redraft" }) : null
  if (result && !result.ok) return addChat({ role: "it", tone: "err", text: problem(result) })
  const noted = always ? "side.chat.noted.all" : "side.chat.noted"
  if (result?.changed)
    return addChat({ role: "it", text: t("side.chat.redone", { n: result.changed }) })
  return addChat({ role: "it", text: t(noted) })
}

// ---------------------------------------------------------------------- applications in progress

function stageText(tab) {
  if (!tab) return ""
  if (tab.stage === "sent") return t("side.stage.sent")
  if (tab.stage === "filled") {
    return tab.drafts ? t("side.stage.check", { n: tab.drafts }) : t("side.stage.filled")
  }
  return t("side.stage.form")
}

function rowButton(className, key, onClick) {
  const button = node("button", `btn alt ${className}`, t(key))
  button.type = "button"
  button.addEventListener("click", () => void onClick(button))
  return button
}

async function goToTab(tabId) {
  const tab = await chrome.tabs.update(tabId, { active: true }).catch(() => null)
  if (tab?.windowId != null && chrome.windows?.update)
    await chrome.windows.update(tab.windowId, { focused: true }).catch(() => undefined)
}

/** One application: its CV's state, the tab it is open in and how far its form is. */
function applyRow(row, tabId, tab) {
  const here = tabId != null && tabId === state.tab?.id
  const item = node("li", `apply-row${here ? " here" : ""}`)
  item.append(
    node("span", "apply-name", t("fit.offer", { company: row.company, title: row.title }))
  )
  if (row.state) item.append(node("span", "apply-state", t(`apply.state.${row.state}`)))
  const stage = here && !tab ? t("side.stage.here") : stageText(tab)
  if (stage) item.append(node("span", "apply-stage", stage))
  const code =
    row.error ||
    (row.state === "needs-text" ? "needs-text" : row.state === "failed" ? "failed" : "")
  if (code) {
    const key = `apply.err.${code}`
    item.append(node("span", "apply-error", t(key in COPY.pl ? key : "apply.err.failed")))
  }
  const actions = node("div", "row")
  if (tabId != null && !here)
    actions.append(rowButton("apply-go", "side.row.go", () => goToTab(tabId)))
  if (tabId == null && row.url && row.jobId) {
    actions.append(
      rowButton("apply-open", "side.row.apply", async (button) => {
        button.disabled = true
        const result = await ask({ type: "applyOpen", jobId: row.jobId, url: row.url })
        button.disabled = false
        if (!result?.ok) await addChat({ role: "it", tone: "err", text: problem(result) })
      })
    )
  }
  const cvId = row.cvId || row.maybeCvId
  if (cvId) {
    actions.append(
      rowButton("apply-download", "apply.download", async (button) => {
        button.disabled = true
        const result = await downloadCv(cvId, ask, document)
        button.disabled = false
        if (!result.ok) await addChat({ role: "it", tone: "err", text: t("apply.download.failed") })
      })
    )
  }
  if (actions.childElementCount) item.append(actions)
  return item
}

/** The tab an offer is open in: the one with a form when there are several. */
function tabOf(jobId, hints) {
  const ids = Object.keys(hints).filter((id) => hints[id]?.jobId === jobId)
  const withForm = ids.find((id) => state.tabs[id])
  const id = withForm ?? ids[0]
  return id == null ? null : Number(id)
}

async function drawList() {
  const all = chrome.storage.session ? await chrome.storage.session.get(null).catch(() => ({})) : {}
  const hints = {}
  state.tabs = {}
  for (const [key, value] of Object.entries(all)) {
    if (key.startsWith("hint:")) hints[key.slice(5)] = value
    if (key.startsWith("tab:")) state.tabs[key.slice(4)] = value
  }
  const listed = new Set(state.rows.map((row) => row.jobId))
  $("rows").replaceChildren(
    ...state.rows.map((row) => {
      const tabId = tabOf(row.jobId, hints)
      return applyRow(row, tabId, tabId == null ? null : state.tabs[tabId])
    })
  )
  // Forms open in tabs that came from no listed offer, and the ones already sent.
  const others = Object.entries(state.tabs).filter(
    ([, tab]) => !(tab.jobId && listed.has(tab.jobId)) && (tab.company || tab.stage === "sent")
  )
  $("others").replaceChildren(
    ...others.map(([id, tab]) =>
      applyRow(
        { company: tab.company || t("side.row.unnamed"), title: tab.title || "" },
        Number(id),
        tab
      )
    )
  )
  show("othersTitle", others.length > 0)
  show("listEmpty", !state.rows.length && !others.length)
}

async function loadList() {
  clearTimeout(applyTimer)
  applyTimer = null
  const result = await ask({ type: "applyList" })
  state.rows = result?.ok ? (result.data?.rows ?? []) : []
  await drawList()
  drawTab()
  if (state.rows.some((row) => row.state === "waiting" || row.state === "running"))
    applyTimer = setTimeout(() => void loadList(), APPLY_POLL_MS)
}

// ---------------------------------------------------------------------- start

function scheduleRefresh() {
  clearTimeout(refreshTimer)
  refreshTimer = setTimeout(() => {
    void refreshTab().then(drawList)
  }, REFRESH_MS)
}

function watch() {
  chrome.tabs.onActivated?.addListener(scheduleRefresh)
  chrome.tabs.onUpdated?.addListener((tabId, change) => {
    if (tabId === state.tab?.id && change.status === "complete") scheduleRefresh()
  })
  chrome.storage.onChanged?.addListener((changes, area) => {
    if (area === "local" && changes.notes) void drawNotes()
    if (area !== "session") return
    const keys = Object.keys(changes)
    // A sent form takes its offer off the app's list.
    const sent = keys.some(
      (key) => key.startsWith("tab:") && changes[key].newValue?.stage === "sent"
    )
    if (sent) void loadList()
    if (keys.some((key) => /^(tab|hint|focus):/.test(key))) scheduleRefresh()
  })
}

async function init() {
  applyCopy(document, t, locale)
  const config = await ask({ type: "config" })
  state.base = config?.data?.apiBase || state.base
  $("connect").addEventListener("click", () =>
    chrome.tabs.create({ url: `${state.base}/connect/extension` })
  )
  if (!config?.data?.connected) {
    $("state").textContent = t("popup.notConnected")
    show("connect", true)
    return
  }
  show("state", false)
  show("main", true)

  $("fill").addEventListener("click", () => void fillTab())
  $("unpick").addEventListener("click", () => pick(null))
  $("chatForm").addEventListener("submit", (event) => {
    event.preventDefault()
    void sendChat()
  })
  $("chatInput").addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || event.shiftKey || event.isComposing) return
    event.preventDefault()
    void sendChat()
  })
  $("notesAll").addEventListener("change", async (event) => {
    await saveNote(null, event.target.value)
    flashSaved()
  })
  $("notesOwn").addEventListener("change", async (event) => {
    if (!state.noteKey) return
    await saveNote(state.noteKey, event.target.value)
    flashSaved()
  })
  $("autoFill").checked = config.data.autoFill !== false
  $("autoFill").addEventListener("change", (event) => {
    void chrome.storage.local.set({ autoFill: event.target.checked })
  })

  watch()
  await refreshTab()
  await loadList()
}

export function startSidePanel() {
  void init()
}
