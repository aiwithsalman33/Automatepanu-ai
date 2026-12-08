'use client'

import { useTranslations } from 'next-intl'
import { ArrowDown, ArrowUp, Copy, Plus, Trash2, X } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { inputClass, PHONE_COUNTRIES } from '@/components/forms/public/form-fields'
import { cn } from '@/lib/utils'
import {
  CONTACT_TARGETS,
  FILE_KIND_NAMES,
  isChoiceType,
  isDisplayType,
  isSafePattern,
  newId,
  type FileKind,
  type FormField,
  type FormSchema,
  type MapsTo,
} from '@/lib/forms/schema'
import { LogicEditor } from './logic-editor'

const selectClass = cn(inputClass, 'h-9 py-1.5 text-sm')

function num(v: string): number | undefined {
  if (v.trim() === '') return undefined
  const n = Number(v)
  return Number.isFinite(n) ? n : undefined
}

function mapsToValue(m: MapsTo | undefined): string {
  if (!m) return ''
  return typeof m === 'string' ? m : `cf:${m.custom_field_id}`
}

function Row({ label, htmlFor, children, hint }: { label: string; htmlFor?: string; children: React.ReactNode; hint?: string }) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={htmlFor} className="text-xs text-muted-foreground">
        {label}
      </Label>
      {children}
      {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
    </div>
  )
}

/**
 * Everything about one question: text, required, options, validation,
 * where the answer goes in the contact, per-type settings and logic.
 * Changes go straight into the draft (autosaved).
 */
