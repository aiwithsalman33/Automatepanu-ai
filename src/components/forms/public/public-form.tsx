'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslations } from 'next-intl'

import type { UtmKey } from '@/lib/forms/embed'
import { EMBED_MESSAGE } from '@/lib/forms/embed'
import type { PublicSettings } from '@/lib/forms/public-form'
import type { AnswerError, AnswerValue, FormField, FormSchema, FormTheme } from '@/lib/forms/schema'
import { HONEYPOT_FIELD } from '@/lib/forms/submission'
import type { UploadedFile } from './form-fields'
import { FormRenderer, type SubmitFailure, type SubmitResult } from './form-renderer'
import { TurnstileWidget } from './turnstile-widget'

export interface PublicFormProps {
  publicId: string
  title: string
  description: string | null
  schema: FormSchema
  theme: FormTheme
  settings: PublicSettings
  businessName: string
  defaultCountry: string
  hiddenValues: Record<string, string>
  utm: Partial<Record<UtmKey, string>>
  /** Turnstile site key when the captcha applies to this form. */
  siteKey: string | null
  embed: boolean
}

interface ApiReply {
  ok?: boolean
  code?: string
  errors?: Record<string, AnswerError>
  confirmation?: {
    message: string | null
    redirect_url: string | null
    reference: string | null
    whatsapp?: { url: string; label: string | null } | null
  }
  token?: string
  name?: string
  size?: number
}

/** The public page's live part: the form, the captcha, the honeypot and the calls. */
export function PublicForm(props: PublicFormProps) {
  const t = useTranslations('FormPublic')
  const started = useRef(0)
  const [captcha, setCaptcha] = useState<string | null>(null)
  const [captchaRound, setCaptchaRound] = useState(0)
  const [honeypot, setHoneypot] = useState('')

  useEffect(() => {
    started.current = Date.now()
  }, [])

  // Embedded: tell the host page how tall the form is.
  useEffect(() => {
    if (!props.embed || window.parent === window) return
    const post = () =>
      window.parent.postMessage(
        { type: EMBED_MESSAGE, id: props.publicId, height: document.documentElement.scrollHeight },
        '*',
      )
    post()
    const ro = new ResizeObserver(post)
    ro.observe(document.body)
    return () => ro.disconnect()
  }, [props.embed, props.publicId])

  const failureMessage = useCallback(
    (status: number, code: string | undefined): string => {
      if (status === 429) return t('tooManyAttempts')
      switch (code) {
        case 'captcha_required':
          return t('captchaRequired')
        case 'captcha_failed':
          return t('captchaFailed')
        case 'already_responded':
          return t('alreadyResponded')
        case 'closed':
          return t('closedTitle')
        case 'invalid_answers':
          return t('fixErrors')
        default:
          return t('submitFailed')
      }
    },
    [t],
  )

  const onSubmit = useCallback(
    async (answers: Record<string, AnswerValue>): Promise<SubmitResult | SubmitFailure> => {
      const res = await fetch(`/api/forms/${encodeURIComponent(props.publicId)}/submit`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          answers,
          captcha: captcha ?? '',
          [HONEYPOT_FIELD]: honeypot,
          elapsed_ms: Date.now() - started.current,
          utm: props.utm,
          page_url: props.embed ? null : window.location.href,
          referrer: document.referrer || null,
        }),
      })
      const data = (await res.json().catch(() => ({}))) as ApiReply
      // A token works once: get a fresh one for any further attempt.
      if (props.siteKey) {
        setCaptcha(null)
        setCaptchaRound((n) => n + 1)
      }
      if (res.ok && data.ok && data.confirmation) {
        return {
          ok: true,
          message: data.confirmation.message ?? undefined,
          redirectUrl: data.confirmation.redirect_url,
          reference: data.confirmation.reference,
          whatsappUrl: data.confirmation.whatsapp?.url ?? null,
          whatsappLabel: data.confirmation.whatsapp?.label ?? null,
        }
      }
      return { ok: false, errors: data.errors, message: failureMessage(res.status, data.code) }
    },
    [captcha, honeypot, props.publicId, props.utm, props.embed, props.siteKey, failureMessage],
  )

  const onUpload = useCallback(
    async (field: FormField, file: File): Promise<UploadedFile> => {
      const body = new FormData()
      body.set('field', field.id)
      body.set('file', file)
      const res = await fetch(`/api/forms/${encodeURIComponent(props.publicId)}/upload`, { method: 'POST', body })
      const data = (await res.json().catch(() => ({}))) as ApiReply
      if (!res.ok || !data.token) {
        const key =
          res.status === 429
            ? 'tooManyAttempts'
            : data.code === 'file_type'
              ? 'fileType'
              : data.code === 'storage_unavailable'
                ? 'uploadUnavailable'
                : 'uploadFailed'
        throw new Error(t(key))
      }
      return { token: data.token, name: data.name ?? file.name, size: data.size ?? file.size }
    },
    [props.publicId, t],
  )

  const beforeSubmit = (
    <>
      {/* Honeypot: off-screen and out of the tab order; people never fill it. */}
      <div aria-hidden className="absolute -left-[9999px] h-px w-px overflow-hidden">
        <label>
          {t('honeypot')}
          <input
            type="text"
            name={HONEYPOT_FIELD}
            tabIndex={-1}
            autoComplete="off"
            value={honeypot}
            onChange={(e) => setHoneypot(e.target.value)}
          />
        </label>
      </div>
      {props.siteKey ? (
        <div aria-label={t('securityCheck')}>
          <TurnstileWidget key={captchaRound} siteKey={props.siteKey} language={props.settings.language} onToken={setCaptcha} />
        </div>
      ) : null}
    </>
  )

  return (
    <FormRenderer
      schema={props.schema}
      title={props.title}
      description={props.description}
      theme={props.theme}
      settings={props.settings}
      businessName={props.businessName || null}
      defaultCountry={props.defaultCountry}
      hiddenValues={props.hiddenValues}
      onSubmit={onSubmit}
      onUpload={onUpload}
      beforeSubmit={beforeSubmit}
      submitDisabled={Boolean(props.siteKey) && !captcha}
    />
  )
}
