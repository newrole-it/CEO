import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { z } from "zod"
import { CONSENT_COMPANY_MAX, consentCompanyOf } from "@newrole/cv-core/blank"
import type { Locale } from "@newrole/ui/i18n"
import { consentCopyForJob } from "src/server/cv/tailor"
import { CvError } from "src/server/cv/service"
import { getOffer } from "src/server/offers/service"
import { appLink } from "./host"
import { mcpT } from "./copy"
import { failure, guard, reply } from "./tools"
import { currentUser } from "./user"

/**
 * cv_consent_copy: the CV for an offer without tailoring it, the general CV with only its GDPR
 * consent clause naming the offer's company (consentCopyForJob). No model is asked.
 */
export function registerConsentTools(server: McpServer, locale: Locale) {
  const title = mcpT(locale)

  server.registerTool(
    "cv_consent_copy",
    {
      title: title("mcp.tool.cv_consent_copy.title"),
      description: [
        "Make the CV for one of the person's offers (`jobId` from offers_list) without tailoring it: a copy of a general CV in which only the GDPR consent clause names the offer's company. Nothing else changes and no model is asked. Use it when the person says their general CV already fits the offer.",
        "`cvId` picks the general CV (cv_list); the default one without it. `company` is the name in the clause; the offer's company without it.",
        "An offer that already has its CV is left alone unless `replace` is true; its current text then stays in the version history. Export the result with cv_export_pdf.",
      ].join("\n"),
      inputSchema: {
        jobId: z.string().min(1).max(64).describe("Offer id from offers_list"),
        cvId: z
          .string()
          .max(64)
          .optional()
          .describe("General CV id from cv_list; omit for the default"),
        company: z
          .string()
          .max(CONSENT_COMPANY_MAX)
          .optional()
          .describe("Company name for the clause; omit for the offer's company"),
        replace: z
          .boolean()
          .optional()
          .describe("Replace the CV the offer already has; its text stays in the version history"),
      },
      annotations: { destructiveHint: true },
    },
    guard(async (args: { jobId: string; cvId?: string; company?: string; replace?: boolean }) => {
      const user = await currentUser()
      const t = mcpT(user.locale)
      const offer = await getOffer(user.id, args.jobId)
      if (!offer) return failure(t("mcp.offer.notFound", { id: args.jobId }))
      if (offer.cvId && !args.replace) {
        return failure(
          t("mcp.consent.exists", { id: offer.cvId, link: appLink(`/cv/${offer.cvId}`) })
        )
      }
      try {
        const cv = await consentCopyForJob({
          userId: user.id,
          jobId: args.jobId,
          baseCvId: args.cvId,
          consentCompany: args.company,
        })
        return reply(
          t("mcp.consent.done", {
            id: cv.id,
            company: consentCompanyOf(cv.content.consent) ?? "",
            link: appLink(`/cv/${cv.id}`),
          }),
          { cv: { id: cv.id, language: cv.language, consent: cv.content.consent } }
        )
      } catch (error) {
        if (!(error instanceof CvError)) throw error
        if (error.code === "not-found")
          return failure(t("mcp.cv.notFound", { id: args.cvId ?? "" }))
        if (error.code === "no-base") return failure(t("mcp.cv.none", { link: appLink("/cv") }))
        if (error.code === "no-content")
          return failure(t("mcp.consent.noContent", { link: appLink("/cv") }))
        if (error.code === "invalid-content") return failure(t("mcp.consent.noCompany"))
        if (error.code === "job-not-found")
          return failure(t("mcp.offer.notFound", { id: args.jobId }))
        throw error
      }
    })
  )
}