export function FieldEditor({
  field,
  schema,
  customFields,
  sectionCount,
  sectionIndex,
  onChange,
  onDuplicate,
  onDelete,
  onMoveToSection,
  readOnly,
}: {
  field: FormField
  schema: FormSchema
  customFields: { id: string; name: string }[]
  sectionCount: number
  sectionIndex: number
  onChange: (patch: Partial<FormField>) => void
  onDuplicate: () => void
  onDelete: () => void
  onMoveToSection: (index: number) => void
  readOnly: boolean
}) {
  const t = useTranslations('Forms.editor.field')
  const tType = useTranslations('Forms.fieldTypes')
  const id = field.id
  const v = field.validation ?? {}
  const setValidation = (patch: Partial<NonNullable<FormField['validation']>>) => {
    const next = { ...v, ...patch }
    for (const k of Object.keys(next) as (keyof typeof next)[]) if (next[k] === undefined) delete next[k]
    onChange({ validation: Object.keys(next).length ? next : undefined })
  }
  const display = isDisplayType(field.type)
  const choice = isChoiceType(field.type)
  const textual = field.type === 'short_text' || field.type === 'paragraph'
  const patternBad = Boolean(v.pattern) && !isSafePattern(v.pattern!)

  return (
    <div className="space-y-4">
      {field.type === 'hidden' ? (
        <Row label={t('param')} htmlFor={`${id}-param`} hint={t('paramHint')}>
          <Input
            id={`${id}-param`}
            value={field.param ?? ''}
            maxLength={64}
            disabled={readOnly}
            onChange={(e) => {
              const param = e.target.value.replace(/[^A-Za-z0-9_.-]/g, '')
              onChange({ param: param || undefined, label: param || field.label })
            }}
          />
        </Row>
      ) : field.type !== 'description' ? (
        <Row label={field.type === 'consent' ? t('consentText') : field.type === 'heading' ? t('headingText') : t('question')} htmlFor={`${id}-label`}>
          {field.type === 'consent' ? (
            <Textarea id={`${id}-label`} value={field.label} maxLength={500} rows={3} disabled={readOnly} onChange={(e) => onChange({ label: e.target.value })} />
          ) : (
            <Input id={`${id}-label`} value={field.label} maxLength={500} disabled={readOnly} onChange={(e) => onChange({ label: e.target.value })} />
          )}
        </Row>
      ) : null}

      {field.type !== 'hidden' ? (
        <Row label={field.type === 'description' ? t('text') : t('help')} htmlFor={`${id}-help`}>
          <Textarea
            id={`${id}-help`}
            value={field.help ?? ''}
            maxLength={1000}
            rows={2}
            disabled={readOnly}
            onChange={(e) => onChange({ help: e.target.value || undefined })}
          />
        </Row>
      ) : null}

      {!display && field.type !== 'hidden' && field.type !== 'consent' && !choice && field.type !== 'linear_scale' && field.type !== 'rating' && field.type !== 'file_upload' && field.type !== 'date' && field.type !== 'time' ? (
        <Row label={t('placeholder')} htmlFor={`${id}-ph`}>
          <Input id={`${id}-ph`} value={field.placeholder ?? ''} maxLength={200} disabled={readOnly} onChange={(e) => onChange({ placeholder: e.target.value || undefined })} />
        </Row>
      ) : null}
      {field.type === 'dropdown' ? (
        <Row label={t('placeholder')} htmlFor={`${id}-ph`}>
          <Input id={`${id}-ph`} value={field.placeholder ?? ''} maxLength={200} disabled={readOnly} onChange={(e) => onChange({ placeholder: e.target.value || undefined })} />
        </Row>
      ) : null}

      {choice ? (
        <Row label={t('options')}>
          <div className="space-y-1.5">
            {(field.options ?? []).map((o, i, all) => (
              <div key={o.id} className="flex items-center gap-1.5">
                <Input
                  value={o.label}
                  maxLength={200}
                  aria-label={t('optionN', { n: i + 1 })}
                  disabled={readOnly}
                  onChange={(e) => onChange({ options: all.map((x) => (x.id === o.id ? { ...x, label: e.target.value } : x)) })}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault()
                      const next = [...all]
                      next.splice(i + 1, 0, { id: newId(), label: '' })
                      onChange({ options: next })
                    }
                  }}
                />
                <Button type="button" variant="ghost" size="icon-sm" aria-label={t('optionUp')} disabled={readOnly || i === 0} onClick={() => {
                  const next = [...all]
                  ;[next[i - 1], next[i]] = [next[i], next[i - 1]]
                  onChange({ options: next })
                }}>
                  <ArrowUp aria-hidden />
                </Button>
                <Button type="button" variant="ghost" size="icon-sm" aria-label={t('optionDown')} disabled={readOnly || i === all.length - 1} onClick={() => {
                  const next = [...all]
                  ;[next[i + 1], next[i]] = [next[i], next[i + 1]]
                  onChange({ options: next })
                }}>
                  <ArrowDown aria-hidden />
                </Button>
                <Button type="button" variant="ghost" size="icon-sm" aria-label={t('optionRemove')} disabled={readOnly} onClick={() => onChange({ options: all.filter((x) => x.id !== o.id) })}>
                  <X aria-hidden />
                </Button>
              </div>
            ))}
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={readOnly || (field.options?.length ?? 0) >= 200}
              onClick={() => onChange({ options: [...(field.options ?? []), { id: newId(), label: '' }] })}
            >
              <Plus aria-hidden /> {t('addOption')}
            </Button>
          </div>
        </Row>
      ) : null}

      {field.type === 'linear_scale' ? (
        <div className="grid gap-3 sm:grid-cols-2">
          <Row label={t('scaleFrom')} htmlFor={`${id}-lo`}>
            <select id={`${id}-lo`} className={selectClass} value={field.scale?.min ?? 1} disabled={readOnly} onChange={(e) => onChange({ scale: { ...(field.scale ?? { max: 5 }), min: Number(e.target.value) as 0 | 1 } })}>
              <option value={0}>0</option>
              <option value={1}>1</option>
            </select>
          </Row>
          <Row label={t('scaleTo')} htmlFor={`${id}-hi`}>
            <select id={`${id}-hi`} className={selectClass} value={field.scale?.max ?? 5} disabled={readOnly} onChange={(e) => onChange({ scale: { ...(field.scale ?? { min: 1 }), max: Number(e.target.value) } })}>
              {Array.from({ length: 9 }, (_, i) => i + 2).map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </Row>
          <Row label={t('scaleMinLabel')} htmlFor={`${id}-lol`}>
            <Input id={`${id}-lol`} value={field.scale?.minLabel ?? ''} maxLength={60} disabled={readOnly} onChange={(e) => onChange({ scale: { min: field.scale?.min ?? 1, max: field.scale?.max ?? 5, ...field.scale, minLabel: e.target.value || undefined } })} />
          </Row>
          <Row label={t('scaleMaxLabel')} htmlFor={`${id}-hil`}>
            <Input id={`${id}-hil`} value={field.scale?.maxLabel ?? ''} maxLength={60} disabled={readOnly} onChange={(e) => onChange({ scale: { min: field.scale?.min ?? 1, max: field.scale?.max ?? 5, ...field.scale, maxLabel: e.target.value || undefined } })} />
          </Row>
        </div>
      ) : null}

      {field.type === 'rating' ? (
        <Row label={t('stars')} htmlFor={`${id}-stars`}>
          <select id={`${id}-stars`} className={selectClass} value={field.stars ?? 5} disabled={readOnly} onChange={(e) => onChange({ stars: Number(e.target.value) })}>
            {[3, 4, 5, 6, 7, 8, 9, 10].map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </Row>
      ) : null}

      {field.type === 'file_upload' ? (
        <div className="space-y-3">
          <Row label={t('fileKinds')}>
            <div className="flex flex-wrap gap-2">
              {FILE_KIND_NAMES.map((k) => {
                const kinds = field.file?.kinds ?? []
                const on = kinds.includes(k)
                return (
                  <label key={k} className={cn('inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-sm', on ? 'border-primary bg-primary/5' : 'border-border')}>
                    <input
                      type="checkbox"
                      className="size-3.5 accent-primary"
                      checked={on}
                      disabled={readOnly || (on && kinds.length === 1)}
                      onChange={(e) => {
                        const next = (e.target.checked ? [...kinds, k] : kinds.filter((x) => x !== k)) as FileKind[]
                        onChange({ file: { maxSizeMb: 5, maxFiles: 1, ...field.file, kinds: next } })
                      }}
                    />
                    {t(`kinds.${k}`)}
                  </label>
                )
              })}
            </div>
          </Row>
          <div className="grid gap-3 sm:grid-cols-2">
            <Row label={t('fileMaxSize')} htmlFor={`${id}-size`}>
              <select id={`${id}-size`} className={selectClass} value={field.file?.maxSizeMb ?? 5} disabled={readOnly} onChange={(e) => onChange({ file: { kinds: ['image', 'pdf'], maxFiles: 1, ...field.file, maxSizeMb: Number(e.target.value) } })}>
                {[1, 2, 5, 10, 25].map((n) => (
                  <option key={n} value={n}>
                    {n} MB
                  </option>
                ))}
              </select>
            </Row>
            <Row label={t('fileMaxFiles')} htmlFor={`${id}-files`}>
              <select id={`${id}-files`} className={selectClass} value={field.file?.maxFiles ?? 1} disabled={readOnly} onChange={(e) => onChange({ file: { kinds: ['image', 'pdf'], maxSizeMb: 5, ...field.file, maxFiles: Number(e.target.value) } })}>
                {[1, 2, 3, 5, 10].map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            </Row>
          </div>
        </div>
      ) : null}

      {field.type === 'phone' ? (
        <Row label={t('defaultCountry')} htmlFor={`${id}-cc`} hint={t('defaultCountryHint')}>
          <select id={`${id}-cc`} className={selectClass} value={field.defaultCountry ?? ''} disabled={readOnly} onChange={(e) => onChange({ defaultCountry: e.target.value || undefined })}>
            <option value="">{t('accountDefault')}</option>
            {PHONE_COUNTRIES.map((c) => (
              <option key={c} value={c}>
                +{c}
              </option>
            ))}
          </select>
        </Row>
      ) : null}

      {field.type === 'consent' ? (
        <label className="flex items-center justify-between gap-3 text-sm">
          <span>
            <span className="block font-medium">{t('whatsappConsent')}</span>
            <span className="block text-xs text-muted-foreground">{t('whatsappConsentHint')}</span>
          </span>
          <Switch checked={Boolean(field.whatsapp)} disabled={readOnly} onCheckedChange={(on) => onChange({ whatsapp: on || undefined })} />
        </label>
      ) : null}

      {(textual || field.type === 'number' || field.type === 'checkboxes') ? (
        <details className="group rounded-lg border border-border px-3 py-2" open={Boolean(field.validation)}>
          <summary className="cursor-pointer text-sm font-medium select-none">{t('validation')}</summary>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            {textual ? (
              <>
                <Row label={t('minLength')} htmlFor={`${id}-minl`}>
                  <Input id={`${id}-minl`} type="number" min={0} value={v.minLength ?? ''} disabled={readOnly} onChange={(e) => setValidation({ minLength: num(e.target.value) })} />
                </Row>
                <Row label={t('maxLength')} htmlFor={`${id}-maxl`}>
                  <Input id={`${id}-maxl`} type="number" min={1} max={5000} value={v.maxLength ?? ''} disabled={readOnly} onChange={(e) => setValidation({ maxLength: num(e.target.value) })} />
                </Row>
                {field.type === 'short_text' ? (
                  <div className="sm:col-span-2">
                    <Row label={t('pattern')} htmlFor={`${id}-pat`} hint={patternBad ? t('patternUnsafe') : t('patternHint')}>
                      <Input id={`${id}-pat`} value={v.pattern ?? ''} maxLength={200} aria-invalid={patternBad || undefined} className="font-mono" disabled={readOnly} onChange={(e) => setValidation({ pattern: e.target.value || undefined })} />
                    </Row>
                  </div>
                ) : null}
              </>
            ) : (
              <>
                <Row label={field.type === 'checkboxes' ? t('minSelected') : t('min')} htmlFor={`${id}-min`}>
                  <Input id={`${id}-min`} type="number" value={v.min ?? ''} disabled={readOnly} onChange={(e) => setValidation({ min: num(e.target.value) })} />
                </Row>
                <Row label={field.type === 'checkboxes' ? t('maxSelected') : t('max')} htmlFor={`${id}-max`}>
                  <Input id={`${id}-max`} type="number" value={v.max ?? ''} disabled={readOnly} onChange={(e) => setValidation({ max: num(e.target.value) })} />
                </Row>
              </>
            )}
          </div>
        </details>
      ) : null}

      {!display && field.type !== 'consent' && field.type !== 'file_upload' ? (
        <Row label={t('mapsTo')} htmlFor={`${id}-map`} hint={t('mapsToHint')}>
          <select
            id={`${id}-map`}
            className={selectClass}
            value={mapsToValue(field.maps_to)}
            disabled={readOnly}
            onChange={(e) => {
              const raw = e.target.value
              onChange({ maps_to: !raw ? undefined : raw.startsWith('cf:') ? { custom_field_id: raw.slice(3) } : (raw as MapsTo) })
            }}
          >
            <option value="">{t('mapsToNone')}</option>
            <optgroup label={t('mapsToContact')}>
              {CONTACT_TARGETS.map((c) => (
                <option key={c} value={c}>
                  {t(`targets.${c}`)}
                </option>
              ))}
            </optgroup>
            {customFields.length ? (
              <optgroup label={t('mapsToCustom')}>
                {customFields.map((c) => (
                  <option key={c.id} value={`cf:${c.id}`}>
                    {c.name}
                  </option>
                ))}
              </optgroup>
            ) : null}
          </select>
        </Row>
      ) : null}

      {!display && field.type !== 'hidden' && field.type !== 'file_upload' ? (
        <details className="rounded-lg border border-border px-3 py-2" open={Boolean(field.logic?.length)}>
          <summary className="cursor-pointer text-sm font-medium select-none">
            {t('logic')}
            {field.logic?.length ? <span className="ms-1 text-muted-foreground">({field.logic.length})</span> : null}
          </summary>
          <div className="mt-3">
            <LogicEditor field={field} schema={schema} disabled={readOnly} onChange={(logic) => onChange({ logic })} />
          </div>
        </details>
      ) : null}

      {!readOnly ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
          <div className="flex items-center gap-2">
            {sectionCount > 1 ? (
              <select
                className={cn(selectClass, 'w-auto')}
                aria-label={t('moveToSection')}
                value={sectionIndex}
                onChange={(e) => onMoveToSection(Number(e.target.value))}
              >
                {Array.from({ length: sectionCount }, (_, i) => (
                  <option key={i} value={i}>
                    {t('sectionN', { n: i + 1 })}
                  </option>
                ))}
              </select>
            ) : null}
            <span className="text-xs text-muted-foreground">{tType(field.type)}</span>
          </div>
          <div className="flex items-center gap-1">
            {!display && field.type !== 'hidden' ? (
              <label className="me-2 inline-flex items-center gap-2 text-sm">
                {t('required')}
                <Switch checked={Boolean(field.required)} onCheckedChange={(on) => onChange({ required: on || undefined })} />
              </label>
            ) : null}
            <Button type="button" variant="ghost" size="icon-sm" onClick={onDuplicate} aria-label={t('duplicate')}>
              <Copy aria-hidden />
            </Button>
            <Button type="button" variant="ghost" size="icon-sm" onClick={onDelete} aria-label={t('delete')}>
              <Trash2 aria-hidden />
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  )
}
