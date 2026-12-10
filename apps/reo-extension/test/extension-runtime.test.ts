// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { startBackground } from "../lib/background.js"
import { startContent } from "../lib/content.js"
import { startPair } from "../lib/pair.js"

/**
 * Runs the real lib/content.js, lib/pair.js and lib/background.js against a stub of chrome.*. This
 * is what a unit test can say about them; a real Chrome is still needed for the rest (see
 * extension/README.md).
 */

type Message = { type: string; [key: string]: unknown }
type Handler = (message: Message) => unknown

const GREENHOUSE = `
  <form id="application_form">
    <label for="first_name">First Name *</label><input id="first_name" name="first_name" required>
    <label for="email">Email *</label><input id="email" name="email" type="email" required>
    <label for="resume">Resume/CV</label><input id="resume" name="resume" type="file">
    <label for="q1">Why do you want to join?</label><textarea id="q1" name="q1"></textarea>
    <label for="gender">Gender</label>
    <select id="gender" name="gender"><option value="">-</option><option value="m">Male</option></select>
    <label><input id="consent" name="consent" type="checkbox"> I agree to the Privacy Policy</label>
    <button type="submit">Submit Application</button>
  </form>`

const VERSION = "1.2.3"
const removers: (() => void)[] = []
let shadow: ShadowRoot | null = null

function stubChrome(handler: Handler) {
  const messageListeners: ((...args: unknown[]) => unknown)[] = []
  ;(globalThis as unknown as { chrome: unknown }).chrome = {
    runtime: {
      lastError: undefined,
      getManifest: () => ({ version: VERSION }),
      sendMessage: (message: Message, callback?: (response: unknown) => void) => {
        const result = Promise.resolve().then(() => handler(message))
        if (callback) void result.then(callback)
        return result
      },
      onMessage: {
        addListener: (listener: (...args: unknown[]) => unknown) => messageListeners.push(listener),
      },
    },
    storage: { onChanged: { addListener: () => undefined } },
  }
  return messageListeners
}

/** Starts the script fresh; the closed shadow root is captured for the assertions. */
async function loadContent() {
  delete (globalThis as unknown as { __newRoleContent?: boolean }).__newRoleContent
  startContent()
  await flush()
}

async function flush() {
  for (let i = 0; i < 12; i++) await new Promise((resolve) => setTimeout(resolve, 0))
}

function panelText() {
  return shadow?.textContent ?? ""
}

function panelButton(text: string): HTMLButtonElement {
  const button = Array.from(shadow!.querySelectorAll("button")).find((item) =>
    item.textContent?.includes(text)
  )
  if (!button) throw new Error(`no button "${text}" in: ${panelText()}`)
  return button as HTMLButtonElement
}

/** requestSubmit makes the browser fire a trusted submit event, as a person's click does. */
function submit() {
  const form = document.getElementById("application_form") as HTMLFormElement
  form.addEventListener("submit", (event) => event.preventDefault(), { once: true })
  form.requestSubmit()
}

/** What a hostile page can do: dispatch its own, untrusted submit event. */
function syntheticSubmit() {
  const form = document.getElementById("application_form") as HTMLFormElement
  form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }))
}

function setValue(id: string, value: string) {
  ;(document.getElementById(id) as HTMLInputElement).value = value
}

function connected(extra: Record<string, unknown> = {}) {
  return {
    ok: true,
    data: { connected: true, apiBase: "http://127.0.0.1:43123", autoTrack: true, ...extra },
  }
}

beforeEach(() => {
  // These tests read the Polish interface; the English one has its own tests.
  vi.spyOn(navigator, "language", "get").mockReturnValue("pl-PL")
  shadow = null
  sessionStorage.clear()
  document.title = "Job Application for Staff Engineer at Acme"
  document.body.innerHTML = GREENHOUSE
  // Old instances must not hear this test's events.
  for (const target of [document, window] as EventTarget[]) {
    const add = target.addEventListener.bind(target)
    vi.spyOn(target, "addEventListener").mockImplementation(((
      type: string,
      listener: EventListener,
      options?: boolean
    ) => {
      add(type, listener, options)
      removers.push(() => target.removeEventListener(type, listener, options))
    }) as typeof target.addEventListener)
  }
  const attach = Element.prototype.attachShadow
  vi.spyOn(Element.prototype, "attachShadow").mockImplementation(function (
    this: Element,
    init: ShadowRootInit
  ) {
    shadow = attach.call(this, init)
    return shadow
  })
  ;(globalThis as unknown as { MutationObserver: unknown }).MutationObserver = class {
    observe() {}
    disconnect() {}
  }
})

afterEach(() => {
  removers.splice(0).forEach((remove) => remove())
  document.querySelectorAll("[data-newrole]").forEach((node) => node.remove())
  vi.restoreAllMocks()
})

