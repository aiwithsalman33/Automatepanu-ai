"use client"

import { useEffect, useState } from "react"
import { useTranslations } from "next-intl"
import { AlertTriangle } from "lucide-react"

import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import type { MessageTemplate } from "@/types"
import {
  LEAD_DEDUPE_DEFAULT_HOURS,
  LEAD_DEDUPE_MAX_HOURS,
  LEAD_DELAY_MAX_MINUTES,
  ANSWER_TOKEN_PREFIX,
  LEAD_TOKENS,
  parseLeadTriggerConfig,
  parseRunTiming,
  renderLeadValue,
  type LeadVars,
} from "@/lib/meta/lead-auto-message-config"
import { browserTimeZone, listTimeZones } from "@/lib/automations/time-of-day"
import { renderTemplateBody } from "@/lib/whatsapp/template-body"
import { extractTemplateVariables } from "@/lib/whatsapp/template-validators"
import { cn } from "@/lib/utils"

const FIELD = "w-full rounded-md border border-border bg-muted px-2 py-1.5 text-sm text-foreground focus:border-primary focus:outline-none"
const LABEL = "mb-1 block text-xs font-medium text-muted-foreground"

interface Options {
  pages: { pageId: string; name: string | null }[]
  forms: { formId: string; name: string | null }[]
  campaigns: { campaignId: string; name: string | null }[]
}

/** Pages, forms and campaigns the workspace has seen leads from (any member may read). */
function useLeadOptions(): Options | null {
  const [options, setOptions] = useState<Options | null>(null)
  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const res = await fetch("/api/leads?limit=1", { cache: "no-store" })
        const body = res.ok ? ((await res.json()) as Partial<Options>) : {}
        if (!cancelled) {
          setOptions({ pages: body.pages ?? [], forms: body.forms ?? [], campaigns: body.campaigns ?? [] })
        }
      } catch {
        if (!cancelled) setOptions({ pages: [], forms: [], campaigns: [] })
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])
  return options
}

export function IdChecklist({
  label,
  anyLabel,
  items,
  selected,
  onChange,
}: {
  label: string
  anyLabel: string
  items: { id: string; name: string | null }[]
  selected: string[]
  onChange: (ids: string[]) => void
}) {
  if (items.length === 0) return null
  return (
    <fieldset>
      <legend className={LABEL}>{label}</legend>
      <div className="max-h-32 space-y-1 overflow-y-auto rounded-md border border-border bg-muted p-2">
        {items.map((item) => (
          <label key={item.id} className="flex items-center gap-2 text-xs text-foreground">
            <input
              type="checkbox"
              className="h-3.5 w-3.5 accent-primary"
              checked={selected.includes(item.id)}
              onChange={(e) =>
                onChange(e.target.checked ? [...selected, item.id] : selected.filter((x) => x !== item.id))
              }
            />
            <span className="truncate">{item.name ?? item.id}</span>
          </label>
        ))}
      </div>
      <p className="mt-1 text-[11px] text-muted-foreground">{selected.length === 0 ? anyLabel : null}</p>
    </fieldset>
  )
}

/** Trigger settings for "Meta Lead Received": filters, consent, timing, duplicates. */
export function LeadTriggerConfig({
  config,
  onChange,
}: {
  config: Record<string, unknown>
  onChange: (c: Record<string, unknown>) => void
}) {
  const t = useTranslations("Automations.builder.lead")
  const options = useLeadOptions()
  const cfg = parseLeadTriggerConfig(config)
  const set = (patch: Record<string, unknown>) => onChange({ ...config, ...patch })

  return (
    <div className="space-y-3">
      {options && options.pages.length + options.forms.length + options.campaigns.length === 0 ? (
        <p className="text-[11px] text-muted-foreground">{t("noOptions")}</p>
      ) : null}
      {options ? (
        <>
          <IdChecklist
            label={t("pages")}
            anyLabel={t("anyPage")}
            items={options.pages.map((p) => ({ id: p.pageId, name: p.name }))}
            selected={cfg.pageIds}
            onChange={(ids) => set({ page_ids: ids })}
          />
          <IdChecklist
            label={t("forms")}
            anyLabel={t("anyForm")}
            items={options.forms.map((f) => ({ id: f.formId, name: f.name }))}
            selected={cfg.formIds}
            onChange={(ids) => set({ form_ids: ids })}
          />
          <IdChecklist
            label={t("campaigns")}
            anyLabel={t("anyCampaign")}
            items={options.campaigns.map((c) => ({ id: c.campaignId, name: c.name }))}
            selected={cfg.campaignIds}
            onChange={(ids) => set({ campaign_ids: ids })}
          />
        </>
      ) : null}

      <RunTimingFields config={config} onChange={onChange} />
    </div>
  )
}

/**
 * Consent, timing and duplicate settings shared by lead-style rules (Meta
 * leads and website forms). `consentHint` replaces the default hint.
 */
