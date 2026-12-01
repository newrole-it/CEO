/**
 * Where the focus goes once the page has drawn the result of a row's action, as `data-focus` keys
 * best first. The last one, the results section, is always on the page: a table whose last row
 * left is no longer drawn, so its rows' keys and the table itself are gone.
 */

export const RESULTS_FOCUS = "results"

/** Dismiss: the next row's toggle (the row itself has left), else the results section. */
export const afterDismiss = (nextId: string | null): string[] =>
  nextId ? [`toggle-${nextId}`, RESULTS_FOCUS] : [RESULTS_FOCUS]

/** Add: the row's "Otwórz ofertę", which replaced its Add. */
export const afterAdd = (id: string): string[] => [`open-${id}`, `toggle-${id}`, RESULTS_FOCUS]

/** Evaluate: the moved row's toggle; in the weaker list, which may be closed, its summary. */
export const afterEvaluate = (id: string): string[] => [`toggle-${id}`, "weaker", RESULTS_FOCUS]

/** The first candidate under `root` that can take the focus: there, and not in a closed <details>. */
export function focusTarget(root: ParentNode, candidates: string[]): HTMLElement | null {
  for (const key of candidates) {
    const element = root.querySelector<HTMLElement>(`[data-focus="${key}"]`)
    if (element && !element.closest("details:not([open]) > :not(summary)")) return element
  }
  return null
}