describe("lib/content.js", () => {
  it("starts once when it is injected again", async () => {
    const seen: string[] = []
    const listeners = stubChrome((message) => {
      seen.push(message.type)
      if (message.type === "config") return connected()
      return { ok: true, data: null }
    })
    await loadContent()
    startContent()
    await flush()
    expect(listeners).toHaveLength(1)
    expect(seen.filter((type) => type === "config")).toHaveLength(1)
    expect(document.querySelectorAll("[data-newrole]")).toHaveLength(1)
  })

  it("warns when the form shows that this posting was already applied to", async () => {
    stubChrome((message) => {
      if (message.type === "config") return connected()
      if (message.type === "takeToast") return { ok: true, data: null }
      if (message.type === "status") {
        return {
          ok: true,
          data: { applied: { id: "a1", status: "APPLIED", appliedAt: "2026-10-30T12:00:00.000Z" } },
        }
      }
      return { ok: false, error: "unexpected" }
    })
    await loadContent()
    expect(panelText()).toContain("Już aplikowano")
  })

  it("does not ask about the posting when the person switched the check off", async () => {
    const seen: string[] = []
    stubChrome((message) => {
      seen.push(message.type)
      if (message.type === "config") return connected({ offerCheck: false })
      return { ok: true, data: null }
    })
    await loadContent()
    expect(panelText()).not.toContain("Już aplikowano")
    expect(seen).not.toContain("status")
  })

  it("sends the company and role the page's own data names", async () => {
    const posting = document.createElement("script")
    posting.type = "application/ld+json"
    posting.textContent = JSON.stringify({
      "@type": "JobPosting",
      title: "Staff Engineer",
      hiringOrganization: { name: "Acme Robotics S.A." },
    })
    document.head.append(posting)
    const seen: Message[] = []
    stubChrome((message) => {
      seen.push(message)
      if (message.type === "config") return connected()
      if (message.type === "takeToast") return { ok: true, data: null }
      if (message.type === "fill") {
        return { ok: true, data: { values: [], job: null, applied: null } }
      }
      if (message.type === "submitted") {
        return {
          ok: true,
          data: {
            application: { id: "a1", company: "Acme Robotics S.A.", title: "Staff Engineer" },
          },
        }
      }
      return { ok: false, error: "unexpected" }
    })
    await loadContent()
    panelButton("Wypełnij z newrole.it").click()
    await flush()
    panelButton("Zapisz jako aplikację").click()
    await flush()
    posting.remove()

    for (const type of ["fill", "submitted"]) {
      expect(seen.find((message) => message.type === type)?.page).toMatchObject({
        company: "Acme Robotics S.A.",
        role: "Staff Engineer",
      })
    }
  })

  it("fills through the panel, marks fields and never touches EEO or consent", async () => {
    const seen: Message[] = []
    stubChrome((message) => {
      seen.push(message)
      if (message.type === "config") return connected()
      if (message.type === "takeToast") return { ok: true, data: null }
      if (message.type === "fill") {
        return {
          ok: true,
          data: {
            values: [
              { key: "first_name", value: "Rafał", kind: "firstName", source: "profile" },
              { key: "email", value: "rafal@example.com", kind: "email", source: "profile" },
              { key: "q1", value: "Szkic.", kind: "openQuestion", source: "ai" },
              // A server bug must not get past the second lock in the browser.
              { key: "gender", value: "Male", kind: "choiceQuestion", source: "ai" },
            ],
            job: { company: "Acme", title: "Staff Engineer" },
            applied: null,
          },
        }
      }
      return { ok: false, error: "unexpected" }
    })
    await loadContent()
    expect(panelText()).toContain("Wypełnij z newrole.it")

    panelButton("Wypełnij z newrole.it").click()
    await flush()

    const request = seen.find((message) => message.type === "fill")!
    const sent = (request.fields as { label: string }[]).map((field) => field.label)
    expect(sent).toEqual(["First Name", "Email", "Resume/CV", "Why do you want to join?"])
    expect((request.page as { title: string }).title).toContain("Staff Engineer")

    const el = (id: string) => document.getElementById(id) as HTMLInputElement
    expect(el("first_name").value).toBe("Rafał")
    expect(el("email").value).toBe("rafal@example.com")
    expect(el("q1").value).toBe("Szkic.")
    expect(el("gender").value).toBe("")
    expect(el("consent").checked).toBe(false)

    // The style reads a colour back as rgb(), as Chrome does: #5b3df5 and #e6a700.
    expect(el("first_name").style.outline).toContain("rgb(91, 61, 245)")
    expect(el("q1").style.outline).toContain("rgb(230, 167, 0)")
    expect(el("q1").title).toContain("sprawdź")
    expect(panelText()).toContain("Uzupełniono: 2")
    expect(panelText()).toContain("Szkice AI do sprawdzenia: 1.")
    expect(panelText()).toContain("Why do you want to join?")
    expect(panelText()).toContain("Acme · Staff Engineer")
  })

  it("never submits the form itself", async () => {
    stubChrome((message) => {
      if (message.type === "config") return connected()
      if (message.type === "takeToast") return { ok: true, data: null }
      if (message.type === "fill") {
        return {
          ok: true,
          data: {
            values: [{ key: "email", value: "a@b.pl", kind: "email", source: "profile" }],
            job: null,
            applied: null,
          },
        }
      }
      return { ok: false }
    })
    const form = document.getElementById("application_form") as HTMLFormElement
    const onSubmit = vi.fn((event: Event) => event.preventDefault())
    form.addEventListener("submit", onSubmit)
    const nativeSubmit = vi
      .spyOn(HTMLFormElement.prototype, "submit")
      .mockImplementation(() => undefined)
    await loadContent()
    panelButton("Wypełnij").click()
    await flush()
    expect(onSubmit).not.toHaveBeenCalled()
    expect(nativeSubmit).not.toHaveBeenCalled()
  })

  it("attaches the CV the service worker returns", async () => {
    const added: File[] = []
    ;(globalThis as unknown as { DataTransfer: unknown }).DataTransfer = class {
      files = added
      items = { add: (file: File) => added.push(file) }
    }
    Object.defineProperty(document.getElementById("resume"), "files", {
      configurable: true,
      writable: true,
      value: null,
    })
    stubChrome((message) => {
      if (message.type === "config") return connected()
      if (message.type === "takeToast") return { ok: true, data: null }
      if (message.type === "cv")
        return {
          ok: true,
          data: { base64: btoa("%PDF-1.7"), name: "CV.pdf", type: "application/pdf" },
        }
      if (message.type === "fill") {
        return {
          ok: true,
          data: {
            values: [{ key: "resume", value: "CV PL", kind: "resume", source: "cv" }],
            job: null,
            applied: null,
          },
        }
      }
      return { ok: false }
    })
    await loadContent()
    panelButton("Wypełnij").click()
    await flush()
    expect(added).toHaveLength(1)
    expect(added[0].name).toBe("CV.pdf")
    expect(added[0].type).toBe("application/pdf")
  })

  it("says which offer the attached CV was written for", async () => {
    const added: File[] = []
    ;(globalThis as unknown as { DataTransfer: unknown }).DataTransfer = class {
      files = added
      items = { add: (file: File) => added.push(file) }
    }
    Object.defineProperty(document.getElementById("resume"), "files", {
      configurable: true,
      writable: true,
      value: null,
    })
    stubChrome((message) => {
      if (message.type === "config") return connected()
      if (message.type === "takeToast") return { ok: true, data: null }
      if (message.type === "cv")
        return {
          ok: true,
          data: { base64: btoa("%PDF-1.7"), name: "CV.pdf", type: "application/pdf" },
        }
      if (message.type === "fill") {
        return {
          ok: true,
          data: {
            values: [{ key: "resume", value: "CV PL", kind: "resume", source: "cv" }],
            job: null,
            applied: null,
            cv: { id: "c1", title: "CV", offer: { company: "Acme", title: "Staff Engineer" } },
          },
        }
      }
      return { ok: false }
    })
    vi.spyOn(navigator, "language", "get").mockReturnValue("en-GB")
    await loadContent()
    panelButton("Fill from newrole.it").click()
    await flush()
    expect(added).toHaveLength(1)
    expect(panelText()).toContain("Attached the CV written for this offer: Acme · Staff Engineer.")
  })

  describe("Download CV in the form panel", () => {
    const filled = (cv: unknown) => (message: { type: string }) => {
      if (message.type === "config") return connected()
      if (message.type === "takeToast") return { ok: true, data: null }
      if (message.type === "cv")
        return {
          ok: true,
          data: { base64: btoa("%PDF"), name: "Jan_CV.pdf", type: "application/pdf" },
        }
      if (message.type === "fill") {
        return { ok: true, data: { values: [], job: null, applied: null, cv } }
      }
      return { ok: false }
    }
    const download = () =>
      Array.from(shadow!.querySelectorAll("button")).find((b) => b.textContent === "Download CV")

    it("appears for the CV the fill chose, and saves that CV", async () => {
      const seen: { type: string }[] = []
      const reply = filled({ id: "c9", title: "CV", offer: null })
      stubChrome((message) => {
        seen.push(message)
        return reply(message)
      })
      ;(URL as unknown as { createObjectURL: unknown }).createObjectURL = vi.fn(() => "blob:nr-4")
      ;(URL as unknown as { revokeObjectURL: unknown }).revokeObjectURL = vi.fn()
      const clicked: HTMLAnchorElement[] = []
      vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
        this: HTMLAnchorElement
      ) {
        clicked.push(this)
      })
      vi.spyOn(navigator, "language", "get").mockReturnValue("en-GB")
      await loadContent()
      expect(download()?.classList.contains("hidden") ?? true).toBe(true)
      panelButton("Fill from newrole.it").click()
      await flush()
      expect(download()?.classList.contains("hidden")).toBe(false)
      download()!.click()
      await flush()
      expect(seen.filter((m) => m.type === "cv")).toEqual([{ type: "cv", id: "c9" }])
      expect(clicked.map((a) => a.download)).toEqual(["Jan_CV.pdf"])
    })

    it("stays hidden when the fill chose no CV", async () => {
      stubChrome(filled(null))
      vi.spyOn(navigator, "language", "get").mockReturnValue("en-GB")
      await loadContent()
      panelButton("Fill from newrole.it").click()
      await flush()
      expect(download()?.classList.contains("hidden") ?? true).toBe(true)
    })
  })

  describe("the cover letter", () => {
    /** The letter is asked for every 2 s; one round is enough here. */
    async function afterFirstPoll() {
      await flush()
      await new Promise((resolve) => setTimeout(resolve, 2100))
      await flush()
    }

    function addField(html: string) {
      document.getElementById("application_form")!.insertAdjacentHTML("beforeend", html)
    }

    const fill = (values: unknown[], id: string) => ({
      ok: true,
      data: {
        values,
        job: { company: "Acme", title: "Staff Engineer" },
        applied: null,
        letter: { id },
      },
    })

    it("is written after the rest, filled in as a draft and linked in the app", async () => {
      addField(
        `<label for="cover_letter">Cover Letter</label><textarea id="cover_letter" name="cover_letter"></textarea>`
      )
      const asked: unknown[] = []
      stubChrome((message) => {
        if (message.type === "config") return connected()
        if (message.type === "takeToast") return { ok: true, data: null }
        if (message.type === "fill")
          return fill(
            [
              { key: "email", value: "a@b.pl", kind: "email", source: "profile" },
              { key: "cover_letter", value: "", kind: "coverLetter", source: "letter" },
            ],
            "L1"
          )
        if (message.type === "letter") {
          asked.push(message.id)
          const letter = {
            text: "Szanowni Państwo,\n\nList.",
            documentId: "doc1",
            created: true,
            pastLetters: 3,
          }
          return { ok: true, data: { status: "done", letter } }
        }
        return { ok: false }
      })
      await loadContent()
      panelButton("Wypełnij").click()
      await flush()
      const letter = document.getElementById("cover_letter") as HTMLTextAreaElement
      expect((document.getElementById("email") as HTMLInputElement).value).toBe("a@b.pl")
      expect(letter.value).toBe("")
      expect(panelText()).toContain("Piszę list motywacyjny pod tę ofertę")

      await afterFirstPoll()
      expect(asked).toEqual(["L1"])
      expect(letter.value).toBe("Szanowni Państwo,\n\nList.")
      expect(letter.style.outline).toContain("rgb(230, 167, 0)")
      expect(panelText()).toContain("nowy, pod tę ofertę, na wzór 3 ostatnich listów")
      expect(panelText()).toContain("Cover Letter")
      const link = shadow!.querySelector("a[href='http://127.0.0.1:43123/cv/doc1']")
      expect(link?.textContent).toBe("Otwórz list w newrole.it")
    })

    it("goes as PDF where the form takes a file, next to the CV written for the offer", async () => {
      const added: File[] = []
      ;(globalThis as unknown as { DataTransfer: unknown }).DataTransfer = class {
        files = added
        items = { add: (file: File) => added.push(file) }
      }
      addField(`<label for="cover">Cover Letter</label><input id="cover" name="cover" type="file">`)
      for (const id of ["resume", "cover"]) {
        Object.defineProperty(document.getElementById(id), "files", {
          configurable: true,
          writable: true,
          value: null,
        })
      }
      const seen: Message[] = []
      const pdf = (name: string) => ({
        ok: true,
        data: { base64: btoa("%PDF-1.7"), name, type: "application/pdf" },
      })
      stubChrome((message) => {
        seen.push(message)
        if (message.type === "config") return connected()
        if (message.type === "takeToast") return { ok: true, data: null }
        if (message.type === "cv") return pdf("CV_Acme.pdf")
        if (message.type === "letterFile") return pdf("List_motywacyjny.pdf")
        if (message.type === "letter") {
          const letter = { text: "List.", documentId: null, created: true, pastLetters: 0 }
          return { ok: true, data: { status: "done", letter } }
        }
        if (message.type === "fill")
          return fill(
            [
              {
                key: "resume",
                value: "CV Acme",
                kind: "resume",
                source: "cv",
                documentId: "cv-acme",
              },
              { key: "cover", value: "", kind: "coverLetter", source: "letter" },
            ],
            "L2"
          )
        return { ok: false }
      })
      await loadContent()
      panelButton("Wypełnij").click()
      await afterFirstPoll()
      expect(seen.find((message) => message.type === "cv")).toMatchObject({ id: "cv-acme" })
      expect(seen.find((message) => message.type === "letterFile")).toMatchObject({ id: "L2" })
      expect(added.map((file) => file.name)).toEqual(["CV_Acme.pdf", "List_motywacyjny.pdf"])
      expect(panelText()).toContain("nowy, pod tę ofertę (dołączony jako PDF)")
      expect(shadow!.querySelector("a[href*='/cv/']")).toBeNull()
    })

    it("says why there is none, and leaves the field empty", async () => {
      addField(
        `<label for="cover_letter">Cover Letter</label><textarea id="cover_letter" name="cover_letter"></textarea>`
      )
      stubChrome((message) => {
        if (message.type === "config") return connected()
        if (message.type === "takeToast") return { ok: true, data: null }
        if (message.type === "fill")
          return fill(
            [{ key: "cover_letter", value: "", kind: "coverLetter", source: "letter" }],
            "L3"
          )
        if (message.type === "letter") {
          return {
            ok: true,
            data: { status: "failed", code: "llm-unavailable", error: "No model is configured." },
          }
        }
        return { ok: false }
      })
      await loadContent()
      panelButton("Wypełnij").click()
      await afterFirstPoll()
      expect((document.getElementById("cover_letter") as HTMLTextAreaElement).value).toBe("")
      expect(panelText()).toContain("Model nie jest skonfigurowany, więc nie napiszę listu.")
      expect(panelButton("Wypełnij").disabled).toBe(false)
    })
  })

  it("records one submission, without personal data, and links to the tracker", async () => {
    const submitted: Message[] = []
    stubChrome((message) => {
      if (message.type === "config") return connected()
      if (message.type === "takeToast") return { ok: true, data: null }
      if (message.type === "submitted") {
        submitted.push(message)
        return {
          ok: true,
          data: {
            application: {
              id: "app1",
              company: "Acme",
              title: "Staff Engineer",
              status: "APPLIED",
            },
            created: true,
            answers: { saved: 1, reused: 0 },
          },
        }
      }
      return { ok: false }
    })
    await loadContent()
    setValue("first_name", "Rafał")
    setValue("email", "rafal@example.com")
    setValue("q1", "Bo tak.")
    setValue("gender", "m")

    syntheticSubmit()
    await flush()
    expect(submitted).toHaveLength(0)

    submit()
    await flush()
    submit()
    await flush()

    expect(submitted).toHaveLength(1)
    expect(submitted[0].fields).toEqual([
      { label: "Why do you want to join?", value: "Bo tak.", type: "textarea" },
    ])
    expect(JSON.stringify(submitted[0])).not.toContain("rafal@example.com")
    expect(panelText()).toContain("Zapisano w trackerze: Acme · Staff Engineer")
    const link = shadow!.querySelector("a") as HTMLAnchorElement
    expect(link.href).toBe("http://127.0.0.1:43123/applications?id=app1")
  })

  it("does not record while required fields are empty, or with tracking off", async () => {
    const submitted: Message[] = []
    stubChrome((message) => {
      if (message.type === "config") return connected()
      if (message.type === "takeToast") return { ok: true, data: null }
      if (message.type === "submitted") submitted.push(message)
      return { ok: false }
    })
    await loadContent()
    setValue("q1", "Bo tak.")
    submit()
    await flush()
    expect(submitted).toHaveLength(0)

    removers.splice(0).forEach((remove) => remove())
    stubChrome((message) => {
      if (message.type === "config") return connected({ autoTrack: false })
      if (message.type === "takeToast") return { ok: true, data: null }
      if (message.type === "submitted") submitted.push(message)
      return { ok: false }
    })
    await loadContent()
    setValue("first_name", "Rafał")
    setValue("email", "rafal@example.com")
    submit()
    await flush()
    expect(submitted).toHaveLength(0)
  })

  /** jsdom clicks are untrusted, so the script's own listener gets a trusted-looking event. */
  function click(target: Element) {
    const calls = vi.mocked(document.addEventListener).mock.calls
    const [, listener] = calls.filter(([type]) => type === "click").pop()!
    ;(listener as EventListener)({ target, isTrusted: true } as unknown as Event)
  }

  describe("on a site that is not a known ATS", () => {
    const toast = {
      ok: true,
      data: {
        application: { id: "app1", company: "Acme", title: "CTO", status: "APPLIED" },
        created: true,
        answers: { saved: 0, reused: 0 },
      },
    }

    async function start(submitted: Message[]) {
      stubChrome((message) => {
        if (message.type === "config") return connected()
        if (message.type === "takeToast") return { ok: true, data: null }
        if (message.type === "submitted") {
          submitted.push(message)
          return toast
        }
        return { ok: false }
      })
      await loadContent()
    }

    /** What LinkedIn's feed looks like to the script: a few fields and no form around them. */
    const FEED = `
      <label>Wiadomość <textarea>Szkic do znajomego</textarea></label>
      <label>Temat <input value="Hej"></label>
      <label>Do kogo <input value="Anna"></label>
      <button id="send" type="button">Wyślij</button>`

    it("does not take a Send click on a page without a form for an application", async () => {
      const submitted: Message[] = []
      document.title = "Kanał informacji"
      document.body.innerHTML = FEED
      await start(submitted)
      click(document.getElementById("send")!)
      await flush()
      expect(submitted).toHaveLength(0)
    })

    it("does not take a contact form for an application", async () => {
      const submitted: Message[] = []
      document.title = "Kontakt"
      document.body.innerHTML = `<form>${FEED}</form>`
      await start(submitted)
      click(document.getElementById("send")!)
      await flush()
      expect(submitted).toHaveLength(0)
    })

    it("still saves such a page when the person asks for it", async () => {
      const submitted: Message[] = []
      document.title = "Kanał informacji"
      document.body.innerHTML = FEED
      await start(submitted)
      click(document.getElementById("send")!)
      panelButton("Zapisz jako aplikację").click()
      await flush()
      expect(submitted).toHaveLength(1)
    })
  })

  describe("a form in steps", () => {
    const step = (fields: string, button: string) => `
      <div role="dialog" id="modal"><form>${fields}<button type="button">${button}</button></form></div>`

    async function start(submitted: Message[]) {
      stubChrome((message) => {
        if (message.type === "config") return connected()
        if (message.type === "takeToast") return { ok: true, data: null }
        if (message.type === "submitted") {
          submitted.push(message)
          return {
            ok: true,
            data: {
              application: { id: "app1", company: "Acme", title: "CTO", status: "APPLIED" },
              created: true,
              answers: { saved: 0, reused: 0 },
            },
          }
        }
        return { ok: false }
      })
      await loadContent()
    }

    function modalButton() {
      return document.querySelector("#modal button") as Element
    }

    it("sends the answers of every step, even with no fields on the last one", async () => {
      const submitted: Message[] = []
      document.body.innerHTML = step(
        `<label>Oczekiwania finansowe <input value="20 000 PLN"></label>`,
        "Dalej"
      )
      await start(submitted)
      click(modalButton())
      document.getElementById("modal")!.innerHTML = `<form>
        <label>Why us? <textarea>Bo tak.</textarea></label>
        <button type="button">Przejrzyj</button></form>`
      click(modalButton())
      document.getElementById("modal")!.innerHTML = `<p>Sprawdź dane</p>
        <button type="button">Wyślij aplikację</button>`
      click(modalButton())
      await flush()
      expect(submitted).toHaveLength(1)
      expect(submitted[0].fields).toEqual([
        { label: "Oczekiwania finansowe", value: "20 000 PLN", type: "text" },
        { label: "Why us?", value: "Bo tak.", type: "textarea" },
      ])
    })

    it("forgets the steps of a closed dialog, so they cannot join the next offer", async () => {
      const submitted: Message[] = []
      // The suite stubs MutationObserver; this test needs the rescan after the dialog closes.
      let rescan = () => {}
      ;(globalThis as unknown as { MutationObserver: unknown }).MutationObserver = class {
        constructor(callback: () => void) {
          rescan = callback
        }
        observe() {}
        disconnect() {}
      }
      document.body.innerHTML = step(
        `<label>Why us? <textarea>Oferta A</textarea></label>`,
        "Dalej"
      )
      await start(submitted)
      click(modalButton())
      document.body.innerHTML = step(
        `<label>Why you? <textarea>Oferta B</textarea></label>
         <label>Years of experience <input value="12"></label>
         <label>Favourite tools <input value="Go"></label>`,
        "Wyślij"
      )
      rescan()
      await new Promise((resolve) => setTimeout(resolve, 900))
      click(modalButton())
      await flush()
      expect(submitted).toHaveLength(1)
      expect(submitted[0].fields).toEqual([
        { label: "Why you?", value: "Oferta B", type: "textarea" },
        { label: "Years of experience", value: "12", type: "text" },
        { label: "Favourite tools", value: "Go", type: "text" },
      ])
    })

    it("does not take a Send button elsewhere on the page for the end of the form", async () => {
      const submitted: Message[] = []
      document.body.innerHTML = `${step(
        `<label>Why us? <textarea>Bo tak.</textarea></label>`,
        "Dalej"
      )}<div id="chat"><button type="button">Wyślij</button></div>`
      await start(submitted)
      click(modalButton())
      document.getElementById("modal")!.innerHTML = `<p>Krok bez pól</p>`
      click(document.querySelector("#chat button") as Element)
      await flush()
      expect(submitted).toHaveLength(0)
    })
  })

  it("reports again after a failed save, and says so", async () => {
    let attempts = 0
    stubChrome((message) => {
      if (message.type === "config") return connected()
      if (message.type === "takeToast") return { ok: true, data: null }
      if (message.type === "submitted") {
        attempts += 1
        return { ok: false, status: 0, error: "offline" }
      }
      return { ok: false }
    })
    await loadContent()
    setValue("first_name", "Rafał")
    setValue("email", "rafal@example.com")
    submit()
    await flush()
    expect(attempts).toBe(1)
    expect(panelText()).toContain("Nie zapisano w trackerze")
    submit()
    await flush()
    expect(attempts).toBe(2)
  })

  describe("for the side panel", () => {
    type Listener = (
      message: Message,
      sender: unknown,
      respond: (value: unknown) => void
    ) => unknown
    const FILL = {
      ok: true,
      data: {
        values: [
          { key: "first_name", value: "Rafał", kind: "firstName", source: "profile" },
          { key: "q1", value: "Szkic.", kind: "openQuestion", source: "ai" },
        ],
        job: { company: "Acme", title: "Staff Engineer" },
        applied: null,
      },
    }
    const el = (id: string) => document.getElementById(id) as HTMLInputElement

    /** Sends a message the way chrome.tabs.sendMessage does; undefined when no listener answers. */
    function tell(listeners: unknown[], message: Message) {
      return new Promise<any>((resolve) => {
        let waits = false
        for (const listener of listeners as Listener[]) {
          if (listener(message, {}, resolve) === true) waits = true
        }
        if (!waits) setTimeout(() => resolve(undefined), 0)
      })
    }

    function start(extra: (message: Message) => unknown = () => undefined) {
      const seen: Message[] = []
      const listeners = stubChrome((message) => {
        seen.push(message)
        const own = extra(message)
        if (own !== undefined) return own
        if (message.type === "config") return connected()
        if (message.type === "takeToast") return { ok: true, data: null }
        if (message.type === "autoFill") return { ok: true, data: { auto: false } }
        if (message.type === "fill") return FILL
        return { ok: true }
      })
      return { seen, listeners }
    }

    it("fills by itself in a tab that came from a listed offer, and never sends the form", async () => {
      const { seen } = start((message) =>
        message.type === "autoFill" ? { ok: true, data: { auto: true } } : undefined
      )
      const submitted = vi.fn()
      document.getElementById("application_form")!.addEventListener("submit", submitted)
      await loadContent()
      expect(el("q1").value).toBe("Szkic.")
      expect(seen.filter((message) => message.type === "fill")).toHaveLength(1)
      expect(submitted).not.toHaveBeenCalled()
      const told = seen.filter((message) => message.type === "tabState").at(-1)!
      expect(told).toMatchObject({ stage: "filled", drafts: 1, company: "Acme" })
    })

    it("does not fill by itself in any other tab", async () => {
      const { seen } = start()
      await loadContent()
      expect(el("q1").value).toBe("")
      expect(seen.some((message) => message.type === "fill")).toBe(false)
      expect(seen.find((message) => message.type === "tabState")).toMatchObject({ stage: "form" })
    })

    it("describes the form without the fields it never touches", async () => {
      const { listeners } = start()
      await loadContent()
      panelButton("Wypełnij z newrole.it").click()
      await flush()
      const view = await tell(listeners, { type: "nr:state" })
      expect(view.filled).toBe(true)
      expect(view.job).toEqual({ company: "Acme", title: "Staff Engineer" })
      expect(view.fields.map((field: { label: string }) => field.label)).toEqual([
        "First Name",
        "Email",
        "Why do you want to join?",
      ])
      expect(view.fields[2]).toMatchObject({ key: "q1", value: "Szkic.", source: "ai" })
    })

    it("writes one field again by the person's instruction, over what it held", async () => {
      const { seen, listeners } = start((message) =>
        message.type === "answer"
          ? { ok: true, data: { code: "ok", value: "Krócej.", kind: "openQuestion" } }
          : undefined
      )
      await loadContent()
      setValue("q1", "Moja długa odpowiedź.")
      setValue("first_name", "Rafał")
      const result = await tell(listeners, { type: "nr:rework", key: "q1", instruction: "Krócej" })
      expect(result).toMatchObject({ ok: true, value: "Krócej.", before: "Moja długa odpowiedź." })
      expect(el("q1").value).toBe("Krócej.")
      expect(el("first_name").value).toBe("Rafał")
      const asked = seen.find((message) => message.type === "answer")!
      expect(asked).toMatchObject({ instruction: "Krócej", current: "Moja długa odpowiedź." })
      expect((asked.field as { label: string }).label).toBe("Why do you want to join?")
    })

    it("refuses to rewrite a field it never touches, without asking the app", async () => {
      const { seen, listeners } = start()
      await loadContent()
      const result = await tell(listeners, { type: "nr:rework", key: "gender", instruction: "x" })
      expect(result).toMatchObject({ ok: false, error: "no-field" })
      expect(seen.some((message) => message.type === "answer")).toBe(false)
    })

    it("says so when the model wrote nothing, and leaves the field as it was", async () => {
      const { listeners } = start((message) =>
        message.type === "answer" ? { ok: true, data: { code: "empty" } } : undefined
      )
      await loadContent()
      setValue("q1", "Zostaje.")
      const result = await tell(listeners, { type: "nr:rework", key: "q1", instruction: "x" })
      expect(result).toMatchObject({ ok: false, error: "empty" })
      expect(el("q1").value).toBe("Zostaje.")
    })

    it("writes the drafts again after a new instruction, and nothing the person typed", async () => {
      let fills = 0
      const { seen, listeners } = start((message) => {
        if (message.type !== "fill") return undefined
        fills += 1
        if (fills === 1) return FILL
        return {
          ok: true,
          data: {
            values: [
              { key: "q1", value: "Nowy szkic.", kind: "openQuestion", source: "ai" },
              { key: "first_name", value: "Ktoś", kind: "firstName", source: "profile" },
            ],
            job: null,
            applied: null,
          },
        }
      })
      await loadContent()
      panelButton("Wypełnij z newrole.it").click()
      await flush()
      const result = await tell(listeners, { type: "nr:redraft" })
      expect(result).toEqual({ ok: true, changed: 1 })
      expect(el("q1").value).toBe("Nowy szkic.")
      expect(el("first_name").value).toBe("Rafał")
      const second = seen.filter((message) => message.type === "fill")[1]
      expect((second.fields as { key: string }[]).map((field) => field.key)).toEqual(["q1"])
    })

    it("tells which field the person clicked into, but not one it never touches", async () => {
      const { seen } = start()
      await loadContent()
      const focusIn = (id: string) => el(id).focus()
      focusIn("q1")
      focusIn("gender")
      await flush()
      const focus = seen.filter((message) => message.type === "fieldFocus")
      expect(focus[0]).toMatchObject({ key: "q1", label: "Why do you want to join?" })
      expect(focus[1]).not.toHaveProperty("key")
    })

    it("stays silent about the form in a frame that has none", async () => {
      document.body.innerHTML = "<p>Nothing here</p>"
      const { listeners } = start()
      await loadContent()
      expect(await tell(listeners, { type: "nr:state" })).toBeUndefined()
      expect(
        await tell(listeners, { type: "nr:rework", key: "q1", instruction: "x" })
      ).toBeUndefined()
    })
  })

  it("offers to connect when there is no token", async () => {
    const seen: string[] = []
    stubChrome((message) => {
      seen.push(message.type)
      if (message.type === "config")
        return { ok: true, data: { connected: false, apiBase: "x", autoTrack: true } }
      return { ok: true, data: null }
    })
    await loadContent()
    panelButton("Połącz rozszerzenie").click()
    await flush()
    expect(seen).toContain("openOptions")
    expect(seen).not.toContain("fill")
  })

  it("stays silent in a frame without a form, so the frame with one can answer", async () => {
    document.body.innerHTML = "<p>No form here.</p>"
    const listeners = stubChrome((message) => {
      if (message.type === "config") return connected()
      return { ok: true, data: null }
    })
    await loadContent()
    const respond = vi.fn()
    expect(listeners[0]({ type: "nr:fill" }, {}, respond)).toBe(false)
    expect(respond).not.toHaveBeenCalled()
  })
})

