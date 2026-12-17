"use client"

import type { Ref } from "react"
import { ChevronDown, Save } from "lucide-react"
import { salaryCurrencies, seniorityValues } from "@newrole/profile/schema"
import { Button } from "@newrole/ui/Button"
import { intlLocale } from "@newrole/ui/i18n"
import { Field } from "@newrole/ui/primitives"
import { useCopy } from "src/app/i18n/Locale"
import type { CopyKey, Locale } from "src/app/i18n/copy"
import { PAY_MAX } from "src/shared/offer-search"
import {
  FRESHNESS,
  oneOf,
  WORK_MODES,
  type Draft,
  type FieldErrors,
  type ListField,
} from "./filters-form"

/** The countries the select offers, Poland first; "anywhere" (null) is the empty option. */
const COUNTRIES = ["PL", "DE", "GB", "NL", "ES", "FR", "US"] as const

/** A country's name in the interface language (Intl's region names), else its code. */
function countryName(code: string, locale: Locale): string {
  try {
    return new Intl.DisplayNames([intlLocale(locale)], { type: "region" }).of(code) ?? code
  } catch {
    return code
  }
}

/** The fields the listing's panel shows, with their labels and hints (the rest stay as they are). */
const LIST_FIELDS: Partial<Record<ListField, { label: CopyKey; hint: CopyKey }>> = {
  roles: { label: "os.f.roles", hint: "os.f.listHint" },
  skills: { label: "os.f.skills", hint: "os.f.listHint" },
  places: { label: "jobs.f.places", hint: "jobs.f.places.hint" },
  excluded: { label: "os.f.excluded", hint: "os.f.listHint" },
}

/**
 * The listing's filters, beside the list (above it on a phone, where they fold away). Every change
 * goes straight to the page (ListingScreen), which lists again once the typing stops. "Zapisz w
 * profilu" shows when the profile's fields differ from the profile; "Pokaż słabsze dopasowania"
 * only changes what the page shows.
 */
