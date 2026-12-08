/**
 * Listing leads: query parsing, filters and the API shape, shared by the
 * Leads page route, the public API (GET /api/v1/leads) and the export.
 * Pure apart from applying filters to a PostgREST builder.
 */

import { phoneSearchDigits, sanitizeContactSearch } from '@/lib/contacts/search-filter'

export const LEAD_STATUSES = ['new', 'contacted', 'qualified', 'won', 'lost', 'invalid'] as const
export type LeadStatus = (typeof LEAD_STATUSES)[number]

export function isLeadStatus(v: unknown): v is LeadStatus {
  return typeof v === 'string' && (LEAD_STATUSES as readonly string[]).includes(v)
}

/** Automatic WhatsApp template state; `none` (filter only) = no rule applied. */
export const AUTO_MESSAGE_STATUSES = ['pending', 'sent', 'delivered', 'read', 'failed', 'skipped'] as const
export type AutoMessageStatus = (typeof AUTO_MESSAGE_STATUSES)[number]
export const AUTO_MESSAGE_FILTERS = [...AUTO_MESSAGE_STATUSES, 'none'] as const
export type AutoMessageFilter = (typeof AUTO_MESSAGE_FILTERS)[number]

export function isAutoMessageFilter(v: unknown): v is AutoMessageFilter {
  return typeof v === 'string' && (AUTO_MESSAGE_FILTERS as readonly string[]).includes(v)
}

/** Where a lead came from: a Meta lead form, added by hand on the Leads page, or a website form (/f/…). */
export const LEAD_SOURCE_FILTERS = ['meta', 'manual', 'form'] as const
export type LeadSourceFilter = (typeof LEAD_SOURCE_FILTERS)[number]

export function isLeadSourceFilter(v: unknown): v is LeadSourceFilter {
  return typeof v === 'string' && (LEAD_SOURCE_FILTERS as readonly string[]).includes(v)
}

/** meta_leads.source values behind the `meta` filter: Meta's three capture paths. */
export const META_LEAD_SOURCES = ['webhook', 'reconcile', 'backfill'] as const
export const WEBSITE_FORM_SOURCE = 'website_form'

export const LEAD_COLUMNS =
  'id, leadgen_id, page_id, form_id, ad_id, ad_name, adset_id, adset_name, campaign_id, campaign_name, platform, is_organic, ' +
  'created_time, full_name, email, phone, phone_raw, city, company, answers, contact_id, contact_created, status, status_changed_at, ' +
  'assigned_to, source, website_form_id, form_response_id, whatsapp_consent, auto_message_status, auto_message_error, auto_message_at, ' +
  'replied_at, created_at, updated_at'

export interface LeadRow {
  id: string
  /** Meta's lead id; null for a lead added by hand (source = 'manual'). */
  leadgen_id: string | null
  page_id: string | null
  form_id: string | null
  ad_id: string | null
  ad_name: string | null
  adset_id: string | null
  adset_name: string | null
  campaign_id: string | null
  campaign_name: string | null
  platform: string | null
  is_organic: boolean
  created_time: string
  full_name: string | null
  email: string | null
  phone: string | null
  phone_raw: string | null
  city: string | null
  company: string | null
  answers: { key: string; label: string; value: string; fieldId?: string }[] | null
  contact_id: string | null
  contact_created: boolean
  status: LeadStatus
  status_changed_at: string | null
  assigned_to: string | null
  source: string
  /** The website form (forms.id) and its response, for source = 'website_form'. */
  website_form_id: string | null
  form_response_id: string | null
  whatsapp_consent: boolean | null
  auto_message_status: AutoMessageStatus | null
  auto_message_error: string | null
  auto_message_at: string | null
  replied_at: string | null
  created_at: string
  updated_at: string
}

