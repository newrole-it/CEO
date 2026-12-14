"use client"

import Link from "next/link"
import { ArrowDownUp, ArrowDown, ArrowUp, ExternalLink, Gauge } from "lucide-react"
import { useCopy } from "src/app/i18n/Locale"
import { pluralKind, type CopyKey } from "src/app/i18n/copy"
import { CompanyInitial } from "@newrole/ui/primitives"
import { cx } from "@newrole/ui/cx"
import { Button } from "@newrole/ui/Button"
import {
  APPLICATION_STATUSES,
  listRank,
  isActiveStatus,
  STAGE_RECORDING_STATUSES,
  statusLabel,
  type ApplicationStatus,
} from "src/shared/applications"
import {
  dayLabel,
  daysCountLabel,
  daysLabel,
  daysSince,
  isOverdue,
  longDate,
  sourceKey,
  type AppRow,
} from "./rows"
import { COLD_AFTER_DAYS } from "src/server/applications/followups"
import { SECTIONS, type Placed, type Section } from "src/server/applications/sections"
import { StatusSelect } from "./StatusSelect"
import type { MatchScore } from "src/server/cv/match-rounds"

export type SortKey =
  "company" | "title" | "status" | "inStage" | "applied" | "stated" | "next" | "source"
export type Sort = { key: SortKey; dir: "asc" | "desc" }

/** The funnel order, for a sort by the status column. */
const rank = (status: string) => (APPLICATION_STATUSES as readonly string[]).indexOf(status)

/** Later stages first, then applied, then closed; newest first inside (same as the sheet). */
export function defaultOrder(a: AppRow, b: AppRow): number {
  return listRank(a.status) - listRank(b.status) || b.appliedAt.localeCompare(a.appliedAt)
}

export function compareBy(sort: Sort, locale: string, label: (row: AppRow) => string) {
  const sign = sort.dir === "asc" ? 1 : -1
  return (a: AppRow, b: AppRow): number => {
    switch (sort.key) {
      case "company":
      case "title":
        return sign * a[sort.key].localeCompare(b[sort.key], locale, { sensitivity: "base" })
      case "status":
        return sign * (rank(a.status) - rank(b.status))
      case "inStage":
        return sign * (daysSince(a.statusChangedAt) - daysSince(b.statusChangedAt))
      case "applied":
        return sign * a.appliedAt.localeCompare(b.appliedAt)
      case "stated":
        if (!a.statedSalary || !b.statedSalary) return a.statedSalary ? -1 : b.statedSalary ? 1 : 0
        return sign * a.statedSalary.localeCompare(b.statedSalary, locale, { numeric: true })
      case "next":
        if (!a.nextStepAt || !b.nextStepAt) return a.nextStepAt ? -1 : b.nextStepAt ? 1 : 0
        return sign * a.nextStepAt.localeCompare(b.nextStepAt)
      case "source":
        return sign * label(a).localeCompare(label(b), locale)
    }
  }
}

function ClosedAfter({ row }: { row: AppRow }) {
  const { t, locale } = useCopy()
  if (!row.closedAtStage || !(STAGE_RECORDING_STATUSES as readonly string[]).includes(row.status))
    return null
  return (
    <span className="apps-sub">
      {t(`app.closedAfter.${row.status}` as CopyKey, {
        stage: statusLabel(row.closedAtStage, locale),
      })}
    </span>
  )
}

function NextStep({ row }: { row: AppRow }) {
  const { t, locale } = useCopy()
  // A closed application has no next step; what was planned stays in the drawer and the timeline.
  if ((!row.nextStep && !row.nextStepAt) || !isActiveStatus(row.status)) {
    return <span className="subtle">—</span>
  }
  const overdue = isOverdue(row)
  return (
    <span className={cx("apps-next", overdue && "is-overdue")}>
      {row.nextStep ? <span>{row.nextStep}</span> : null}
      {row.nextStepAt ? (
        <span className="apps-next__date">
          {dayLabel(row.nextStepAt, locale)}
          {overdue ? ` · ${t("app.overdue")}` : ""}
        </span>
      ) : null}
    </span>
  )
}

function OfferMeta({ row }: { row: AppRow }) {
  const meta = [row.location, row.salaryText].filter(Boolean).join(" · ")
  return meta ? <span className="apps-sub">{meta}</span> : null
}

/** The match score of the CV written for the offer, linking to its dashboard. */
function MatchLink({ row, match }: { row: AppRow; match: MatchScore | undefined }) {
  const { t } = useCopy()
  if (!row.jobId || !match) return null
  return (
    <Link
      className="apps-match"
      href={`/offers/${row.jobId}/match`}
      onClick={(event) => event.stopPropagation()}
    >
      <Gauge aria-hidden width={14} height={14} />
      {match.score != null ? t("mt.link.score", { n: match.score }) : t("mt.link.none")}
    </Link>
  )
}

