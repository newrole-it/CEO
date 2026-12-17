"use client"

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react"
import { SearchX } from "lucide-react"
import { Button } from "@newrole/ui/Button"
import { useToast } from "@newrole/ui/interactive"
import { Banner, EmptyState } from "@newrole/ui/primitives"
import { useCopy } from "src/app/i18n/Locale"
import { pluralKind, type CopyKey } from "src/app/i18n/copy"
import { invoke } from "src/app/rpc"
import type { ListingResult, ListingRow, ListingView } from "src/server/offer-search/listing"
import type { SearchResultView } from "src/server/offer-search/service"
import type { SearchFilters } from "src/shared/offer-search"
import addListingOffer from "./mutations/addListingOffer"
import browseListing from "./mutations/browseListing"
import dismissListingOffer from "./mutations/dismissListingOffer"
import evaluateListingOffer from "./mutations/evaluateListingOffer"
import evaluateListingTop from "./mutations/evaluateListingTop"
import saveFiltersToProfile from "./mutations/saveFiltersToProfile"
import getListingEvaluations from "./queries/getListingEvaluations"
import { canSaveFilters, draftOf, errorsOf, filtersOf, type Draft } from "./filters-form"
import { FiltersPanel } from "./FiltersPanel"
import { afterAdd, afterDismiss, focusTarget, RESULTS_FOCUS } from "./focus"
import { indexItems, SMALL_INDEX } from "./index-line"
import {
  arrange,
  BROWSE_DELAY_MS,
  createListingState,
  EVALUATE_AFTER_MS,
  evaluatedNote,
  filtersKey,
  listingErrorKey as errorKey,
  page,
  PAGE_SIZE,
  POLL_MS,
} from "./listing-state"
import { OfferRow, type RowActions } from "./OfferRow"
import "./jobs.css"
import "./listing.css"

type List = Extract<ListingResult, { kind: "list" }>

/**
 * Filters as the form gives them back (filtersOf(draftOf(...))): a list item holding a comma comes
 * back as two, so the page compares what it shows with the form in the form's own terms and does
 * not list again on open.
 */
const formKey = (filters: SearchFilters) => filtersKey(filtersOf(draftOf(filters)))

/**
 * "Znajdź pracę" as a listing: the filters on the left (above on a phone), the job index's offers
 * for them on the right, best fit first, there when the page opens. A filter change lists again
 * once the typing stops (BROWSE_DELAY_MS), the previous list dimmed meanwhile; once the filters
 * have stood EVALUATE_AFTER_MS the top of the list is evaluated against the CV in the background,
 * and the page polls the evaluations while that runs. Rows the evaluation finds closed or not
 * fitting leave; Add, Dismiss and "Oceń" act on one row.
 */
