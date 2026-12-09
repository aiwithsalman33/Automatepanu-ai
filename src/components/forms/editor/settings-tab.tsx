'use client'

import { useId, useState, type ReactNode } from 'react'
import { useTranslations } from 'next-intl'

import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { inputClass } from '@/components/forms/public/form-fields'
import { DEFAULT_ACCENT } from '@/components/forms/public/form-renderer'
import { cn } from '@/lib/utils'
import { FORM_LANGUAGES, isHttpUrl, isWhatsAppNumber, type FormSettings, type FormTheme } from '@/lib/forms/schema'
import type { EditorOptions } from './form-editor'
import type { Draft } from './use-form-draft'

type Update = (patch: Partial<Draft> | ((d: Draft) => Partial<Draft>)) => void
const selectClass = cn(inputClass, 'h-9 py-1.5 text-sm')

function Section({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return (
    <Card className="space-y-4 p-5">
      <div>
        <h3 className="text-sm font-semibold text-foreground">{title}</h3>
        {description ? <p className="mt-0.5 text-sm text-muted-foreground">{description}</p> : null}
      </div>
      {children}
    </Card>
  )
}

function Toggle({ label, hint, checked, onChange }: { label: string; hint?: string; checked: boolean; onChange: (v: boolean) => void }) {
  const id = useId()
  return (
    <div className="flex items-start justify-between gap-4">
      <label htmlFor={id} className="min-w-0 text-sm">
        <span className="block font-medium text-foreground">{label}</span>
        {hint ? <span className="mt-0.5 block text-xs text-muted-foreground">{hint}</span> : null}
      </label>
      <Switch id={id} checked={checked} onCheckedChange={onChange} />
    </div>
  )
}

function Field({ label, hint, error, children, htmlFor }: { label: string; hint?: string; error?: string | null; children: ReactNode; htmlFor: string }) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={htmlFor}>{label}</Label>
      {children}
      {error ? <p className="text-xs text-destructive">{error}</p> : hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
    </div>
  )
}

/**
 * The business's WhatsApp number for the thank-you button: digits only,
 * with a button that copies the number connected in Settings → WhatsApp.
 */
function WhatsAppNumberInput({ id, value, onChange }: { id: string; value: string; onChange: (v: string) => void }) {
  const t = useTranslations('Forms.settings.after')
  const [state, setState] = useState<'idle' | 'loading' | 'none'>('idle')
  async function fillConnected() {
    setState('loading')
    try {
      const res = await fetch('/api/whatsapp/health', { cache: 'no-store' })
      const body = res.ok ? ((await res.json()) as { displayPhoneNumber?: string | null }) : {}
      const digits = (body.displayPhoneNumber ?? '').replace(/D/g, '').slice(0, 15)
      if (isWhatsAppNumber(digits)) {
        onChange(digits)
        setState('idle')
      } else setState('none')
    } catch {
      setState('none')
    }
  }
  const bad = value !== '' && !isWhatsAppNumber(value)
  return (
    <>
      <div className="flex gap-2">
        <Input
          id={id}
          inputMode="numeric"
          autoComplete="off"
          maxLength={15}
          value={value}
          placeholder="919876543210"
          aria-invalid={bad || undefined}
          onChange={(e) => onChange(e.target.value.replace(/D/g, '').slice(0, 15))}
        />
        <Button type="button" variant="outline" size="sm" className="h-9 shrink-0" disabled={state === 'loading'} onClick={fillConnected}>
          {t('ctaPhoneConnected')}
        </Button>
      </div>
      {state === 'none' ? <p className="text-xs text-status-warning">{t('ctaPhoneNone')}</p> : null}
      {bad ? <p className="text-xs text-destructive">{t('ctaPhoneInvalid')}</p> : null}
    </>
  )
}

