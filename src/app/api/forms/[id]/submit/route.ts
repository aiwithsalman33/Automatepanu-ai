import { after, NextResponse } from 'next/server'
import { serviceDb } from '@/lib/db/server'
import type { DbClient } from '@/lib/db/types'
import { isSameOrigin } from '@/lib/api/same-origin'
import { checkRateLimit, getClientIp, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { readCappedBody } from '@/lib/whatsapp/webhook-body'
import { loadPublicAccount, loadPublicForm, type PublicForm } from '@/lib/forms/public-form'
import { hashIp, verifyUploadToken, type UploadClaim } from '@/lib/forms/public-secrets'
import { newReference, validateAnswers, type AnswerValue } from '@/lib/forms/schema'
import { formPublicT } from '@/lib/forms/public-messages'
import {
  confirmationFor,
  contactFromAnswers,
  whatsappCtaFor,
  parseSubmitBody,
  spamReason,
  SUBMIT_MAX_BYTES,
  type ContactAnswers,
} from '@/lib/forms/submission'
import { turnstileKeys, verifyTurnstile } from '@/lib/forms/turnstile'
import { isUniqueViolation } from '@/lib/forms/route-helpers'
import { ingestFormResponse } from '@/lib/forms/ingest-response'
import { logText } from '@/lib/forms/log'

export const runtime = 'nodejs'

type Ctx = { params: Promise<{ id: string }> }

const fail = (code: string, status: number, extra?: Record<string, unknown>) =>
  NextResponse.json({ ok: false, code, ...extra }, { status, headers: { 'Cache-Control': 'no-store' } })

/** File answers: tokens → the files they vouch for (this form and field only). */
function claimFiles(form: PublicForm, answers: Record<string, AnswerValue>) {
  const files: UploadClaim[] = []
  const errors: Record<string, 'invalid'> = {}
  const out: Record<string, AnswerValue> = { ...answers }
  for (const s of form.schema.sections) {
    for (const f of s.fields) {
      if (f.type !== 'file_upload' || !Array.isArray(answers[f.id])) continue
      const claims = (answers[f.id] as string[]).map((t) => verifyUploadToken(t))
      if (claims.some((c) => !c || c.form !== form.id || c.field !== f.id)) {
        errors[f.id] = 'invalid'
        continue
      }
      const unique = [...new Map((claims as UploadClaim[]).map((c) => [c.path, c])).values()]
      files.push(...unique)
      // Stored answer: the file names (readable in exports); files link by field id.
      out[f.id] = unique.map((c) => c.name)
    }
  }
  return { files, errors, answers: out }
}

/** limit_one_per: an earlier (non-spam) response from the same phone / email. */
async function earlierResponse(db: DbClient, form: PublicForm, contact: ContactAnswers): Promise<string | null> {
  const by = form.settings.limit_one_per
  const value = by === 'phone' ? contact.phone : by === 'email' ? contact.email : null
  if (!value) return null
  const { data, error } = await db
    .from('form_responses')
    .select('id')
    .eq('account_id', form.accountId)
    .eq('form_id', form.id)
    .eq(by, value)
    .eq('status', 'new')
    .order('submitted_at', { ascending: false })
    .limit(1)
    .maybeSingle<{ id: string }>()
  if (error) throw new Error(error.message)
  return data?.id ?? null
}

/**
 * POST /api/forms/:publicId/submit — a response to a public form. No
 * session: the service client, with account_id always taken from the
 * form row (anything in the body is ignored).
 *
 * Order: same-origin, rate limits, size cap, form open, captcha, answer
 * validation, files, one-per check, insert. Honeypot / too-fast hits
 * are stored as spam and get the same success reply, so a bot learns
 * nothing. Answers are never logged. The CRM side (contact, lead,
 * notifications) runs in after() via ingestFormResponse.
 */
export async function POST(request: Request, { params }: Ctx) {
  const { id: publicId } = await params
  if (!isSameOrigin(request)) return fail('forbidden', 403)

  const ip = getClientIp(request)
  for (const [bucket, opts] of [
    ['form-submit', RATE_LIMITS.formSubmit],
    ['form-submit-day', RATE_LIMITS.formSubmitDaily],
  ] as const) {
    const limit = checkRateLimit(`${bucket}:${ip}:${publicId}`, opts)
    if (!limit.success) return rateLimitResponse(limit)
  }

  const raw = await readCappedBody(request, SUBMIT_MAX_BYTES)
  if (raw === null) return fail('too_large', 413)
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return fail('invalid_body', 400)
  }
  const body = parseSubmitBody(parsed)
  if (!body) return fail('invalid_body', 400)

  try {
    const db = serviceDb()
    const form = await loadPublicForm(db, publicId)
    if (!form) return fail('not_found', 404)
    if (form.state !== 'open') return fail('closed', 410, { state: form.state })

    const keys = turnstileKeys()
    if (form.settings.require_captcha && keys) {
      if (!body.captcha) return fail('captcha_required', 400)
      if (!(await verifyTurnstile(body.captcha, ip, keys.secret))) return fail('captcha_failed', 400)
    }

    const checked = validateAnswers(form.schema, body.answers)
    if (!checked.ok) return fail('invalid_answers', 422, { errors: checked.errors })
    const claimed = claimFiles(form, checked.answers)
    if (Object.keys(claimed.errors).length) return fail('invalid_answers', 422, { errors: claimed.errors })

    const account = await loadPublicAccount(db, form.accountId)
    const contact = contactFromAnswers(form.schema, form.settings, claimed.answers, account.countryCode)
    const spam = spamReason(body)
    const confirmation = async (reference: string | null) => {
      let whatsapp = null
      if (form.settings.whatsapp_cta.enabled) {
        const { t } = await formPublicT(form.settings.language)
        whatsapp = whatsappCtaFor(
          form.settings,
          reference,
          t('ctaDefaultText', { form: form.title }),
          (ref) => t('ctaReferenceLine', { reference: ref }),
        )
      }
      return NextResponse.json({ ok: true, confirmation: confirmationFor(form.settings, reference, whatsapp) }, { status: 201 })
    }

    const row = {
      answers: claimed.answers,
      form_version: form.version,
      schema_snapshot: form.schema,
      name: contact.name,
      email: contact.email,
      phone: contact.phone,
      phone_raw: contact.phoneRaw,
      whatsapp_consent: contact.whatsappConsent,
      consent_text: contact.consentText,
      utm: body.utm,
      page_url: body.pageUrl,
      referrer: body.referrer,
      ip_hash: ip === 'unknown' ? null : hashIp(ip),
      user_agent: request.headers.get('user-agent')?.slice(0, 500) ?? null,
      status: spam ? 'spam' : 'new',
      spam_reason: spam,
    }

    let responseId: string | null = null
    let reference: string | null = null
    const earlier = spam ? null : await earlierResponse(db, form, contact)
    if (earlier && form.settings.duplicate_action === 'reject') return fail('already_responded', 409)

    if (earlier) {
      // Replace the earlier answers; the CRM side runs again for it.
      const { data, error } = await db
        .from('form_responses')
        .update({ ...row, submitted_at: new Date().toISOString(), ingested_at: null, ingest_attempts: 0, ingest_error: null })
        .eq('account_id', form.accountId)
        .eq('id', earlier)
        .select('id, reference')
        .maybeSingle<{ id: string; reference: string | null }>()
      if (error) throw new Error(error.message)
      if (data) {
        responseId = data.id
        reference = data.reference
        await db.from('form_response_files').delete().eq('account_id', form.accountId).eq('response_id', data.id)
      }
    }

    for (let attempt = 0; !responseId && attempt < 5; attempt++) {
      const candidate = newReference()
      const { data, error } = await db
        .from('form_responses')
        .insert({ ...row, account_id: form.accountId, form_id: form.id, reference: candidate })
        .select('id')
        .single<{ id: string }>()
      if (!error && data) {
        responseId = data.id
        reference = candidate
      } else if (!isUniqueViolation(error)) {
        throw new Error(error?.message ?? 'insert failed')
      }
    }
    if (!responseId) throw new Error('reference clash')

    if (claimed.files.length) {
      const { error } = await db.from('form_response_files').insert(
        claimed.files.map((c) => ({
          account_id: form.accountId,
          response_id: responseId,
          field_id: c.field,
          storage_path: c.path,
          file_name: c.name,
          mime: c.mime,
          size_bytes: c.size,
        })),
      )
      if (error) console.error(`[forms] response ${responseId}: attaching files failed: ${error.message}`)
    }

    // Into the CRM once the person has their answer; the forms cron retries failures.
    if (!spam) {
      const id = responseId
      after(async () => {
        const result = await ingestFormResponse(db, form.accountId, id)
        if (result.status === 'failed') console.warn(`[forms] response ${id} will be retried: ${result.error}`)
      })
    }
    return confirmation(spam ? null : reference)
  } catch (err) {
    console.error(`[forms] submit to ${publicId} failed:`, logText(err))
    return fail('unexpected', 500)
  }
}
