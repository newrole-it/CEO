"use client"

import { Fragment, useState } from "react"
import {
  ArrowDown,
  ArrowDownUp,
  ArrowUp,
  Check,
  ChevronDown,
  ExternalLink,
  Plus,
  TriangleAlert,
  X,
} from "lucide-react"
import { Button, ButtonLink } from "@newrole/ui/Button"
import { Badge } from "@newrole/ui/primitives"
import { relativeTime } from "@newrole/ui/time"
import { useCopy } from "src/app/i18n/Locale"
import { pluralKind, type CopyKey, type T } from "src/app/i18n/copy"
import { DECISION_KEY, DECISION_TONE } from "src/app/offers/[id]/evaluation/decision"
import type { SearchResultView } from "src/server/offer-search/service"
import {
  addedOf,
  hostPath,
  longDate,
  payText,
  placeText,
  sortRows,
  type Sort,
  type SortKey,
} from "./results"

/** Columns in a row, for the detail row and the group heading that span them all. */
const COLUMNS = 7

const IMPORTANCE = ["required", "preferred", "soft"] as const

export type ResultActions = {
  /** The result whose Add is in flight */
  busy: string | null
  /** The result whose Evaluate is in flight: one at a time, the others wait */
  evaluating: string | null
  /** The search is still running: Evaluate waits until it has finished (the server refuses it) */
  running: boolean
  onAdd: (result: SearchResultView) => void
  /** `next`: the row after it as the table shows it, null for the last one */
  onDismiss: (result: SearchResultView, next: string | null) => void
  onEvaluate: (result: SearchResultView) => void
}

/** Evaluated against the person's data (ok or weaker), as opposed to one the search left for later. */
const isEvaluated = (result: SearchResultView) => result.outcome !== "not-evaluated"

/** The first line for and the first line against: the evaluation's, else the lab's fit lines. */
function fitOf(result: SearchResultView): { ok: string | null; risk: string | null } {
  if (isEvaluated(result)) {
    return { ok: result.strengths[0]?.title ?? null, risk: result.gaps[0]?.text ?? null }
  }
  return {
    ok: result.labLines.find((line) => line.kind === "ok")?.text ?? null,
    risk: result.labLines.find((line) => line.kind !== "ok")?.text ?? null,
  }
}

