import { fmt, type Locale } from "src/app/i18n/copy"
import { privacyCopy } from "src/app/i18n/copy-privacy"
import type { Operator } from "src/server/operator"

/** Shown when someone runs this as a service for others (OPERATOR_NAME and OPERATOR_CONTACT set). */
export type ServiceSection = { title: string; lines: string[] }

export function servicePrivacy(locale: Locale, who: Operator): ServiceSection[] {
  const vars = { name: who.name, contact: who.contact }
  return privacyCopy[locale].service.map((section) => ({
    title: section.title,
    lines: section.lines.map((line) => fmt(line, vars)),
  }))
}

export function serviceHost(locale: Locale, who: Operator): string {
  const page = privacyCopy[locale]
  return fmt(page.serviceHost, { processors: who.processors || page.processorsMissing })
}

/**
 * The "Language model" section, one paragraph per entry. The job index's sentences only with the
 * jobs lab switch on (jobSearchConfig): without it nothing goes to an index. With no model on a
 * service run, the no-model line stands in for the model's paragraphs.
 */
export function llmParagraphs(
  locale: Locale,
  options: { noModel: boolean; jobSearch: boolean; read: number; evaluated: number }
): string[] {
  const page = privacyCopy[locale]
  const index = options.jobSearch
    ? [fmt(page.llmJobIndex, { read: options.read, evaluated: options.evaluated })]
    : []
  if (options.noModel) return [page.noModel, ...index]
  return [page.llm, ...index, page.llmStored]
}

/** The "Export and deletion" section, one paragraph per entry; the job index's only with the switch on. */
export function controlParagraphs(locale: Locale, options: { jobSearch: boolean }): string[] {
  const page = privacyCopy[locale]
  return [page.control, ...(options.jobSearch ? [page.controlJobIndex] : []), page.controlRest]
}
