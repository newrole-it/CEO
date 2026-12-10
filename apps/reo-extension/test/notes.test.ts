import { describe, expect, it } from "vitest"
import {
  MAX_GUIDANCE,
  MAX_NOTED,
  guidanceFor,
  noteKey,
  readNotes,
  writeNote,
} from "../lib/notes.js"

describe("lib/notes.js", () => {
  it("files an application's notes under its listed offer, else under the page without its query", () => {
    expect(noteKey("j1", "https://x.co/a?step=2")).toBe("job:j1")
    expect(noteKey(null, "https://x.co/a?step=2#top")).toBe("url:https://x.co/a")
    expect(noteKey(null, "chrome://extensions")).toBeNull()
    expect(noteKey(null, "nope")).toBeNull()
  })

  it("reads whatever the storage held as empty notes", () => {
    expect(readNotes(undefined)).toEqual({ all: "", byKey: {} })
    expect(readNotes({ all: 7, byKey: "x" })).toEqual({ all: "7", byKey: {} })
  })

  it("keeps one text for every application and one per application", () => {
    let notes = writeNote(undefined, null, "  B2B only.  ", 1)
    notes = writeNote(notes, "job:j1", "Start in March.", 2)
    expect(notes).toEqual({
      all: "B2B only.",
      byKey: { "job:j1": { text: "Start in March.", at: 2 } },
    })
    expect(guidanceFor(notes, "job:j1")).toBe("B2B only.\n\nStart in March.")
    expect(guidanceFor(notes, "job:other")).toBe("B2B only.")
    expect(guidanceFor(notes, null)).toBe("B2B only.")
    expect(guidanceFor(undefined, "job:j1")).toBe("")
  })

  it("drops an application's notes when its text is emptied", () => {
    const notes = writeNote(writeNote(undefined, "job:j1", "x", 1), "job:j1", "  ", 2)
    expect(notes.byKey).toEqual({})
  })

  it("keeps the newest applications' notes and cuts a text to what the app accepts", () => {
    let notes: unknown = undefined
    for (let i = 0; i < MAX_NOTED + 5; i += 1) notes = writeNote(notes, `job:${i}`, "x", i)
    const kept = Object.keys(readNotes(notes).byKey)
    expect(kept).toHaveLength(MAX_NOTED)
    expect(kept).not.toContain("job:0")
    expect(kept).toContain(`job:${MAX_NOTED + 4}`)
    const long = writeNote(undefined, null, "a".repeat(MAX_GUIDANCE + 50), 1)
    expect(long.all).toHaveLength(MAX_GUIDANCE)
    expect(guidanceFor(writeNote(long, "k", "b".repeat(100), 2), "k")).toHaveLength(MAX_GUIDANCE)
  })
})
