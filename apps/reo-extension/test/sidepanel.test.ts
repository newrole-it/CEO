// @vitest-environment jsdom
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"

/**
 * The side panel as Chrome shows it: the real HTML and lib/sidepanel.js against a stub of
 * chrome.*. The page's script and the service worker are stubs here; their own behaviour is in
 * extension-runtime.test.ts.
 */

type Message = { type: string; [key: string]: unknown }
type Replies = Record<string, (message: Message) => unknown>

const BASE = "http://127.0.0.1:43123"
const CONNECTED = { ok: true, data: { connected: true, apiBase: BASE, autoFill: true } }
const FIELDS = [
  { key: "first_name", label: "First Name", type: "text", value: "Rafal", source: "profile" },
  { key: "q1", label: "Why us?", type: "textarea", value: "Draft.", source: "ai" },
  { key: "salary", label: "Salary", type: "text", value: "", source: null, required: true },
]
const VIEW = { ok: true, fields: FIELDS, job: { company: "Acme", title: "EM" }, filled: true }

function body(): string {
  const html = readFileSync(join(__dirname, "..", "entrypoints", "sidepanel", "index.html"), "utf8")
  return html.slice(html.indexOf("<body"), html.indexOf("<script"))
}

async function settle() {
  for (let turn = 0; turn < 30; turn += 1) await Promise.resolve()
  await new Promise((resolve) => setTimeout(resolve, 0))
  for (let turn = 0; turn < 30; turn += 1) await Promise.resolve()
}

async function open(
  language: string,
  options: {
    replies?: Replies
    /** What the page's script answers, by message type */
    page?: Replies
    session?: Record<string, unknown>
    local?: Record<string, unknown>
    url?: string
  } = {}
) {
  vi.resetModules()
  vi.spyOn(navigator, "language", "get").mockReturnValue(language)
  document.body.innerHTML = body()
  const sent: Message[] = []
  const toTab: Message[] = []
  const session: Record<string, unknown> = { ...(options.session ?? {}) }
  const local: Record<string, unknown> = { ...(options.local ?? {}) }
  const replies: Replies = {
    config: () => CONNECTED,
    applyList: () => ({ ok: true, data: { rows: [] } }),
    ...options.replies,
  }
  const page: Replies = { "nr:state": () => VIEW, ...options.page }
  const pick = (store: Record<string, unknown>, keys: unknown) => {
    if (keys == null) return { ...store }
    const out: Record<string, unknown> = {}
    for (const key of [keys].flat() as string[]) if (key in store) out[key] = store[key]
    return out
  }
  const tabs = {
    query: async () => [{ id: 1, url: options.url ?? "https://jobs.lever.co/acme/1/apply" }],
    sendMessage: async (_tabId: number, message: Message) => {
      toTab.push(message)
      const reply = page[message.type]
      if (!reply) throw new Error("no receiver")
      return reply(message)
    },
    create: vi.fn(async () => undefined),
    update: vi.fn(async (id: number) => ({ id, windowId: 7 })),
    onActivated: { addListener: () => undefined },
    onUpdated: { addListener: () => undefined },
  }
  ;(globalThis as unknown as { chrome: unknown }).chrome = {
    runtime: {
      sendMessage: async (message: Message) => {
        sent.push(message)
        return replies[message.type]?.(message) ?? { ok: false, error: "HTTP 500" }
      },
    },
    tabs,
    windows: { update: vi.fn(async () => undefined) },
    storage: {
      local: {
        get: async (keys: unknown) => pick(local, keys),
        set: async (update: Record<string, unknown>) => void Object.assign(local, update),
      },
      session: {
        get: async (keys: unknown) => pick(session, keys),
        set: async (update: Record<string, unknown>) => void Object.assign(session, update),
      },
      onChanged: { addListener: () => undefined },
    },
  }
  ;(await import("../lib/sidepanel.js")).startSidePanel()
  await settle()
  return { sent, toTab, session, local, tabs }
}

const text = (id: string) => document.getElementById(id)?.textContent?.replace(/\s+/g, " ").trim()
const hidden = (id: string) => document.getElementById(id)!.classList.contains("hidden")
const labels = (id: string) =>
  Array.from(document.querySelectorAll(`#${id} .label`)).map((node) => node.textContent)

