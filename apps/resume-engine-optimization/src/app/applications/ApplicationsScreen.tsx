"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useRouter } from "next/navigation"
import { invoke } from "src/app/rpc"
import {
  ChartNoAxesColumn,
  ClipboardList,
  Download,
  ExternalLink,
  FileSpreadsheet,
  Search,
  Upload,
} from "lucide-react"
import { useCopy } from "src/app/i18n/Locale"
import { numberFormat, pluralKind, type CopyKey } from "src/app/i18n/copy"
import { Button, ButtonLink, buttonClass } from "@newrole/ui/Button"
import { useToast } from "@newrole/ui/interactive"
import { EmptyState } from "@newrole/ui/primitives"
import { computeStats, matchesQuery, nextClosedAtStage } from "src/server/applications/logic"
import { coldOpen, SECTIONS, sectionRows, splitSettled } from "src/server/applications/sections"
import { statusLabel, type ApplicationStatus } from "src/shared/applications"
import updateApplication from "./mutations/updateApplication"
import importApplicationsCsv from "./mutations/importApplicationsCsv"
import { ApplicationDrawer } from "./ApplicationDrawer"
import { MailInbox } from "./MailInbox"
import {
  ApplicationTable,
  compareBy,
  defaultOrder,
  type Sort,
  type SortKey,
} from "./ApplicationTable"
import { GROUPS, inGroup, sourceKey, toRow, type AppGroup, type AppRow } from "./rows"
import type { MatchScore } from "src/server/cv/match-rounds"
import type { OfferRow } from "src/server/offers/service"
import { AddOffer } from "src/app/offers/AddOffer"
import { OfferList } from "src/app/offers/OfferList"
import createApplication from "./mutations/createApplication"

