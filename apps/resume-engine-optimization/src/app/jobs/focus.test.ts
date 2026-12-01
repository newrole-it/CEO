// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest"
import { afterAdd, afterDismiss, afterEvaluate, focusTarget, RESULTS_FOCUS } from "./focus"

/**
 * The page (JobSearchScreen) cannot be drawn in a test: it imports the server actions, which load
 * the database. Its focus decisions live in ./focus, tested here on a page drawn by hand.
 */

afterEach(() => {
  document.body.innerHTML = ""
})

function page(html: string) {
  document.body.innerHTML = `<section tabindex="-1" data-focus="results">${html}</section>`
}

const focused = (candidates: string[]) => focusTarget(document, candidates)?.dataset.focus ?? null

describe("focus after a row's action", () => {
  it("Dismiss: the next row's toggle", () => {
    page(`<table><tr><td><button data-focus="toggle-b"></button></td></tr></table>`)
    expect(focused(afterDismiss("b"))).toBe("toggle-b")
  })

  it("Dismiss of the last row of a table that is no longer drawn: the results section", () => {
    // the table went with its last row: no toggle, no table
    page(`<p>empty</p>`)
    expect(afterDismiss(null)).toEqual([RESULTS_FOCUS])
    expect(focused(afterDismiss(null))).toBe(RESULTS_FOCUS)
    // a next row named but gone by the time the page drew (a poll took it): the section too
    expect(focused(afterDismiss("b"))).toBe(RESULTS_FOCUS)
  })

  it("Add: the row's Open link that replaced Add", () => {
    page(`<a href="/offers/j1" data-focus="open-r1"></a><button data-focus="toggle-r1"></button>`)
    expect(focused(afterAdd("r1"))).toBe("open-r1")
  })

  it("Evaluate: the moved row's toggle; in the closed weaker list, its summary", () => {
    page(`<table><tr><td><button data-focus="toggle-r1"></button></td></tr></table>`)
    expect(focused(afterEvaluate("r1"))).toBe("toggle-r1")
    page(
      `<details><summary data-focus="weaker"></summary><div><button data-focus="toggle-r1"></button></div></details>`
    )
    expect(focused(afterEvaluate("r1"))).toBe("weaker")
    document.querySelector("details")!.open = true
    expect(focused(afterEvaluate("r1"))).toBe("toggle-r1")
  })

  it("nothing on the page that a candidate names: no target", () => {
    document.body.innerHTML = "<p></p>"
    expect(focusTarget(document, ["toggle-x", "open-x"])).toBeNull()
  })
})