function OfferLink({ row }: { row: AppRow }) {
  const { t } = useCopy()
  if (!row.url) return null
  return (
    <a
      className="apps-link"
      href={row.url}
      target="_blank"
      rel="noreferrer noopener"
      aria-label={t("app.openOfferOf", { title: row.title })}
      title={t("app.openOffer")}
      onClick={(event) => event.stopPropagation()}
    >
      <ExternalLink width={18} height={18} aria-hidden />
    </a>
  )
}

/**
 * How long: for an application still waiting for a first reply, the days of silence by the
 * follow-up rule; past that, the days in the stage, with a note when it has gone quiet.
 */
function InStage({ row, placed }: { row: AppRow; placed?: Placed<AppRow> }) {
  const { t, locale } = useCopy()
  if (!placed) return <>{daysLabel(row.statusChangedAt, t)}</>
  const { followup, section } = placed
  if (section !== "progress") return <>{daysCountLabel(followup.daysQuiet, t)}</>
  const quiet = followup.kind === "after-reply" && followup.state !== "waiting"
  return (
    <>
      {daysLabel(row.statusChangedAt, t)}
      {quiet ? (
        <span className="apps-sub">
          {t(`app.badge.quiet.${pluralKind(followup.daysQuiet, locale)}` as CopyKey, {
            n: followup.daysQuiet,
          })}
        </span>
      ) : null}
    </>
  )
}

/** The heading of a section of "Aktywne"; the silent one can be opened and closed in one go. */
function SectionHead({
  section,
  count,
  open,
  onToggle,
  onCloseAll,
}: {
  section: Section
  count: number
  open: boolean
  onToggle?: () => void
  onCloseAll?: () => void
}) {
  const { t, locale } = useCopy()
  return (
    <span className="apps-section__head">
      <span className="apps-section__name">
        {t(`app.sec.${section}` as CopyKey, { n: COLD_AFTER_DAYS })}
      </span>
      <span className="badge num">{count}</span>
      {section === "cold" ? (
        <span className="apps-section__actions">
          <Button size="sm" variant="ghost" aria-expanded={open} onClick={onToggle}>
            {t(open ? "app.sec.hide" : "app.sec.show")}
          </Button>
          <Button size="sm" variant="ghost" onClick={onCloseAll}>
            {t("app.sec.closeAll", { status: statusLabel("GHOSTED", locale) })}
          </Button>
        </span>
      ) : null}
    </span>
  )
}

type Entry = { row: AppRow; placed?: Placed<AppRow> }
type Block = { section: Section | null; entries: Entry[]; open: boolean }