export interface LeadsQuery {
  q: string | null
  statuses: LeadStatus[]
  formId: string | null
  campaignId: string | null
  pageId: string | null
  autoMessage: AutoMessageFilter | null
  /** meta = from a Meta lead form (webhook, check or backfill); manual = added by hand; form = a website form. */
  source: LeadSourceFilter | null
  /** A member's user id, or 'none' for unassigned leads. */
  assignee: string | null
  /** Inclusive dates (YYYY-MM-DD), compared with created_time in `tz`. */
  from: string | null
  to: string | null
  limit: number
  cursor: { createdTime: string; id: string } | null
}

export const DEFAULT_PAGE = 50
export const MAX_PAGE = 100

const DATE = /^\d{4}-\d{2}-\d{2}$/
const META_ID = /^[0-9]{1,30}$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function validDate(s: string | null): s is string {
  return !!s && DATE.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`))
}

export function encodeLeadCursor(row: { created_time: string; id: string }): string {
  return Buffer.from(`${row.created_time}|${row.id}`, 'utf8').toString('base64url')
}

export function decodeLeadCursor(raw: string | null): LeadsQuery['cursor'] {
  if (!raw || raw.length > 200) return null
  try {
    const [createdTime, id] = Buffer.from(raw, 'base64url').toString('utf8').split('|')
    if (!createdTime || !id || !UUID.test(id) || Number.isNaN(Date.parse(createdTime))) return null
    // Kept verbatim (not via toISOString): Postgres stores microseconds,
    // and rounding to milliseconds would skip rows inside that millisecond.
    // The character whitelist keeps it safe inside a quoted `.or()` value.
    if (!/^[0-9T:.+\- Z]+$/.test(createdTime)) return null
    return { createdTime, id }
  } catch {
    return null
  }
}

/**
 * null = a parameter is malformed (callers answer 400).
 *
 * `assigned` is a member's user id, `none` (unassigned) or `me`; `me`
 * needs `opts.userId` (signed-in pages), so it's invalid for API keys.
 */
export function parseLeadsQuery(params: URLSearchParams, opts: { userId?: string } = {}): LeadsQuery | null {
  const rawStatus = params.get('status')
  const statuses = rawStatus ? rawStatus.split(',').filter(Boolean) : []
  if (!statuses.every(isLeadStatus)) return null

  const formId = params.get('form') || params.get('form_id') || null
  const campaignId = params.get('campaign') || params.get('campaign_id') || null
  if (formId && !META_ID.test(formId)) return null
  if (campaignId && !META_ID.test(campaignId)) return null
  const pageId = params.get('page') || params.get('page_id') || null
  if (pageId && !META_ID.test(pageId)) return null
  const autoMessage = params.get('auto_message') || null
  if (autoMessage && !isAutoMessageFilter(autoMessage)) return null
  const source = params.get('source') || null
  if (source && !isLeadSourceFilter(source)) return null
  const rawAssigned = params.get('assigned') || null
  let assignee: string | null = null
  if (rawAssigned === 'me') {
    if (!opts.userId || !UUID.test(opts.userId)) return null
    assignee = opts.userId
  } else if (rawAssigned === 'none') assignee = 'none'
  else if (rawAssigned) {
    if (!UUID.test(rawAssigned)) return null
    assignee = rawAssigned
  }

  const from = params.get('from') || null
  const to = params.get('to') || null
  if ((from && !validDate(from)) || (to && !validDate(to))) return null
  if (from && to && to < from) return null

  const rawLimit = Number(params.get('limit'))
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(Math.floor(rawLimit), MAX_PAGE) : DEFAULT_PAGE
  const q = sanitizeContactSearch(params.get('q') ?? params.get('search') ?? '').slice(0, 100) || null

  return {
    q,
    statuses: [...new Set(statuses)] as LeadStatus[],
    formId,
    campaignId,
    pageId,
    autoMessage: autoMessage as AutoMessageFilter | null,
    source: source as LeadSourceFilter | null,
    assignee,
    from,
    to,
    limit,
    cursor: decodeLeadCursor(params.get('cursor')),
  }
}

/** `YYYY-MM-DD` start of day in `tz`, as an ISO instant. */
export function dayStartIso(date: string, tz: string): string {
  const utc = Date.parse(`${date}T00:00:00Z`)
  // Offset of tz at that moment: format the UTC instant in tz and diff.
  let offsetMs = 0
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }).formatToParts(new Date(utc))
    const get = (t: string) => Number(parts.find((p) => p.type === t)?.value)
    const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'))
    offsetMs = asUtc - utc
  } catch {
    offsetMs = 0
  }
  return new Date(utc - offsetMs).toISOString()
}

/** Text search across name, email and phone, safe to embed in `.or()`. */
export function leadSearchFilter(q: string): string | null {
  const term = sanitizeContactSearch(q).replace(/_/g, '\\_')
  if (!term) return null
  const conditions = [`full_name.ilike.*${term}*`, `email.ilike.*${term}*`]
  const digits = phoneSearchDigits(q)
  conditions.push(`phone.ilike.*${digits ?? term}*`)
  return conditions.join(',')
}

// Loosely typed: PostgREST builders differ between our clients.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Builder = any

/** Apply filters + keyset to a `from('meta_leads').select(…)` builder. */
export function applyLeadFilters(query: Builder, accountId: string, f: LeadsQuery, tz = 'UTC'): Builder {
  let q = query.eq('account_id', accountId)
  if (f.statuses.length) q = q.in('status', f.statuses)
  if (f.formId) q = q.eq('form_id', f.formId)
  if (f.campaignId) q = q.eq('campaign_id', f.campaignId)
  if (f.pageId) q = q.eq('page_id', f.pageId)
  if (f.autoMessage === 'none') q = q.is('auto_message_status', null)
  else if (f.autoMessage) q = q.eq('auto_message_status', f.autoMessage)
  if (f.assignee === 'none') q = q.is('assigned_to', null)
  else if (f.assignee) q = q.eq('assigned_to', f.assignee)
  if (f.source === 'manual') q = q.eq('source', 'manual')
  else if (f.source === 'form') q = q.eq('source', WEBSITE_FORM_SOURCE)
  // Not neq('source','manual'): that would also match website-form leads.
  else if (f.source === 'meta') q = q.in('source', [...META_LEAD_SOURCES])
  if (f.from) q = q.gte('created_time', dayStartIso(f.from, tz))
  if (f.to) {
    const next = new Date(Date.parse(`${f.to}T00:00:00Z`) + 86400_000).toISOString().slice(0, 10)
    q = q.lt('created_time', dayStartIso(next, tz))
  }
  if (f.q) {
    const search = leadSearchFilter(f.q)
    if (search) q = q.or(search)
  }
  if (f.cursor) {
    const { createdTime, id } = f.cursor
    // Quoted: the timestamp holds `:` and `.`, which PostgREST's logic-tree parser reserves.
    q = q.or(`created_time.lt."${createdTime}",and(created_time.eq."${createdTime}",id.lt.${id})`)
  }
  return q.order('created_time', { ascending: false }).order('id', { ascending: false })
}

/** Public API / webhook shape (snake_case, stable). */
export function serializeLead(r: LeadRow, formName?: string | null) {
  return {
    id: r.id,
    leadgen_id: r.leadgen_id,
    created_time: r.created_time,
    status: r.status,
    name: r.full_name,
    email: r.email,
    phone: r.phone,
    phone_raw: r.phone_raw,
    city: r.city,
    company: r.company,
    answers: (r.answers ?? []).map(({ key, label, value }) => ({ key, label, value })),
    contact_id: r.contact_id,
    page_id: r.page_id,
    form_id: r.form_id,
    form_name: formName ?? null,
    campaign_id: r.campaign_id,
    campaign_name: r.campaign_name,
    adset_id: r.adset_id,
    adset_name: r.adset_name,
    ad_id: r.ad_id,
    ad_name: r.ad_name,
    platform: r.platform,
    is_organic: r.is_organic,
    source: r.source,
    website_form_id: r.website_form_id ?? null,
    whatsapp_consent: r.whatsapp_consent,
    auto_message_status: r.auto_message_status,
    auto_message_error: r.auto_message_error,
    replied_at: r.replied_at,
  }
}