async function say(message: string) {
  ;(document.getElementById("chatInput") as HTMLTextAreaElement).value = message
  document.getElementById("chatForm")!.dispatchEvent(new Event("submit", { cancelable: true }))
  await settle()
}

const chat = () => Array.from(document.querySelectorAll("#chat li")).map((item) => item.textContent)

afterEach(() => {
  vi.restoreAllMocks()
  document.body.innerHTML = ""
})

describe("the side panel", () => {
  it("is in English in a browser that is not Polish, with no Polish text", async () => {
    await open("de-DE")
    expect(document.documentElement.lang).toBe("en")
    expect(text("tabTitle")).toBe("This tab")
    expect(text("tabName")).toBe("Acme · EM")
    expect(text("tabNote")).toBe("The form is filled. Check the drafts and send it yourself.")
    expect(document.body.textContent).not.toMatch(/[ąćęłńóśźż]/i)
  })

  it("says it is not connected", async () => {
    await open("pl-PL", { replies: { config: () => ({ ok: true, data: { connected: false } }) } })
    expect(text("state")).toBe("Rozszerzenie nie jest połączone z aplikacją.")
    expect(hidden("main")).toBe(true)
  })

  it("sorts the form's fields: drafts to check, empty required ones, the rest", async () => {
    await open("pl-PL")
    expect(text("draftsTitle")).toBe("Szkice do sprawdzenia: 1")
    expect(labels("drafts")).toEqual(["Why us?"])
    expect(text("emptyTitle")).toBe("Puste wymagane pola: 1")
    expect(labels("empty")).toEqual(["Salary"])
    expect(labels("rest")).toEqual(["First Name"])
  })

  it("offers to fill when the tab has no form script, and fills through the service worker", async () => {
    const { sent } = await open("pl-PL", {
      page: { "nr:state": () => null },
      replies: { fillTab: () => ({ ok: true }) },
    })
    expect(text("tabNote")).toBe("Na tej karcie nie widzę formularza aplikacji.")
    expect(hidden("fields")).toBe(true)
    document.getElementById("fill")!.click()
    await settle()
    expect(sent.find((message) => message.type === "fillTab")).toMatchObject({ tabId: 1 })
  })

  it("rewrites the field the person picked, by what they wrote", async () => {
    const { toTab } = await open("pl-PL", {
      page: {
        "nr:rework": () => ({ ok: true, value: "Shorter draft." }),
        "nr:show": () => ({ ok: true }),
      },
    })
    ;(document.querySelector("#drafts .field-item") as HTMLButtonElement).click()
    expect(text("pickedLabel")).toBe("Pole: Why us?")
    expect(toTab.some((message) => message.type === "nr:show" && message.key === "q1")).toBe(true)
    await say("Krócej")
    expect(toTab.find((message) => message.type === "nr:rework")).toMatchObject({
      key: "q1",
      instruction: "Krócej",
    })
    expect(chat()).toEqual(["Krócej", "Napisałem od nowa: Why us?Shorter draft."])
  })

  it("takes the field the person clicked into on the page", async () => {
    await open("pl-PL", { session: { "focus:1": { key: "salary", label: "Salary", at: 5 } } })
    expect(text("pickedLabel")).toBe("Pole: Salary")
    document.getElementById("unpick")!.click()
    expect(hidden("picked")).toBe(true)
  })

  it("keeps a message about the whole application as its instruction and redoes the drafts", async () => {
    const { toTab, local, session } = await open("pl-PL", {
      session: { "tab:1": { stage: "filled", noteKey: "job:j1", jobId: "j1" } },
      local: { notes: { all: "", byKey: { "job:j1": { text: "B2B.", at: 1 } } } },
      page: { "nr:redraft": () => ({ ok: true, changed: 2 }) },
    })
    await say("Mogę zacząć w marcu")
    const notes = local.notes as { all: string; byKey: Record<string, { text: string }> }
    expect(notes.byKey["job:j1"].text).toBe("B2B.\nMogę zacząć w marcu")
    expect(notes.all).toBe("")
    expect(toTab.some((message) => message.type === "nr:redraft")).toBe(true)
    expect(chat()).toEqual([
      "Mogę zacząć w marcu",
      "Zapisane. Szkice napisane od nowa: 2. Sprawdź je.",
    ])
    expect((session["chat:job:j1"] as unknown[]).length).toBe(2)
    expect((document.getElementById("notesOwn") as HTMLTextAreaElement).value).toBe(
      "B2B.\nMogę zacząć w marcu"
    )
  })

  it("keeps an instruction for every application when the person ticks so", async () => {
    const { local } = await open("pl-PL", {
      page: { "nr:redraft": () => ({ ok: true, changed: 0 }) },
    })
    ;(document.getElementById("always") as HTMLInputElement).checked = true
    await say("Tylko B2B")
    expect((local.notes as { all: string }).all).toBe("Tylko B2B")
    expect(chat().at(-1)).toBe("Zapisane dla każdej aplikacji. Użyję tego przy wypełnianiu.")
  })

  it("never shows a code or a server's sentence it does not know", async () => {
    await open("en-GB", {
      page: {
        "nr:rework": () => ({ ok: false, error: "Internal: stack trace" }),
        "nr:show": () => null,
      },
    })
    ;(document.querySelector("#drafts .field-item") as HTMLButtonElement).click()
    await say("Shorter")
    expect(chat().at(-1)).toBe("Something went wrong. Try again.")
  })

  it("lists every application with its CV, its tab and how far its form is", async () => {
    const rows = [
      {
        jobId: "j1",
        company: "Acme",
        title: "EM",
        url: "https://a.co/1",
        state: "ready",
        cvId: "c1",
      },
      { jobId: "j2", company: "Beta", title: "CTO", url: "https://b.co/2", state: "running" },
      {
        jobId: "j3",
        company: "Gamma",
        title: "VP",
        url: "https://c.co/3",
        state: "ready",
        cvId: "c3",
      },
    ]
    const { sent, tabs } = await open("pl-PL", {
      replies: {
        applyList: () => ({ ok: true, data: { rows } }),
        applyOpen: () => ({ ok: true, data: { tabId: 9 } }),
      },
      session: {
        "hint:1": { jobId: "j1", at: 1 },
        "tab:1": { stage: "filled", drafts: 2, jobId: "j1", company: "Acme", title: "EM" },
        "hint:5": { jobId: "j3", at: 1 },
        "tab:5": { stage: "form", jobId: "j3", company: "Gamma", title: "VP" },
        "tab:6": { stage: "sent", jobId: "j9", company: "Delta", title: "Dev" },
      },
    })
    const items = Array.from(document.querySelectorAll("#rows .apply-row"))
    expect(items.map((item) => item.querySelector(".apply-name")!.textContent)).toEqual([
      "Acme · EM",
      "Beta · CTO",
      "Gamma · VP",
    ])
    // the open tab's own application
    expect(items[0].classList.contains("here")).toBe(true)
    expect(items[0].querySelector(".apply-stage")!.textContent).toBe(
      "Wypełniony, szkice do sprawdzenia: 2"
    )
    expect(items[0].querySelector(".apply-go")).toBeNull()
    // not open anywhere: "Aplikuj" opens it in a tab that knows its offer
    expect(items[1].querySelector(".apply-state")!.textContent).toBe("Dopasowuję")
    ;(items[1].querySelector(".apply-open") as HTMLButtonElement).click()
    await settle()
    expect(sent.find((message) => message.type === "applyOpen")).toMatchObject({
      jobId: "j2",
      url: "https://b.co/2",
    })
    // open in another tab: go there
    expect(items[2].querySelector(".apply-stage")!.textContent).toBe("Formularz otwarty")
    ;(items[2].querySelector(".apply-go") as HTMLButtonElement).click()
    await settle()
    expect(tabs.update).toHaveBeenCalledWith(5, { active: true })
    // a sent form that is no longer on the list
    const others = Array.from(document.querySelectorAll("#others .apply-row"))
    expect(others.map((item) => item.textContent)).toEqual(["Delta · DevWysłanaPrzejdź do karty"])
  })

  it("saves the instructions typed in the notes boxes and the auto-fill switch", async () => {
    const { local } = await open("pl-PL")
    const all = document.getElementById("notesAll") as HTMLTextAreaElement
    all.value = "Zawsze B2B"
    all.dispatchEvent(new Event("change"))
    const auto = document.getElementById("autoFill") as HTMLInputElement
    expect(auto.checked).toBe(true)
    auto.checked = false
    auto.dispatchEvent(new Event("change"))
    await settle()
    expect((local.notes as { all: string }).all).toBe("Zawsze B2B")
    expect(local.autoFill).toBe(false)
  })
})