export function ApplicationTable({
  rows,
  sort,
  onSort,
  openId,
  onOpen,
  onStatus,
  listId,
  matches,
  sections,
  coldOpen = false,
  onToggleCold,
  onCloseCold,
}: {
  /** The rows in their order; not read when sections is set */
  rows: AppRow[]
  sort: Sort | null
  onSort: (key: SortKey) => void
  openId: string | null
  onOpen: (id: string) => void
  onStatus: (row: AppRow, status: ApplicationStatus) => void
  listId: string
  /** By the offer's id */
  matches: Record<string, MatchScore>
  /** "Aktywne": the rows by section, each in its order. Without it the list is flat. */
  sections?: Record<Section, Placed<AppRow>[]>
  /** Is the silent section shown open */
  coldOpen?: boolean
  onToggleCold?: () => void
  onCloseCold?: () => void
}) {
  const { t, locale } = useCopy()

  const blocks: Block[] = sections
    ? SECTIONS.filter((section) => sections[section].length).map((section) => ({
        section,
        entries: sections[section].map((placed) => ({ row: placed.row, placed })),
        open: section !== "cold" || coldOpen,
      }))
    : [{ section: null, entries: rows.map((row) => ({ row })), open: true }]

  const sectionHead = (block: Block) =>
    block.section ? (
      <SectionHead
        section={block.section}
        count={block.entries.length}
        open={block.open}
        onToggle={onToggleCold}
        onCloseAll={onCloseCold}
      />
    ) : null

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
          className="apps-sort"
          onClick={() => onSort(key)}
          title={t("app.sortBy", { col: label })}
        >
          {label}
          <Icon aria-hidden />
        </button>
      </th>
    )
  }

  return (
    <div id={listId}>
      <div className="table-wrap apps-desktop">
        <table className="table apps-table">
          <thead>
            <tr>
              {head("company", t("app.col.company"))}
              {head("title", t("app.col.title"))}
              {head("status", t("app.col.status"))}
              {head("inStage", t("app.col.inStage"))}
              {head("applied", t("app.col.applied"))}
              {head("stated", t("app.col.stated"))}
              {head("next", t("app.col.next"))}
              {head("source", t("app.col.source"))}
              <th scope="col">
                <span className="sr-only">{t("app.col.link")}</span>
              </th>
            </tr>
          </thead>
          {blocks.map((block) => (
            <tbody key={block.section ?? "all"}>
              {block.section ? (
                <tr className="apps-section">
                  <th scope="rowgroup" colSpan={9}>
                    {sectionHead(block)}
                  </th>
                </tr>
              ) : null}
              {(block.open ? block.entries : []).map(({ row, placed }) => (
                <tr
                  key={row.id}
                  onClick={() => onOpen(row.id)}
                  aria-current={openId === row.id ? "true" : undefined}
                >
                  <td>
                    <span className="row" style={{ flexWrap: "nowrap", gap: 10 }}>
                      <CompanyInitial name={row.company} />
                      <button
                        type="button"
                        className="apps-open"
                        aria-label={t("app.openDetails", {
                          company: row.company,
                          title: row.title,
                        })}
                        onClick={(event) => {
                          event.stopPropagation()
                          onOpen(row.id)
                        }}
                      >
                        {row.company}
                      </button>
                    </span>
                  </td>
                  <td className="apps-title">
                    {row.title}
                    {row.stageNote ? <span className="apps-sub">{row.stageNote}</span> : null}
                    <OfferMeta row={row} />
                    <MatchLink row={row} match={row.jobId ? matches[row.jobId] : undefined} />
                  </td>
                  <td>
                    <StatusSelect
                      value={row.status}
                      label={t("app.changeStatus", { company: row.company, title: row.title })}
                      onChange={(status) => onStatus(row, status)}
                    />
                    <ClosedAfter row={row} />
                  </td>
                  <td
                    className="num"
                    title={
                      placed && placed.section !== "progress"
                        ? undefined
                        : longDate(row.statusChangedAt, locale)
                    }
                  >
                    <InStage row={row} placed={placed} />
                  </td>
                  <td className="num" title={longDate(row.appliedAt, locale)}>
                    {dayLabel(row.appliedAt, locale)}
                  </td>
                  <td className="apps-stated">
                    {row.statedSalary ?? <span className="subtle">—</span>}
                  </td>
                  <td>
                    <NextStep row={row} />
                  </td>
                  <td>
                    <span className="badge">{t(sourceKey(row.source))}</span>
                  </td>
                  <td>
                    <OfferLink row={row} />
                  </td>
                </tr>
              ))}
            </tbody>
          ))}
        </table>
      </div>

      <ul className="apps-mobile">
        {blocks.flatMap((block) => [
          block.section ? (
            <li key={`head-${block.section}`} className="apps-section">
              {sectionHead(block)}
            </li>
          ) : null,
          ...(block.open ? block.entries : []).map(({ row, placed }) => (
            <li key={row.id} className="card apps-card">
              <CompanyInitial name={row.company} />
              <div className="apps-card__main">
                <button
                  type="button"
                  className="apps-open"
                  aria-label={t("app.openDetails", { company: row.company, title: row.title })}
                  onClick={() => onOpen(row.id)}
                >
                  {row.company}
                </button>
                <span>{row.title}</span>
                <OfferMeta row={row} />
                <MatchLink row={row} match={row.jobId ? matches[row.jobId] : undefined} />
                <span className="apps-card__meta">
                  {t("app.col.applied")} {dayLabel(row.appliedAt, locale)} ·{" "}
                  {t(sourceKey(row.source))}
                </span>
                {row.statedSalary ? (
                  <span className="apps-card__meta">
                    {t("app.col.stated")}: {row.statedSalary}
                  </span>
                ) : null}
              </div>
              <div className="apps-card__row">
                <StatusSelect
                  value={row.status}
                  label={t("app.changeStatus", { company: row.company, title: row.title })}
                  onChange={(status) => onStatus(row, status)}
                />
                <span className="t-sm muted">
                  <InStage row={row} placed={placed} />
                </span>
                <OfferLink row={row} />
              </div>
              {row.stageNote || row.closedAtStage ? (
                <div className="apps-card__next">
                  {row.stageNote ? <span className="apps-sub">{row.stageNote}</span> : null}
                  <ClosedAfter row={row} />
                </div>
              ) : null}
              {(row.nextStep || row.nextStepAt) && isActiveStatus(row.status) ? (
                <div className="apps-card__next">
                  <NextStep row={row} />
                </div>
              ) : null}
            </li>
          )),
        ])}
      </ul>
    </div>
  )
}