describe("lib/content.js in a browser that is not Polish", () => {
  beforeEach(() => {
    vi.spyOn(navigator, "language", "get").mockReturnValue("en-GB")
  })

  const values = [
    { key: "first_name", value: "Rafał", kind: "firstName", source: "profile" },
    { key: "email", value: "rafal@example.com", kind: "email", source: "profile" },
    { key: "q1", value: "Draft.", kind: "openQuestion", source: "ai" },
    { key: "resume", value: "", kind: "resume", source: "skip" },
  ]
  const filled = (extra: Record<string, unknown> = {}) => ({
    ok: true,
    data: { values, job: { company: "Acme", title: "Staff Engineer" }, applied: null, ...extra },
  })

  it("fills and sums up in English, in whole sentences", async () => {
    stubChrome((message) => {
      if (message.type === "config") return connected()
      if (message.type === "takeToast") return { ok: true, data: null }
      if (message.type === "fill")
        return filled({ applied: { appliedAt: "2026-10-30T12:00:00.000Z" } })
      return { ok: false, error: "unexpected" }
    })
    await loadContent()
    panelButton("Fill from newrole.it").click()
    await flush()
    expect(panelText()).toContain(
      "Filled in: 2. AI drafts to check: 1. Skipped: 1. Check the form and submit it yourself. Already applied: 30/10/2026."
    )
    expect((document.getElementById("q1") as HTMLElement).title).toBe(
      "newrole.it: an AI draft, check it before you submit"
    )
    expect(panelText()).not.toMatch(/[ąćęłńóśźż]/i)
  })

  it("offers to connect when it is not connected", async () => {
    stubChrome((message) => {
      if (message.type === "config") return { ok: true, data: { connected: false } }
      return { ok: true, data: null }
    })
    await loadContent()
    expect(panelText()).toContain("Connect the extension")
  })

  it("never shows the server's own sentence for a failed fill", async () => {
    stubChrome((message) => {
      if (message.type === "config") return connected()
      if (message.type === "takeToast") return { ok: true, data: null }
      if (message.type === "fill") return { ok: false, status: 500, error: "Internal error." }
      return { ok: false, error: "unexpected" }
    })
    await loadContent()
    panelButton("Fill from newrole.it").click()
    await flush()
    expect(panelText()).toContain("Something went wrong. Try again.")
    expect(panelText()).not.toContain("Internal error.")
  })

  it("links the saved application inside one sentence", async () => {
    stubChrome((message) => {
      if (message.type === "config") return connected()
      if (message.type === "takeToast")
        return { ok: true, data: { id: "a1", company: "Acme", title: "Staff Engineer" } }
      return { ok: true, data: null }
    })
    await loadContent()
    expect(panelText()).toContain("Saved in the tracker: Acme · Staff Engineer")
  })

  describe("the cover letter", () => {
    async function afterFirstPoll() {
      await flush()
      await new Promise((resolve) => setTimeout(resolve, 2100))
      await flush()
    }

    async function letterRun(reply: unknown) {
      document
        .getElementById("application_form")!
        .insertAdjacentHTML(
          "beforeend",
          `<label for="cover_letter">Cover Letter</label><textarea id="cover_letter" name="cover_letter"></textarea>`
        )
      stubChrome((message) => {
        if (message.type === "config") return connected()
        if (message.type === "takeToast") return { ok: true, data: null }
        if (message.type === "fill")
          return filled({
            values: [{ key: "cover_letter", value: "", kind: "coverLetter", source: "letter" }],
            letter: { id: "L1" },
          })
        if (message.type === "letter") return reply
        return { ok: false }
      })
      await loadContent()
      panelButton("Fill from newrole.it").click()
      await afterFirstPoll()
    }

    const done = (letter: Record<string, unknown>) => ({
      ok: true,
      data: { status: "done", letter: { text: "Dear Team,\n\nLetter.", ...letter } },
    })

    it("says how the letter was made, with the right plural", async () => {
      await letterRun(done({ documentId: "doc1", created: true, pastLetters: 3 }))
      expect(panelText()).toContain(
        "Cover letter: a new one for this offer, modelled on your last 3 letters. Read it before you submit."
      )
      expect(panelText()).toContain("Open the letter in newrole.it")
    })

    it("says so when the letter follows the one letter the person has", async () => {
      await letterRun(done({ documentId: null, created: true, pastLetters: 1 }))
      expect(panelText()).toContain(
        "Cover letter: a new one for this offer, modelled on your last letter. Read it before you submit."
      )
    })

    it("translates the reason no letter came out", async () => {
      await letterRun({
        ok: true,
        data: { status: "failed", code: "llm-unavailable", error: "No model is configured." },
      })
      expect(panelText()).toContain("No model is configured, so I can't write the letter.")
    })

    it("reads a reason it does not know as a failed letter", async () => {
      await letterRun({ ok: true, data: { status: "failed", code: "new-code", error: "x" } })
      expect(panelText()).toContain("The letter could not be written. Try again.")
    })
  })
})

