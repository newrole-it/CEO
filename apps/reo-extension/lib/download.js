/** The browser needs a moment to start reading the address before it is revoked. */
const REVOKE_MS = 1000

/**
 * Saves the offer's CV as a file: asks the service worker for it (message "cv"), which returns the
 * PDF as base64, and hands it to the browser through a temporary link with a `download` name.
 * No permission of its own; the link is the extension's, not one of the page.
 *
 * @param {string} id the CV's id
 * @param {(message: { type: "cv", id: string }) => Promise<any>} send
 * @param {Document} [doc]
 * @returns {Promise<{ ok: boolean }>}
 */
export async function downloadCv(id, send, doc = document) {
  let file = null
  try {
    const reply = await send({ type: "cv", id })
    file = reply?.ok ? reply.data : null
  } catch (_error) {
    file = null
  }
  if (!file || typeof file.base64 !== "string" || !file.base64) return { ok: false }
  let url = null
  try {
    const binary = atob(file.base64)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
    url = URL.createObjectURL(new Blob([bytes], { type: file.type || "application/pdf" }))
    const link = doc.createElement("a")
    link.href = url
    link.download = file.name || "CV.pdf"
    link.click()
    const done = url
    setTimeout(() => URL.revokeObjectURL(done), REVOKE_MS)
    return { ok: true }
  } catch (_error) {
    if (url) URL.revokeObjectURL(url)
    return { ok: false }
  }
}
