/**
 * One lead, end to end: record the event, read the lead from Meta, store
 * it, link or create the CRM contact, then tell everyone who cares
 * (automations, in-app notifications, outbound webhooks).
 *
 * Idempotent per (account_id, leadgen_id): meta_lead_events and
 * meta_leads are both unique on it, so a Meta retry, the reconciler and
 * a backfill can all see the same lead and only the first one does the
 * work. Side effects fire only after a fresh meta_leads insert.
 *
 * Service role throughout; every query is scoped by account_id.
 */

import { serviceDb, type DbClient } from '@/lib/db/server'
import { addContactTagIfAbsent } from '@/lib/contacts/tag-write'
import { runAutomationsForTrigger } from '@/lib/automations/engine'
import { dispatchWebhookEvent } from '@/lib/webhooks/deliver'
import { decrypt } from '@/lib/whatsapp/encryption'
import { getAccountAppSecret } from './connection'
import { explainMetaAdsError } from './errors'
import { cleanMapping, mapLeadFields, parseConsent, toE164, type LeadQuestion, type MappedLead } from './lead-fields'
import { fetchForm, fetchLead, type MetaLead, type MetaLeadForm } from './leads-graph'
import { addTagsToContact, ensureTags } from './lead-tags'
import { accountCountryCode, accountOwner } from '@/lib/leads/account'
import { linkContact } from '@/lib/leads/contact-link'
import { findOrCreateTag, tagContactByName } from '@/lib/leads/contact-tags'
import { fillCustomFields } from '@/lib/leads/custom-fields'
import { LeadError } from '@/lib/leads/errors'
import { insertNotifications, notifyRecipients } from '@/lib/leads/notify'

export { escapeLike } from '@/lib/leads/contact-link'

export type LeadSource = 'webhook' | 'reconcile' | 'backfill'
// 'manual' leads are created by createManualLead, never ingested from Meta.

export interface IngestInput {
  accountId: string
  pageId: string
  leadgenId: string
  formId?: string | null
  source: LeadSource
  /** Webhook `value` (ids + created_time), stored on the event row. */
  payload?: Record<string, unknown>
  /** Already read from Meta (reconciliation lists leads with all fields). */
  lead?: MetaLead
  db?: DbClient
  now?: Date
}

export type IngestResult =
  | { status: 'created'; leadId: string; contactId: string | null; contactCreated: boolean }
  | { status: 'duplicate' }
  | { status: 'failed'; error: string }

/** A lead event is retried by the reconciler up to this many attempts. */
export const MAX_ATTEMPTS = 5
export const META_LEAD_TAG = 'meta-lead'

interface PageRow {
  page_id: string
  name: string | null
  page_access_token: string | null
}

interface FormRow {
  form_id: string
  name: string | null
  questions: LeadQuestion[] | null
  field_mapping: Record<string, unknown> | null
}

/** Country code for numbers typed without one, until a workspace sets its own (91 = India). */
export { DEFAULT_COUNTRY_CODE } from '@/lib/leads/country'

