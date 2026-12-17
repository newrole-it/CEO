"use client"

import { useId } from "react"
import { Check, ChevronDown, ExternalLink, Plus, Sparkles, X } from "lucide-react"
import { Button, ButtonLink } from "@newrole/ui/Button"
import { Badge } from "@newrole/ui/primitives"
import { relativeTime } from "@newrole/ui/time"
import { useCopy } from "src/app/i18n/Locale"
import type { CopyKey, T } from "src/app/i18n/copy"
import { DECISION_KEY, DECISION_TONE } from "src/app/offers/[id]/evaluation/decision"
import type { ListingRow } from "src/server/offer-search/listing"
import { OfferDetail } from "./OfferDetail"
import { addedOf, longDate, payText } from "./results"

const BANDS = ["strong", "good", "weak"] as const
const UNREAD_REASONS = ["unreadable", "link-only", "partial"] as const
const WORK_MODES = ["remote", "hybrid", "onsite"] as const

const oneOf = <V extends string>(values: readonly V[], value: unknown): V | null =>
  values.find((candidate) => candidate === value) ?? null

/** Evaluated against the person's data: "ok", or "weaker" (a skip). */
const isEvaluated = (row: ListingRow) =>
  row.evaluation?.outcome === "ok" || row.evaluation?.outcome === "weaker"

/** The first line for and the first line against: the evaluation's, else the job index's. */
function fitOf(row: ListingRow): { ok: string | null; risk: string | null } {
  if (isEvaluated(row) && row.evaluation) {
    return {
      ok: row.evaluation.strengths[0]?.title ?? null,
      risk: row.evaluation.gaps[0]?.text ?? null,
    }
  }
  return {
    ok: row.lines.find((line) => line.kind === "ok")?.text ?? null,
    risk: row.lines.find((line) => line.kind !== "ok")?.text ?? null,
  }
}

/** "Warszawa · Hybrydowo": the place as the posting names it and the work mode; null for neither. */
function placeOf(row: ListingRow, t: T): string | null {
  const place = row.location?.trim() || null
  const code = oneOf(WORK_MODES, row.workMode)
  const mode = code ? t(`os.f.workMode.${code}`) : null
  if (place && mode) return t("jobs.r.place", { place, mode })
  return place ?? mode
}

export type RowActions = {
  /** The row (by url) whose Add is in flight */
  busy: string | null
  /** The row whose "Oceń" is in flight: one at a time, the others wait */
  evaluating: string | null
  onAdd: (row: ListingRow) => void
  onDismiss: (row: ListingRow) => void
  onEvaluate: (row: ListingRow) => void
}

/**
 * One offer on the listing: title (the posting, in a new tab), company, place and work mode, pay
 * (marked when the posting states it), when it was published, the job index's fit and its best
 * line and main risk, newrole.it's evaluation when there is one; Dodaj, Odrzuć and Oceń. A click on
 * the row (or its toggle) opens the details. Buttons the page focuses after an action carry
 * `data-focus` ("toggle-<id>", "open-<id>", ./focus).
 */
