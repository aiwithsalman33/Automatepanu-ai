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
import { findExistingContact, isUniqueViolation } from '@/lib/contacts/dedupe'
import { addContactTagIfAbsent } from '@/lib/contacts/tag-write'
import { runAutomationsForTrigger } from '@/lib/automations/engine'
import { dispatchWebhookEvent } from '@/lib/webhooks/deliver'
import { decrypt } from '@/lib/whatsapp/encryption'
import { getAccountAppSecret } from './connection'
import { explainMetaAdsError } from './errors'
import { cleanMapping, mapLeadFields, parseConsent, toE164, type LeadQuestion, type MappedLead } from './lead-fields'
import { fetchForm, fetchLead, type MetaLead, type MetaLeadForm } from './leads-graph'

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
const TAG_COLOR = '#6366f1'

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

const COUNTRY_CODE = /^[1-9]\d{0,3}$/

/** Country code for numbers typed without one, until a workspace sets its own (91 = India). */
export const DEFAULT_COUNTRY_CODE = '91'

/** The workspace's own setting (Settings → Meta Ads & Leads), else DEFAULT_COUNTRY_CODE. */
async function accountCountryCode(db: DbClient, accountId: string): Promise<string> {
  const { data } = await db
    .from('accounts')
    .select('lead_phone_country_code')
    .eq('id', accountId)
    .maybeSingle<{ lead_phone_country_code: string | null }>()
  const v = data?.lead_phone_country_code ?? ''
  return COUNTRY_CODE.test(v) ? v : DEFAULT_COUNTRY_CODE
}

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
      await tagContact(db, accountId, auditUserId, contact.id, [form?.name ?? null, lead.campaign_name ?? null])
      await fillCustomFields(db, accountId, contact.id, mapped)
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
    const key = err instanceof IngestError ? err.key : explainMetaAdsError(err).key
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

class IngestError extends Error {
  constructor(
    readonly key: string,
    detail?: string,
  ) {
    super(detail ?? key)
  }
}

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
  const { data: acct } = await db
    .from('accounts')
    .select('owner_user_id')
    .eq('id', accountId)
    .maybeSingle<{ owner_user_id: string }>()
  if (!acct?.owner_user_id) throw new IngestError('account_missing')
  return acct.owner_user_id
}

/** `a_b@x.com` must not match `axb@x.com`: escape LIKE wildcards. */
export function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, (c) => `\\${c}`)
}

interface LinkedContact {
  id: string
  created: boolean
}

/**
 * Match by phone (the same helper as the inbox and CSV import), then by
 * email. A new contact is created only when there's a phone number:
 * contacts are WhatsApp-first and phone is required. Blank name / email
 * on an existing contact are filled in; nothing is overwritten.
 */
async function linkContact(
  db: DbClient,
  accountId: string,
  auditUserId: string,
  mapped: MappedLead,
): Promise<LinkedContact | null> {
  type Row = { id: string; name?: string | null; email?: string | null; company?: string | null }
  let existing: Row | null = mapped.phone ? await findExistingContact(db, accountId, mapped.phone) : null
  if (!existing && mapped.email) {
    const { data } = await db
      .from('contacts')
      .select('id, name, email, company')
      .eq('account_id', accountId)
      .ilike('email', escapeLike(mapped.email))
      .limit(1)
    existing = (data as Row[] | null)?.[0] ?? null
  }
  if (existing) {
    const patch: Record<string, string> = {}
    if (!existing.name && mapped.fullName) patch.name = mapped.fullName
    if (!existing.email && mapped.email) patch.email = mapped.email
    if (!existing.company && mapped.company) patch.company = mapped.company
    if (Object.keys(patch).length) {
      await db.from('contacts').update(patch).eq('id', existing.id).eq('account_id', accountId)
    }
    return { id: existing.id, created: false }
  }
  if (!mapped.phone) return null

  const { data: created, error } = await db
    .from('contacts')
    .insert({
      account_id: accountId,
      user_id: auditUserId,
      phone: mapped.phone,
      name: mapped.fullName ?? mapped.phone,
      email: mapped.email,
      company: mapped.company,
    })
    .select('id')
    .single<{ id: string }>()
  if (error) {
    // Lost a race with the inbox or another lead for the same number.
    if (isUniqueViolation(error)) {
      const raced = await findExistingContact(db, accountId, mapped.phone)
      if (raced) return { id: raced.id, created: false }
    }
    throw new IngestError('contact_failed', error.message)
  }
  return { id: created.id, created: true }
}

/** Colours for tags created from the Add lead dialog, picked by name. */
const NEW_TAG_COLORS = ['#2563eb', '#0d9488', '#7c3aed', '#db2777', '#ea580c', '#16a34a', '#ca8a04', '#475569']

export function newTagColor(name: string): string {
  let h = 0
  for (const ch of name.toLowerCase()) h = (h * 31 + ch.charCodeAt(0)) >>> 0
  return NEW_TAG_COLORS[h % NEW_TAG_COLORS.length]
}

/**
 * The tags picked in the Add lead dialog: existing ones by id, new ones by
 * name (an existing tag with the same name, ignoring case, is reused).
 * Best effort: the lead is already stored.
 */
