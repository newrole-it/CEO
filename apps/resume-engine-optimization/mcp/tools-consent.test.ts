import { beforeEach, describe, expect, it, vi } from "vitest"
import { companyConsent } from "@newrole/cv-core/blank"
import { syntheticCv } from "@newrole/cv-core/fixtures"

vi.mock("db", () => ({ default: {} }))
vi.mock("./user", () => ({
  currentUser: vi.fn(async () => ({
    id: 2,
    email: "a@example.com",
    name: "A",
    how: "test",
    locale: "pl",
  })),
  NoUserError: class extends Error {},
}))
vi.mock("./tools", () => ({
  reply: (text: string, structured?: unknown) => ({
    content: [{ type: "text", text }],
    structuredContent: structured,
  }),
  failure: (text: string) => ({ content: [{ type: "text", text }], isError: true }),
  guard: (handler: unknown) => handler,
}))
vi.mock("src/server/cv/tailor", () => ({ consentCopyForJob: vi.fn() }))
vi.mock("src/server/offers/service", () => ({ getOffer: vi.fn() }))
vi.mock("src/server/cv/service", () => ({
  CvError: class CvError extends Error {
    constructor(
      readonly code: string,
      message: string
    ) {
      super(message)
    }
  },
}))

import * as tailorModule from "src/server/cv/tailor"
import * as offersModule from "src/server/offers/service"
import { CvError } from "src/server/cv/service"
import { registerConsentTools } from "./tools-consent"

type AnyMock = ReturnType<typeof vi.fn>
const copy = tailorModule.consentCopyForJob as unknown as AnyMock
const getOffer = offersModule.getOffer as unknown as AnyMock

type Handler = (args: Record<string, unknown>) => Promise<{
  content: { text: string }[]
  isError?: boolean
}>
let handler: Handler = async () => ({ content: [] })
registerConsentTools(
  {
    registerTool: (_name: string, _config: unknown, registered: Handler) => {
      handler = registered
    },
  } as never,
  "pl"
)

beforeEach(() => {
  vi.clearAllMocks()
  getOffer.mockResolvedValue({ jobId: "j1", company: "Acme", cvId: null })
  copy.mockResolvedValue({
    id: "c1",
    language: "pl",
    content: { ...syntheticCv(1), consent: companyConsent("pl", "Acme") },
  })
})

describe("cv_consent_copy", () => {
  it("copies the general CV with the offer's company in the clause", async () => {
    const result = await handler({ jobId: "j1" })
    expect(result.isError).toBeUndefined()
    expect(copy).toHaveBeenCalledWith({
      userId: 2,
      jobId: "j1",
      baseCvId: undefined,
      consentCompany: undefined,
    })
    expect(result.content[0].text).toContain("„Acme”")
    expect(result.content[0].text).toContain("c1")
  })

  it("leaves a CV the offer already has alone unless asked to replace it", async () => {
    getOffer.mockResolvedValue({ jobId: "j1", company: "Acme", cvId: "old" })
    const refused = await handler({ jobId: "j1" })
    expect(refused.isError).toBe(true)
    expect(refused.content[0].text).toContain("replace: true")
    expect(copy).not.toHaveBeenCalled()

    const replaced = await handler({ jobId: "j1", replace: true })
    expect(replaced.isError).toBeUndefined()
    expect(copy).toHaveBeenCalledTimes(1)
  })

  it("says what to do when there is nothing to copy", async () => {
    getOffer.mockResolvedValueOnce(null)
    expect((await handler({ jobId: "nope" })).content[0].text).toContain("nope")
    copy.mockRejectedValueOnce(new CvError("no-content", "x"))
    const upload = await handler({ jobId: "j1" })
    expect(upload.isError).toBe(true)
    expect(upload.content[0].text).toContain("wersję do edycji")
  })
})