describe("lib/pair.js", () => {
  async function loadPair(config: Record<string, unknown>) {
    const seen: Message[] = []
    stubChrome((message) => {
      seen.push(message)
      if (message.type === "config") return { ok: true, data: config }
      if (message.type === "setToken") {
        config.connected = true
        return { ok: true }
      }
      return { ok: false }
    })
    startPair()
    return seen
  }

  function post(data: unknown, origin: string, source: unknown = window) {
    window.dispatchEvent(
      new MessageEvent("message", { data, origin, source: source as MessageEventSource })
    )
  }

  const TOKEN = "nr_abcdefghijklmnopqrstuvwxyz"
  const LOCAL = "http://127.0.0.1:43123"

  it("stores a token from the app and answers the page", async () => {
    const seen = await loadPair({ customBase: false, apiBase: "http://localhost:43123" })
    const reply = vi.spyOn(window, "postMessage").mockImplementation(() => undefined)
    post({ type: "newrole:pair", token: TOKEN, origin: LOCAL }, LOCAL)
    await flush()
    expect(seen.find((message) => message.type === "setToken")).toMatchObject({
      token: TOKEN,
      origin: LOCAL,
    })
    expect(reply).toHaveBeenCalledWith({ type: "newrole:paired" }, LOCAL)
  })

  it("ignores other origins, other windows and mismatched claims", async () => {
    const seen = await loadPair({ customBase: true, apiBase: "https://app.example" })
    post({ type: "newrole:pair", token: TOKEN, origin: LOCAL }, LOCAL)
    post(
      { type: "newrole:pair", token: TOKEN, origin: "https://evil.example" },
      "https://app.example"
    )
    post(
      { type: "newrole:pair", token: TOKEN, origin: "https://app.example" },
      "https://app.example",
      null
    )
    post({ type: "other", token: TOKEN }, "https://app.example")
    await flush()
    expect(seen.some((message) => message.type === "setToken")).toBe(false)
  })

  describe("hello", () => {
    // jsdom's page address, which the options treat as a self-hosted app here.
    const HERE = location.origin
    const app = (extra: Record<string, unknown> = {}) => ({
      customBase: true,
      apiBase: HERE,
      connected: false,
      ...extra,
    })
    const hello = (connected: boolean) => ({ type: "newrole:hello", connected, version: VERSION })

    it("posts to the page on load, with no token even if the config had one", async () => {
      const reply = vi.spyOn(window, "postMessage").mockImplementation(() => undefined)
      await loadPair(app({ connected: true, token: TOKEN }))
      await flush()
      expect(reply).toHaveBeenCalledTimes(1)
      expect(reply).toHaveBeenCalledWith(hello(true), HERE)
    })

    it("stays quiet on load on an address that is not the app", async () => {
      const reply = vi.spyOn(window, "postMessage").mockImplementation(() => undefined)
      await loadPair({ customBase: false, apiBase: LOCAL })
      await flush()
      expect(HERE).not.toBe(LOCAL)
      expect(reply).not.toHaveBeenCalled()
    })

    it("answers a ping with the same hello", async () => {
      const reply = vi.spyOn(window, "postMessage").mockImplementation(() => undefined)
      await loadPair(app())
      await flush()
      reply.mockClear()
      post({ type: "newrole:ping" }, HERE)
      await flush()
      expect(reply).toHaveBeenCalledTimes(1)
      expect(reply).toHaveBeenCalledWith(hello(false), HERE)
    })

    it("ignores pings from other origins and other windows", async () => {
      const reply = vi.spyOn(window, "postMessage").mockImplementation(() => undefined)
      await loadPair(app())
      await flush()
      reply.mockClear()
      post({ type: "newrole:ping" }, "https://evil.example")
      post({ type: "newrole:ping" }, HERE, null)
      await flush()
      expect(reply).not.toHaveBeenCalled()
    })

    it("says hello again after pairing, and the token never goes back to the page", async () => {
      const reply = vi.spyOn(window, "postMessage").mockImplementation(() => undefined)
      await loadPair(app())
      await flush()
      reply.mockClear()
      post({ type: "newrole:pair", token: TOKEN, origin: HERE }, HERE)
      await flush()
      expect(reply.mock.calls).toEqual([
        [{ type: "newrole:paired" }, HERE],
        [hello(true), HERE],
      ])
    })

    it("says nothing more when the token was refused", async () => {
      const reply = vi.spyOn(window, "postMessage").mockImplementation(() => undefined)
      await loadPair(app())
      await flush()
      stubChrome((message) =>
        message.type === "config" ? { ok: true, data: app() } : { ok: false, error: "forbidden" }
      )
      reply.mockClear()
      post({ type: "newrole:pair", token: TOKEN, origin: HERE }, HERE)
      await flush()
      expect(reply).not.toHaveBeenCalled()
    })
  })
})

