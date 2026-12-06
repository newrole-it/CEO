/**
 * LinkedIn shows one offer under many addresses: /jobs/view/N/, a search or a collection with
 * ?currentJobId=N. They all name the same offer, so intake keeps it under one: /jobs/view/N/.
 */

export function isLinkedInUrl(raw: string): boolean {
  try {
    const host = new URL(raw).hostname.toLowerCase()
    return host === "linkedin.com" || host.endsWith(".linkedin.com")
  } catch {
    return false
  }
}

/** The offer's number from a LinkedIn address, or null when the address names no one offer. */
export function linkedInJobId(raw: string): string | null {
  if (!isLinkedInUrl(raw)) return null
  const url = new URL(raw)
  const current = url.searchParams.get("currentJobId")
  if (current && /^\d+$/.test(current)) return current
  // /jobs/view/3912345678/ and /jobs/view/backend-developer-at-acme-3912345678/
  const view = url.pathname.match(/\/jobs\/view\/(?:[^/]*-)?(\d+)\/?$/)
  return view ? view[1] : null
}

/** https://www.linkedin.com/jobs/view/N/ for any address of a LinkedIn offer; other links as they are. */
export function canonicalApplyUrl(raw: string): string {
  const id = linkedInJobId(raw)
  return id ? `https://www.linkedin.com/jobs/view/${id}/` : raw
}
