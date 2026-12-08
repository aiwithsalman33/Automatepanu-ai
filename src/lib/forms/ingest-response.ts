/**
 * One form response into the CRM, after the submit has answered:
 * link or create the contact, tag it, fill mapped custom fields, store a
 * `website_form` lead (auto-assigned like Meta leads), then tell everyone
 * who cares (automations, in-app and email notifications, webhooks).
 *
 * Idempotent per response: a claim (ingest_attempts compare-and-set while
 * ingested_at is null) lets one run do the work; the lead is unique per
 * response (meta_leads.form_response_id). Side effects fire only after the
 * contact and lead are stored and the response is marked ingested, so a
 * retry never repeats them. Spam is never ingested.
 *
 * Service role throughout; every query is scoped by account_id. Answers
 * are never logged: only ids and error keys.
 */

import type { DbClient } from '@/lib/db/types'
import { appOrigin } from '@/config/brand'
import { runAutomationsForTrigger } from '@/lib/automations/engine'
import { mailer, MailerNotConfiguredError } from '@/lib/email/mailer'
import { getT } from '@/lib/i18n/translate'
import { accountOwner } from '@/lib/leads/account'
import { linkContact, type LinkedContact } from '@/lib/leads/contact-link'
import { tagContactByName } from '@/lib/leads/contact-tags'
import { fillCustomFields } from '@/lib/leads/custom-fields'
import { LeadError } from '@/lib/leads/errors'
import { insertNotifications, notifyRecipients } from '@/lib/leads/notify'
import { addTagsToContact, MAX_TAG_NAME } from '@/lib/meta/lead-tags'
import type { LeadAnswer } from '@/lib/meta/lead-fields'
import { dispatchWebhookEvent } from '@/lib/webhooks/deliver'
import { WEBSITE_FORM_SOURCE } from '@/lib/meta/leads-query'
import { isUniqueViolation } from '@/lib/contacts/dedupe'
import { labelledAnswers, mappedDetails } from './answers'
import { formResponseEmail } from './emails'
import { emptySchema, parseFormSchema, parseFormSettings, type AnswerValue, type FormSettings } from './schema'

/** A response is retried by the forms cron up to this many attempts. */
export const MAX_INGEST_ATTEMPTS = 5
/** Every form contact gets this tag, plus "form: <title>". */
export const WEBSITE_FORM_TAG = 'website-form'

export type IngestResponseResult =
  | { status: 'done'; contactId: string | null; leadId: string | null; leadCreated: boolean }
  | { status: 'skipped'; reason: 'missing' | 'spam' | 'done' | 'claimed' | 'gave_up' }
  | { status: 'failed'; error: string }

interface ResponseRow {
  id: string
  form_id: string
  status: string
  ingested_at: string | null
  ingest_attempts: number
  answers: Record<string, AnswerValue>
  schema_snapshot: unknown
  name: string | null
  email: string | null
  phone: string | null
  phone_raw: string | null
  whatsapp_consent: boolean | null
  consent_text: string | null
  utm: Record<string, string>
  reference: string | null
  submitted_at: string
}

interface FormRow {
  id: string
  title: string
  settings: unknown
  created_by: string | null
}

const RESPONSE_COLUMNS =
  'id, form_id, status, ingested_at, ingest_attempts, answers, schema_snapshot, name, email, phone, phone_raw, whatsapp_consent, consent_text, utm, reference, submitted_at'

/** The tag naming the form, cut to the tag length limit. */
export function formTagName(title: string): string {
  return `form: ${title.trim()}`.slice(0, MAX_TAG_NAME)
}