/** What the role asks for, by importance: required first. */
function Requirements({ result, t }: { result: SearchResultView; t: T }) {
  if (!result.requirements.length) {
    return <p className="t-sm muted">{t("jobs.d.requirements.none")}</p>
  }
  return (
    <>
      {IMPORTANCE.map((importance) => {
        const items = result.requirements.filter((item) => item.importance === importance)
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

/** The expanded row: what the role covers, why it fits, the risks, the lab's view, the posting. */
function Detail({ result, t }: { result: SearchResultView; t: T }) {
  const evaluated = isEvaluated(result)
  return (
    <div className="jobs-detail">
      <section className="stack-sm">
        <h3 className="jobs-detail__title">{t("jobs.d.role")}</h3>
        {result.role ? <p>{result.role}</p> : null}
        <Requirements result={result} t={t} />
      </section>
      {evaluated ? (
        <>
          <section className="stack-sm">
            <h3 className="jobs-detail__title">{t("jobs.d.strengths")}</h3>
            {result.strengths.length ? (
              <ul className="jobs-detail__list jobs-detail__list--stack">
                {result.strengths.map((strength, index) => (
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
            {result.gaps.length ? (
              <ul className="jobs-detail__list">
                {result.gaps.map((gap, index) => (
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
      {result.labLines.length || result.labReason ? (
        <section className="stack-sm">
          <h3 className="jobs-detail__title">{t("jobs.d.lab")}</h3>
          {result.labLines.length ? (
            <ul className="jobs-detail__list">
              {result.labLines.map((line, index) => (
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
          {result.labReason ? <p className="t-sm muted">{result.labReason}</p> : null}
        </section>
      ) : null}
      <div>
        <ButtonLink href={result.url} external size="sm" variant="outline">
          {t("os.openPosting")}
        </ButtonLink>
      </div>
    </div>
  )
}

/**
 * The results as one compact table: evaluated rows first, then the ones "Do oceny" with the lab's
 * score and an "Oceń" button. A row (or its toggle) opens a detail row spanning every column.
 * Ocena, Widełki and Opublikowano sort each group on the client. Buttons that the page focuses
 * after an action carry `data-focus` ("toggle-<id>", "open-<id>").
 */
export function ResultsTable({
  rows,
  pending = [],
  caption,
  payCurrency,
  actions,
}: {
  rows: SearchResultView[]
  pending?: SearchResultView[]
  caption: string
  /** Pay sorts in this currency, a month: the search's own (its minimum pay's currency) */
  payCurrency: string
  actions: ResultActions
}) {
  const { t, locale } = useCopy()
  const [sort, setSort] = useState<Sort | null>(null)
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set())

  const toggle = (id: string) =>
    setOpen((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  const sortBy = (key: SortKey) =>
    setSort((current) =>
      current?.key === key
        ? { key, dir: current.dir === "desc" ? "asc" : "desc" }
        : { key, dir: "desc" }
    )

  const head = (key: SortKey, label: string) => {
    const active = sort?.key === key
    const Icon = !active ? ArrowDownUp : sort.dir === "asc" ? ArrowUp : ArrowDown
    return (
      <th
        scope="col"
        aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}
      >
        <button
          type="button"
          className="jobs-sort"
          onClick={() => sortBy(key)}
          title={t("app.sortBy", { col: label })}
        >
          {label}
          <Icon aria-hidden />
        </button>
      </th>
    )
  }

  const scoreCell = (result: SearchResultView) => {
    if (isEvaluated(result)) {
      return (
        <span className="jobs-score">
          {result.decision ? (
            <Badge tone={DECISION_TONE[result.decision]}>{t(DECISION_KEY[result.decision])}</Badge>
          ) : null}
          {result.score != null ? (
            <span className="jobs-score__n">{t("ev.score.value", { n: result.score })}</span>
          ) : null}
        </span>
      )
    }
    // why Evaluate cannot be used now: the search still runs, or another one is being evaluated
    const why: CopyKey | null = actions.running
      ? "jobs.evaluate.running"
      : actions.evaluating != null && actions.evaluating !== result.id
        ? "jobs.evaluate.wait"
        : null
    const waiting = why != null
    const waitId = `jobs-wait-${result.id}`
    return (
      <span className="jobs-score">
        {result.labScore != null ? (
          <span className="jobs-score__lab" title={t("jobs.r.labScore.tip")}>
            {t("jobs.r.labScore", { n: result.labScore })}
          </span>
        ) : null}
        {result.jobId ? (
          <Button
            size="sm"
            variant="outline"
            loading={actions.evaluating === result.id}
            // focusable while it waits, so the reason reaches a keyboard and a screen reader
            aria-disabled={waiting || undefined}
            aria-describedby={waiting ? waitId : undefined}
            title={why ? t(why) : undefined}
            onClick={() => {
              if (actions.evaluating == null && !actions.running) actions.onEvaluate(result)
            }}
          >
            {t("jobs.evaluate")}
          </Button>
        ) : null}
        {why ? (
          <span id={waitId} className="sr-only">
            {t(why)}
          </span>
        ) : null}
      </span>
    )
  }

  const row = (result: SearchResultView) => {
    const expanded = open.has(result.id)
    const detailId = `jobs-detail-${result.id}`
    const title = result.title ?? hostPath(result.url)
    const pay = payText(result, t, locale)
    const place = placeText(result, t)
    const added = addedOf(result)
    const fit = fitOf(result)
    const isAdded = result.addedAt != null && result.jobId != null
    return (
      <Fragment key={result.id}>
        <tr
          className="jobs-row"
          data-open={expanded || undefined}
          onClick={(event) => {
            // a link, a button or a field in the row does its own thing
            if ((event.target as HTMLElement).closest("a, button, input, select, label")) return
            toggle(result.id)
          }}
        >
          <td className="jobs-cell--score">{scoreCell(result)}</td>
          <th scope="row" className="jobs-cell--role">
            <a className="jobs-title" href={result.url} target="_blank" rel="noopener noreferrer">
              <span>{title}</span>
              <ExternalLink aria-hidden />
              <span className="sr-only">{t("common.newTab")}</span>
            </a>
            <span className="jobs-sub">
              {result.company ? <span>{result.company}</span> : null}
              {result.viaIntermediary ? (
                <Badge tone="plain" tip={t("jobs.r.intermediary.tip")}>
                  {t("jobs.r.intermediary")}
                </Badge>
              ) : null}
              {result.factsByModel ? (
                <Badge tone="plain" tip={t("os.r.byModel.tip")}>
                  {t("os.r.byModel")}
                </Badge>
              ) : null}
            </span>
          </th>
          <td className="jobs-cell--pay">
            {pay ? (
              <span className="jobs-pay">
                <span>{pay}</span>
                {result.payListed ? (
                  <Badge tone="success" tip={t("jobs.r.payListed.tip")}>
                    {t("jobs.r.payListed")}
                  </Badge>
                ) : null}
              </span>
            ) : (
              <span className="subtle">—</span>
            )}
          </td>
          <td className="jobs-cell--place">
            {place ? (
              <span className="jobs-place" title={place}>
                {place}
              </span>
            ) : (
              <span className="subtle">—</span>
            )}
          </td>
          <td
            className="jobs-cell--added"
            title={
              added
                ? t(added.kind === "published" ? "os.r.published" : "jobs.r.firstSeen", {
                    when: longDate(added.at, locale),
                  })
                : undefined
            }
          >
            {added ? relativeTime(added.at, t) : <span className="subtle">—</span>}
          </td>
          <td className="jobs-cell--fit">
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
            {!fit.ok && !fit.risk ? <span className="subtle">—</span> : null}
          </td>
          <td className="jobs-cell--actions">
            <span className="jobs-actions">
              {isAdded ? (
                <ButtonLink
                  href={`/offers/${result.jobId}`}
                  size="sm"
                  variant="outline"
                  data-focus={`open-${result.id}`}
                >
                  {t("os.open")}
                </ButtonLink>
              ) : (
                <>
                  {result.jobId ? (
                    <Button
                      size="sm"
                      variant="primary"
                      icon={<Plus />}
                      loading={actions.busy === result.id}
                      disabled={actions.busy != null && actions.busy !== result.id}
                      onClick={() => actions.onAdd(result)}
                    >
                      {t("os.add")}
                    </Button>
                  ) : null}
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={<X />}
                    disabled={actions.busy === result.id}
                    onClick={() => dismiss(result)}
                  >
                    {t("os.dismiss")}
                  </Button>
                </>
              )}
              <Button
                size="sm"
                variant="ghost"
                iconOnly
                className="jobs-toggle"
                data-focus={`toggle-${result.id}`}
                aria-expanded={expanded}
                aria-controls={detailId}
                aria-label={t(expanded ? "jobs.r.collapse" : "jobs.r.expand", { title })}
                icon={<ChevronDown />}
                onClick={() => toggle(result.id)}
              />
            </span>
          </td>
        </tr>
        <tr id={detailId} className="jobs-detail-row" hidden={!expanded}>
          <td colSpan={COLUMNS}>{expanded ? <Detail result={result} t={t} /> : null}</td>
        </tr>
      </Fragment>
    )
  }

  const evaluated = sortRows(rows, sort, payCurrency)
  const later = sortRows(pending, sort, payCurrency)

  /** The row leaves at once (the page hides it); the page focuses the next row, named here. */
  function dismiss(result: SearchResultView) {
    const order = [...evaluated, ...later].map((row) => row.id)
    actions.onDismiss(result, order[order.indexOf(result.id) + 1] ?? null)
  }

  return (
    <div className="jobs-table-wrap">
      <table className="table jobs-table">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr>
            {head("score", t("jobs.col.score"))}
            <th scope="col">{t("jobs.col.role")}</th>
            {head("pay", t("jobs.col.pay"))}
            <th scope="col">{t("jobs.col.place")}</th>
            {head("date", t("jobs.col.published"))}
            <th scope="col">{t("jobs.col.fit")}</th>
            <th scope="col">
              <span className="sr-only">{t("jobs.col.actions")}</span>
            </th>
          </tr>
        </thead>
        {evaluated.length ? <tbody>{evaluated.map(row)}</tbody> : null}
        {later.length ? (
          <tbody className="jobs-pending">
            <tr className="jobs-group">
              <th scope="rowgroup" colSpan={COLUMNS}>
                <span className="jobs-group__title">
                  {t(`jobs.group.pending.${pluralKind(later.length, locale)}`, {
                    n: later.length,
                  })}
                </span>
                <span className="t-sm muted">{t("jobs.group.pending.sub")}</span>
              </th>
            </tr>
            {later.map(row)}
          </tbody>
        ) : null}
      </table>
    </div>
  )
}
