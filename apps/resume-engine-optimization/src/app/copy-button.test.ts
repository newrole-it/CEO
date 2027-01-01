// @vitest-environment jsdom
import { act, createElement, type ComponentType } from "react"
// @ts-expect-error react-dom ships no types and the repository does not install @types/react-dom
import { createRoot } from "react-dom/client"
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import { CopyButton } from "@newrole/ui/interactive"
import { LocaleProvider } from "@newrole/ui/locale"

beforeAll(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})
afterEach(() => {
  vi.useRealTimers()
  document.body.innerHTML = ""
})

async function click(clipboard: unknown, iconOnly = false) {
  Object.defineProperty(navigator, "clipboard", { value: clipboard, configurable: true })
  const host = document.createElement("div")
  document.body.append(host)
  const root = createRoot(host)
  await act(async () => {
    root.render(
      createElement(
        LocaleProvider as unknown as ComponentType<{ locale: "en" }>,
        { locale: "en" },
        createElement(CopyButton, { text: "x", iconOnly })
      )
    )
  })
  const button = host.querySelector("button")!
  await act(async () => {
    button.click()
  })
  return button
}

describe("CopyButton", () => {
  it("says copied on success", async () => {
    const button = await click({ writeText: () => Promise.resolve() })
    expect(button.textContent).toBe("Copied ✓")
  })

  it("says not copied when the browser refuses, then returns after 2 s", async () => {
    vi.useFakeTimers()
    const button = await click({ writeText: () => Promise.reject(new Error("denied")) })
    expect(button.textContent).toBe("Not copied")
    await act(async () => {
      vi.advanceTimersByTime(2000)
    })
    expect(button.textContent).toBe("Copy")
  })

  it("says not copied when there is no clipboard, also in the aria-label", async () => {
    const button = await click(undefined, true)
    expect(button.getAttribute("aria-label")).toBe("Not copied")
  })
})