export function ListingScreen({ initial }: { initial: ListingView }) {
  const { t, locale } = useCopy()
  const id = useId()
  const toast = useToast()
  const [state] = useState(createListingState)
  const [view, setView] = useState(initial)
  /** The list on screen: kept under an error line, and dimmed while the next one comes */
  const [list, setList] = useState<List | null>(
    initial.result.kind === "list" ? initial.result : null
  )
  const [error, setError] = useState<CopyKey | null>(
    initial.result.kind === "error" ? errorKey(initial.result.code) : null
  )
  const [draft, setDraft] = useState(() => draftOf(initial.filters))
  const [loading, setLoading] = useState(false)
  /** Evaluations known since the list came (polls, "Oceń"), by url, over the rows' own */
  const [byUrl, setByUrl] = useState<Record<string, SearchResultView>>({})
  const [running, setRunning] = useState(false)
  /** Rows off the list on this page: dismissed, or no longer listed by the lab ("not-listed") */
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(() => new Set())
  /** Rows added on this page, by url: their offer's id */
  const [added, setAdded] = useState<ReadonlyMap<string, string>>(() => new Map())
  const [busy, setBusy] = useState<string | null>(null)
  const [evaluating, setEvaluating] = useState<string | null>(null)
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set())
  const [showWeaker, setShowWeaker] = useState(false)
  const [shown, setShown] = useState(PAGE_SIZE)
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [profileFilters, setProfileFilters] = useState(initial.profileFilters)
  const rolesRef = useRef<HTMLInputElement>(null)
  /** The filters last sent to the lab (or listed on open), as the form reads them (formKey) */
  const asked = useRef(formKey(initial.filters))
  /** The view whose evaluation was started, so it is started once per list */
  const kicked = useRef<ListingView | null>(null)
  /** The page's first view came from getListing, which writes nothing: no listing search yet maybe */
  const browsed = useRef(false)
  /** A background run of the person's was already going: start one again once it has ended */
  const again = useRef(false)
  /** What gets the focus once the page has drawn an action's result: data-focus keys (./focus) */
  const focusNext = useRef<string[] | null>(null)

  useEffect(() => {
    const wanted = focusNext.current
    if (!wanted) return
    focusNext.current = null
    focusTarget(document, wanted)?.focus()
  })

  const filters = useMemo(() => filtersOf(draft), [draft])
  const key = filtersKey(filters)
  /** What the schema refuses in the form, worked out from the form itself, so it is never stale */
  const found = useMemo(() => errorsOf(filters, t, locale), [filters, t, locale])
  const errors = found?.fields ?? {}
  const needsRole = view.result.kind === "needs-role"

  /** A new view: its list (or its state) replaces what is shown. */
  const apply = useCallback((next: ListingView) => {
    browsed.current = true
    setView(next)
    setProfileFilters(next.profileFilters)
    setByUrl({})
    setRunning(false)
    setShown(PAGE_SIZE)
    if (next.result.kind === "list") {
      setList(next.result)
      setError(null)
    } else if (next.result.kind === "needs-role") {
      setList(null)
      setError(null)
    } else {
      // the previous list stays, under the error line
      setError(errorKey(next.result.code))
    }
  }, [])

  /** Lists the filters; a reply older than the latest request is dropped. */
  const browse = useCallback(
    async (wanted: SearchFilters, quiet = false) => {
      const request = state.request(wanted)
      if (!quiet) setLoading(true)
      try {
        const reply = await invoke(browseListing, { filters: wanted })
        if (!state.accept(request)) return
        if ("code" in reply) setError(errorKey(reply.code))
        else apply(reply)
      } catch {
        if (state.accept(request) && !quiet) setError("jobs.err.browse")
      } finally {
        if (state.accept(request)) setLoading(false)
      }
    },
    [apply, state]
  )

  // a filter change lists again once the typing stops; filters the schema refuses say why instead
  // (errors, drawn by the panel) and are not listed
  useEffect(() => {
    if (!view.enabled || key === asked.current || found) return
    const timer = setTimeout(() => {
      asked.current = key
      void browse(filters)
    }, BROWSE_DELAY_MS)
    return () => clearTimeout(timer)
  }, [key, filters, found, view.enabled, browse])

  /** The evaluations on the current listing; dropped when the filters changed meanwhile. */
  const refreshEvaluations = useCallback(async () => {
    const at = state.current()
    const reply = await invoke(getListingEvaluations, null)
    if (state.current() !== at || "code" in reply) return null
    setByUrl(reply.byUrl)
    return reply
  }, [state])

  /** Starts the background evaluation of the top of the list. */
  const kick = useCallback(async () => {
    const at = state.current()
    try {
      const reply = await invoke(evaluateListingTop, null)
      if (state.current() !== at) return
      if ("code" in reply) {
        setError(errorKey(reply.code))
        return
      }
      again.current = !reply.started
      setRunning(true)
    } catch {
      // the list stands without the evaluation; "Oceń" still works row by row
    }
  }, [state])

  // once the filters have stood: the top of the list is evaluated, in the background
  useEffect(() => {
    if (!view.enabled || view.result.kind !== "list" || loading) return
    if (key !== formKey(view.filters) || kicked.current === view) return
    const shownView = view
    const timer = setTimeout(() => {
      kicked.current = shownView
      const rows = shownView.result.kind === "list" ? shownView.result.rows : []
      // opened on filters that may not be a listing search yet (getListing writes nothing): they
      // are kept first, quietly, and the view that comes back starts the evaluation
      if (!browsed.current && rows.every((row) => !row.evaluation)) {
        void browse(shownView.filters, true)
        return
      }
      void kick()
    }, EVALUATE_AFTER_MS)
    return () => clearTimeout(timer)
  }, [view, key, loading, browse, kick])

  // while the evaluation runs, its results come in every few seconds
  useEffect(() => {
    if (!running) return
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | undefined
    // the next poll starts only after this one has answered, so replies come back in order
    const poll = async () => {
      try {
        const reply = await refreshEvaluations()
        if (stopped) return
        // the filters changed (their view starts its own evaluation) or the switch went off
        if (!reply) {
          setRunning(false)
          return
        }
        if (!reply.running) {
          if (!again.current) {
            setRunning(false)
            return
          }
          again.current = false
          await kick()
        }
      } catch {
        // a missed poll is retried by the next one
      }
      if (!stopped) timer = setTimeout(() => void poll(), POLL_MS)
    }
    timer = setTimeout(() => void poll(), POLL_MS)
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }, [running, refreshEvaluations, kick])

  // no role and no skill: the fields stay open (also on a phone) and the role field gets the
  // focus, unless the person is typing in another field
  const fieldsOpen = filtersOpen || needsRole
  useEffect(() => {
    if (!needsRole) return
    const active = document.activeElement
    if (active instanceof HTMLElement && active.closest("input, select, textarea")) return
    rolesRef.current?.focus()
  }, [needsRole])

  const change = <K extends keyof Draft>(field: K, value: Draft[K]) =>
    setDraft((current) => ({ ...current, [field]: value }))

  const arranged = list ? arrange(list, byUrl, dismissed) : { rows: [], weaker: [] }
  const all = showWeaker ? [...arranged.rows, ...arranged.weaker] : arranged.rows
  const visible = page(all, shown)

  /** A row the lab no longer lists for these filters ("not-listed") leaves the list on this page. */
  const unlisted = (row: ListingRow) => setDismissed((current) => new Set(current).add(row.url))

  async function add(row: ListingRow) {
    setBusy(row.url)
    try {
      const reply = await invoke(addListingOffer, { url: row.url })
      if ("code" in reply) {
        if (reply.code === "not-listed") {
          focusNext.current = [RESULTS_FOCUS]
          unlisted(row)
        }
        toast.show({ message: t(errorKey(reply.code)), tone: "danger" })
        return
      }
      // the row's Add becomes "Otwórz ofertę"
      focusNext.current = afterAdd(row.id)
      setAdded((current) => new Map(current).set(row.url, reply.jobId))
      toast.show({ message: t("os.addedToast", { company: row.company, title: row.title }) })
    } catch {
      toast.show({ message: t("os.err.add"), tone: "danger" })
      // a posting the live read found closed leaves the list
      void refreshEvaluations().catch(() => undefined)
    } finally {
      setBusy(null)
    }
  }

  async function dismiss(row: ListingRow) {
    const order = visible.rows.map((item) => item.url)
    const next = visible.rows[order.indexOf(row.url) + 1]
    focusNext.current = afterDismiss(next ? next.id : null)
    setDismissed((current) => new Set(current).add(row.url))
    let failed: CopyKey | null = null
    try {
      const reply = await invoke(dismissListingOffer, { url: row.url })
      if ("code" in reply) failed = errorKey(reply.code)
    } catch {
      failed = "os.err.dismiss"
    }
    if (!failed) return
    setDismissed((current) => {
      const rest = new Set(current)
      rest.delete(row.url)
      return rest
    })
    toast.show({ message: t(failed), tone: "danger" })
  }

  /** "Oceń": one at a time (each is a model run); the row moves or leaves once the evaluation is in. */
  async function evaluate(row: ListingRow) {
    if (evaluating) return
    setEvaluating(row.url)
    try {
      const outcome = await invoke(evaluateListingOffer, { url: row.url })
      if (typeof outcome !== "string") {
        if (outcome.code === "not-listed") {
          focusNext.current = [RESULTS_FOCUS]
          unlisted(row)
        }
        toast.show({ message: t(errorKey(outcome.code)), tone: "danger" })
        return
      }
      const reply = await refreshEvaluations()
      const note = evaluatedNote(outcome, reply?.byUrl[row.url]?.reason, showWeaker)
      if (note) {
        toast.show({ message: t(note), tone: outcome === "unreadable" ? "danger" : "default" })
      }
      if (note && outcome !== "unreadable") focusNext.current = [RESULTS_FOCUS]
    } catch {
      toast.show({ message: t("jobs.err.evaluate"), tone: "danger" })
    } finally {
      setEvaluating(null)
    }
  }

  async function save() {
    setSaving(true)
    try {
      await invoke(saveFiltersToProfile, { filters })
      // the profile now proposes these (filtersFromProfile reads back what profilePatch wrote)
      setProfileFilters((current) => ({
        ...current,
        level: filters.level,
        minPay: filters.minPay,
        workMode: filters.workMode,
        places: filters.places,
        relocation: filters.relocation,
      }))
      toast.show({ message: t("jobs.f.saved") })
    } catch {
      toast.show({ message: t("jobs.err.save"), tone: "danger" })
    } finally {
      setSaving(false)
    }
  }

  const actions: RowActions = {
    busy,
    evaluating,
    onAdd: (row) => void add(row),
    onDismiss: (row) => void dismiss(row),
    onEvaluate: (row) => void evaluate(row),
  }

  const toggle = (url: string) =>
    setOpened((current) => {
      const next = new Set(current)
      if (next.has(url)) next.delete(url)
      else next.add(url)
      return next
    })

  const valid = found === null
  const canSave = view.enabled && canSaveFilters(filters, profileFilters, found)
  const canLoadProfile =
    (profileFilters.roles.length > 0 || profileFilters.skills.length > 0) &&
    filtersKey(profileFilters) !== key

  const header = (
    <header className="page-head">
      <h1 className="t-h1">{t("jobs.title")}</h1>
      <p>{t("jobs.sub")}</p>
    </header>
  )

  if (!view.enabled) {
    return (
      <div className="stack-lg listing-page">
        {header}
        <Banner tone="info">
          <p>{t("jobs.err.off")}</p>
        </Banner>
      </div>
    )
  }

  return (
    <div className="stack-lg listing-page">
      {header}
      <div className="listing">
        <FiltersPanel
          id={id}
          draft={draft}
          onChange={change}
          errors={errors}
          open={fieldsOpen}
          onToggle={() => setFiltersOpen(!fieldsOpen)}
          showWeaker={showWeaker}
          onShowWeaker={setShowWeaker}
          canSave={canSave}
          saving={saving}
          onSave={() => void save()}
          canLoadProfile={canLoadProfile}
          onLoadProfile={() => setDraft(draftOf(profileFilters))}
          rolesRef={rolesRef}
        />

        <section
          className="stack listing__list"
          aria-label={t("jobs.table")}
          aria-busy={loading || undefined}
          tabIndex={-1}
          data-focus={RESULTS_FOCUS}
        >
          <div className="stack-sm">
            {/* the one live region for the list's count and its updates */}
            <div role="status" aria-live="polite" className="listing__count">
              {loading ? <span className="sr-only">{t("jobs.updating")}</span> : null}
              {list && !needsRole ? (
                <p className="t-h3">
                  {t(`jobs.count.${pluralKind(all.length, locale)}`, { n: all.length })}
                </p>
              ) : null}
              {running ? <p className="t-sm muted">{t("jobs.evaluating")}</p> : null}
            </div>
            <div className="t-sm muted stack-sm">
              {view.index ? (
                <>
                  <ul className="offer-item__meta" role="list" aria-label={t("jobs.index.label")}>
                    {indexItems(view.index, t, locale).map((item) => (
                      <li key={item.key}>{item.text}</li>
                    ))}
                  </ul>
                  {view.index.activeOffers < SMALL_INDEX ? <p>{t("jobs.index.small")}</p> : null}
                </>
              ) : (
                <p>{t("jobs.index.none")}</p>
              )}
            </div>
          </div>

          {error ? (
            <Banner tone="danger" role="alert">
              <p>{t(error)}</p>
              {valid && !loading ? (
                <p>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      asked.current = key
                      void browse(filters)
                    }}
                  >
                    {t("common.retry")}
                  </Button>
                </p>
              ) : null}
            </Banner>
          ) : null}

          {needsRole ? (
            <p className="listing__prompt">{t("jobs.needsRole")}</p>
          ) : list ? (
            <div
              className={
                loading ? "stack listing__rows listing__rows--stale" : "stack listing__rows"
              }
            >
              {all.length ? (
                <ul className="offer-list" role="list">
                  {visible.rows.map((row, index) => (
                    <ListingItem
                      key={row.url}
                      row={row}
                      weakerStart={showWeaker && index === arranged.rows.length}
                      jobId={
                        added.get(row.url) ??
                        (row.evaluation?.addedAt ? row.evaluation.jobId : null)
                      }
                      open={opened.has(row.url)}
                      onToggle={() => toggle(row.url)}
                      actions={actions}
                    />
                  ))}
                </ul>
              ) : arranged.weaker.length && !showWeaker ? (
                <p className="muted">{t("jobs.empty.weaker")}</p>
              ) : (
                <EmptyState
                  icon={<SearchX />}
                  title={t("jobs.empty.title")}
                  body={t("jobs.empty")}
                />
              )}
              {visible.rest ? (
                <div className="row">
                  <Button variant="outline" onClick={() => setShown((value) => value + PAGE_SIZE)}>
                    {t("jobs.more")}
                  </Button>
                  <span className="t-sm muted">
                    {t("jobs.shown", { shown: visible.rows.length, total: all.length })}
                  </span>
                </div>
              ) : null}
            </div>
          ) : null}
        </section>
      </div>
    </div>
  )
}

/** A row, after the heading of the weaker ones when it is the first of them. */
function ListingItem({
  weakerStart,
  ...props
}: Parameters<typeof OfferRow>[0] & { weakerStart: boolean }) {
  const { t } = useCopy()
  return (
    <>
      {weakerStart ? (
        <li className="listing__group">
          <h3 className="t-h3">{t("jobs.weaker.title")}</h3>
          <p className="t-sm muted">{t("os.weaker.sub")}</p>
        </li>
      ) : null}
      <OfferRow {...props} />
    </>
  )
}
