'use client'

import { useId, useRef, useState, type ReactNode } from 'react'
import { useTranslations } from 'next-intl'
import { Loader2, Paperclip, Star, X } from 'lucide-react'

import { cn } from '@/lib/utils'
import { FILE_KINDS, type AnswerError, type AnswerValue, type FormField } from '@/lib/forms/schema'

/**
 * One question on a form, as the person filling it in sees it. Native
 * inputs with `name` attributes throughout: accessible, keyboard-friendly
 * and ready for a plain HTML form post. Used by the public page and the
 * builder's live preview alike.
 */

export const inputClass =
  'w-full min-w-0 rounded-lg border border-input bg-background px-3 py-2.5 text-base text-foreground shadow-xs outline-none transition-colors placeholder:text-muted-foreground focus-visible:border-[var(--form-accent)] focus-visible:ring-3 focus-visible:ring-[var(--form-accent)]/25 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 disabled:cursor-not-allowed disabled:opacity-60 sm:text-sm dark:bg-input/30'

const choiceClass =
  'size-4 shrink-0 accent-[var(--form-accent)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--form-accent)]'

/** Country codes offered next to a phone field (the field's default is added when missing). */
export const PHONE_COUNTRIES = ['91', '1', '44', '971', '966', '974', '965', '968', '973', '65', '60', '61', '94', '977', '880', '92', '27', '234', '254', '49', '33', '34', '55', '52', '82', '81'] as const

export interface UploadedFile {
  token: string
  name: string
  size: number
}

export interface FieldProps {
  field: FormField
  value: AnswerValue | undefined
  onChange: (value: AnswerValue | undefined) => void
  error?: AnswerError
  disabled?: boolean
  /** Phone fields without their own default country. */
  defaultCountry: string
  /** File fields: upload one file, resolve to a token the submit sends. */
  onUpload?: (field: FormField, file: File) => Promise<UploadedFile>
  files?: UploadedFile[]
  onFilesChange?: (files: UploadedFile[]) => void
}

function Shell({
  field,
  inputId,
  error,
  children,
  as = 'div',
}: {
  field: FormField
  inputId: string
  error?: AnswerError
  children: ReactNode
  as?: 'div' | 'fieldset'
}) {
  const t = useTranslations('FormPublic')
  const helpId = `${inputId}-help`
  const errId = `${inputId}-error`
  const Label = as === 'fieldset' ? 'legend' : 'label'
  return (
    <div className="space-y-2" data-field={field.id}>
      {(() => {
        const inner = (
          <>
            <Label
              {...(as === 'fieldset' ? {} : { htmlFor: inputId })}
              className="block text-sm font-medium text-foreground"
            >
              {field.label}
              {field.required ? (
                <span className="ms-0.5 text-destructive" aria-hidden>
                  *
                </span>
              ) : null}
              {field.required ? <span className="sr-only"> ({t('required')})</span> : null}
            </Label>
            {field.help ? (
              <p id={helpId} className="mt-1 text-sm whitespace-pre-line text-muted-foreground">
                {field.help}
              </p>
            ) : null}
            <div className="mt-2">{children}</div>
          </>
        )
        return as === 'fieldset' ? (
          <fieldset aria-describedby={error ? errId : field.help ? helpId : undefined} aria-invalid={error ? true : undefined}>
            {inner}
          </fieldset>
        ) : (
          inner
        )
      })()}
      {error ? (
        <p id={errId} role="alert" className="text-sm font-medium text-destructive">
          {t(`errors.${error}`)}
        </p>
      ) : null}
    </div>
  )
}

function described(field: FormField, inputId: string, error?: AnswerError) {
  const ids = [field.help ? `${inputId}-help` : null, error ? `${inputId}-error` : null].filter(Boolean)
  return {
    'aria-describedby': ids.length ? ids.join(' ') : undefined,
    'aria-invalid': error ? (true as const) : undefined,
    'aria-required': field.required ? (true as const) : undefined,
  }
}

function asText(v: AnswerValue | undefined): string {
  return typeof v === 'string' ? v : typeof v === 'number' ? String(v) : ''
}

/** "+91 98765 43210" → ["91", "98765 43210"]; anything else stays in the number box. */
export function splitPhone(value: string, fallback: string): [string, string] {
  const m = /^\+(\d{1,4})\s(.*)$/.exec(value)
  if (m && (PHONE_COUNTRIES as readonly string[]).includes(m[1])) return [m[1], m[2]]
  if (m && m[1] === fallback) return [m[1], m[2]]
  return [fallback, value]
}

export function joinPhone(country: string, number: string): string {
  const n = number.trim()
  if (!n) return ''
  return n.startsWith('+') ? n : `+${country} ${n}`
}