export function FiltersPanel({
  id,
  draft,
  onChange,
  errors,
  open,
  onToggle,
  showWeaker,
  onShowWeaker,
  canSave,
  saving,
  onSave,
  canLoadProfile,
  onLoadProfile,
  rolesRef,
}: {
  /** A prefix for the fields' ids (useId) */
  id: string
  draft: Draft
  onChange: <K extends keyof Draft>(key: K, value: Draft[K]) => void
  errors: FieldErrors
  /** On a phone: the fields are shown (on a wide screen they always are) */
  open: boolean
  onToggle: () => void
  showWeaker: boolean
  onShowWeaker: (value: boolean) => void
  canSave: boolean
  saving: boolean
  onSave: () => void
  canLoadProfile: boolean
  onLoadProfile: () => void
  rolesRef: Ref<HTMLInputElement>
}) {
  const { t, locale } = useCopy()
  const fieldsId = `${id}-fields`
  // a country the profile proposed outside the short list stays selectable
  const countries: string[] =
    draft.country && !COUNTRIES.some((code) => code === draft.country)
      ? [...COUNTRIES, draft.country]
      : [...COUNTRIES]

  // the error is drawn here, not by Field, so both it and the hint carry an id the input names
  const listField = (field: ListField) => {
    const copy = LIST_FIELDS[field]
    if (!copy) return null
    const error = errors[field]
    const hintId = `${id}-${field}-hint`
    const errorId = `${id}-${field}-error`
    return (
      <Field
        label={t(copy.label)}
        htmlFor={`${id}-${field}`}
        hint={<span id={hintId}>{t(copy.hint)}</span>}
      >
        <input
          id={`${id}-${field}`}
          ref={field === "roles" ? rolesRef : undefined}
          className="input"
          value={draft[field]}
          placeholder={t("os.f.notSet")}
          autoComplete="off"
          aria-describedby={error ? `${errorId} ${hintId}` : hintId}
          aria-invalid={error ? true : undefined}
          onChange={(event) => onChange(field, event.target.value)}
        />
        {error ? (
          <p id={errorId} className="field__error" role="alert">
            {error}
          </p>
        ) : null}
      </Field>
    )
  }

  return (
    <aside className="card card--pad listing-filters" aria-labelledby={`${id}-filters`}>
      <div className="row row--between">
        <h2 id={`${id}-filters`} className="t-h3">
          {t("os.f.title")}
        </h2>
        <Button
          size="sm"
          variant="ghost"
          className="listing-filters__toggle"
          aria-expanded={open}
          aria-controls={fieldsId}
          iconRight={<ChevronDown className={open ? "jobs-chevron--open" : undefined} />}
          onClick={onToggle}
        >
          {t(open ? "jobs.filters.hide" : "jobs.filters.show")}
        </Button>
      </div>

      <div
        id={fieldsId}
        className="stack listing-filters__fields"
        data-collapsed={!open || undefined}
      >
        {listField("roles")}
        {listField("skills")}

        <Field label={t("jobs.f.country")} htmlFor={`${id}-country`}>
          <select
            id={`${id}-country`}
            className="select"
            value={draft.country}
            onChange={(event) => onChange("country", event.target.value)}
          >
            <option value="">{t("jobs.f.country.any")}</option>
            {countries.map((code) => (
              <option key={code} value={code}>
                {countryName(code, locale)}
              </option>
            ))}
          </select>
        </Field>

        <Field label={t("os.f.workMode")} htmlFor={`${id}-workMode`}>
          <select
            id={`${id}-workMode`}
            className="select"
            value={draft.workMode}
            onChange={(event) =>
              onChange("workMode", oneOf(WORK_MODES, event.target.value) ?? "any")
            }
          >
            {WORK_MODES.map((mode) => (
              <option key={mode} value={mode}>
                {t(`os.f.workMode.${mode}`)}
              </option>
            ))}
          </select>
        </Field>

        <div className="stack-sm">
          {listField("places")}
          <label className="check">
            <input
              type="checkbox"
              checked={draft.relocation}
              onChange={(event) => onChange("relocation", event.target.checked)}
            />
            <span>{t("os.f.relocation")}</span>
          </label>
        </div>

        <Field label={t("os.f.level")} htmlFor={`${id}-level`}>
          <select
            id={`${id}-level`}
            className="select"
            value={draft.level}
            onChange={(event) => onChange("level", event.target.value)}
          >
            <option value="">{t("os.f.level.any")}</option>
            {seniorityValues.map((level) => (
              <option key={level} value={level}>
                {t(`sen.${level}`)}
              </option>
            ))}
          </select>
        </Field>

        <fieldset className="stack-sm listing-filters__group">
          <legend className="field__label">{t("os.f.pay")}</legend>
          <div className="listing-filters__pair">
            <Field label={t("os.f.pay.amount")} htmlFor={`${id}-amount`}>
              <input
                id={`${id}-amount`}
                className="input"
                type="number"
                inputMode="numeric"
                min={0}
                max={PAY_MAX}
                value={draft.amount}
                placeholder={t("os.f.notSet")}
                aria-describedby={errors.amount ? `${id}-amount-error` : undefined}
                aria-invalid={errors.amount ? true : undefined}
                onChange={(event) => onChange("amount", event.target.value)}
              />
              {errors.amount ? (
                <p id={`${id}-amount-error`} className="field__error" role="alert">
                  {errors.amount}
                </p>
              ) : null}
            </Field>
            <Field label={t("os.f.pay.currency")} htmlFor={`${id}-currency`}>
              <select
                id={`${id}-currency`}
                className="select"
                value={oneOf(salaryCurrencies, draft.currency) ?? ""}
                onChange={(event) => onChange("currency", event.target.value)}
              >
                <option value="">{t("os.f.notSet")}</option>
                {salaryCurrencies.map((currency) => (
                  <option key={currency} value={currency}>
                    {currency}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <Field label={t("os.f.pay.period")} htmlFor={`${id}-period`}>
            <select
              id={`${id}-period`}
              className="select"
              value={draft.period}
              onChange={(event) =>
                onChange("period", event.target.value === "year" ? "year" : "month")
              }
            >
              <option value="month">{t("os.f.pay.period.month")}</option>
              <option value="year">{t("os.f.pay.period.year")}</option>
            </select>
          </Field>
          <Field label={t("os.f.pay.contract")} htmlFor={`${id}-contract`}>
            <select
              id={`${id}-contract`}
              className="select"
              value={draft.contract}
              onChange={(event) =>
                onChange("contract", oneOf(["uop", "b2b"] as const, event.target.value) ?? "")
              }
            >
              <option value="">{t("os.f.pay.contract.any")}</option>
              <option value="uop">{t("os.f.pay.contract.uop")}</option>
              <option value="b2b">{t("os.f.pay.contract.b2b")}</option>
            </select>
          </Field>
        </fieldset>

        <Field label={t("os.f.freshness")} htmlFor={`${id}-freshness`}>
          <select
            id={`${id}-freshness`}
            className="select"
            value={String(draft.freshnessDays)}
            onChange={(event) =>
              onChange("freshnessDays", oneOf(FRESHNESS, Number(event.target.value)) ?? 30)
            }
          >
            {FRESHNESS.map((days) => (
              <option key={days} value={String(days)}>
                {t(`os.f.freshness.${days}`)}
              </option>
            ))}
          </select>
        </Field>

        {listField("excluded")}

        <label className="check">
          <input
            type="checkbox"
            checked={showWeaker}
            onChange={(event) => onShowWeaker(event.target.checked)}
          />
          <span>{t("jobs.f.weaker")}</span>
        </label>

        {canSave || canLoadProfile ? (
          <div className="stack-sm">
            {canSave ? (
              <>
                <div>
                  <Button
                    size="sm"
                    variant="outline"
                    icon={<Save />}
                    loading={saving}
                    aria-describedby={`${id}-save-hint`}
                    onClick={onSave}
                  >
                    {t("jobs.f.save")}
                  </Button>
                </div>
                <p id={`${id}-save-hint`} className="t-sm muted">
                  {t("os.saveProfile.hint")}
                </p>
              </>
            ) : null}
            {canLoadProfile ? (
              <div>
                <Button size="sm" variant="ghost" onClick={onLoadProfile}>
                  {t("os.fromProfile")}
                </Button>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </aside>
  )
}