export function OfferRow({
  row,
  jobId,
  open,
  onToggle,
  actions,
}: {
  row: ListingRow
  /** The offer in the person's Offers, once added here */
  jobId: string | null
  open: boolean
  onToggle: () => void
  actions: RowActions
}) {
  const { t, locale } = useCopy()
  const detailId = useId()
  const evaluation = row.evaluation
  const evaluated = isEvaluated(row)
  const band = oneOf(BANDS, row.band)
  const pay = payText(row, t, locale)
  const place = placeOf(row, t)
  const added = addedOf(row)
  const fit = fitOf(row)
  const unread =
    evaluation?.outcome === "unreadable"
      ? (oneOf(UNREAD_REASONS, evaluation.reason) ?? "unreadable")
      : null
  // why "Oceń" cannot be used now: another offer is being evaluated
  const why: CopyKey | null =
    actions.evaluating != null && actions.evaluating !== row.url ? "jobs.evaluate.wait" : null
  const waitId = `${detailId}-wait`

  return (
    <li
      className="card listing-row"
      data-open={open || undefined}
      onClick={(event) => {
        // a link, a button or a field in the row does its own thing
        if ((event.target as HTMLElement).closest("a, button, input, select, label")) return
        onToggle()
      }}
    >
      <div className="listing-row__main">
        <div className="listing-row__head">
          <a
            className="jobs-title listing-row__title"
            href={row.url}
            target="_blank"
            rel="noopener noreferrer"
          >
            <span>{row.title}</span>
            <ExternalLink aria-hidden />
            <span className="sr-only">{t("common.newTab")}</span>
          </a>
          <span className="jobs-score">
            {band ? (
              <Badge tone={band === "weak" ? "plain" : "primary"} tip={t("jobs.band.tip")}>
                {t(`jobs.band.${band}`)}
              </Badge>
            ) : null}
            <span className="jobs-score__lab">
              {t("ev.score.value", { n: Math.round(row.score) })}
            </span>
          </span>
        </div>

        <ul className="offer-item__meta" role="list">
          <li className="listing-row__company">
            <span>{row.company}</span>
            {row.viaIntermediary ? (
              <Badge tone="plain" tip={t("jobs.r.intermediary.tip")}>
                {t("jobs.r.intermediary")}
              </Badge>
            ) : null}
          </li>
          {place ? <li>{place}</li> : null}
          {pay ? (
            <li className="jobs-pay">
              <span>{pay}</span>
              {row.payListed ? (
                <Badge tone="success" tip={t("jobs.r.payListed.tip")}>
                  {t("jobs.r.payListed")}
                </Badge>
              ) : null}
            </li>
          ) : null}
          {added ? (
            <li
              title={t(added.kind === "published" ? "os.r.published" : "jobs.r.firstSeen", {
                when: longDate(added.at, locale),
              })}
            >
              {relativeTime(added.at, t)}
            </li>
          ) : null}
        </ul>

        {fit.ok || fit.risk ? (
          <div className="listing-row__fit">
            {fit.ok ? (
              <span className="jobs-fit jobs-fit--ok" title={fit.ok}>
                <Check aria-hidden />
                <span className="sr-only">{t("jobs.r.fit.ok")}</span>
                <span className="jobs-fit__text">{fit.ok}</span>
              </span>
            ) : null}
            {fit.risk ? (
              <span className="jobs-fit jobs-fit--risk" title={fit.risk}>
                <X aria-hidden />
                <span className="sr-only">{t("jobs.r.fit.risk")}</span>
                <span className="jobs-fit__text">{fit.risk}</span>
              </span>
            ) : null}
          </div>
        ) : null}
      </div>

      <div className="listing-row__side">
        {evaluated && evaluation?.decision ? (
          <span className="jobs-score">
            <Badge tone={DECISION_TONE[evaluation.decision]}>
              {t(DECISION_KEY[evaluation.decision])}
            </Badge>
            {evaluation.score != null ? (
              <span className="jobs-score__n">{t("ev.score.value", { n: evaluation.score })}</span>
            ) : null}
          </span>
        ) : null}
        {unread ? (
          <Badge tone="plain" tip={t(`os.unread.${unread}`)}>
            {t("jobs.r.unread")}
          </Badge>
        ) : null}

        <span className="jobs-actions">
          {jobId ? (
            <ButtonLink
              href={`/offers/${jobId}`}
              size="sm"
              variant="outline"
              data-focus={`open-${row.id}`}
            >
              {t("os.open")}
            </ButtonLink>
          ) : (
            <>
              <Button
                size="sm"
                variant="primary"
                icon={<Plus />}
                loading={actions.busy === row.url}
                disabled={actions.busy != null && actions.busy !== row.url}
                onClick={() => actions.onAdd(row)}
              >
                {t("os.add")}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                icon={<X />}
                disabled={actions.busy === row.url}
                onClick={() => actions.onDismiss(row)}
              >
                {t("os.dismiss")}
              </Button>
              {!evaluated ? (
                <Button
                  size="sm"
                  variant="outline"
                  icon={<Sparkles />}
                  loading={actions.evaluating === row.url}
                  // focusable while it waits, so the reason reaches a keyboard and a screen reader
                  aria-disabled={why != null || undefined}
                  aria-describedby={why ? waitId : undefined}
                  title={why ? t(why) : undefined}
                  onClick={() => {
                    if (actions.evaluating == null) actions.onEvaluate(row)
                  }}
                >
                  {t("jobs.evaluate")}
                </Button>
              ) : null}
            </>
          )}
          <Button
            size="sm"
            variant="ghost"
            iconOnly
            className="jobs-toggle"
            data-focus={`toggle-${row.id}`}
            aria-expanded={open}
            aria-controls={detailId}
            aria-label={t(open ? "jobs.r.collapse" : "jobs.r.expand", { title: row.title })}
            icon={<ChevronDown />}
            onClick={onToggle}
          />
        </span>
        {why ? (
          <span id={waitId} className="sr-only">
            {t(why)}
          </span>
        ) : null}
      </div>

      <div id={detailId} className="listing-row__detail" hidden={!open}>
        {open ? (
          <OfferDetail
            evaluation={evaluation}
            lines={row.lines}
            reason={row.reason}
            url={row.url}
            t={t}
          />
        ) : null}
      </div>
    </li>
  )
}