export async function ingestFormResponse(
  db: DbClient,
  accountId: string,
  responseId: string,
  now: Date = new Date(),
): Promise<IngestResponseResult> {
  const { data: found, error: readError } = await db
    .from('form_responses')
    .select(RESPONSE_COLUMNS)
    .eq('account_id', accountId)
    .eq('id', responseId)
    .maybeSingle()
  if (readError) return { status: 'failed', error: 'read_failed' }
  const response = found as unknown as ResponseRow | null
  if (!response) return { status: 'skipped', reason: 'missing' }
  if (response.status !== 'new') return { status: 'skipped', reason: 'spam' }
  if (response.ingested_at) return { status: 'skipped', reason: 'done' }
  if (response.ingest_attempts >= MAX_INGEST_ATTEMPTS) return { status: 'skipped', reason: 'gave_up' }

  // 1. Claim: only the run that bumps the attempt count from what it read goes on.
  const { data: claimed } = await db
    .from('form_responses')
    .update({ ingest_attempts: response.ingest_attempts + 1 })
    .eq('account_id', accountId)
    .eq('id', responseId)
    .is('ingested_at', null)
    .eq('ingest_attempts', response.ingest_attempts)
    .select('id')
  if (!(claimed as unknown[] | null)?.length) return { status: 'skipped', reason: 'claimed' }

  try {
    const { data: formData } = await db
      .from('forms')
      .select('id, title, settings, created_by')
      .eq('account_id', accountId)
      .eq('id', response.form_id)
      .maybeSingle<FormRow>()
    if (!formData) throw new LeadError('form_missing')
    const settings = parseFormSettings(formData.settings)
    const schema = parseFormSchema(response.schema_snapshot) ?? emptySchema()
    const answers = labelledAnswers(schema, response.answers, getT('Forms')('answerYes'))
    const details = mappedDetails(schema, response.answers)
    const auditUserId = formData.created_by ?? (await accountOwner(db, accountId))

    // 2. The contact: by phone, then email; created only with a phone.
    const contact = await linkContact(db, accountId, auditUserId, {
      fullName: response.name,
      phone: response.phone,
      email: response.email,
      company: details.company,
    })

    // 3. The lead (one per response).
    let leadId: string | null = null
    let leadCreated = false
    if (settings.create_lead) {
      const lead = await storeLead(db, accountId, formData, settings, response, answers, details, contact)
      leadId = lead.id
      leadCreated = lead.created
    }

    // 4. Done: from here on nothing is repeated by a retry.
    const { error: markError } = await db
      .from('form_responses')
      .update({
        contact_id: contact?.id ?? null,
        lead_id: leadId,
        ingested_at: now.toISOString(),
        ingest_error: null,
      })
      .eq('account_id', accountId)
      .eq('id', responseId)
    if (markError) throw new LeadError('mark_failed', markError.message)

    // 5. Best effort: tags, custom fields, automations, notifications, webhooks.
    if (contact) {
      await tagContactByName(db, accountId, auditUserId, contact.id, [WEBSITE_FORM_TAG, formTagName(formData.title)], '[forms]')
      await addDefaultTags(db, accountId, contact.id, settings.default_tags)
      await fillCustomFields(
        db,
        accountId,
        contact.id,
        answers.filter((a) => a.fieldId).map((a) => ({ fieldId: a.fieldId!, value: a.value })),
        '[forms]',
      )
    }
    await announce(db, {
      accountId,
      form: formData,
      settings,
      response,
      answers,
      contact,
      leadId,
      leadCreated,
      details,
    })
    return { status: 'done', contactId: contact?.id ?? null, leadId, leadCreated }
  } catch (err) {
    const key = err instanceof LeadError ? err.key : 'unexpected'
    console.error(`[forms] response ${responseId} (account ${accountId}) ingest failed: ${key}`, err instanceof Error ? err.message : '')
    await db
      .from('form_responses')
      .update({ ingest_error: key })
      .eq('account_id', accountId)
      .eq('id', responseId)
    return { status: 'failed', error: key }
  }
}

/** A teammate the form names as assignee, if still a non-viewer member; else null (the rotation decides). */
async function fixedAssignee(db: DbClient, accountId: string, settings: FormSettings): Promise<string | null> {
  if (settings.assign_to === 'auto' || settings.assign_to === 'none') return null
  const { data } = await db
    .from('account_members')
    .select('user_id')
    .eq('account_id', accountId)
    .eq('user_id', settings.assign_to)
    .neq('account_role', 'viewer')
    .maybeSingle<{ user_id: string }>()
  return data?.user_id ?? null
}

async function storeLead(
  db: DbClient,
  accountId: string,
  form: FormRow,
  settings: FormSettings,
  response: ResponseRow,
  answers: LeadAnswer[],
  details: { city: string | null; company: string | null },
  contact: LinkedContact | null,
): Promise<{ id: string; created: boolean }> {
  const fields = {
    full_name: response.name,
    email: response.email,
    phone: response.phone,
    phone_raw: response.phone_raw,
    city: details.city,
    company: details.company,
    answers,
    contact_id: contact?.id ?? null,
    whatsapp_consent: response.whatsapp_consent,
    consent_responses:
      response.whatsapp_consent === null
        ? null
        : { source: 'website_form', text: response.consent_text, consented: response.whatsapp_consent, received_at: response.submitted_at },
    campaign_name: form.title.slice(0, 200),
  }
  const { data, error } = await db
    .from('meta_leads')
    .insert({
      ...fields,
      account_id: accountId,
      leadgen_id: null,
      source: WEBSITE_FORM_SOURCE,
      website_form_id: form.id,
      form_response_id: response.id,
      created_time: response.submitted_at,
      contact_created: contact?.created ?? false,
      assigned_to: await fixedAssignee(db, accountId, settings),
    })
    .select('id')
    .single<{ id: string }>()
  if (!error && data) return { id: data.id, created: true }
  if (!isUniqueViolation(error)) throw new LeadError('lead_failed', error?.message)

  // Already made for this response (a replaced answer, or a retry): refresh it.
  const { data: existing, error: updateError } = await db
    .from('meta_leads')
    .update(fields)
    .eq('account_id', accountId)
    .eq('form_response_id', response.id)
    .select('id')
    .maybeSingle<{ id: string }>()
  if (updateError || !existing) throw new LeadError('lead_failed', updateError?.message)
  return { id: existing.id, created: false }
}