function PhoneInput({ field, value, onChange, error, disabled, defaultCountry }: FieldProps) {
  const t = useTranslations('FormPublic')
  const id = useId()
  const fallback = field.defaultCountry ?? defaultCountry
  const [country, number] = splitPhone(asText(value), fallback)
  const countries = (PHONE_COUNTRIES as readonly string[]).includes(fallback) ? PHONE_COUNTRIES : [fallback, ...PHONE_COUNTRIES]
  return (
    <Shell field={field} inputId={id} error={error}>
      <div className="flex gap-2">
        <select
          aria-label={t('countryCode')}
          className={cn(inputClass, 'w-24 shrink-0 px-2')}
          value={country}
          disabled={disabled}
          onChange={(e) => onChange(joinPhone(e.target.value, number) || undefined)}
        >
          {countries.map((c) => (
            <option key={c} value={c}>
              +{c}
            </option>
          ))}
        </select>
        <input
          id={id}
          name={field.id}
          type="tel"
          inputMode="tel"
          autoComplete="tel-national"
          className={inputClass}
          placeholder={field.placeholder}
          value={number}
          disabled={disabled}
          maxLength={24}
          onChange={(e) => onChange(joinPhone(country, e.target.value) || undefined)}
          {...described(field, id, error)}
        />
      </div>
    </Shell>
  )
}

function TextInput({ field, value, onChange, error, disabled }: FieldProps) {
  const id = useId()
  const common = {
    id,
    name: field.id,
    className: inputClass,
    placeholder: field.placeholder,
    disabled,
    ...described(field, id, error),
  }
  const max = field.validation?.maxLength
  switch (field.type) {
    case 'paragraph':
      return (
        <Shell field={field} inputId={id} error={error}>
          <textarea
            {...common}
            rows={4}
            maxLength={Math.min(max ?? 5000, 5000)}
            className={cn(inputClass, 'min-h-24 resize-y')}
            value={asText(value)}
            onChange={(e) => onChange(e.target.value)}
          />
        </Shell>
      )
    case 'email':
      return (
        <Shell field={field} inputId={id} error={error}>
          <input {...common} type="email" inputMode="email" autoComplete="email" value={asText(value)} onChange={(e) => onChange(e.target.value)} />
        </Shell>
      )
    case 'number':
      return (
        <Shell field={field} inputId={id} error={error}>
          <input
            {...common}
            type="number"
            inputMode="decimal"
            min={field.validation?.min}
            max={field.validation?.max}
            value={asText(value)}
            onChange={(e) => onChange(e.target.value)}
          />
        </Shell>
      )
    case 'date':
      return (
        <Shell field={field} inputId={id} error={error}>
          <input {...common} type="date" value={asText(value)} onChange={(e) => onChange(e.target.value)} />
        </Shell>
      )
    case 'time':
      return (
        <Shell field={field} inputId={id} error={error}>
          <input {...common} type="time" value={asText(value)} onChange={(e) => onChange(e.target.value)} />
        </Shell>
      )
    default:
      return (
        <Shell field={field} inputId={id} error={error}>
          <input
            {...common}
            type="text"
            autoComplete={field.maps_to === 'name' ? 'name' : field.maps_to === 'company' ? 'organization' : field.maps_to === 'city' ? 'address-level2' : undefined}
            maxLength={Math.min(max ?? 500, 500)}
            value={asText(value)}
            onChange={(e) => onChange(e.target.value)}
          />
        </Shell>
      )
  }
}

function ChoiceInput({ field, value, onChange, error, disabled }: FieldProps) {
  const t = useTranslations('FormPublic')
  const id = useId()
  const opts = field.options ?? []
  if (field.type === 'dropdown') {
    return (
      <Shell field={field} inputId={id} error={error}>
        <select
          id={id}
          name={field.id}
          className={inputClass}
          value={asText(value)}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value || undefined)}
          {...described(field, id, error)}
        >
          <option value="">{field.placeholder || t('choose')}</option>
          {opts.map((o) => (
            <option key={o.id} value={o.id}>
              {o.label}
            </option>
          ))}
        </select>
      </Shell>
    )
  }
  const multi = field.type === 'checkboxes'
  const selected = multi ? (Array.isArray(value) ? value : []) : asText(value)
  return (
    <Shell field={field} inputId={id} error={error} as="fieldset">
      <div className="space-y-1" role={multi ? undefined : 'radiogroup'}>
        {opts.map((o) => {
          const checked = multi ? (selected as string[]).includes(o.id) : selected === o.id
          return (
            <label
              key={o.id}
              className={cn(
                'flex cursor-pointer items-center gap-3 rounded-lg border px-3 py-2.5 text-sm transition-colors',
                checked ? 'border-[var(--form-accent)] bg-[var(--form-accent)]/5' : 'border-border hover:bg-muted/50',
                disabled && 'cursor-not-allowed opacity-60',
              )}
            >
              <input
                type={multi ? 'checkbox' : 'radio'}
                name={field.id}
                value={o.id}
                className={choiceClass}
                checked={checked}
                disabled={disabled}
                onChange={(e) => {
                  if (!multi) return onChange(o.id)
                  const cur = selected as string[]
                  onChange(e.target.checked ? [...cur, o.id] : cur.filter((x) => x !== o.id))
                }}
              />
              <span className="text-foreground">{o.label}</span>
            </label>
          )
        })}
      </div>
    </Shell>
  )
}

