"use client"

import { useEffect, useState } from "react"
import { useTranslations } from "next-intl"
import { AlertTriangle } from "lucide-react"

import { Input } from "@/components/ui/input"
import type { AutomationFormOption } from "@/lib/forms/automation-options"
import { ANSWER_FILTER_MAX, parseFormTriggerConfig } from "@/lib/forms/form-trigger-config"
import { IdChecklist, RunTimingFields } from "./lead-rule-fields"

const FIELD = "w-full rounded-md border border-border bg-muted px-2 py-1.5 text-sm text-foreground focus:border-primary focus:outline-none"
const LABEL = "mb-1 block text-xs font-medium text-muted-foreground"

let cached: Promise<AutomationFormOption[]> | null = null

function loadForms(): Promise<AutomationFormOption[]> {
  cached ??= fetch("/api/forms/automation-options", { cache: "no-store" })
    .then(async (res) => (res.ok ? (((await res.json()) as { forms?: AutomationFormOption[] }).forms ?? []) : []))
    .catch(() => [])
    .then((forms) => {
      // Fetch again next time the builder opens (forms change).
      setTimeout(() => (cached = null), 30_000)
      return forms
    })
  return cached
}

/** The workspace's forms with their questions; null while loading (or not `enabled`). */
export function useAutomationForms(enabled = true): AutomationFormOption[] | null {
  const [forms, setForms] = useState<AutomationFormOption[] | null>(null)
  useEffect(() => {
    if (!enabled) return
    let cancelled = false
    void loadForms().then((f) => {
      if (!cancelled) setForms(f)
    })
    return () => {
      cancelled = true
    }
  }, [enabled])
  return enabled ? forms : null
}

/**
 * Questions a form rule's template can use: those of the picked forms, or
 * of every form for "any form" (the same id in two forms is listed once).
 */
export function formRuleFields(forms: AutomationFormOption[] | null, config: Record<string, unknown>) {
  if (!forms) return []
  const ids = parseFormTriggerConfig(config).formIds
  const picked = ids.length ? forms.filter((f) => ids.includes(f.id)) : forms
  const seen = new Map<string, { id: string; label: string }>()
  for (const form of picked) for (const field of form.fields) if (!seen.has(field.id)) seen.set(field.id, { id: field.id, label: field.label })
  return [...seen.values()]
}

/** Trigger settings for "Form submitted": which forms, an answer filter, consent, timing. */
export function FormTriggerConfig({
  config,
  onChange,
}: {
  config: Record<string, unknown>
  onChange: (c: Record<string, unknown>) => void
}) {
  const t = useTranslations("Automations.builder.form")
  const forms = useAutomationForms()
  const cfg = parseFormTriggerConfig(config)
  const set = (patch: Record<string, unknown>) => onChange({ ...config, ...patch })

  // The answer filter needs one form's questions.
  const single = cfg.formIds.length === 1 ? forms?.find((f) => f.id === cfg.formIds[0]) : undefined
  // Raw, not parsed: a question picked without a value yet must stay picked.
  const rawFilter = (config.answer_filter ?? null) as { field_id?: string; value?: string } | null
  const filterField = single?.fields.find((f) => f.id === rawFilter?.field_id)
  const picked = forms?.filter((f) => cfg.formIds.includes(f.id)) ?? []
  const noConsent = cfg.requireConsent ? picked.filter((f) => !f.hasConsent) : []
  const noLeads = picked.filter((f) => !f.createLead)

  return (
    <div className="space-y-3">
      {forms && forms.length === 0 ? <p className="text-[11px] text-muted-foreground">{t("noForms")}</p> : null}
      {forms ? (
        <IdChecklist
          label={t("forms")}
          anyLabel={t("anyForm")}
          items={forms.map((f) => ({ id: f.id, name: f.status === "draft" ? t("draftForm", { title: f.title }) : f.title }))}
          selected={cfg.formIds}
          onChange={(ids) => set({ form_ids: ids, ...(ids.length === 1 ? {} : { answer_filter: null }) })}
        />
      ) : null}

      {single ? (
        <div className="space-y-2">
          <label className={LABEL} htmlFor="form-answer-field">
            {t("answerFilter")}
          </label>
          <select
            id="form-answer-field"
            className={FIELD}
            value={filterField?.id ?? ""}
            onChange={(e) => set({ answer_filter: e.target.value ? { field_id: e.target.value, value: "" } : null })}
          >
            <option value="">{t("anyAnswer")}</option>
            {single.fields
              .filter((f) => f.type !== "consent")
              .map((f) => (
                <option key={f.id} value={f.id}>
                  {f.label}
                </option>
              ))}
          </select>
          {filterField ? (
            filterField.options ? (
              <select
                className={FIELD}
                aria-label={t("answerValue")}
                value={rawFilter?.value ?? ""}
                onChange={(e) => set({ answer_filter: { field_id: filterField.id, value: e.target.value } })}
              >
                <option value="">{t("pickAnswer")}</option>
                {filterField.options.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.label}
                  </option>
                ))}
              </select>
            ) : (
              <Input
                aria-label={t("answerValue")}
                maxLength={ANSWER_FILTER_MAX}
                value={rawFilter?.value ?? ""}
                placeholder={t("answerPlaceholder")}
                onChange={(e) => set({ answer_filter: { field_id: filterField.id, value: e.target.value } })}
                className="bg-muted text-foreground"
              />
            )
          ) : null}
          {filterField ? <p className="text-[11px] text-muted-foreground">{t("answerHint", { question: filterField.label })}</p> : null}
        </div>
      ) : cfg.formIds.length > 1 ? (
        <p className="text-[11px] text-muted-foreground">{t("answerOneForm")}</p>
      ) : null}

      {noLeads.length ? (
        <p className="flex gap-1.5 text-[11px] text-status-warning">
          <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden />
          {t("noLeadsWarning", { forms: noLeads.map((f) => f.title).join(", ") })}
        </p>
      ) : null}
      {noConsent.length ? (
        <p className="flex gap-1.5 text-[11px] text-status-warning">
          <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden />
          {t("noConsentWarning", { forms: noConsent.map((f) => f.title).join(", ") })}
        </p>
      ) : null}

      <RunTimingFields config={config} onChange={onChange} consentHint={t("consentHint")} />
    </div>
  )
}