/** The form's default tags that still belong to this workspace. */
async function addDefaultTags(db: DbClient, accountId: string, contactId: string, tagIds: string[]) {
  if (!tagIds.length) return
  try {
    const { data } = await db.from('tags').select('id').eq('account_id', accountId).in('id', tagIds)
    await addTagsToContact(db, accountId, contactId, ((data as { id: string }[] | null) ?? []).map((t) => t.id))
  } catch (err) {
    console.warn('[forms] default tags failed:', err instanceof Error ? err.message : err)
  }
}

interface Announcement {
  accountId: string
  form: FormRow
  settings: FormSettings
  response: ResponseRow
  answers: LeadAnswer[]
  contact: LinkedContact | null
  leadId: string | null
  leadCreated: boolean
  details: { city: string | null; company: string | null }
}

/** Who the response is, for titles: name, else phone, else email, else the reference. */
function who(r: ResponseRow): string {
  return r.name ?? r.phone ?? r.email ?? r.reference ?? r.id
}

async function announce(db: DbClient, a: Announcement) {
  const context = { website_form_id: a.form.id, form_response_id: a.response.id, lead_id: a.leadId ?? undefined }
  if (a.contact?.created) {
    await runAutomationsForTrigger({
      accountId: a.accountId,
      triggerType: 'new_contact_created',
      contactId: a.contact.id,
      context,
    }).catch((err) => console.error('[forms] new_contact_created dispatch failed:', err instanceof Error ? err.message : err))
  }
  // Every response (new contact or not): rules filter by form and answer.
  await runAutomationsForTrigger({
    accountId: a.accountId,
    triggerType: 'form_submitted',
    contactId: a.contact?.id ?? null,
    context,
  }).catch((err) => console.error('[forms] form_submitted dispatch failed:', err instanceof Error ? err.message : err))

  const notify = a.settings.notify
  let recipients: string[] = []
  if (notify.in_app || notify.email) {
    try {
      recipients = await notifyRecipients(db, a.accountId, notify.member_ids)
    } catch (err) {
      console.warn('[forms] recipients failed:', err instanceof Error ? err.message : err)
    }
  }
  if (notify.in_app && recipients.length) {
    try {
      const formLabel = getT('Forms')('notificationBody', { form: a.form.title })
      await insertNotifications(
        db,
        recipients,
        a.leadCreated
          ? {
              account_id: a.accountId,
              type: 'lead_received',
              lead_id: a.leadId,
              contact_id: a.contact?.id ?? null,
              form_response_id: a.response.id,
              title: who(a.response).slice(0, 200),
              body: formLabel.slice(0, 300),
            }
          : {
              account_id: a.accountId,
              type: 'form_response',
              contact_id: a.contact?.id ?? null,
              form_response_id: a.response.id,
              title: `${a.form.title} — ${who(a.response)}`.slice(0, 200),
            },
        '[forms]',
      )
    } catch (err) {
      console.warn('[forms] notifications failed:', err instanceof Error ? err.message : err)
    }
  }
  if (notify.email && recipients.length) await emailMembers(db, a, recipients)

  const payload = {
    form_id: a.form.id,
    form_title: a.form.title,
    response_id: a.response.id,
    reference: a.response.reference,
    submitted_at: a.response.submitted_at,
    contact_id: a.contact?.id ?? null,
    contact_created: a.contact?.created ?? false,
    lead_id: a.leadId,
    name: a.response.name,
    email: a.response.email,
    phone: a.response.phone,
    whatsapp_consent: a.response.whatsapp_consent,
    answers: a.answers.map(({ key, label, value }) => ({ key, label, value })),
    utm: a.response.utm ?? {},
  }
  await dispatchWebhookEvent(db, a.accountId, 'form.submitted', payload)
  if (a.leadCreated && a.leadId) {
    await dispatchWebhookEvent(db, a.accountId, 'lead.created', {
      lead_id: a.leadId,
      source: WEBSITE_FORM_SOURCE,
      contact_id: payload.contact_id,
      contact_created: payload.contact_created,
      created_time: a.response.submitted_at,
      form_id: a.form.id,
      form_name: a.form.title,
      form_response_id: a.response.id,
      name: a.response.name,
      email: a.response.email,
      phone: a.response.phone,
      city: a.details.city,
      answers: payload.answers,
    })
  }
}

async function emailMembers(db: DbClient, a: Announcement, userIds: string[]) {
  try {
    const { data } = await db
      .from('account_members')
      .select('email')
      .eq('account_id', a.accountId)
      .in('user_id', userIds)
    const to = [...new Set(((data as { email: string | null }[] | null) ?? []).map((m) => m.email?.trim()).filter(Boolean))] as string[]
    const url = `${appOrigin()}/forms/responses/${a.response.id}`
    const send = mailer()
    for (const address of to) {
      await send.send(formResponseEmail(address, { formTitle: a.form.title, who: who(a.response), url }))
    }
  } catch (err) {
    if (err instanceof MailerNotConfiguredError) return
    console.warn('[forms] notification email failed:', err instanceof Error ? err.message : err)
  }
}
