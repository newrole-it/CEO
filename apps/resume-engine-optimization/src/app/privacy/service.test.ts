import { describe, expect, it } from "vitest"
import type { Locale } from "src/app/i18n/copy"
import { privacyCopy } from "src/app/i18n/copy-privacy"
import { controlParagraphs, llmParagraphs } from "./service"

const LOCALES = Object.keys(privacyCopy) as Locale[]

// Words that only the job index's sentences hold, in either language
const JOB_INDEX = /indeks|index|Znajdź pracę|Find work|„Oceń”|“Evaluate”/i
const limits = { read: 60, evaluated: 30 }

describe("the privacy page's job index sentences", () => {
  for (const locale of LOCALES) {
    it(`${locale}: without the switch neither section mentions the job index`, () => {
      for (const noModel of [false, true]) {
        const lines = [
          ...llmParagraphs(locale, { ...limits, noModel, jobSearch: false }),
          ...controlParagraphs(locale, { jobSearch: false }),
        ]
        expect(lines.length).toBeGreaterThan(0)
        for (const line of lines) expect(line).not.toMatch(JOB_INDEX)
      }
    })

    it(`${locale}: with the switch on both sections say what goes to the job index`, () => {
      const llm = llmParagraphs(locale, { ...limits, noModel: false, jobSearch: true })
      expect(llm).toHaveLength(3)
      expect(llm[1]).toMatch(JOB_INDEX)
      expect(llm[1]).toContain("60")
      expect(llm[1]).toContain("30")
      expect(llm[1]).not.toMatch(/\{read\}|\{evaluated\}/)
      expect(llmParagraphs(locale, { ...limits, noModel: true, jobSearch: true })).toHaveLength(2)
      const control = controlParagraphs(locale, { jobSearch: true })
      expect(control).toHaveLength(3)
      expect(control[1]).toMatch(JOB_INDEX)
    })
  }
})