export async function ingestLead(input: IngestInput): Promise<IngestResult> {
  const db = input.db ?? serviceDb()
  const now = input.now ?? new Date()
  const { accountId, leadgenId, pageId } = input

  // 1. Claim the event. A processed one means another delivery already did it.
  const event = await claimEvent(db, input, now)
  if (event === 'processed') return { status: 'duplicate' }

  try {
    const { data: existing } = await db
      .from('meta_leads')
      .select('id')
      .eq('account_id', accountId)
      .eq('leadgen_id', leadgenId)
      .maybeSingle()
    if (existing) {
      await finishEvent(db, accountId, leadgenId, now, null)
      return { status: 'duplicate' }
    }

    // 2. The Page must still be selected for lead capture in this workspace.
    const { data: page } = await db
      .from('meta_pages')
      .select('page_id, name, page_access_token')
      .eq('account_id', accountId)
      .eq('page_id', pageId)
      .eq('is_selected', true)
      .maybeSingle<PageRow>()
    if (!page?.page_access_token) throw new IngestError('page_not_selected')
    const pageToken = decrypt(page.page_access_token)
    const appSecret = await getAccountAppSecret(accountId, db)

    // 3. Read the lead (unless the reconciler already has it) and its form.
    const lead = input.lead ?? (await fetchLead(leadgenId, pageToken, appSecret))
    const formId = lead.form_id ?? input.formId ?? null
    const form = formId ? await ensureForm(db, accountId, pageId, formId, pageToken, appSecret) : null
    const mapped = mapLeadFields(
      lead.field_data,
      form?.questions ?? [],
      cleanMapping(form?.field_mapping),
      await accountCountryCode(db, accountId),
    )
    const consent = parseConsent(lead.custom_disclaimer_responses)

    // 4. Link or create the contact.
    const auditUserId = await resolveAuditUser(db, accountId)
    const contact = await linkContact(db, accountId, auditUserId, mapped)

    // 5. Store the lead. ignoreDuplicates + select → empty on a lost race.
    const createdTime = lead.created_time ? new Date(lead.created_time) : now
    const { data: inserted, error: insertError } = await db
      .from('meta_leads')
      .upsert(
        {
          account_id: accountId,
          leadgen_id: leadgenId,
          page_id: pageId,
          form_id: formId,
          ad_id: lead.ad_id ?? null,
          ad_name: lead.ad_name ?? null,
          adset_id: lead.adset_id ?? null,
          adset_name: lead.adset_name ?? null,
          campaign_id: lead.campaign_id ?? null,
          campaign_name: lead.campaign_name ?? null,
          platform: lead.platform ?? null,
          is_organic: lead.is_organic === true,
          created_time: Number.isNaN(createdTime.getTime()) ? now.toISOString() : createdTime.toISOString(),
          field_data: lead.field_data ?? [],
          full_name: mapped.fullName,
          email: mapped.email,
          phone: mapped.phone,
          phone_raw: mapped.phoneRaw,
          city: mapped.city,
          company: mapped.company,
          answers: mapped.answers,
          contact_id: contact?.id ?? null,
          contact_created: contact?.created ?? false,
          whatsapp_consent: consent.consent,
          consent_responses: consent.responses ? { responses: consent.responses, received_at: now.toISOString() } : null,
          source: input.source,
        },
        { onConflict: 'account_id,leadgen_id', ignoreDuplicates: true },
      )
      .select('id')
    if (insertError) throw new IngestError('store_failed', insertError.message)
    const leadId = (inserted as { id: string }[] | null)?.[0]?.id
    await finishEvent(db, accountId, leadgenId, now, null)
    if (!leadId) return { status: 'duplicate' }

    // 6. Tags, automations, notifications, webhooks. Each is best-effort:
    //    the lead is stored, so a failure here must not fail the ingest.
    if (contact) {
      await tagContactByName(
        db,
        accountId,
        auditUserId,
        contact.id,
        [META_LEAD_TAG, form?.name ?? null, lead.campaign_name ?? null],
        '[meta-leads]',
      )
      await fillCustomFields(
        db,
        accountId,
        contact.id,
        mapped.answers.filter((a) => a.fieldId).map((a) => ({ fieldId: a.fieldId!, value: String(a.value ?? '') })),
        '[meta-leads]',
      )
    }
    await announceLead(db, {
      accountId,
      leadId,
      contactId: contact?.id ?? null,
      contactCreated: contact?.created ?? false,
      mapped,
      lead,
      formId,
      formName: form?.name ?? null,
      pageId,
      createdTime: createdTime.toISOString(),
    })
    return { status: 'created', leadId, contactId: contact?.id ?? null, contactCreated: contact?.created ?? false }
  } catch (err) {
    const key = err instanceof LeadError ? err.key : explainMetaAdsError(err).key
    const detail = err instanceof Error ? err.message : String(err)
    console.error(`[meta-leads] lead ${leadgenId} for account ${accountId} failed: ${key}`, detail)
    await finishEvent(db, accountId, leadgenId, now, key)
    return { status: 'failed', error: key }
  }
}

export const MANUAL_LEAD_TAG = 'manual-lead'

export interface ManualLeadInput {
  fullName: string | null
  phone: string | null
  email: string | null
  city: string | null
  company: string | null
  notes: string | null
  status: string
  /** Already checked to be a non-viewer member of the account. */
  assignedTo: string | null
  /** Existing tags of this account (already checked), for the linked contact. */
  tagIds?: string[]
  /** Tag names to find or create (caller already checked the role), for the linked contact. */
  newTags?: string[]
}

export class ManualLeadError extends Error {
  constructor(readonly key: 'invalid_phone' | 'store_failed', detail?: string) {
    super(detail ?? key)
  }
}

/**
 * A lead typed in on the Leads page (a call, a walk-in). Linked to a
 * contact the same way as a Meta lead (phone, then email; a new contact
 * only when there's a phone number) and tagged "manual-lead". No
 * automations or WhatsApp auto-message run: there is no form consent.
 * Service role, scoped by account_id.
 */