async function tagManualLeadContact(
  db: DbClient,
  accountId: string,
  userId: string,
  contactId: string,
  tagIds: string[],
  newTags: string[],
) {
  const ids = new Set(tagIds)
  if (newTags.length > 0) {
    const { data } = await db.from('tags').select('id, name').eq('account_id', accountId).limit(2000)
    const byName = new Map(((data ?? []) as { id: string; name: string }[]).map((t) => [t.name.trim().toLowerCase(), t.id]))
    for (const name of newTags) {
      const found = byName.get(name.toLowerCase())
      if (found) {
        ids.add(found)
        continue
      }
      const { data: created, error } = await db
        .from('tags')
        .insert({ account_id: accountId, user_id: userId, name, color: newTagColor(name) })
        .select('id')
        .maybeSingle<{ id: string }>()
      if (created) {
        ids.add(created.id)
        byName.set(name.toLowerCase(), created.id)
      } else console.warn('[leads] creating a tag failed:', error?.message ?? 'no row')
    }
  }
  for (const tagId of ids) {
    try {
      await addContactTagIfAbsent(db, { accountId, contactId, tagId })
    } catch (err) {
      console.warn('[leads] adding a tag failed:', err instanceof Error ? err.message : err)
    }
  }
}

async function findOrCreateTag(db: DbClient, accountId: string, auditUserId: string, name: string): Promise<string | null> {
  const { data } = await db.from('tags').select('id').eq('account_id', accountId).eq('name', name).limit(1)
  const found = (data as { id: string }[] | null)?.[0]
  if (found) return found.id
  const { data: created } = await db
    .from('tags')
    .insert({ account_id: accountId, user_id: auditUserId, name, color: TAG_COLOR })
    .select('id')
    .maybeSingle<{ id: string }>()
  return created?.id ?? null
}

/** "meta-lead" plus the form and campaign names, so leads can be filtered in Contacts. */
async function tagContact(
  db: DbClient,
  accountId: string,
  auditUserId: string,
  contactId: string,
  extra: (string | null)[],
) {
  const names = [...new Set([META_LEAD_TAG, ...extra.map((n) => n?.trim().slice(0, 50))])].filter(
    (n): n is string => Boolean(n),
  )
  for (const name of names) {
    try {
      const tagId = await findOrCreateTag(db, accountId, auditUserId, name)
      if (tagId) await addContactTagIfAbsent(db, { accountId, contactId, tagId })
    } catch (err) {
      console.warn('[meta-leads] tagging failed:', err instanceof Error ? err.message : err)
    }
  }
}

/**
 * Answers mapped to contact custom fields. Only fields of this workspace,
 * and only where the contact has no value yet: CRM data is never
 * overwritten by a form.
 */
async function fillCustomFields(db: DbClient, accountId: string, contactId: string, mapped: MappedLead) {
  const wanted = mapped.answers.filter((a) => a.fieldId)
  if (!wanted.length) return
  try {
    const { data: fields } = await db
      .from('custom_fields')
      .select('id')
      .eq('account_id', accountId)
      .in('id', [...new Set(wanted.map((a) => a.fieldId!))])
    const allowed = new Set(((fields as { id: string }[] | null) ?? []).map((f) => f.id))
    const { data: present } = await db
      .from('contact_custom_values')
      .select('custom_field_id, value')
      .eq('contact_id', contactId)
    const filled = new Set(
      ((present as { custom_field_id: string; value: string | null }[] | null) ?? [])
        .filter((v) => (v.value ?? '').trim() !== '')
        .map((v) => v.custom_field_id),
    )
    const rows = wanted
      .filter((a) => allowed.has(a.fieldId!) && !filled.has(a.fieldId!))
      .map((a) => ({ contact_id: contactId, custom_field_id: a.fieldId!, value: a.value }))
    if (rows.length) {
      const { error } = await db
        .from('contact_custom_values')
        .upsert(rows, { onConflict: 'contact_id,custom_field_id' })
      if (error) console.warn('[meta-leads] custom fields failed:', error.message)
    }
  } catch (err) {
    console.warn('[meta-leads] custom fields failed:', err instanceof Error ? err.message : err)
  }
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

/** Members who hear about new leads: everyone but viewers. */
const NOTIFY_ROLES = ['owner', 'admin', 'agent']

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
    const { data: members } = await db
      .from('account_members')
      .select('user_id')
      .eq('account_id', a.accountId)
      .in('account_role', NOTIFY_ROLES)
    const title = a.mapped.fullName ?? a.mapped.phone ?? a.mapped.email ?? a.lead.id
    const rows = ((members as { user_id: string }[] | null) ?? []).map((m) => ({
      account_id: a.accountId,
      user_id: m.user_id,
      type: 'lead_received',
      lead_id: a.leadId,
      contact_id: a.contactId,
      title: title.slice(0, 200),
      body: [a.formName, a.lead.campaign_name].filter(Boolean).join(' · ').slice(0, 300) || null,
    }))
    if (rows.length) {
      const { error } = await db.from('notifications').insert(rows)
      if (error) console.warn('[meta-leads] notifications failed:', error.message)
    }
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