export function RunTimingFields({
  config,
  onChange,
  consentHint,
}: {
  config: Record<string, unknown>
  onChange: (c: Record<string, unknown>) => void
  consentHint?: string
}) {
  const t = useTranslations("Automations.builder.lead")
  const cfg = parseRunTiming(config)
  const set = (patch: Record<string, unknown>) => onChange({ ...config, ...patch })
  const hours = cfg.businessHours

  return (
    <>
      <label className="flex items-start justify-between gap-3">
        <span className="text-xs text-foreground">
          {t("consent")}
          <span className="block text-[11px] text-muted-foreground">{consentHint ?? t("consentHint")}</span>
        </span>
        <Switch
          checked={cfg.requireConsent}
          onCheckedChange={(v) => set({ require_consent: !!v })}
          aria-label={t("consent")}
        />
      </label>
      {!cfg.requireConsent ? (
        <p className="flex gap-1.5 text-[11px] text-status-warning">
          <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden />
          {t("consentOffWarning")}
        </p>
      ) : null}

      <div>
        <label className={LABEL} htmlFor="lead-delay">
          {t("when")}
        </label>
        <div className="flex items-center gap-2">
          <select
            className={FIELD}
            value={cfg.delayMinutes > 0 ? "delay" : "now"}
            onChange={(e) => set({ delay_minutes: e.target.value === "delay" ? 15 : 0 })}
          >
            <option value="now">{t("immediately")}</option>
            <option value="delay">{t("afterDelay")}</option>
          </select>
          {cfg.delayMinutes > 0 ? (
            <Input
              id="lead-delay"
              type="number"
              min={1}
              max={LEAD_DELAY_MAX_MINUTES}
              value={cfg.delayMinutes}
              onChange={(e) =>
                set({ delay_minutes: Math.min(LEAD_DELAY_MAX_MINUTES, Math.max(1, Math.round(Number(e.target.value) || 1))) })
              }
              className="w-20 bg-muted text-foreground"
              aria-label={t("delayMinutes")}
            />
          ) : null}
        </div>
        {cfg.delayMinutes > 0 ? <p className="mt-1 text-[11px] text-muted-foreground">{t("delayHint")}</p> : null}
      </div>

      <div className="space-y-2">
        <label className="flex items-start justify-between gap-3">
          <span className="text-xs text-foreground">
            {t("businessHours")}
            <span className="block text-[11px] text-muted-foreground">{t("businessHoursHint")}</span>
          </span>
          <Switch
            checked={Boolean(hours)}
            onCheckedChange={(v) =>
              set({ business_hours: v ? { start: "09:00", end: "18:00", timezone: browserTimeZone() } : null })
            }
            aria-label={t("businessHours")}
          />
        </label>
        {hours ? (
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className={LABEL}>{t("from")}</label>
              <Input
                type="time"
                value={hours.start}
                onChange={(e) => e.target.value && set({ business_hours: { ...hours, start: e.target.value } })}
                className="bg-muted text-foreground"
              />
            </div>
            <div>
              <label className={LABEL}>{t("to")}</label>
              <Input
                type="time"
                value={hours.end}
                onChange={(e) => e.target.value && set({ business_hours: { ...hours, end: e.target.value } })}
                className="bg-muted text-foreground"
              />
            </div>
            <div className="col-span-2">
              <label className={LABEL}>{t("timezone")}</label>
              <select
                className={FIELD}
                value={hours.timezone}
                onChange={(e) => set({ business_hours: { ...hours, timezone: e.target.value } })}
              >
                {listTimeZones(hours.timezone).map((zone) => (
                  <option key={zone} value={zone}>
                    {zone}
                  </option>
                ))}
              </select>
            </div>
          </div>
        ) : null}
      </div>

      <div>
        <label className={LABEL} htmlFor="lead-dedupe">
          {t("dedupe")}
        </label>
        <div className="flex items-center gap-2">
          <Input
            id="lead-dedupe"
            type="number"
            min={0}
            max={LEAD_DEDUPE_MAX_HOURS}
            value={cfg.dedupeHours}
            onChange={(e) =>
              set({
                dedupe_hours: Math.min(
                  LEAD_DEDUPE_MAX_HOURS,
                  Math.max(0, Math.round(Number(e.target.value) || 0)),
                ),
              })
            }
            className="w-20 bg-muted text-foreground"
          />
          <span className="text-xs text-muted-foreground">{t("hours")}</span>
        </div>
        <p className="mt-1 text-[11px] text-muted-foreground">
          {t("dedupeHint", { hours: LEAD_DEDUPE_DEFAULT_HOURS })}
        </p>
      </div>
    </>
  )
}

/** Lead tokens a form rule offers too (a form lead has no ad, campaign or Page). */
const FORM_RULE_LEAD_TOKENS = ["lead.full_name", "lead.phone", "lead.email", "lead.city", "lead.company"] as const

const SAMPLE_KEYS: Record<(typeof LEAD_TOKENS)[number], string> = {
  "lead.first_name": "firstName",
  "lead.full_name": "fullName",
  "lead.phone": "phone",
  "lead.email": "email",
  "lead.city": "city",
  "lead.company": "company",
  "form.name": "form",
  "campaign.name": "campaign",
  "adset.name": "adset",
  "ad.name": "ad",
  "page.name": "page",
}

