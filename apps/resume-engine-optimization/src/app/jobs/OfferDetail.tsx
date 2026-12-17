import { Check, TriangleAlert } from "lucide-react"
import { ButtonLink } from "@newrole/ui/Button"
import { Badge } from "@newrole/ui/primitives"
import type { T } from "src/app/i18n/copy"
import type { SearchResultView } from "src/server/offer-search/service"

const IMPORTANCE = ["required", "preferred", "soft"] as const

type Evaluation = Pick<
  SearchResultView,
  "outcome" | "role" | "requirements" | "strengths" | "gaps"
> | null

/** Evaluated against the person's data ("ok", or "weaker" for a skip), not only read or tried. */
const isEvaluated = (evaluation: Evaluation) =>
  evaluation?.outcome === "ok" || evaluation?.outcome === "weaker"

/** What the role asks for, by importance: required first. */
function Requirements({ evaluation, t }: { evaluation: Evaluation; t: T }) {
  const requirements = evaluation?.requirements ?? []
  if (!requirements.length) {
    return <p className="t-sm muted">{t("jobs.d.requirements.none")}</p>
  }
  return (
    <>
      {IMPORTANCE.map((importance) => {
        const items = requirements.filter((item) => item.importance === importance)
        if (!items.length) return null
        return (
          <div key={importance} className="stack-sm">
            <h4 className="jobs-detail__group">{t(`ev.group.${importance}`)}</h4>
            <ul className="jobs-detail__list">
              {items.map((item, index) => (
                <li key={index}>
                  <span>{item.text}</span>
                  {item.status ? (
                    <Badge
                      tone={
                        item.status === "met"
                          ? "success"
                          : item.status === "partial"
                            ? "warning"
                            : "plain"
                      }
                    >
                      {t(`ev.status.${item.status}`)}
                    </Badge>
                  ) : null}
                </li>
              ))}
            </ul>
          </div>
        )
      })}
    </>
  )
}

/**
 * An offer's details, opened from its row: what the role covers, why it fits and the risks (from
 * newrole.it's evaluation, when there is one), the job index's fit lines and reason, the posting.
 */
export function OfferDetail({
  evaluation,
  lines,
  reason,
  url,
  t,
}: {
  evaluation: Evaluation
  /** The job index's fit lines ("ok" for, anything else against) and its reason */
  lines: { kind: string; text: string }[]
  reason: string | null
  url: string
  t: T
}) {
  const evaluated = isEvaluated(evaluation)
  return (
    <div className="jobs-detail">
      <section className="stack-sm">
        <h3 className="jobs-detail__title">{t("jobs.d.role")}</h3>
        {evaluation?.role ? <p>{evaluation.role}</p> : null}
        <Requirements evaluation={evaluation} t={t} />
      </section>
      {evaluated && evaluation ? (
        <>
          <section className="stack-sm">
            <h3 className="jobs-detail__title">{t("jobs.d.strengths")}</h3>
            {evaluation.strengths.length ? (
              <ul className="jobs-detail__list jobs-detail__list--stack">
                {evaluation.strengths.map((strength, index) => (
                  <li key={index}>
                    <strong>{strength.title}</strong>
                    {strength.why ? <span>{strength.why}</span> : null}
                    {strength.evidence ? (
                      <span className="t-sm muted">
                        {t("ev.evidence", { quote: strength.evidence })}
                      </span>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="t-sm muted">{t("jobs.d.strengths.none")}</p>
            )}
          </section>
          <section className="stack-sm">
            <h3 className="jobs-detail__title">{t("jobs.d.risks")}</h3>
            {evaluation.gaps.length ? (
              <ul className="jobs-detail__list">
                {evaluation.gaps.map((gap, index) => (
                  <li key={index}>
                    <span>{gap.text}</span>
                    <Badge tone={gap.level === "minor" ? "plain" : "warning"}>
                      {t(`ev.gap.${gap.level}`)}
                    </Badge>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="t-sm muted">{t("ev.gaps.none")}</p>
            )}
          </section>
        </>
      ) : (
        <p className="t-sm muted jobs-detail__note">{t("jobs.d.notEvaluated")}</p>
      )}
      {lines.length || reason ? (
        <section className="stack-sm">
          <h3 className="jobs-detail__title">{t("jobs.d.lab")}</h3>
          {lines.length ? (
            <ul className="jobs-detail__list">
              {lines.map((line, index) => (
                <li key={index} className={line.kind === "ok" ? "jobs-fit--ok" : "jobs-fit--risk"}>
                  {line.kind === "ok" ? <Check aria-hidden /> : <TriangleAlert aria-hidden />}
                  <span className="sr-only">
                    {t(line.kind === "ok" ? "jobs.r.fit.ok" : "jobs.r.fit.risk")}
                  </span>
                  <span>{line.text}</span>
                </li>
              ))}
            </ul>
          ) : null}
          {reason ? <p className="t-sm muted">{reason}</p> : null}
        </section>
      ) : null}
      <div>
        <ButtonLink href={url} external size="sm" variant="outline">
          {t("os.openPosting")}
        </ButtonLink>
      </div>
    </div>
  )
}