export function ApplicationsScreen({
  signedIn,
  initialRows,
  contacts,
  initialGroup,
  initialOpenId,
  sheetUrl,
  matches,
  offers,
  addUrl,
}: {
  signedIn: boolean
  initialRows: AppRow[]
  /** When each application last had a note or a mail (ISO), by its id; read when the page loads */
  contacts: Record<string, string>
  /** The offers the person keeps and has not applied to yet, newest first: "Do wysłania" */
  offers: OfferRow[]
  /** A link for "Dodaj ofertę" to read at once (?add=, from the extension) */
  addUrl: string | null
  /** The newest match score of the CV written for each offer, by the offer's id */
  matches: Record<string, MatchScore>
  initialGroup: AppGroup
  initialOpenId: string | null
  /** The connected Google Sheet, when the person saved its link in Settings */
  sheetUrl: string | null
}) {
  const { t, locale } = useCopy()
  const toast = useToast()
  const router = useRouter()
  const [rows, setRows] = useState(initialRows)
  const [applying, setApplying] = useState<string | null>(null)
  const [group, setGroup] = useState<AppGroup>(initialGroup)
  const [q, setQ] = useState("")
  const [sort, setSort] = useState<Sort | null>(null)
  const [coldOpened, setColdOpened] = useState(false)
  const [openId, setOpenId] = useState<string | null>(initialOpenId)
  const [revision, setRevision] = useState(0)
  const [importing, setImporting] = useState(false)
  const csvInput = useRef<HTMLInputElement>(null)
  const pushed = useRef(false)
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([])

  useEffect(() => {
    const onPop = () => {
      pushed.current = false
      setOpenId(new URLSearchParams(window.location.search).get("id"))
    }
    window.addEventListener("popstate", onPop)
    return () => window.removeEventListener("popstate", onPop)
  }, [])

  const setParam = useCallback((name: string, value: string | null, push = false) => {
    const url = new URL(window.location.href)
    if (value) url.searchParams.set(name, value)
    else url.searchParams.delete(name)
    if (push) window.history.pushState(null, "", url)
    else window.history.replaceState(null, "", url)
  }, [])

  const open = useCallback(
    (id: string) => {
      setOpenId(id)
      const already = new URLSearchParams(window.location.search).get("id")
      setParam("id", id, !already)
      if (!already) pushed.current = true
    },
    [setParam]
  )

  async function importFile(file: File) {
    setImporting(true)
    try {
      const result = await invoke(importApplicationsCsv, { text: await file.text() })
      if (result.error || !result.applications) {
        toast.show({ message: t("app.import.columns"), tone: "danger", duration: 8000 })
        return
      }
      setRows(result.applications.map(toRow))
      toast.show({
        message: t("app.import.done", { created: result.created, skipped: result.skipped }),
      })
    } catch {
      toast.show({ message: t("app.import.failed"), tone: "danger" })
    } finally {
      setImporting(false)
      if (csvInput.current) csvInput.current.value = ""
    }
  }

  const close = useCallback(() => {
    setOpenId(null)
    if (pushed.current) {
      pushed.current = false
      window.history.back()
    } else {
      setParam("id", null)
    }
  }, [setParam])

  const replace = useCallback((row: AppRow) => {
    setRows((current) => current.map((item) => (item.id === row.id ? row : item)))
  }, [])

  const changeStatus = useCallback(
    async (row: AppRow, status: ApplicationStatus, stageNote?: string | null) => {
      if (status === row.status) return
      replace({
        ...row,
        status,
        stageNote: stageNote ?? null,
        statusChangedAt: new Date().toISOString(),
        closedAtStage: nextClosedAtStage(row.status, row.closedAtStage, status),
      })
      try {
        const view = await invoke(updateApplication, {
          id: row.id,
          status,
          stageNote: stageNote ?? null,
        })
        const saved = toRow(view)
        replace(saved)
        setRevision((value) => value + 1)
        toast.show({
          message: t("app.toast.status", {
            company: row.company,
            status: statusLabel(status, locale),
          }),
          action: {
            label: t("act.undo"),
            onClick: () => void changeStatus(saved, row.status, row.stageNote),
          },
        })
      } catch {
        replace(row)
        toast.show({ message: t("app.err.save"), tone: "danger" })
      }
    },
    [locale, replace, t, toast]
  )

  /** "Aplikowano" on an offer in "Do wysłania": it becomes an application and moves on. */
  async function markApplied(offer: OfferRow) {
    setApplying(offer.jobId)
    try {
      const result = await invoke(createApplication, {
        jobId: offer.jobId,
        url: offer.url,
        company: offer.company,
        title: offer.title,
        location: offer.location,
        status: "APPLIED",
      })
      const row = toRow(result.application)
      setRows((current) => [row, ...current.filter((item) => item.id !== row.id)])
      toast.show({ message: t("app.toast.added", { company: row.company, title: row.title }) })
      // the server's list of offers to apply to no longer has this one
      router.refresh()
    } catch {
      toast.show({ message: t("app.err.save"), tone: "danger" })
    } finally {
      setApplying(null)
    }
  }

  const todo = useMemo(
    () => offers.filter((offer) => !rows.some((row) => row.jobId === offer.jobId)),
    [offers, rows]
  )

  const stats = useMemo(
    () =>
      computeStats(
        rows.map((row) => ({
          status: row.status,
          closedAtStage: row.closedAtStage,
          nextStepAt: row.nextStepAt ? new Date(row.nextStepAt) : null,
        })),
        new Date()
      ),
    [rows]
  )

  const counts = useMemo(
    () =>
      Object.fromEntries(
        GROUPS.map((value) => [
          value,
          value === "todo" ? todo.length : rows.filter((row) => inGroup(row.status, value)).length,
        ])
      ),
    [rows, todo]
  ) as Record<AppGroup, number>

  const visibleOffers = useMemo(() => todo.filter((offer) => matchesQuery(offer, q)), [todo, q])

  const visible = useMemo(() => {
    const filtered = rows.filter((row) => inGroup(row.status, group) && matchesQuery(row, q))
    const label = (row: AppRow) => t(sourceKey(row.source))
    return filtered.sort(sort ? compareBy(sort, locale, label) : defaultOrder)
  }, [rows, group, q, sort, locale, t])

  /** "Aktywne" in sections; a sort by a column orders the rows inside each of them. */
  const sections = useMemo(() => {
    if (group !== "active") return null
    const out = sectionRows(visible, contacts, new Date())
    if (!sort) return out
    const position = new Map(visible.map((row, index) => [row.id, index]))
    for (const section of SECTIONS) {
      out[section].sort((a, b) => (position.get(a.row.id) ?? 0) - (position.get(b.row.id) ?? 0))
    }
    return out
  }, [group, visible, contacts, sort])

  /** Every application silent past the limit becomes "Brak odpowiedzi", after a yes. */
  async function closeCold() {
    const cold = sections?.cold.map((placed) => placed.row) ?? []
    if (!cold.length) return
    const status = statusLabel("GHOSTED", locale)
    const many = pluralKind(cold.length, locale)
    const question = t(`app.sec.closeAll.confirm.${many}` as CopyKey, { n: cold.length, status })
    if (!window.confirm(question)) return
    const ids = new Set(cold.map((row) => row.id))
    const at = new Date().toISOString()
    setRows((current) =>
      current.map((row) =>
        ids.has(row.id)
          ? {
              ...row,
              status: "GHOSTED",
              stageNote: null,
              statusChangedAt: at,
              closedAtStage: nextClosedAtStage(row.status, row.closedAtStage, "GHOSTED"),
            }
          : row
      )
    )
    const results = await Promise.allSettled(
      cold.map((row) =>
        invoke(updateApplication, { id: row.id, status: "GHOSTED", stageNote: null })
      )
    )
    const { done, failed } = splitSettled(cold, results)
    for (const result of results) if (result.status === "fulfilled") replace(toRow(result.value))
    failed.forEach(replace)
    setRevision((value) => value + 1)
    if (failed.length) {
      toast.show({
        message: t("app.sec.closeAll.partial", { done: done.length, all: cold.length }),
        tone: "danger",
        duration: 8000,
        ...(done.length
          ? { action: { label: t("act.undo"), onClick: () => void reopen(done) } }
          : {}),
      })
      return
    }
    toast.show({
      message: t(`app.sec.closeAll.done.${many}` as CopyKey, { n: done.length, status }),
      action: { label: t("act.undo"), onClick: () => void reopen(done) },
    })
  }

  /** Undo of closeCold: the applications go back to "Aplikowano". */
  async function reopen(closed: AppRow[]) {
    const results = await Promise.allSettled(
      closed.map((row) =>
        invoke(updateApplication, { id: row.id, status: "APPLIED", stageNote: row.stageNote })
      )
    )
    for (const result of results) if (result.status === "fulfilled") replace(toRow(result.value))
    setRevision((value) => value + 1)
    if (results.some((result) => result.status === "rejected")) {
      toast.show({ message: t("app.err.save"), tone: "danger" })
    }
  }

  function onSort(key: SortKey) {
    setSort((current) =>
      current?.key === key
        ? { key, dir: current.dir === "asc" ? "desc" : "asc" }
        : { key, dir: "asc" }
    )
  }

  function pickGroup(next: AppGroup) {
    setGroup(next)
    setParam("group", next === "active" ? null : next)
  }

  const nf = numberFormat(locale)
  const openRow = rows.find((row) => row.id === openId) ?? null
  const groupKey: Record<AppGroup, CopyKey> = {
    todo: "app.filter.todo",
    active: "app.filter.active",
    all: "app.filter.all",
    closed: "app.filter.closed",
    rejected: "app.filter.rejected",
  }

  return (
    <div className="stack-lg apps-page">
      <div className="apps-head">
        <header className="page-head">
          <h1 className="t-h1">{t("app.title")}</h1>
          <p>{t("app.sub")}</p>
        </header>
        {signedIn ? (
          <div className="apps-head__actions">
            {rows.length ? (
              <ButtonLink
                href="/applications/stats"
                variant="outline"
                icon={<ChartNoAxesColumn aria-hidden />}
              >
                {t("stx.open")}
              </ButtonLink>
            ) : null}
            <Button
              variant="outline"
              icon={<Upload aria-hidden />}
              loading={importing}
              onClick={() => csvInput.current?.click()}
            >
              {t("app.import")}
            </Button>
            <input
              ref={csvInput}
              type="file"
              accept=".csv,text/csv"
              hidden
              onChange={(event) => {
                const file = event.target.files?.[0]
                if (file) void importFile(file)
              }}
            />
            {rows.length ? (
              <a
                href="/applications/export"
                className={buttonClass({ variant: "outline" })}
                download
              >
                <Download aria-hidden />
                {t("app.export")}
              </a>
            ) : null}
            {sheetUrl ? (
              <ButtonLink
                href={sheetUrl}
                external
                variant="outline"
                icon={<FileSpreadsheet aria-hidden />}
                iconRight={<ExternalLink aria-hidden />}
              >
                {t("sheet.open")}
              </ButtonLink>
            ) : null}
          </div>
        ) : null}
      </div>

      {signedIn ? (
        <MailInbox
          onChanged={(view) => {
            const row = toRow(view)
            setRows((current) =>
              current.some((item) => item.id === row.id)
                ? current.map((item) => (item.id === row.id ? row : item))
                : [row, ...current]
            )
            setRevision((value) => value + 1)
          }}
        />
      ) : null}

      {!signedIn ? (
        <EmptyState
          icon={<ClipboardList />}
          title={t("app.empty.title")}
          body={`${t("app.empty.body")} ${t("app.signIn")}`}
        >
          <ButtonLink href="/settings#st-extension" variant="outline">
            {t("app.empty.extension")}
          </ButtonLink>
        </EmptyState>
      ) : (
        <>
          {rows.length ? (
            <dl className="apps-stats" aria-label={t("app.stats.label")}>
              <div className="card">
                <dt>{t("app.stats.active")}</dt>
                <dd>{nf.format(stats.active)}</dd>
              </div>
              <div className="card">
                <dt>{t("app.stats.interviewing")}</dt>
                <dd>{nf.format(stats.interviewing)}</dd>
              </div>
              <div className="card">
                <dt>{t("app.stats.offers")}</dt>
                <dd>{nf.format(stats.offers)}</dd>
              </div>
              <div className="card">
                <dt>{t("app.stats.rejected")}</dt>
                <dd>{nf.format(stats.rejected)}</dd>
              </div>
              <div className="card">
                <dt>{t("app.stats.response")}</dt>
                <dd>
                  {stats.responseRate == null ? "—" : `${Math.round(stats.responseRate * 100)}%`}
                </dd>
              </div>
            </dl>
          ) : null}

          <div className="stack">
            <div className="apps-toolbar">
              <div className="tabs" role="tablist" aria-label={t("app.filter.label")}>
                {GROUPS.map((value, index) => (
                  <button
                    key={value}
                    ref={(node) => {
                      tabRefs.current[index] = node
                    }}
                    type="button"
                    role="tab"
                    className="tab"
                    aria-selected={group === value}
                    aria-controls="apps-list"
                    tabIndex={group === value ? 0 : -1}
                    onClick={() => pickGroup(value)}
                    onKeyDown={(event) => {
                      const step =
                        event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0
                      if (!step) return
                      event.preventDefault()
                      const next = (index + step + GROUPS.length) % GROUPS.length
                      pickGroup(GROUPS[next])
                      tabRefs.current[next]?.focus()
                    }}
                  >
                    {t(groupKey[value])}
                    {counts[value] ? <span className="badge num">{counts[value]}</span> : null}
                  </button>
                ))}
              </div>
              <div className="input-affix input-affix--icon apps-search">
                <Search className="input-affix__icon" aria-hidden />
                <input
                  className="input"
                  type="search"
                  value={q}
                  onChange={(event) => setQ(event.target.value)}
                  placeholder={t("app.search")}
                  aria-label={t("app.search")}
                />
              </div>
            </div>

            {group === "todo" ? (
              <div id="apps-list" role="tabpanel" aria-label={t("app.filter.todo")}>
                <div className="stack-lg">
                  <p className="muted">{t("app.todo.sub")}</p>
                  <AddOffer
                    autoFocus={todo.length === 0 && rows.length === 0}
                    initialUrl={addUrl}
                  />
                  {todo.length && !visibleOffers.length ? (
                    <div className="card card--quiet card--pad stack-sm">
                      <p className="muted">{t("app.empty.search", { q: q.trim() })}</p>
                      <div>
                        <Button size="sm" variant="ghost" onClick={() => setQ("")}>
                          {t("app.clearSearch")}
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <OfferList
                      offers={visibleOffers}
                      applying={applying}
                      onApplied={(offer) => void markApplied(offer)}
                    />
                  )}
                </div>
              </div>
            ) : null}

            {group === "todo" ? null : stats.overdue ? (
              <p className="t-sm" style={{ color: "var(--danger)", fontWeight: 600 }}>
                {t("app.stats.overdue", { n: stats.overdue })}
              </p>
            ) : null}

            {group === "todo" ? null : visible.length ? (
              <div role="tabpanel" aria-label={t(groupKey[group])}>
                <ApplicationTable
                  listId="apps-list"
                  rows={visible}
                  sort={sort}
                  onSort={onSort}
                  openId={openId}
                  onOpen={open}
                  onStatus={(row, status) => void changeStatus(row, status)}
                  matches={matches}
                  sections={sections ?? undefined}
                  coldOpen={coldOpen(coldOpened, q, sections?.cold.length ?? 0)}
                  onToggleCold={() => setColdOpened((value) => !value)}
                  onCloseCold={() => void closeCold()}
                />
              </div>
            ) : (
              <div id="apps-list" role="tabpanel" className="card card--quiet card--pad stack-sm">
                <p className="muted">
                  {q.trim() ? t("app.empty.search", { q: q.trim() }) : t("app.empty.filter")}
                </p>
                {q.trim() ? (
                  <div>
                    <Button size="sm" variant="ghost" onClick={() => setQ("")}>
                      {t("app.clearSearch")}
                    </Button>
                  </div>
                ) : null}
              </div>
            )}
          </div>
        </>
      )}

      <ApplicationDrawer
        id={openId}
        row={openRow}
        revision={revision}
        onClose={close}
        onSaved={(view) => replace(toRow(view))}
        onStatus={(row, status, stageNote) => changeStatus(row, status, stageNote)}
        onDeleted={(id) => {
          setRows((current) => current.filter((row) => row.id !== id))
          close()
          toast.show({ message: t("app.toast.deleted") })
        }}
      />
    </div>
  )
}
