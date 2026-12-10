/** A name's part of a file name: ASCII only, safe in a header and on any disk. */
function asciiPart(value: string | null | undefined, max: number): string {
  return (value ?? "")
    .replace(/ł/g, "l")
    .replace(/Ł/g, "L")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^A-Za-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, max)
    .replace(/_+$/, "")
}

/**
 * "Rafał Testowy" → "Rafal_Testowy_CV.pdf". ASCII only, safe in a header and on any disk.
 * `suffix` names another document: "Cover_Letter" → "Rafal_Testowy_Cover_Letter.pdf".
 * `company` is the company a document was written for: "Rafal_Testowy_CV_Acme.pdf", so several
 * tailored CVs in one downloads folder can be told apart.
 */
export function cvPdfFileName(
  name: string | null | undefined,
  suffix = "CV",
  company?: string | null
): string {
  const parts = [asciiPart(name, 80), suffix, asciiPart(company, 40)].filter(Boolean)
  return `${parts.join("_")}.pdf`
}