/** datetime-local value (local time) ↔ ISO instant. */
function toLocalInput(iso: string | null): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`
}
function fromLocalInput(v: string): string | null {
  if (!v) return null
  const d = new Date(v)
  return Number.isNaN(d.getTime()) ? null : d.toISOString()
}

/** A URL box that only saves http(s) links (and blank). */
function UrlInput({ id, value, onChange, placeholder }: { id: string; value: string | null | undefined; onChange: (v: string | null) => void; placeholder?: string }) {
  const t = useTranslations('Forms.settings')
  const [text, setText] = useState(value ?? '')
  const bad = text.trim() !== '' && !isHttpUrl(text.trim())
  return (
    <>
      <Input
        id={id}
        type="url"
        inputMode="url"
        value={text}
        maxLength={2000}
        placeholder={placeholder ?? 'https://'}
        aria-invalid={bad || undefined}
        onChange={(e) => {
          setText(e.target.value)
          const v = e.target.value.trim()
          if (!v) onChange(null)
          else if (isHttpUrl(v)) onChange(v)
        }}
      />
      {bad ? <p className="text-xs text-destructive">{t('invalidUrl')}</p> : null}
    </>
  )
}

/** The Settings tab: what happens with a response, the thank-you screen, notifications, privacy, look. */
export function SettingsTab({ draft, update, options }: { draft: Draft; update: Update; options: EditorOptions }) {
  const t = useTranslations('Forms.settings')
  const tLang = useTranslations('Forms.languages')
  const s = draft.settings
  const theme = draft.theme
  const set = (patch: Partial<FormSettings>) => update((d) => ({ settings: { ...d.settings, ...patch } }))
  const setTheme = (patch: Partial<FormTheme>) =>
    update((d) => {
      const next = { ...d.theme, ...patch }
      for (const k of Object.keys(next) as (keyof FormTheme)[]) if (!next[k]) delete next[k]
      return { theme: next }
    })
  const ids = {
    assign: useId(),
    limit: useId(),
    dup: useId(),
    close: useId(),
    max: useId(),
    message: useId(),
    redirect: useId(),
    ctaLabel: useId(),
    ctaPhone: useId(),
    ctaText: useId(),
    privacy: useId(),
    purpose: useId(),
    retention: useId(),
    language: useId(),
    accent: useId(),
    logo: useId(),
    cover: useId(),
    button: useId(),
  }

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <Section title={t('crm.title')} description={t('crm.description')}>
        <Toggle label={t('crm.createLead')} hint={t('crm.createLeadHint')} checked={s.create_lead} onChange={(v) => set({ create_lead: v })} />
        <div className="space-y-1.5">
          <Label>{t('crm.tags')}</Label>
          <p className="text-xs text-muted-foreground">{t('crm.tagsHint')}</p>
          {options.tags.length ? (
            <div className="flex flex-wrap gap-2">
              {options.tags.map((tag) => {
                const on = s.default_tags.includes(tag.id)
                return (
                  <label key={tag.id} className={cn('inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs', on ? 'border-primary bg-primary/5' : 'border-border')}>
                    <input
                      type="checkbox"
                      className="size-3.5 accent-primary"
                      checked={on}
                      disabled={!on && s.default_tags.length >= 20}
                      onChange={(e) => set({ default_tags: e.target.checked ? [...s.default_tags, tag.id] : s.default_tags.filter((x) => x !== tag.id) })}
                    />
                    <span className="size-2 rounded-full" style={{ background: tag.color ?? '#94a3b8' }} aria-hidden />
                    {tag.name}
                  </label>
                )
              })}
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">{t('crm.noTags')}</p>
          )}
        </div>
        <Field label={t('crm.assign')} hint={t('crm.assignHint')} htmlFor={ids.assign}>
          <select id={ids.assign} className={selectClass} value={s.assign_to} onChange={(e) => set({ assign_to: e.target.value as FormSettings['assign_to'] })}>
            <option value="auto">{t('crm.assignAuto')}</option>
            <option value="none">{t('crm.assignNone')}</option>
            {options.members.map((m) => (
              <option key={m.userId} value={m.userId}>
                {m.name ?? m.userId.slice(0, 8)}
              </option>
            ))}
          </select>
        </Field>
      </Section>

      <Section title={t('limits.title')}>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t('limits.onePer')} htmlFor={ids.limit}>
            <select id={ids.limit} className={selectClass} value={s.limit_one_per} onChange={(e) => set({ limit_one_per: e.target.value as FormSettings['limit_one_per'] })}>
              <option value="none">{t('limits.none')}</option>
              <option value="phone">{t('limits.phone')}</option>
              <option value="email">{t('limits.email')}</option>
            </select>
          </Field>
          {s.limit_one_per !== 'none' ? (
            <Field label={t('limits.duplicate')} htmlFor={ids.dup}>
              <select id={ids.dup} className={selectClass} value={s.duplicate_action} onChange={(e) => set({ duplicate_action: e.target.value as FormSettings['duplicate_action'] })}>
                <option value="reject">{t('limits.reject')}</option>
                <option value="update">{t('limits.update')}</option>
              </select>
            </Field>
          ) : null}
          <Field label={t('limits.closeAt')} hint={t('limits.closeAtHint')} htmlFor={ids.close}>
            <Input id={ids.close} type="datetime-local" value={toLocalInput(s.close_at)} onChange={(e) => set({ close_at: fromLocalInput(e.target.value) })} />
          </Field>
          <Field label={t('limits.max')} hint={t('limits.maxHint')} htmlFor={ids.max}>
            <Input
              id={ids.max}
              type="number"
              min={1}
              value={s.max_responses ?? ''}
              onChange={(e) => {
                const n = Math.floor(Number(e.target.value))
                set({ max_responses: e.target.value && Number.isFinite(n) && n >= 1 ? Math.min(n, 1_000_000) : null })
              }}
            />
          </Field>
        </div>
      </Section>

      <Section title={t('after.title')}>
        <Field label={t('after.message')} hint={t('after.messageHint')} htmlFor={ids.message}>
          <Textarea id={ids.message} rows={3} maxLength={2000} value={s.confirmation.message} onChange={(e) => set({ confirmation: { ...s.confirmation, message: e.target.value } })} />
        </Field>
        <Field label={t('after.redirect')} hint={t('after.redirectHint')} htmlFor={ids.redirect}>
          <UrlInput id={ids.redirect} value={s.confirmation.redirect_url} onChange={(v) => set({ confirmation: { ...s.confirmation, redirect_url: v } })} />
        </Field>
        <div className="space-y-3 rounded-lg border border-border p-4">
          <Toggle label={t('after.cta')} hint={t('after.ctaHint')} checked={s.whatsapp_cta.enabled} onChange={(v) => set({ whatsapp_cta: { ...s.whatsapp_cta, enabled: v } })} />
          {s.whatsapp_cta.enabled ? (
            <div className="grid gap-4">
              <Field label={t('after.ctaPhone')} hint={t('after.ctaPhoneHint')} htmlFor={ids.ctaPhone}>
                <WhatsAppNumberInput id={ids.ctaPhone} value={s.whatsapp_cta.phone} onChange={(v) => set({ whatsapp_cta: { ...s.whatsapp_cta, phone: v } })} />
              </Field>
              <Field label={t('after.ctaLabel')} htmlFor={ids.ctaLabel}>
                <Input id={ids.ctaLabel} maxLength={60} value={s.whatsapp_cta.button_label} placeholder={t('after.ctaLabelPlaceholder')} onChange={(e) => set({ whatsapp_cta: { ...s.whatsapp_cta, button_label: e.target.value } })} />
              </Field>
              <Field label={t('after.ctaText')} hint={t('after.ctaTextHint')} htmlFor={ids.ctaText}>
                <Textarea id={ids.ctaText} rows={2} maxLength={500} value={s.whatsapp_cta.text} placeholder={t('after.ctaTextPlaceholder')} onChange={(e) => set({ whatsapp_cta: { ...s.whatsapp_cta, text: e.target.value } })} />
              </Field>
              <p className="rounded-md bg-muted px-3 py-2 text-xs text-muted-foreground">{t('after.ctaFree')}</p>
            </div>
          ) : null}
        </div>
      </Section>

      <Section title={t('notify.title')}>
        <Toggle label={t('notify.inApp')} checked={s.notify.in_app} onChange={(v) => set({ notify: { ...s.notify, in_app: v } })} />
        <Toggle label={t('notify.email')} checked={s.notify.email} onChange={(v) => set({ notify: { ...s.notify, email: v } })} />
        <div className="space-y-1.5">
          <Label>{t('notify.who')}</Label>
          <p className="text-xs text-muted-foreground">{t('notify.whoHint')}</p>
          <div className="flex flex-wrap gap-2">
            {options.members.map((m) => {
              const on = s.notify.member_ids.includes(m.userId)
              return (
                <label key={m.userId} className={cn('inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs', on ? 'border-primary bg-primary/5' : 'border-border')}>
                  <input
                    type="checkbox"
                    className="size-3.5 accent-primary"
                    checked={on}
                    onChange={(e) =>
                      set({ notify: { ...s.notify, member_ids: e.target.checked ? [...s.notify.member_ids, m.userId] : s.notify.member_ids.filter((x) => x !== m.userId) } })
                    }
                  />
                  {m.name ?? m.userId.slice(0, 8)}
                </label>
              )
            })}
          </div>
        </div>
      </Section>

      <Section title={t('privacy.title')} description={t('privacy.description')}>
        {!s.privacy_url || !s.purpose_text.trim() ? (
          <p className="rounded-lg bg-status-warning-bg px-3 py-2 text-sm text-status-warning">{t('privacy.noticeMissing')}</p>
        ) : null}
        <Field label={t('privacy.url')} hint={t('privacy.urlHint')} htmlFor={ids.privacy}>
          <UrlInput id={ids.privacy} value={s.privacy_url} onChange={(v) => set({ privacy_url: v })} />
        </Field>
        <Field label={t('privacy.purpose')} hint={t('privacy.purposeHint')} htmlFor={ids.purpose}>
          <Textarea id={ids.purpose} rows={2} maxLength={1000} value={s.purpose_text} onChange={(e) => set({ purpose_text: e.target.value })} />
        </Field>
        <Field label={t('privacy.retention')} hint={t('privacy.retentionHint')} htmlFor={ids.retention}>
          <select
            id={ids.retention}
            className={selectClass}
            value={s.retention_days ?? ''}
            onChange={(e) => set({ retention_days: e.target.value ? Number(e.target.value) : null })}
          >
            <option value="">{t('privacy.keepForever')}</option>
            {[...new Set([30, 90, 180, 365, 730, ...(s.retention_days ? [s.retention_days] : [])])]
              .sort((a, b) => a - b)
              .map((d) => (
                <option key={d} value={d}>
                  {t('privacy.days', { days: d })}
                </option>
              ))}
          </select>
        </Field>
        <Toggle label={t('privacy.captcha')} hint={t('privacy.captchaHint')} checked={s.require_captcha} onChange={(v) => set({ require_captcha: v })} />
        <Toggle label={t('privacy.indexing')} hint={t('privacy.indexingHint')} checked={s.allow_indexing} onChange={(v) => set({ allow_indexing: v })} />
      </Section>

      <Section title={t('look.title')}>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t('look.language')} hint={t('look.languageHint')} htmlFor={ids.language}>
            <select id={ids.language} className={selectClass} value={s.language} onChange={(e) => set({ language: e.target.value as FormSettings['language'] })}>
              {FORM_LANGUAGES.map((l) => (
                <option key={l} value={l}>
                  {tLang(l)}
                </option>
              ))}
            </select>
          </Field>
          <Field label={t('look.accent')} htmlFor={ids.accent}>
            <div className="flex items-center gap-2">
              <input
                id={ids.accent}
                type="color"
                className="h-9 w-12 cursor-pointer rounded-md border border-input bg-transparent p-1"
                value={theme.accent ?? DEFAULT_ACCENT}
                onChange={(e) => setTheme({ accent: e.target.value })}
              />
              <span className="font-mono text-xs text-muted-foreground">{theme.accent ?? DEFAULT_ACCENT}</span>
            </div>
          </Field>
          <Field label={t('look.logo')} htmlFor={ids.logo}>
            <UrlInput id={ids.logo} value={theme.logo_url} onChange={(v) => setTheme({ logo_url: v ?? undefined })} />
          </Field>
          <Field label={t('look.cover')} htmlFor={ids.cover}>
            <UrlInput id={ids.cover} value={theme.cover_url} onChange={(v) => setTheme({ cover_url: v ?? undefined })} />
          </Field>
          <Field label={t('look.button')} htmlFor={ids.button}>
            <Input id={ids.button} maxLength={40} value={theme.button_text ?? ''} placeholder={t('look.buttonPlaceholder')} onChange={(e) => setTheme({ button_text: e.target.value || undefined })} />
          </Field>
        </div>
      </Section>
    </div>
  )
}