export async function createManualLead(
  db: DbClient,
  accountId: string,
  userId: string,
  input: ManualLeadInput,
  now: Date = new Date(),
): Promise<{ leadId: string; contactId: string | null; contactCreated: boolean; tagsSkipped: boolean }> {
  let phone: string | null = null
  if (input.phone) {
    phone = toE164(input.phone, await accountCountryCode(db, accountId))
    if (!phone) throw new ManualLeadError('invalid_phone')
  }
  const answers = input.notes ? [{ key: 'notes', label: 'Notes', value: input.notes }] : []
  const mapped: MappedLead = {
    fullName: input.fullName,
    email: input.email,
    phone,
    phoneRaw: null,
    city: input.city,
    company: input.company,
    answers,
  }

  const contact = await linkContact(db, accountId, userId, mapped)
  const { data, error } = await db
    .from('meta_leads')
    .insert({
      account_id: accountId,
      leadgen_id: null,
      source: 'manual',
      created_by: userId,
      created_time: now.toISOString(),
      full_name: mapped.fullName,
      email: mapped.email,
      phone: mapped.phone,
      city: mapped.city,
      company: mapped.company,
      answers,
      contact_id: contact?.id ?? null,
      contact_created: contact?.created ?? false,
      status: input.status,
      status_changed_at: input.status === 'new' ? null : now.toISOString(),
      assigned_to: input.assignedTo,
    })
    .select('id')
    .single<{ id: string }>()
  if (error || !data) throw new ManualLeadError('store_failed', error?.message)

  const chosen = (input.tagIds?.length ?? 0) + (input.newTags?.length ?? 0)
  if (contact) {
    try {
      const tagId = await findOrCreateTag(db, accountId, userId, MANUAL_LEAD_TAG)
      if (tagId) await addContactTagIfAbsent(db, { accountId, contactId: contact.id, tagId })
    } catch (err) {
      console.warn('[leads] manual lead tagging failed:', err instanceof Error ? err.message : err)
    }
    if (chosen > 0) await tagManualLeadContact(db, accountId, userId, contact.id, input.tagIds ?? [], input.newTags ?? [])
  }
  return {
    leadId: data.id,
    contactId: contact?.id ?? null,
    contactCreated: contact?.created ?? false,
    // Tags live on contacts: with no contact (no phone, no matching email) they can't be kept.
    tagsSkipped: chosen > 0 && !contact,
  }
}

class IngestError extends LeadError {}

async function claimEvent(db: DbClient, input: IngestInput, now: Date): Promise<'processed' | 'claimed'> {
  const { accountId, leadgenId } = input
  await db.from('meta_lead_events').upsert(
    {
      account_id: accountId,
      leadgen_id: leadgenId,
      page_id: input.pageId,
      form_id: input.formId ?? null,
      source: input.source,
      payload: input.payload ?? {},
      received_at: now.toISOString(),
    },
    { onConflict: 'account_id,leadgen_id', ignoreDuplicates: true },
  )
  const { data } = await db
    .from('meta_lead_events')
    .select('status, attempts')
    .eq('account_id', accountId)
    .eq('leadgen_id', leadgenId)
    .maybeSingle<{ status: string; attempts: number }>()
  if (data?.status === 'processed') return 'processed'
  await db
    .from('meta_lead_events')
    .update({ attempts: (data?.attempts ?? 0) + 1 })
    .eq('account_id', accountId)
    .eq('leadgen_id', leadgenId)
  return 'claimed'
}

async function finishEvent(db: DbClient, accountId: string, leadgenId: string, now: Date, error: string | null) {
  await db
    .from('meta_lead_events')
    .update(
      error
        ? { status: 'failed', last_error: error }
        : { status: 'processed', last_error: null, processed_at: now.toISOString() },
    )
    .eq('account_id', accountId)
    .eq('leadgen_id', leadgenId)
}

/** The cached form, read from Meta the first time (or when it has no questions yet). */
async function ensureForm(
  db: DbClient,
  accountId: string,
  pageId: string,
  formId: string,
  pageToken: string,
  appSecret: string | null,
): Promise<FormRow | null> {
  const { data: cached } = await db
    .from('meta_lead_forms')
    .select('form_id, name, questions, field_mapping')
    .eq('account_id', accountId)
    .eq('form_id', formId)
    .maybeSingle<FormRow>()
  if (cached && Array.isArray(cached.questions) && cached.questions.length > 0) return cached
  try {
    const form = await fetchForm(formId, pageToken, appSecret)
    return await upsertForm(db, accountId, pageId, form)
  } catch (err) {
    // A form we can't read still lets the lead through with default mapping.
    console.warn(`[meta-leads] form ${formId} unreadable:`, err instanceof Error ? err.message : err)
    return cached ?? null
  }
}

