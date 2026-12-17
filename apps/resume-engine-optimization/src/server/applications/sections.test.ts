import { describe, expect, it } from "vitest"
import {
  coldOpen,
  placeApplication,
  sectionRows,
  splitSettled,
  type Section,
  type SectionInput,
} from "./sections"

const NOW = new Date("2026-12-14T12:00:00")

function daysAgo(days: number): string {
  const at = new Date(NOW)
  at.setDate(at.getDate() - days)
  return at.toISOString()
}

function app(over: Partial<SectionInput> = {}): SectionInput {
  const appliedAt = over.appliedAt ?? daysAgo(1)
  return {
    id: "a",
    company: "Allegro",
    title: "Engineering Manager",
    status: "APPLIED",
    appliedAt,
    statusChangedAt: appliedAt,
    nextStep: null,
    nextStepAt: null,
    ...over,
  }
}

describe("sections of the active list", () => {
  const section = (over: Partial<SectionInput>, contact: string | null = null) =>
    placeApplication(app(over), contact, NOW)?.section

  it("places by status and silence", () => {
    expect(section({ status: "SCREENING" })).toBe("progress")
    expect(section({ appliedAt: daysAgo(3) })).toBe("waiting")
    expect(section({ appliedAt: daysAgo(7) })).toBe("nudge")
    expect(section({ appliedAt: daysAgo(20) })).toBe("nudge")
    expect(section({ appliedAt: daysAgo(21) })).toBe("cold")
  })

  it("leaves out what is not active, and a status it does not know", () => {
    expect(section({ status: "REJECTED" })).toBeUndefined()
    expect(section({ status: "SOMETHING" })).toBeUndefined()
  })

  it("a contact restarts the wait", () => {
    expect(section({ appliedAt: daysAgo(30) }, daysAgo(2))).toBe("waiting")
  })

  it("is silent only after 21 days with no contact, however long ago it was sent", () => {
    // sent 30 days ago, a mail 8 days ago: the follow-up rule calls it cold, the list does not
    expect(section({ appliedAt: daysAgo(30) }, daysAgo(8))).toBe("nudge")
    expect(section({ appliedAt: daysAgo(60) }, daysAgo(20))).toBe("nudge")
    expect(section({ appliedAt: daysAgo(60) }, daysAgo(21))).toBe("cold")
  })

  it("the person's own date wins over the 21 days", () => {
    expect(section({ appliedAt: daysAgo(40), nextStepAt: daysAgo(-5) })).toBe("waiting")
    expect(section({ appliedAt: daysAgo(40), nextStepAt: daysAgo(1) })).toBe("nudge")
  })

  it("an imported row past APPLIED is in progress whatever its dates", () => {
    expect(
      section({ status: "INTERVIEW", appliedAt: daysAgo(60), statusChangedAt: daysAgo(0) })
    ).toBe("progress")
  })

  it("orders each section", () => {
    const out = sectionRows(
      [
        app({ id: "scr", status: "SCREENING" }),
        app({ id: "off", status: "OFFER" }),
        app({ id: "c30", appliedAt: daysAgo(30) }),
        app({ id: "c45", appliedAt: daysAgo(45) }),
        app({ id: "w1", appliedAt: daysAgo(1) }),
        app({ id: "w5", appliedAt: daysAgo(5) }),
        app({ id: "n8", appliedAt: daysAgo(8) }),
        app({ id: "n15", appliedAt: daysAgo(15) }),
        app({ id: "rej", status: "REJECTED" }),
      ],
      {},
      NOW
    )
    const ids = (name: Section) => out[name].map((placed) => placed.row.id)
    expect(ids("progress")).toEqual(["off", "scr"])
    expect(ids("nudge")).toEqual(["n15", "n8"])
    expect(ids("waiting")).toEqual(["w1", "w5"])
    expect(ids("cold")).toEqual(["c45", "c30"])
  })

  it("reads the last contact of each row by its id", () => {
    const out = sectionRows([app({ id: "x", appliedAt: daysAgo(30) })], { x: daysAgo(2) }, NOW)
    expect(out.waiting.map((placed) => placed.row.id)).toEqual(["x"])
    expect(out.cold).toEqual([])
  })
})

describe("the screen's helpers", () => {
  it("opens the silent section when asked, or when a search finds a row in it", () => {
    expect(coldOpen(false, "", 3)).toBe(false)
    expect(coldOpen(true, "", 3)).toBe(true)
    expect(coldOpen(false, " allegro ", 2)).toBe(true)
    expect(coldOpen(false, "allegro", 0)).toBe(false)
    expect(coldOpen(false, "   ", 2)).toBe(false)
  })

  it("splits a batch into what was saved and what was not", () => {
    expect(
      splitSettled(
        ["a", "b"],
        [
          { status: "fulfilled", value: 1 },
          { status: "rejected", reason: new Error("x") },
        ]
      )
    ).toEqual({ done: ["a"], failed: ["b"] })
    expect(splitSettled([], [])).toEqual({ done: [], failed: [] })
  })
})