describe("lib/background.js", () => {
  type Sender = { id?: string; tab?: { id: number }; url?: string }
  const ID = "extension-id"
  const STORED = { token: "nr_abcdefghijklmnopqrstuvwxyz" } as Record<string, unknown>

  async function loadBackground(
    stored: Record<string, unknown> = { ...STORED },
    { allowed = false } = {}
  ) {
    let listener: (
      message: Message,
      sender: Sender,
      respond: (value: unknown) => void
    ) => unknown = () => undefined
    const event = () => ({ addListener: vi.fn() })
    const set = vi.fn(async (update: Record<string, unknown>) => Object.assign(stored, update))
    const session: Record<string, unknown> = {}
    const chrome = {
      runtime: {
        id: ID,
        getURL: (path: string) => `chrome-extension://${ID}/${path}`,
        onInstalled: event(),
        onStartup: event(),
        openOptionsPage: vi.fn(async () => undefined),
        onMessage: { addListener: (fn: typeof listener) => (listener = fn) },
      },
      storage: {
        local: {
          get: async () => stored,
          set,
          remove: vi.fn(async (key: string) => delete stored[key]),
        },
        session: {
          get: async (key: string) => (key in session ? { [key]: session[key] } : {}),
          set: async (update: Record<string, unknown>) => void Object.assign(session, update),
          remove: async (keys: string | string[]) => {
            for (const key of [keys].flat()) delete session[key]
          },
        },
      },
      tabs: {
        onUpdated: event(),
        onActivated: event(),
        onCreated: event(),
        onRemoved: event(),
        get: vi.fn(),
        create: vi.fn(async () => undefined),
        sendMessage: vi.fn(async () => ({ ok: true })),
      },
      permissions: { onAdded: event(), onRemoved: event(), contains: vi.fn(async () => allowed) },
      scripting: {
        getRegisteredContentScripts: vi.fn(
          async (_filter?: { ids: string[] }): Promise<{ id: string }[]> => []
        ),
        registerContentScripts: vi.fn(async () => undefined),
        unregisterContentScripts: vi.fn(async () => undefined),
        executeScript: vi.fn(async () => []),
      },
      action: {
        setBadgeBackgroundColor: vi.fn(async () => undefined),
        setBadgeText: vi.fn(async () => undefined),
        setTitle: vi.fn(async () => undefined),
      },
    }
    ;(globalThis as unknown as { chrome: unknown }).chrome = chrome
    startBackground()
    const call = (message: Message, sender: Sender = { id: ID }) =>
      new Promise<{ ok: boolean; [key: string]: unknown }>((resolve) => {
        listener(message, sender, resolve as (value: unknown) => void)
      })
    const installed = async (reason: string) => {
      chrome.runtime.onInstalled.addListener.mock.calls[0][0]({ reason })
      await flush()
    }
    return { call, stored, set, chrome, installed, session }
  }

  const fetchMock = vi.fn()

  beforeEach(() => {
    fetchMock.mockReset()
    ;(globalThis as unknown as { fetch: unknown }).fetch = fetchMock
  })

  it("calls the API with the Bearer token and never hands the token out", async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ user: { email: "a@b.pl" } })))
    const { call } = await loadBackground()
    const me = await call({ type: "me" })
    expect(me).toMatchObject({ ok: true, data: { user: { email: "a@b.pl" } } })
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe("http://127.0.0.1:43123/api/ext/me")
    expect(init.headers.Authorization).toBe(`Bearer ${STORED.token}`)
    const config = await call({ type: "config" })
    expect(JSON.stringify(config)).not.toContain("nr_")
    expect(config).toMatchObject({ ok: true, data: { connected: true, autoTrack: true } })
  })

  it("reports offline and missing tokens instead of throwing", async () => {
    fetchMock.mockRejectedValue(new TypeError("fetch failed"))
    const online = await loadBackground()
    expect(await online.call({ type: "me" })).toMatchObject({ ok: false, error: "offline" })
    const none = await loadBackground({})
    expect(await none.call({ type: "me" })).toMatchObject({ ok: false, error: "not-connected" })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it("passes on API errors with their status", async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ error: "Missing or invalid token." }), { status: 401 })
    )
    const { call } = await loadBackground()
    expect(await call({ type: "me" })).toEqual({
      ok: false,
      status: 401,
      error: "Missing or invalid token.",
    })
  })

  it("posts fill and submitted bodies, and sets the badge after a submission", async () => {
    const application = { id: "app1", company: "Acme", title: "SRE", status: "APPLIED" }
    fetchMock.mockImplementation(
      async () => new Response(JSON.stringify({ application, created: true }))
    )
    const { call, chrome } = await loadBackground()
    const page = { url: "https://jobs.lever.co/a/1", title: "T", text: "x" }
    await call({ type: "fill", page, fields: [] })
    expect(fetchMock.mock.calls[0][0]).toBe("http://127.0.0.1:43123/api/ext/fill")
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ page, fields: [] })
    await call({ type: "submitted", page, fields: [] }, { id: ID, tab: { id: 7 }, url: page.url })
    expect(chrome.action.setBadgeText).toHaveBeenCalledWith({ tabId: 7, text: "✓" })
  })

  it("adds the open tab's offer for the popup, and refuses a page's script", async () => {
    fetchMock.mockImplementation(
      async () =>
        new Response(
          JSON.stringify({
            kind: "added",
            jobId: "job1",
            company: "Acme",
            title: "SRE",
            path: "/offers/job1",
          })
        )
    )
    const { call } = await loadBackground()
    const url = "https://jobs.lever.co/acme/1"
    const added = await call({ type: "addOffer", url })
    expect(added).toMatchObject({ ok: true, data: { kind: "added", path: "/offers/job1" } })
    expect(fetchMock.mock.calls[0][0]).toBe("http://127.0.0.1:43123/api/ext/offer")
    expect(fetchMock.mock.calls[0][1].method).toBe("POST")
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ url })
    const fromPage = await call(
      { type: "addOffer", url },
      { id: ID, tab: { id: 3 }, url: "https://evil.example/" }
    )
    expect(fromPage).toEqual({ ok: false, error: "forbidden" })
    expect(await call({ type: "addOffer", url: "chrome://settings" })).toEqual({
      ok: false,
      error: "restricted",
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it("asks about an offer with what the page read and puts the status on the icon", async () => {
    const applied = {
      id: "a1",
      status: "REJECTED",
      statusLabel: "Odrzucono po: Rozmowy",
      tone: "danger",
      appliedAt: "2026-10-12T10:00:00.000Z",
      match: "role",
    }
    fetchMock.mockImplementation(
      async () => new Response(JSON.stringify({ applied, sameCompany: [] }))
    )
    const { call, chrome } = await loadBackground()
    const offer = { url: "https://justjoin.it/job-offer/a&b", company: "A & B", title: "QA" }
    const sender = { id: ID, tab: { id: 7 }, url: offer.url }
    const result = await call({ type: "offerStatus", offer }, sender)
    expect(result).toMatchObject({ ok: true, data: { applied: { id: "a1" } } })
    const asked = new URL(fetchMock.mock.calls[0][0])
    expect(asked.pathname).toBe("/api/ext/status")
    expect(Object.fromEntries(asked.searchParams)).toEqual(offer)
    expect(chrome.action.setBadgeText).toHaveBeenCalledWith({ tabId: 7, text: "✓" })
    expect(chrome.action.setBadgeBackgroundColor).toHaveBeenCalledWith({
      tabId: 7,
      color: "#c8281c",
    })
    expect(chrome.action.setTitle).toHaveBeenCalledWith({
      tabId: 7,
      title: expect.stringContaining("Prawdopodobnie już aplikowano"),
    })
  })

  it("marks another role at the company with a dot, and clears the icon on no match", async () => {
    const other = { id: "a2", title: "SRE", statusLabel: "Rozmowy", tone: "progress" }
    fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify({ applied: null, sameCompany: [other] })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ applied: null, sameCompany: [] })))
      .mockRejectedValueOnce(new TypeError("fetch failed"))
    const { call, chrome } = await loadBackground()
    const sender = { id: ID, tab: { id: 7 }, url: "https://acme.pl/1" }
    await call({ type: "offerStatus", offer: { url: "https://acme.pl/1" } }, sender)
    expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({ tabId: 7, text: "•" })
    await call({ type: "offerStatus", offer: { url: "https://acme.pl/2" } }, sender)
    expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({ tabId: 7, text: "" })
    const down = await call({ type: "offerStatus", offer: { url: "https://acme.pl/3" } }, sender)
    expect(down).toMatchObject({ ok: false, error: "offline" })
    expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({ tabId: 7, text: "" })
  })

  it("leaves offers to the page's script and asks nothing about the rest of LinkedIn", async () => {
    const { chrome } = await loadBackground()
    const onUpdated = chrome.tabs.onUpdated.addListener.mock.calls[0][0]
    onUpdated(7, { status: "complete" }, { url: "https://jobs.lever.co/acme/1" })
    onUpdated(7, { status: "complete" }, { url: "https://www.linkedin.com/jobs/view/1/" })
    onUpdated(7, { status: "complete" }, { url: "https://www.linkedin.com/feed/" })
    await flush()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("does not clear the icon when the page says the offer is already marked", async () => {
    const { chrome } = await loadBackground()
    const onUpdated = chrome.tabs.onUpdated.addListener.mock.calls[0][0]
    onUpdated(7, { status: "complete" }, { url: "https://www.linkedin.com/jobs/view/1/" })
    await flush()
    expect(chrome.action.setBadgeText).not.toHaveBeenCalled()
  })

  it("clears the icon when the page has moved off an offer", async () => {
    const { call, chrome } = await loadBackground()
    const sender = { id: ID, tab: { id: 7, url: "https://www.linkedin.com/feed/" } }
    expect(await call({ type: "offerLeft" }, sender)).toEqual({ ok: true })
    expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({ tabId: 7, text: "" })
  })

  it("can turn the check off, and it is on by default", async () => {
    const on = await loadBackground()
    expect(await on.call({ type: "config" })).toMatchObject({ data: { offerCheck: true } })
    const off = await loadBackground({ ...STORED, offerCheck: false })
    expect(await off.call({ type: "config" })).toMatchObject({ data: { offerCheck: false } })
  })

  it("returns the CV as base64 with its name", async () => {
    fetchMock.mockResolvedValue(
      new Response("%PDF", { headers: { "X-Cv-Name": encodeURIComponent("Rafał CV.pdf") } })
    )
    const { call } = await loadBackground()
    const result = await call({ type: "cv" })
    expect(result).toMatchObject({
      ok: true,
      data: { name: "Rafał CV.pdf", type: "application/pdf" },
    })
    expect(atob((result.data as { base64: string }).base64)).toBe("%PDF")
  })

  it("asks for the cover letter a fill started, and fetches it as PDF", async () => {
    fetchMock.mockImplementation(async (url: string) =>
      url.includes("/letter/file")
        ? new Response("%PDF", {
            headers: { "X-Cv-Name": encodeURIComponent("List_motywacyjny.pdf") },
          })
        : new Response(JSON.stringify({ status: "pending" }))
    )
    const { call } = await loadBackground()
    expect(await call({ type: "letter", id: "L 1" })).toMatchObject({
      ok: true,
      data: { status: "pending" },
    })
    expect(fetchMock.mock.calls[0][0]).toBe("http://127.0.0.1:43123/api/ext/letter?id=L%201")
    const file = await call({ type: "letterFile", id: "L1" })
    expect(fetchMock.mock.calls[1][0]).toBe("http://127.0.0.1:43123/api/ext/letter/file?id=L1")
    expect(file).toMatchObject({
      ok: true,
      data: { name: "List_motywacyjny.pdf", type: "application/pdf" },
    })
    expect(atob((file.data as { base64: string }).base64)).toBe("%PDF")
  })

  it("takes a token only from the pairing page or its own pages", async () => {
    const token = "nr_abcdefghijklmnopqrstuvwxyz0123"
    const { call, stored, set } = await loadBackground({})
    const attacker = { id: ID, tab: { id: 1 }, url: "https://evil.example/connect/extension" }
    const atsPage = { id: ID, tab: { id: 1 }, url: "https://jobs.lever.co/acme/1" }
    const wrongPath = { id: ID, tab: { id: 1 }, url: "http://127.0.0.1:43123/settings" }
    for (const sender of [attacker, atsPage, wrongPath]) {
      expect(await call({ type: "setToken", token }, sender)).toEqual({
        ok: false,
        error: "forbidden",
      })
    }
    expect(set).not.toHaveBeenCalled()

    const page = { id: ID, tab: { id: 1 }, url: "http://localhost:43123/connect/extension" }
    expect(await call({ type: "setToken", token, origin: "http://localhost:43123" }, page)).toEqual(
      { ok: true }
    )
    expect(stored).toMatchObject({ token, apiBase: "http://localhost:43123" })
    expect(await call({ type: "setToken", token: "not-a-token" })).toEqual({
      ok: false,
      error: "invalid-token",
    })
  })

  it("trusts the options page in its tab, but not a content script in a tab", async () => {
    const token = "nr_abcdefghijklmnopqrstuvwxyz0123"
    const { call, set } = await loadBackground({})
    const options = { id: ID, tab: { id: 1 }, url: `chrome-extension://${ID}/options.html` }
    expect(await call({ type: "setToken", token }, options)).toEqual({ ok: true })
    expect(await call({ type: "clearToken" }, options)).toEqual({ ok: true })
    expect(set).toHaveBeenCalled()

    const content = { id: ID, tab: { id: 2 }, url: "https://jobs.lever.co/acme/1" }
    expect(await call({ type: "clearToken" }, content)).toEqual({ ok: false, error: "forbidden" })
    const lookalike = {
      id: ID,
      tab: { id: 2 },
      url: `https://evil.example/chrome-extension://${ID}/`,
    }
    expect(await call({ type: "clearToken" }, lookalike)).toEqual({ ok: false, error: "forbidden" })
  })

  it("takes a token from the setup page too, but not from a look-alike path", async () => {
    const token = "nr_abcdefghijklmnopqrstuvwxyz0123"
    const { call, stored, set } = await loadBackground({})
    const lookAlike = { id: ID, tab: { id: 1 }, url: "http://127.0.0.1:43123/setup-evil" }
    expect(await call({ type: "setToken", token }, lookAlike)).toEqual({
      ok: false,
      error: "forbidden",
    })
    expect(set).not.toHaveBeenCalled()
    const setup = { id: ID, tab: { id: 1 }, url: "http://127.0.0.1:43123/setup?ext=installed" }
    expect(await call({ type: "setToken", token }, setup)).toEqual({ ok: true })
    expect(stored.token).toBe(token)
  })

  it("opens the setup page on a fresh install only", async () => {
    const { chrome, installed } = await loadBackground({})
    await installed("update")
    await installed("chrome_update")
    expect(chrome.tabs.create).not.toHaveBeenCalled()
    await installed("install")
    expect(chrome.tabs.create).toHaveBeenCalledTimes(1)
    expect(chrome.tabs.create).toHaveBeenCalledWith({
      url: "http://127.0.0.1:43123/setup?ext=installed",
    })
  })

  it("opens the setup page on the chosen app address", async () => {
    const { chrome, installed } = await loadBackground({ apiBase: "https://app.example" })
    await installed("install")
    expect(chrome.tabs.create).toHaveBeenCalledWith({
      url: "https://app.example/setup?ext=installed",
    })
  })

  it("injects the built content script on demand, and only that file", async () => {
    const { call, chrome } = await loadBackground()
    expect(await call({ type: "fillTab", tabId: 5 })).toEqual({ ok: true })
    expect(chrome.scripting.executeScript).toHaveBeenCalledTimes(1)
    expect(chrome.scripting.executeScript).toHaveBeenCalledWith({
      target: { tabId: 5, allFrames: true },
      files: ["content-scripts/content.js"],
    })
    expect(chrome.tabs.sendMessage).toHaveBeenCalledWith(5, { type: "nr:fill" })
  })

  it("registers the built content script on all sites once allowed", async () => {
    const { chrome, installed } = await loadBackground({}, { allowed: true })
    await installed("update")
    expect(chrome.scripting.registerContentScripts).toHaveBeenCalledWith([
      {
        id: "newrole-all-sites",
        matches: ["https://*/*"],
        js: ["content-scripts/content.js"],
        runAt: "document_idle",
        allFrames: true,
      },
    ])
  })

  it("registers the offer check on all sites once allowed, in the top frame only", async () => {
    const { chrome, installed } = await loadBackground({}, { allowed: true })
    await installed("update")
    expect(chrome.scripting.registerContentScripts).toHaveBeenCalledWith([
      {
        id: "newrole-offer-all-sites",
        matches: ["https://*/*"],
        js: ["content-scripts/offer.js"],
        runAt: "document_idle",
      },
    ])
  })

  it("registers the built pair script on a self-hosted address", async () => {
    const { chrome, installed } = await loadBackground(
      { apiBase: "https://app.example" },
      { allowed: true }
    )
    await installed("update")
    expect(chrome.scripting.registerContentScripts).toHaveBeenCalledWith([
      {
        id: "newrole-pair",
        matches: ["https://app.example/connect/extension*", "https://app.example/setup*"],
        js: ["content-scripts/pair.js"],
        runAt: "document_start",
      },
    ])
  })

  it("removes scripts registered under the ids from before the rename", async () => {
    const { chrome, installed } = await loadBackground()
    chrome.scripting.getRegisteredContentScripts.mockImplementation(
      async (filter?: { ids: string[] }) =>
        filter?.ids.includes("nowarola-all-sites") ? [{ id: "nowarola-all-sites" }] : []
    )
    await installed("update")
    expect(chrome.scripting.unregisterContentScripts).toHaveBeenCalledWith({
      ids: ["nowarola-all-sites"],
    })
  })

  it("keeps settings changes to its own pages", async () => {
    const { call, stored } = await loadBackground()
    const content = { id: ID, tab: { id: 1 }, url: "https://jobs.lever.co/acme/1" }
    expect(await call({ type: "clearToken" }, content)).toEqual({ ok: false, error: "forbidden" })
    expect(await call({ type: "setApiBase", apiBase: "https://evil.example" }, content)).toEqual({
      ok: false,
      error: "forbidden",
    })
    expect(await call({ type: "fillTab", tabId: 1 }, content)).toEqual({
      ok: false,
      error: "forbidden",
    })
    expect(stored.token).toBe(STORED.token)
    expect(await call({ type: "setApiBase", apiBase: "http://192.168.0.5:43123" })).toEqual({
      ok: false,
      error: "invalid-url",
    })
    expect(await call({ type: "clearToken" })).toEqual({ ok: true })
    expect(stored.token).toBeUndefined()
  })

  describe("the offer a tab came from", () => {
    const LIST = { rows: [{ jobId: "j1" }] }
    const tab = (id: number) => ({ id: ID, tab: { id }, url: "https://justjoin.it/x" })

    function api() {
      fetchMock.mockImplementation(async (url: string) => {
        if (url.endsWith("/api/ext/apply-list")) return new Response(JSON.stringify(LIST))
        return new Response(JSON.stringify({ values: [] }))
      })
    }
    const fillBody = async (
      call: Awaited<ReturnType<typeof loadBackground>>["call"],
      id: number
    ) => {
      fetchMock.mockClear()
      await call({ type: "fill", page: { url: "https://x.co/a" }, fields: [] }, tab(id))
      const sent = fetchMock.mock.calls.find((c) => String(c[0]).endsWith("/api/ext/fill"))!
      return JSON.parse(sent[1].body)
    }
    const opened = (
      chrome: Awaited<ReturnType<typeof loadBackground>>["chrome"],
      tabInfo: object
    ) => chrome.tabs.onCreated.addListener.mock.calls[0][0](tabInfo)

    it("hands the hint to a tab the offer's tab opened, and sends it with the fill", async () => {
      api()
      const { call, chrome } = await loadBackground()
      expect(await call({ type: "applyFrom", jobId: "j1" }, tab(1))).toMatchObject({ ok: true })
      await opened(chrome, { id: 2, openerTabId: 1 })
      await flush()
      expect((await fillBody(call, 2)).jobHint).toBe("j1")
      expect((await fillBody(call, 1)).jobHint).toBe("j1")
    })

    it("sends no hint to a tab with no opener, or for an offer not on the list", async () => {
      api()
      const { call, chrome } = await loadBackground()
      await call({ type: "applyFrom", jobId: "other" }, tab(1))
      await opened(chrome, { id: 2, openerTabId: 1 })
      await opened(chrome, { id: 3 })
      await flush()
      for (const id of [1, 2, 3]) expect(await fillBody(call, id)).not.toHaveProperty("jobHint")
    })

    it("drops a hint older than 2 hours", async () => {
      api()
      const { call, chrome, session } = await loadBackground()
      const now = Date.now()
      await call({ type: "applyFrom", jobId: "j1" }, tab(1))
      await opened(chrome, { id: 2, openerTabId: 1 })
      await flush()
      const later = vi.spyOn(Date, "now").mockReturnValue(now + 2 * 3600_000 + 1000)
      expect(await fillBody(call, 2)).not.toHaveProperty("jobHint")
      expect(session["hint:2"]).toBeUndefined()
      later.mockRestore()
    })

    it("forgets the hint when the tab closes, and when the tab shows an offer not on the list", async () => {
      api()
      const { call, chrome } = await loadBackground()
      await call({ type: "applyFrom", jobId: "j1" }, tab(1))
      await opened(chrome, { id: 2, openerTabId: 1 })
      await flush()
      chrome.tabs.onRemoved.addListener.mock.calls[0][0](2)
      await flush()
      expect(await fillBody(call, 2)).not.toHaveProperty("jobHint")
      await call({ type: "applyFrom", jobId: null }, tab(1))
      expect(await fillBody(call, 1)).not.toHaveProperty("jobHint")
    })

    it("takes applyFrom from a page's script only", async () => {
      api()
      const { call } = await loadBackground()
      expect(await call({ type: "applyFrom", jobId: "j1" })).toMatchObject({ ok: false })
    })
  })

  describe("for the side panel", () => {
    const tab = (id: number) => ({ id: ID, tab: { id }, url: "https://x.co/a" })
    const body = (path: string) => {
      const sent = fetchMock.mock.calls.find((c) => String(c[0]).endsWith(path))!
      return JSON.parse(sent[1].body)
    }
    function api() {
      fetchMock.mockImplementation(async (url: string) => {
        if (url.endsWith("/api/ext/apply-list"))
          return new Response(JSON.stringify({ rows: [{ jobId: "j1" }] }))
        return new Response(JSON.stringify({ values: [] }))
      })
    }
    const NOTES = {
      all: "B2B only.",
      byKey: {
        "job:j1": { text: "Start in March.", at: 1 },
        "url:https://x.co/a": { text: "Remote.", at: 2 },
      },
    }

    it("sends the person's instructions with a fill: for every application and for this one", async () => {
      api()
      const { call } = await loadBackground({ ...STORED, notes: NOTES })
      await call({ type: "fill", page: { url: "https://x.co/a?step=2" }, fields: [] }, tab(1))
      expect(body("/api/ext/fill").guidance).toBe("B2B only.\n\nRemote.")
      fetchMock.mockClear()
      await call({ type: "applyFrom", jobId: "j1" }, tab(1))
      await call({ type: "fill", page: { url: "https://x.co/a" }, fields: [] }, tab(1))
      expect(body("/api/ext/fill").guidance).toBe("B2B only.\n\nStart in March.")
    })

    it("sends no guidance when the person wrote none", async () => {
      api()
      const { call } = await loadBackground()
      await call({ type: "fill", page: { url: "https://x.co/a" }, fields: [] }, tab(1))
      expect(body("/api/ext/fill")).not.toHaveProperty("guidance")
    })

    it("asks the app to write one field again, with the instruction and the guidance", async () => {
      api()
      const { call } = await loadBackground({ ...STORED, notes: NOTES })
      await call(
        {
          type: "answer",
          page: { url: "https://x.co/a" },
          field: { key: "q1", label: "Why?" },
          instruction: "Shorter.",
          current: "Long.",
        },
        tab(1)
      )
      expect(body("/api/ext/answer")).toEqual({
        page: { url: "https://x.co/a" },
        field: { key: "q1", label: "Why?" },
        instruction: "Shorter.",
        current: "Long.",
        guidance: "B2B only.\n\nRemote.",
      })
    })

    it("lets a form fill by itself only in a tab of a listed offer, and only when switched on", async () => {
      api()
      const { call, stored } = await loadBackground()
      expect((await call({ type: "autoFill" }, tab(1))).data).toEqual({ auto: false })
      await call({ type: "applyFrom", jobId: "j1" }, tab(1))
      expect((await call({ type: "autoFill" }, tab(1))).data).toEqual({ auto: true })
      stored.autoFill = false
      expect((await call({ type: "autoFill" }, tab(1))).data).toEqual({ auto: false })
    })

    it("keeps where a tab's application stands, and forgets it with the tab", async () => {
      api()
      const { call, session, chrome } = await loadBackground()
      await call({ type: "applyFrom", jobId: "j1" }, tab(1))
      await call(
        {
          type: "tabState",
          stage: "filled",
          drafts: 2,
          company: "Acme",
          title: "EM",
          url: "https://x.co/a",
        },
        tab(1)
      )
      expect(session["tab:1"]).toMatchObject({
        stage: "filled",
        drafts: 2,
        company: "Acme",
        jobId: "j1",
        noteKey: "job:j1",
      })
      await call({ type: "fieldFocus", key: "q1", label: "Why?" }, tab(1))
      expect(session["focus:1"]).toMatchObject({ key: "q1", label: "Why?" })
      fetchMock.mockImplementation(
        async () =>
          new Response(JSON.stringify({ application: { id: "a1", company: "Acme", title: "EM" } }))
      )
      await call({ type: "submitted", page: {}, fields: [] }, tab(1))
      expect(session["tab:1"]).toMatchObject({ stage: "sent", drafts: 0 })
      chrome.tabs.onRemoved.addListener.mock.calls[0][0](1)
      await flush()
      expect(session["tab:1"]).toBeUndefined()
      expect(session["focus:1"]).toBeUndefined()
    })

    it("opens a listed offer in a new tab that knows its offer, for its own pages only", async () => {
      api()
      const { call, chrome, session } = await loadBackground()
      chrome.tabs.create.mockResolvedValue({ id: 9 } as never)
      const open = { type: "applyOpen", jobId: "j1", url: "https://justjoin.it/job-offer/x" }
      expect(await call(open, tab(1))).toMatchObject({ ok: false, error: "forbidden" })
      expect(await call({ ...open, url: "javascript:alert(1)" })).toMatchObject({ ok: false })
      expect(await call(open)).toMatchObject({ ok: true, data: { tabId: 9 } })
      expect(chrome.tabs.create).toHaveBeenCalledWith({ url: open.url })
      expect(session["hint:9"]).toMatchObject({ jobId: "j1" })
    })

    it("opens the side panel next to the tab whose page asked", async () => {
      const { call, chrome } = await loadBackground()
      expect(await call({ type: "openPanel" }, tab(4))).toMatchObject({
        ok: false,
        error: "no-panel",
      })
      const open = vi.fn(async () => undefined)
      ;(chrome as unknown as { sidePanel: unknown }).sidePanel = { open }
      expect(await call({ type: "openPanel" }, tab(4))).toMatchObject({ ok: true })
      expect(open).toHaveBeenCalledWith({ tabId: 4 })
    })
  })

  it("rejects unknown messages", async () => {
    const { call } = await loadBackground()
    expect(await call({ type: "nope" })).toEqual({ ok: false, error: "unknown-message" })
  })

  it("asks for the LinkedIn audit in the language of the panel that sent it", async () => {
    fetchMock.mockImplementation(async () => new Response(JSON.stringify({ audit: { score: 70 } })))
    const { call } = await loadBackground()
    const sender = { id: ID, tab: { id: 7 }, url: "https://www.linkedin.com/in/me/" }
    await call(
      { type: "linkedinAudit", sections: {}, profileUrl: sender.url, locale: "en" },
      sender
    )
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).locale).toBe("en")
    await call({ type: "linkedinLatest", locale: "en" })
    expect(fetchMock.mock.calls[1][0]).toBe(
      "http://127.0.0.1:43123/api/ext/linkedin-profile?locale=en"
    )
    // A language the app has no dictionary for reads as English, as everywhere else.
    await call({ type: "linkedinLatest", locale: "de" })
    expect(fetchMock.mock.calls[2][0]).toContain("locale=en")
  })
})