function ScaleInput({ field, value, onChange, error, disabled }: FieldProps) {
  const id = useId()
  const lo = field.scale?.min ?? 1
  const hi = field.scale?.max ?? 5
  const current = typeof value === 'number' ? value : value ? Number(value) : null
  const points = Array.from({ length: hi - lo + 1 }, (_, i) => lo + i)
  return (
    <Shell field={field} inputId={id} error={error} as="fieldset">
      <div className="flex flex-wrap gap-1.5" role="radiogroup">
        {points.map((p) => (
          <label
            key={p}
            className={cn(
              'flex size-10 cursor-pointer items-center justify-center rounded-lg border text-sm font-medium transition-colors focus-within:ring-3 focus-within:ring-[var(--form-accent)]/30',
              current === p ? 'border-[var(--form-accent)] bg-[var(--form-accent)] text-white' : 'border-border hover:bg-muted/50',
              disabled && 'cursor-not-allowed opacity-60',
            )}
          >
            <input type="radio" name={field.id} value={p} className="sr-only" checked={current === p} disabled={disabled} onChange={() => onChange(p)} />
            {p}
          </label>
        ))}
      </div>
      {field.scale?.minLabel || field.scale?.maxLabel ? (
        <div className="mt-1.5 flex justify-between gap-4 text-xs text-muted-foreground">
          <span>{field.scale?.minLabel}</span>
          <span className="text-end">{field.scale?.maxLabel}</span>
        </div>
      ) : null}
    </Shell>
  )
}

function RatingInput({ field, value, onChange, error, disabled }: FieldProps) {
  const t = useTranslations('FormPublic')
  const id = useId()
  const stars = field.stars ?? 5
  const current = typeof value === 'number' ? value : value ? Number(value) : 0
  const [hover, setHover] = useState(0)
  const shown = hover || current
  return (
    <Shell field={field} inputId={id} error={error} as="fieldset">
      <div className="flex gap-1" role="radiogroup" onMouseLeave={() => setHover(0)}>
        {Array.from({ length: stars }, (_, i) => i + 1).map((n) => (
          <label key={n} className={cn('cursor-pointer rounded p-0.5 focus-within:ring-3 focus-within:ring-[var(--form-accent)]/30', disabled && 'cursor-not-allowed')} onMouseEnter={() => !disabled && setHover(n)}>
            <input type="radio" name={field.id} value={n} className="sr-only" checked={current === n} disabled={disabled} onChange={() => onChange(n)} aria-label={t('stars', { count: n })} />
            <Star className={cn('size-7 transition-colors', n <= shown ? 'fill-amber-400 text-amber-400' : 'text-muted-foreground/50')} aria-hidden />
          </label>
        ))}
      </div>
    </Shell>
  )
}

