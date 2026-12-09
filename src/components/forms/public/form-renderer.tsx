'use client'

import { useMemo, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from 'react'
import { useTranslations } from 'next-intl'
import { ArrowLeft, ArrowRight, CheckCircle2, Loader2, MessageCircle } from 'lucide-react'

import { cn } from '@/lib/utils'
import {
  answerSchema,
  evaluateLogic,
  validateAnswers,
  type AnswerError,
  type AnswerValue,
  type Answers,
  type FormField,
  type FormSchema,
  type FormSettings,
  type FormTheme,
} from '@/lib/forms/schema'
import { FormFieldView, type UploadedFile } from './form-fields'

export const DEFAULT_ACCENT = '#16a34a'

export interface SubmitResult {
  ok: true
  /** Thank-you text (the form's confirmation message, or the default). */
  message?: string
  /** Go here instead of showing the thank-you screen (http/https only). */
  redirectUrl?: string | null
  /** "Continue on WhatsApp" link, when the form offers one. */
  whatsappUrl?: string | null
  /** Its button text (null = the default). */
  whatsappLabel?: string | null
  reference?: string | null
}

export interface SubmitFailure {
  ok: false
  /** Per-field errors from the server, keyed by field id. */
  errors?: Record<string, AnswerError>
  message?: string
}

export interface FormRendererProps {
  schema: FormSchema
  title: string
  description?: string | null
  theme?: FormTheme
  settings: Pick<FormSettings, 'privacy_url' | 'purpose_text'>
  /** Business name and logo above the form. */
  businessName?: string | null
  /** Country code for phone fields without their own. */
  defaultCountry: string
  /** Values for hidden fields, by field id (from URL parameters). */
  hiddenValues?: Record<string, string>
  /** null = preview (nothing is sent; the thank-you screen shows the preview note). */
  onSubmit: ((answers: Record<string, AnswerValue>) => Promise<SubmitResult | SubmitFailure>) | null
  onUpload?: (field: FormField, file: File) => Promise<UploadedFile>
  /** Rendered above the submit button (captcha, honeypot). */
  beforeSubmit?: ReactNode
  /** Disable submit until the page is ready (e.g. captcha solved). */
  submitDisabled?: boolean
  /** Thank-you text when the form sets none, and preview overrides. */
  previewConfirmation?: { message: string; whatsappLabel?: string | null }
  className?: string
  /** Called with the document height whenever the layout changes (embed). */
  onLayout?: () => void
}

/**
 * A form, filled in one section at a time. The builder's preview and the
 * public page render this same component, so what an admin sees is what
 * people get. Logic and validation come from src/lib/forms/schema.ts:
 * Next checks the questions on the current section; Submit checks the
 * whole answer set the way the server will.
 */
export function FormRenderer(props: FormRendererProps) {
  const { schema, theme, onSubmit, hiddenValues } = props
  const t = useTranslations('FormPublic')
  const [answers, setAnswers] = useState<Answers>(() => {
    const init: Answers = {}
    for (const s of schema.sections) for (const f of s.fields) {
      if (f.type === 'hidden' && hiddenValues?.[f.id]) init[f.id] = hiddenValues[f.id]
    }
    return init
  })
  const [files, setFiles] = useState<Record<string, UploadedFile[]>>({})
  const [errors, setErrors] = useState<Record<string, AnswerError>>({})
  const [sectionId, setSectionId] = useState<string | null>(schema.sections[0]?.id ?? null)
  const [history, setHistory] = useState<string[]>([])
  const [submitting, setSubmitting] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)
  const [done, setDone] = useState<SubmitResult | null>(null)
  const topRef = useRef<HTMLDivElement>(null)

  const logic = useMemo(() => evaluateLogic(schema, answers), [schema, answers])
  const section = schema.sections.find((s) => s.id === sectionId) ?? schema.sections[0]
  const position = section ? logic.path.indexOf(section.id) : -1
  const isLast = position === -1 || position === logic.path.length - 1
  const accent = theme?.accent ?? DEFAULT_ACCENT
  const style = { '--form-accent': accent } as CSSProperties

  const scrollTop = () => {
    topRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    props.onLayout?.()
  }

  const set = (fieldId: string, value: AnswerValue | undefined) => {
    setAnswers((a) => ({ ...a, [fieldId]: value }))
    if (errors[fieldId]) setErrors((e) => {
      const next = { ...e }
      delete next[fieldId]
      return next
    })
  }

  /** Errors for the visible questions on one section. */
  const sectionErrors = (sid: string): Record<string, AnswerError> => {
    const out: Record<string, AnswerError> = {}
    const s = schema.sections.find((x) => x.id === sid)
    for (const f of s?.fields ?? []) {
      if (!logic.visible.has(f.id) || f.type === 'heading' || f.type === 'description' || f.type === 'hidden') continue
      const r = answerSchema(f).safeParse(answers[f.id])
      if (!r.success) out[f.id] = (r.error.issues[0]?.message as AnswerError) ?? 'invalid'
    }
    return out
  }

  const focusFirstError = (errs: Record<string, AnswerError>) => {
    const first = Object.keys(errs)[0]
    if (!first) return
    requestAnimationFrame(() => {
      const el = document.querySelector<HTMLElement>(`[data-field="${CSS.escape(first)}"] input, [data-field="${CSS.escape(first)}"] select, [data-field="${CSS.escape(first)}"] textarea`)
      el?.focus()
      props.onLayout?.()
    })
  }

  const next = () => {
    if (!section) return
    const errs = sectionErrors(section.id)
    setErrors(errs)
    if (Object.keys(errs).length) return focusFirstError(errs)
    const following = logic.path[position + 1]
    if (following) {
      setHistory((h) => [...h, section.id])
      setSectionId(following)
      scrollTop()
    }
  }

  const back = () => {
    const prev = history[history.length - 1]
    if (!prev) return
    setHistory((h) => h.slice(0, -1))
    setSectionId(prev)
    setErrors({})
    scrollTop()
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setFormError(null)
    if (!isLast) return next()
    const result = validateAnswers(schema, answers)
    if (!result.ok) {
      setErrors(result.errors)
      // Go to the first section on the path with a problem.
      const bad = logic.path.find((sid) => schema.sections.find((s) => s.id === sid)?.fields.some((f) => result.errors[f.id]))
      if (bad && bad !== section?.id) {
        setSectionId(bad)
        setHistory(logic.path.slice(0, logic.path.indexOf(bad)))
      }
      return focusFirstError(result.errors)
    }
    if (!onSubmit) {
      setDone({ ok: true, message: props.previewConfirmation?.message })
      scrollTop()
      return
    }
    setSubmitting(true)
    try {
      const res = await onSubmit(result.answers)
      if (res.ok) {
        if (res.redirectUrl) {
          window.location.assign(res.redirectUrl)
          return
        }
        setDone(res)
        scrollTop()
      } else {
        if (res.errors && Object.keys(res.errors).length) {
          setErrors(res.errors)
          focusFirstError(res.errors)
        }
        setFormError(res.message ?? t('submitFailed'))
      }
    } catch {
      setFormError(t('submitFailed'))
    } finally {
      setSubmitting(false)
    }
  }

  const header = (
    <div className="space-y-2">
      {theme?.logo_url || props.businessName ? (
        <div className="flex items-center gap-2.5">
          {theme?.logo_url ? (
            // eslint-disable-next-line @next/next/no-img-element -- any https logo the business set
            <img src={theme.logo_url} alt="" className="size-9 rounded-md object-contain" />
          ) : null}
          {props.businessName ? <span className="text-sm font-medium text-muted-foreground">{props.businessName}</span> : null}
        </div>
      ) : null}
      <h1 className="text-2xl font-semibold tracking-tight text-foreground">{props.title}</h1>
      {props.description ? <p className="text-sm whitespace-pre-line text-muted-foreground">{props.description}</p> : null}
    </div>
  )

  if (done) {
    return (
      <div ref={topRef} style={style} className={cn('mx-auto w-full max-w-2xl', props.className)}>
        <div className="overflow-hidden rounded-2xl border border-border bg-card shadow-sm">
          <div className="h-2" style={{ background: accent }} />
          <div className="space-y-4 p-6 text-center sm:p-8" role="status">
            <CheckCircle2 className="mx-auto size-12" style={{ color: accent }} aria-hidden />
            <h1 className="text-xl font-semibold text-foreground">{t('thanksTitle')}</h1>
            <p className="text-sm whitespace-pre-line text-muted-foreground">{done.message || t('thanksDefault')}</p>
            {done.reference ? <p className="text-xs text-muted-foreground">{t('reference', { reference: done.reference })}</p> : null}
            {done.whatsappUrl || (!onSubmit && props.previewConfirmation?.whatsappLabel) ? (
              <a
                href={done.whatsappUrl ?? '#'}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-2 rounded-lg bg-[#25D366] px-4 py-2.5 text-sm font-semibold text-white shadow-sm hover:brightness-95"
                onClick={(e) => {
                  if (!done.whatsappUrl) e.preventDefault()
                }}
              >
                <MessageCircle className="size-4" aria-hidden />
                {done.whatsappLabel || props.previewConfirmation?.whatsappLabel || t('continueOnWhatsApp')}
              </a>
            ) : null}
            {!onSubmit ? <p className="text-xs text-muted-foreground">{t('previewNote')}</p> : null}
          </div>
        </div>
      </div>
    )
  }

  if (!section) {
    return (
      <div style={style} className={cn('mx-auto w-full max-w-2xl rounded-2xl border border-dashed border-border p-8 text-center text-sm text-muted-foreground', props.className)}>
        {t('empty')}
      </div>
    )
  }

  const steps = logic.path.length
  const progress = steps > 1 ? Math.round(((position + 1) / steps) * 100) : null

  return (
    <div ref={topRef} style={style} className={cn('mx-auto w-full max-w-2xl', props.className)}>
      <form onSubmit={submit} noValidate className="overflow-hidden rounded-2xl border border-border bg-card shadow-sm">
        {theme?.cover_url ? (
          // eslint-disable-next-line @next/next/no-img-element -- any https cover the business set
          <img src={theme.cover_url} alt="" className="h-32 w-full object-cover sm:h-40" />
        ) : (
          <div className="h-2" style={{ background: accent }} />
        )}
        <div className="space-y-6 p-5 sm:p-8">
          {position <= 0 ? header : null}
          {progress !== null ? (
            <div className="space-y-1.5">
              <div className="flex justify-between text-xs text-muted-foreground">
                <span>{t('step', { current: position + 1, total: steps })}</span>
                <span>{progress}%</span>
              </div>
              <div className="h-1.5 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress} aria-label={t('progress')}>
                <div className="h-full rounded-full transition-all" style={{ width: `${progress}%`, background: accent }} />
              </div>
            </div>
          ) : null}
          {section.title || section.description ? (
            <div className="space-y-1 border-b border-border pb-4">
              {section.title ? <h2 className="text-lg font-semibold text-foreground">{section.title}</h2> : null}
              {section.description ? <p className="text-sm whitespace-pre-line text-muted-foreground">{section.description}</p> : null}
            </div>
          ) : null}

          <div className="space-y-6">
            {section.fields
              .filter((f) => logic.visible.has(f.id))
              .map((f) => (
                <FormFieldView
                  key={f.id}
                  field={f}
                  value={answers[f.id]}
                  onChange={(v) => set(f.id, v)}
                  error={errors[f.id]}
                  disabled={submitting}
                  defaultCountry={props.defaultCountry}
                  onUpload={props.onUpload}
                  files={files[f.id]}
                  onFilesChange={(list) => setFiles((cur) => ({ ...cur, [f.id]: list }))}
                />
              ))}
          </div>

          {isLast ? (
            <>
              {props.settings.purpose_text ? (
                <p className="text-xs whitespace-pre-line text-muted-foreground">{props.settings.purpose_text}</p>
              ) : null}
              {props.beforeSubmit}
            </>
          ) : null}

          {formError ? (
            <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">
              {formError}
            </p>
          ) : null}

          <div className="flex items-center justify-between gap-3">
            {history.length ? (
              <button
                type="button"
                onClick={back}
                className="inline-flex items-center gap-1.5 rounded-lg px-3 py-2.5 text-sm font-medium text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <ArrowLeft className="size-4" aria-hidden /> {t('back')}
              </button>
            ) : (
              <span />
            )}
            <button
              type="submit"
              disabled={submitting || (isLast && props.submitDisabled)}
              className="inline-flex min-w-28 items-center justify-center gap-1.5 rounded-lg px-5 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:brightness-95 focus-visible:ring-3 focus-visible:ring-[var(--form-accent)]/40 focus-visible:outline-none disabled:opacity-60"
              style={{ background: accent }}
            >
              {submitting ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
              {isLast ? theme?.button_text || t('submit') : t('next')}
              {!isLast ? <ArrowRight className="size-4" aria-hidden /> : null}
            </button>
          </div>

          {/* Privacy notice on every form (DPDP): who gets the answers, the
              right to have them deleted, and the policy when there is one. */}
          {isLast ? (
            <p className="text-center text-xs text-muted-foreground">
              {props.businessName ? t('privacyNotice', { business: props.businessName }) : t('privacyNoticeGeneric')}
              {props.settings.privacy_url ? (
                <>
                  {' '}
                  {t.rich('privacy', {
                    link: (chunks) => (
                      <a href={props.settings.privacy_url!} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2 hover:text-foreground">
                        {chunks}
                      </a>
                    ),
                  })}
                </>
              ) : null}
            </p>
          ) : null}
        </div>
      </form>
    </div>
  )
}
