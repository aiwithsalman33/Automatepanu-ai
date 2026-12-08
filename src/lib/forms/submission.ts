import { toE164 } from '@/lib/meta/lead-fields'
import { UTM_KEYS, type UtmKey } from './embed'
import {
  contactFieldIds,
  findField,
  isHttpUrl,
  isWhatsAppNumber,
  type AnswerValue,
  type FormSchema,
  type FormSettings,
} from './schema'

/** Largest submit body accepted (answers are text; files are uploaded separately). */
export const SUBMIT_MAX_BYTES = 256 * 1024
/** Faster than this from page load to submit is a bot. */
export const MIN_FILL_MS = 2000
/** Name of the honeypot input: hidden from people, irresistible to bots. */
export const HONEYPOT_FIELD = 'website'

export interface SubmitBody {
  answers: Record<string, unknown>
  captcha: string
  honeypot: string
  /** ms from page load to submit, as the page measured it. */
  elapsedMs: number | null
  utm: Partial<Record<UtmKey, string>>
  pageUrl: string | null
  referrer: string | null
}

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '')

function cleanUrl(v: unknown): string | null {
  const s = str(v, 2000)
  return s && isHttpUrl(s) ? s : null
}

/** Read the submit body leniently: anything malformed becomes empty, never an error. */
export function parseSubmitBody(raw: unknown): SubmitBody | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const b = raw as Record<string, unknown>
  const answers = b.answers && typeof b.answers === 'object' && !Array.isArray(b.answers) ? (b.answers as Record<string, unknown>) : {}
  const utmIn = b.utm && typeof b.utm === 'object' ? (b.utm as Record<string, unknown>) : {}
  const utm: Partial<Record<UtmKey, string>> = {}
  for (const k of UTM_KEYS) {
    const v = str(utmIn[k], 200)
    if (v) utm[k] = v
  }
  const elapsed = typeof b.elapsed_ms === 'number' && Number.isFinite(b.elapsed_ms) ? b.elapsed_ms : null
  return {
    answers,
    captcha: str(b.captcha, 2048),
    honeypot: typeof b[HONEYPOT_FIELD] === 'string' ? (b[HONEYPOT_FIELD] as string) : '',
    elapsedMs: elapsed,
    utm,
    pageUrl: cleanUrl(b.page_url),
    referrer: cleanUrl(b.referrer),
  }
}

export type SpamReason = 'honeypot' | 'too_fast'

/** The soft checks. A hit is saved as spam (quietly: the bot sees success). */
export function spamReason(body: Pick<SubmitBody, 'honeypot' | 'elapsedMs'>): SpamReason | null {
  if (body.honeypot.trim()) return 'honeypot'
  if (body.elapsedMs === null || body.elapsedMs < MIN_FILL_MS) return 'too_fast'
  return null
}

export interface ContactAnswers {
  name: string | null
  email: string | null
  /** E.164, when the typed number parses. */
  phone: string | null
  /** As typed, when it doesn't. */
  phoneRaw: string | null
  /** The WhatsApp consent box: true / false when the form has one, else null. */
  whatsappConsent: boolean | null
  /** The exact text of every consent box the person ticked. */
  consentText: string | null
}

const asText = (v: AnswerValue | undefined) => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '')

/** Normalise a phone answer ("+91 98765 43210" from the country picker, or anything typed). */
export function normalisePhone(raw: string, defaultCountry: string): string | null {
  const picked = /^\+(\d{1,4})\s+(.+)$/.exec(raw.trim())
  if (picked) return toE164(picked[2], picked[1]) ?? toE164(`+${picked[1]}${picked[2]}`, picked[1])
  return toE164(raw, defaultCountry)
}

/** Name / email / phone / consent from validated answers, via the form's contact mapping. */
export function contactFromAnswers(
  schema: FormSchema,
  settings: Pick<FormSettings, 'collect_contact'>,
  answers: Record<string, AnswerValue>,
  defaultCountry: string,
): ContactAnswers {
  const ids = contactFieldIds(schema, settings)
  const byTarget = (t: 'first_name' | 'last_name') => {
    for (const s of schema.sections) for (const f of s.fields) if (f.maps_to === t) return asText(answers[f.id])
    return ''
  }
  const name = (ids.name ? asText(answers[ids.name]) : '') || [byTarget('first_name'), byTarget('last_name')].filter(Boolean).join(' ')
  const email = ids.email ? asText(answers[ids.email]).toLowerCase() : ''
  const typed = ids.phone ? asText(answers[ids.phone]) : ''
  const fieldCountry = ids.phone ? findField(schema, ids.phone)?.defaultCountry : undefined
  const phone = typed ? normalisePhone(typed, fieldCountry ?? defaultCountry) : null

  let whatsappConsent: boolean | null = null
  const texts: string[] = []
  for (const s of schema.sections) {
    for (const f of s.fields) {
      if (f.type !== 'consent') continue
      const ticked = answers[f.id] === true
      if (f.whatsapp) whatsappConsent = (whatsappConsent ?? false) || ticked
      if (ticked) texts.push(f.label.trim())
    }
  }
  return {
    name: name.slice(0, 200) || null,
    email: email || null,
    phone,
    phoneRaw: typed && !phone ? typed.slice(0, 40) : null,
    whatsappConsent,
    consentText: texts.length ? texts.join('\n').slice(0, 4000) : null,
  }
}

/** What the person sees after submitting. Only http(s) redirects. */
export interface WhatsAppCta {
  url: string
  /** The form's button text; null = the page's default. */
  label: string | null
}

const REFERENCE_TOKEN = /\{\{\s*reference\s*\}\}/gi

/**
 * The thank-you screen's "Continue on WhatsApp" link: wa.me with the
 * business number and a prefilled message carrying the reference, so the
 * chat it opens can be linked back to the response (and the 24-hour
 * window opens for free replies). `fallbackText` is used when the form
 * sets no message; `refLine` is appended when the message has no
 * {{reference}} of its own. Null when the button is off or has no number.
 */
export function whatsappCtaFor(
  settings: Pick<FormSettings, 'whatsapp_cta'>,
  reference: string | null,
  fallbackText: string,
  refLine: (reference: string) => string,
): WhatsAppCta | null {
  const cta = settings.whatsapp_cta
  if (!cta.enabled || !isWhatsAppNumber(cta.phone)) return null
  const template = cta.text.trim() || fallbackText
  const hasToken = template.search(REFERENCE_TOKEN) >= 0
  let text = template.replace(REFERENCE_TOKEN, reference ?? '').trim()
  if (reference && !hasToken) text = `${text}\n${refLine(reference)}`.trim()
  const query = text ? `?text=${encodeURIComponent(text)}` : ''
  return { url: `https://wa.me/${cta.phone}${query}`, label: cta.button_label.trim() || null }
}

export function confirmationFor(
  settings: Pick<FormSettings, 'confirmation'>,
  reference: string | null,
  whatsapp: WhatsAppCta | null = null,
) {
  const redirect = settings.confirmation.redirect_url
  return {
    message: settings.confirmation.message.trim() || null,
    redirect_url: redirect && isHttpUrl(redirect) ? redirect : null,
    reference,
    whatsapp,
  }
}
export type Confirmation = ReturnType<typeof confirmationFor>