function ConsentInput({ field, value, onChange, error, disabled }: FieldProps) {
  const t = useTranslations('FormPublic')
  const id = useId()
  return (
    <div className="space-y-2" data-field={field.id}>
      <label htmlFor={id} className={cn('flex cursor-pointer items-start gap-3 text-sm', disabled && 'cursor-not-allowed opacity-60')}>
        <input
          id={id}
          name={field.id}
          type="checkbox"
          value="true"
          className={cn(choiceClass, 'mt-0.5')}
          checked={value === true}
          disabled={disabled}
          onChange={(e) => onChange(e.target.checked ? true : undefined)}
          {...described(field, id, error)}
        />
        <span className="whitespace-pre-line text-foreground">
          {field.label}
          {field.required ? (
            <span className="ms-0.5 text-destructive" aria-hidden>
              *
            </span>
          ) : null}
          {field.required ? <span className="sr-only"> ({t('required')})</span> : null}
        </span>
      </label>
      {field.help ? (
        <p id={`${id}-help`} className="ps-7 text-xs text-muted-foreground">
          {field.help}
        </p>
      ) : null}
      {error ? (
        <p id={`${id}-error`} role="alert" className="ps-7 text-sm font-medium text-destructive">
          {t(`errors.${error}`)}
        </p>
      ) : null}
    </div>
  )
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`
  return `${(n / 1024 / 1024).toFixed(1)} MB`
}

function FileInput({ field, error, disabled, onUpload, files = [], onFilesChange, onChange }: FieldProps) {
  const t = useTranslations('FormPublic')
  const id = useId()
  const ref = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [localError, setLocalError] = useState<string | null>(null)
  const cfg = field.file ?? { kinds: ['image', 'pdf'], maxSizeMb: 5, maxFiles: 1 }
  const accept = cfg.kinds.flatMap((k) => FILE_KINDS[k]).join(',')
  const full = files.length >= cfg.maxFiles

  const pick = async (list: FileList | null) => {
    if (!list?.length) return
    setLocalError(null)
    const room = cfg.maxFiles - files.length
    const chosen = Array.from(list).slice(0, room)
    const next = [...files]
    setBusy(true)
    try {
      for (const file of chosen) {
        if (file.size > cfg.maxSizeMb * 1024 * 1024) {
          setLocalError(t('fileTooBig', { name: file.name, max: cfg.maxSizeMb }))
          continue
        }
        if (!onUpload) {
          setLocalError(t('uploadPreview'))
          break
        }
        try {
          next.push(await onUpload(field, file))
        } catch (err) {
          setLocalError(err instanceof Error && err.message ? err.message : t('uploadFailed'))
        }
      }
    } finally {
      setBusy(false)
      onFilesChange?.(next)
      onChange(next.length ? next.map((f) => f.token) : undefined)
      if (ref.current) ref.current.value = ''
    }
  }

  return (
    <Shell field={field} inputId={id} error={error}>
      <div className="space-y-2">
        {files.map((f) => (
          <div key={f.token} className="flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-sm">
            <Paperclip className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            <span className="min-w-0 flex-1 truncate">{f.name}</span>
            <span className="shrink-0 text-xs text-muted-foreground">{formatBytes(f.size)}</span>
            <button
              type="button"
              className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
              aria-label={t('removeFile', { name: f.name })}
              disabled={disabled}
              onClick={() => {
                const next = files.filter((x) => x.token !== f.token)
                onFilesChange?.(next)
                onChange(next.length ? next.map((x) => x.token) : undefined)
              }}
            >
              <X className="size-4" aria-hidden />
            </button>
          </div>
        ))}
        {!full ? (
          <label
            htmlFor={id}
            className={cn(
              'flex cursor-pointer items-center justify-center gap-2 rounded-lg border border-dashed border-border px-3 py-4 text-sm text-muted-foreground transition-colors hover:bg-muted/40',
              (disabled || busy) && 'cursor-not-allowed opacity-60',
            )}
          >
            {busy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Paperclip className="size-4" aria-hidden />}
            {busy ? t('uploading') : t('chooseFile', { max: cfg.maxSizeMb })}
            <input
              ref={ref}
              id={id}
              type="file"
              className="sr-only"
              accept={accept}
              multiple={cfg.maxFiles - files.length > 1}
              disabled={disabled || busy}
              onChange={(e) => void pick(e.target.files)}
              {...described(field, id, error)}
            />
          </label>
        ) : null}
        {localError ? (
          <p role="alert" className="text-sm text-destructive">
            {localError}
          </p>
        ) : null}
      </div>
    </Shell>
  )
}

/** One field, by type. Hidden fields render nothing visible. */
export function FormFieldView(props: FieldProps) {
  const { field } = props
  switch (field.type) {
    case 'heading':
      return (
        <div className="space-y-1 pt-2" data-field={field.id}>
          <h3 className="text-lg font-semibold text-foreground">{field.label}</h3>
          {field.help ? <p className="text-sm whitespace-pre-line text-muted-foreground">{field.help}</p> : null}
        </div>
      )
    case 'description':
      return (
        <p className="text-sm whitespace-pre-line text-muted-foreground" data-field={field.id}>
          {field.help || field.label}
        </p>
      )
    case 'hidden':
      return <input type="hidden" name={field.id} value={asText(props.value)} />
    case 'phone':
      return <PhoneInput {...props} />
    case 'dropdown':
    case 'multiple_choice':
    case 'checkboxes':
      return <ChoiceInput {...props} />
    case 'linear_scale':
      return <ScaleInput {...props} />
    case 'rating':
      return <RatingInput {...props} />
    case 'consent':
      return <ConsentInput {...props} />
    case 'file_upload':
      return <FileInput {...props} />
    default:
      return <TextInput {...props} />
  }
}