/**
 * Below the template picker: the template's category (Marketing costs
 * money), a value for each variable (lead tokens in a lead rule), header
 * values, and a preview with sample lead data.
 */
export function TemplateSendDetails({
  template,
  config,
  onChange,
  leadRule,
  formFields,
}: {
  template: MessageTemplate | undefined
  config: Record<string, unknown>
  onChange: (patch: Record<string, unknown>) => void
  leadRule: boolean
  /** A form rule: the picked forms' questions, offered as {{answer.<id>}} tokens. */
  formFields?: { id: string; label: string }[] | null
}) {
  const t = useTranslations("Automations.builder.lead")
  if (!template) return null
  const formRule = Boolean(formFields)
  const tokenList: { value: string; label: string; sample: string }[] = formRule
    ? [
        { value: "first_name", label: t("tokens.firstName"), sample: t("sample.firstName") },
        { value: "form.title", label: t("tokens.formTitle"), sample: t("sample.formTitle") },
        ...FORM_RULE_LEAD_TOKENS.map((k) => ({ value: k, label: t(`tokens.${SAMPLE_KEYS[k]}`), sample: t(`sample.${SAMPLE_KEYS[k]}`) })),
        ...(formFields ?? []).map((f) => ({
          value: `${ANSWER_TOKEN_PREFIX}${f.id}`,
          label: t("tokens.answer", { label: f.label }),
          sample: `[${f.label}]`,
        })),
      ]
    : LEAD_TOKENS.map((k) => ({ value: k, label: t(`tokens.${SAMPLE_KEYS[k]}`), sample: t(`sample.${SAMPLE_KEYS[k]}`) }))
  const variables = (config.variables as Record<string, string> | undefined) ?? {}
  const keys = extractTemplateVariables(template.body_text ?? "")
  const headerVar = template.header_type === "text" && extractTemplateVariables(template.header_content ?? "").length > 0
  const mediaHeader = template.header_type === "image" || template.header_type === "video" || template.header_type === "document"
  const sample: LeadVars = Object.fromEntries(tokenList.map((x) => [x.value, x.sample]))
  const value = (raw: string) => (leadRule ? renderLeadValue(raw, sample) : raw.trim())
  const setVar = (key: string, v: string) => onChange({ variables: { ...variables, [key]: v } })
  const marketing = template.category === "Marketing"
  // Built here, not in the catalogue: the {{ }} braces are template syntax.
  const example = formRule ? `{{first_name | ${t("fallbackWord")}}}` : `{{lead.first_name | ${t("fallbackWord")}}}`

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <span
          className={cn(
            "rounded-full border px-2 py-0.5 text-[11px] font-medium",
            marketing ? "border-status-warning/40 bg-status-warning-bg text-status-warning" : "border-border bg-muted text-muted-foreground",
          )}
        >
          {t(`category.${template.category}`)}
        </span>
        {marketing ? <span className="text-[11px] text-muted-foreground">{t("marketingCost")}</span> : null}
      </div>

      {keys.map((key) => (
        <div key={key}>
          <label className={LABEL}>{t("variable", { variable: `{{${key}}}` })}</label>
          <Input
            value={variables[key] ?? ""}
            onChange={(e) => setVar(key, e.target.value)}
            placeholder={leadRule ? example : t("variablePlaceholder")}
            className="bg-muted font-mono text-xs text-foreground"
          />
          {leadRule ? (
            <select
              className={cn(FIELD, "mt-1 text-xs")}
              value=""
              onChange={(e) => e.target.value && setVar(key, `${variables[key] ?? ""}{{${e.target.value}}}`.trim())}
              aria-label={t("insertField")}
            >
              <option value="">{t("insertField")}</option>
              {tokenList.map((tok) => (
                <option key={tok.value} value={tok.value}>
                  {tok.label}
                </option>
              ))}
            </select>
          ) : null}
        </div>
      ))}
      {leadRule && keys.length > 0 ? <p className="text-[11px] text-muted-foreground">{t("fallbackHint", { example })}</p> : null}

      {headerVar ? (
        <div>
          <label className={LABEL}>{t("headerText")}</label>
          <Input
            value={(config.header_text as string) ?? ""}
            onChange={(e) => onChange({ header_text: e.target.value })}
            className="bg-muted text-foreground"
          />
        </div>
      ) : null}
      {mediaHeader ? (
        <div>
          <label className={LABEL}>{t("headerMedia")}</label>
          <Input
            value={(config.header_media_url as string) ?? ""}
            onChange={(e) => onChange({ header_media_url: e.target.value })}
            placeholder="https://"
            className="bg-muted text-foreground"
          />
          <p className="mt-1 text-[11px] text-muted-foreground">{t("headerMediaHint")}</p>
        </div>
      ) : null}

      <div>
        <p className={LABEL}>{leadRule ? t("previewLead") : t("preview")}</p>
        <div className="whitespace-pre-wrap rounded-lg border border-border bg-primary-soft/40 p-2 text-xs text-foreground">
          {renderTemplateBody(template.body_text ?? "", keys.map((k) => value(variables[k] ?? "") || `{{${k}}}`))}
        </div>
      </div>
    </div>
  )
}