export function formQuestions(form: MetaLeadForm): LeadQuestion[] {
  return (form.questions ?? [])
    .filter((q) => q && typeof q.key === 'string')
    .map((q) => ({ key: q.key, label: q.label, type: q.type }))
}

/** Insert or refresh a form's name and questions, keeping its field mapping. */
export async function upsertForm(
  db: DbClient,
  accountId: string,
  pageId: string,
  form: MetaLeadForm,
): Promise<FormRow | null> {
  const { data } = await db
    .from('meta_lead_forms')
    .upsert(
      {
        account_id: accountId,
        page_id: pageId,
        form_id: form.id,
        name: form.name ?? null,
        status: form.status ?? null,
        locale: form.locale ?? null,
        questions: formQuestions(form),
      },
      { onConflict: 'account_id,form_id' },
    )
    .select('form_id, name, questions, field_mapping')
    .maybeSingle<FormRow>()
  return data ?? null
}

/**
 * Whose name goes on rows that need a user_id (contacts, tags): the admin
 * who connected Meta, else the workspace owner.
 */
async function resolveAuditUser(db: DbClient, accountId: string): Promise<string> {
  const { data: conn } = await db
    .from('meta_connections')
    .select('connected_by')
    .eq('account_id', accountId)
    .neq('status', 'disconnected')
    .maybeSingle<{ connected_by: string | null }>()
  if (conn?.connected_by) return conn.connected_by
  return accountOwner(db, accountId)
}

/**
 * The tags picked in the Add lead dialog: existing ones by id, new ones by
 * name (see lead-tags.ts). Best effort: the lead is already stored.
 */
async function tagManualLeadContact(
  db: DbClient,
  accountId: string,
  userId: string,
  contactId: string,
  tagIds: string[],
  newTags: string[],
) {
  let ids = [...tagIds]
  try {
    ids = [...ids, ...(await ensureTags(db, accountId, userId, newTags))]
  } catch (err) {
    console.warn('[leads] creating a tag failed:', err instanceof Error ? err.message : err)
  }
  await addTagsToContact(db, accountId, contactId, ids)
}

interface Announcement {
  accountId: string
  leadId: string
  contactId: string | null
  contactCreated: boolean
  mapped: MappedLead
  lead: MetaLead
  formId: string | null
  formName: string | null
  pageId: string
  createdTime: string
}

async function announceLead(db: DbClient, a: Announcement) {
  const context = {
    lead_id: a.leadId,
    page_id: a.pageId,
    form_id: a.formId ?? undefined,
    campaign_id: a.lead.campaign_id ?? undefined,
    ad_id: a.lead.ad_id ?? undefined,
  }
  // new_contact_created only when this lead made the contact;
  // meta_lead_received for every lead. Both need a contact to act on.
  if (a.contactId) {
    if (a.contactCreated) {
      await runAutomationsForTrigger({
        accountId: a.accountId,
        triggerType: 'new_contact_created',
        contactId: a.contactId,
        context,
      }).catch((err) => console.error('[meta-leads] new_contact_created dispatch failed:', err))
    }
    await runAutomationsForTrigger({
      accountId: a.accountId,
      triggerType: 'meta_lead_received',
      contactId: a.contactId,
      context,
    }).catch((err) => console.error('[meta-leads] meta_lead_received dispatch failed:', err))
  }

  try {
    const title = a.mapped.fullName ?? a.mapped.phone ?? a.mapped.email ?? a.lead.id
    await insertNotifications(
      db,
      await notifyRecipients(db, a.accountId),
      {
        account_id: a.accountId,
        type: 'lead_received',
        lead_id: a.leadId,
        contact_id: a.contactId,
        title: title.slice(0, 200),
        body: [a.formName, a.lead.campaign_name].filter(Boolean).join(' · ').slice(0, 300) || null,
      },
      '[meta-leads]',
    )
  } catch (err) {
    console.warn('[meta-leads] notifications failed:', err instanceof Error ? err.message : err)
  }

  await dispatchWebhookEvent(db, a.accountId, 'lead.created', {
    lead_id: a.leadId,
    leadgen_id: a.lead.id,
    contact_id: a.contactId,
    contact_created: a.contactCreated,
    created_time: a.createdTime,
    page_id: a.pageId,
    form_id: a.formId,
    form_name: a.formName,
    campaign_id: a.lead.campaign_id ?? null,
    campaign_name: a.lead.campaign_name ?? null,
    adset_id: a.lead.adset_id ?? null,
    ad_id: a.lead.ad_id ?? null,
    platform: a.lead.platform ?? null,
    name: a.mapped.fullName,
    email: a.mapped.email,
    phone: a.mapped.phone,
    city: a.mapped.city,
    answers: a.mapped.answers,
  })
}
