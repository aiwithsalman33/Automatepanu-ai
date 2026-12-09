/**
 * Lead export: turns lead rows into a table (headers + cells) for the CSV
 * and Excel downloads on the Leads page. Pure: the route fetches the rows
 * and the lookups, this decides the columns.
 *
 * Fixed columns come first; then one column per form question, in the
 * order they first appear, so each lead form's answers line up.
 */

import type { Cell } from '@/lib/export/csv'
import type { LeadRow } from './leads-query'

export type ExportFormat = 'csv' | 'xlsx'

export function isExportFormat(v: unknown): v is ExportFormat {
  return v === 'csv' || v === 'xlsx'
}

/** Most rows one export returns. */
export const MAX_EXPORT_ROWS = 20_000
/** Most form-question columns added after the fixed ones. */
export const MAX_ANSWER_COLUMNS = 60

export const EXPORT_LEAD_COLUMNS =
  'id, leadgen_id, form_id, ad_name, adset_name, campaign_name, platform, is_organic, created_time, full_name, email, ' +
  'phone, city, company, answers, status, assigned_to, source, website_form_id, whatsapp_consent, auto_message_status, replied_at'

export type ExportLeadRow = Pick<
  LeadRow,
  | 'id'
  | 'leadgen_id'
  | 'form_id'
  | 'ad_name'
  | 'adset_name'
  | 'campaign_name'
  | 'platform'
  | 'is_organic'
  | 'created_time'
  | 'full_name'
  | 'email'
  | 'phone'
  | 'city'
  | 'company'
  | 'answers'
  | 'status'
  | 'assigned_to'
  | 'source'
  | 'website_form_id'
  | 'whatsapp_consent'
  | 'auto_message_status'
  | 'replied_at'
>

export interface ExportLookups {
  formName: Map<string, string | null>
  /** Website forms' titles (forms.id), for website-form leads. */
  websiteFormName?: Map<string, string>
  memberName: Map<string, string | null>
}

export type Translate = (key: string) => string

/** "2026-12-04 14:05" in `tz` (24-hour), or '' when missing. */
export function formatExportTime(iso: string | null, tz: string): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    }).formatToParts(d)
    const get = (t: string) => parts.find((p) => p.type === t)?.value ?? ''
    return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')}`
  } catch {
    return d.toISOString().slice(0, 16).replace('T', ' ')
  }
}

const KNOWN_PLATFORMS = new Set(['fb', 'ig', 'msg', 'an'])

/** Fixed columns: [key, value]. The key is the message key under Leads.export.columns. */
const FIXED: [string, (r: ExportLeadRow, l: ExportLookups, t: Translate, tz: string) => Cell][] = [
  ['createdAt', (r, _l, _t, tz) => formatExportTime(r.created_time, tz)],
  ['name', (r) => r.full_name],
  ['phone', (r) => r.phone],
  ['email', (r) => r.email],
  ['city', (r) => r.city],
  ['company', (r) => r.company],
  ['status', (r, _l, t) => t(`status.${r.status}`)],
  ['assignedTo', (r, l) => (r.assigned_to ? (l.memberName.get(r.assigned_to) ?? '') : '')],
  [
    'source',
    (r, _l, t) =>
      r.source === 'manual' ? t('sourceManual') : r.source === 'website_form' ? t('sourceForm') : t('sourceMeta'),
  ],
  ['campaign', (r) => r.campaign_name],
  ['adSet', (r) => r.adset_name],
  ['ad', (r, _l, t) => (r.is_organic ? t('organic') : r.ad_name)],
  [
    'form',
    (r, l) =>
      r.form_id
        ? (l.formName.get(r.form_id) ?? r.form_id)
        : r.website_form_id
          ? (l.websiteFormName?.get(r.website_form_id) ?? '')
          : '',
  ],
  ['platform', (r, _l, t) => (r.platform && KNOWN_PLATFORMS.has(r.platform) ? t(`platform.${r.platform}`) : (r.platform ?? ''))],
  [
    'whatsappConsent',
    (r, _l, t) => (r.whatsapp_consent === null ? '' : r.whatsapp_consent ? t('yes') : t('no')),
  ],
  ['autoMessage', (r, _l, t) => (r.auto_message_status ? t(`autoMessage.${r.auto_message_status}`) : '')],
  ['repliedAt', (r, _l, _t, tz) => formatExportTime(r.replied_at, tz)],
  ['leadId', (r) => r.leadgen_id],
]

/** Columns already covered by a fixed column (Meta's standard field keys). */
const COVERED_KEYS = new Set(['full_name', 'first_name', 'last_name', 'email', 'phone_number', 'phone', 'city', 'company_name'])

/**
 * Build the export table. `t` resolves keys under Leads.export (with
 * `columns.*`, `status.*`, `platform.*`, `autoMessage.*` …); unknown
 * platform values fall back to the raw value.
 */
export function buildLeadExport(
  rows: readonly ExportLeadRow[],
  lookups: ExportLookups,
  t: Translate,
  tz: string,
): { headers: string[]; rows: Cell[][] } {
  const safeT: Translate = (key) => {
    try {
      return t(key)
    } catch {
      return key.split('.').pop() ?? key
    }
  }

  // Form questions, keyed by answer key, labelled by the first label seen.
  const answerCols = new Map<string, string>()
  for (const r of rows) {
    for (const a of r.answers ?? []) {
      if (!a?.key || COVERED_KEYS.has(a.key) || answerCols.has(a.key)) continue
      if (answerCols.size >= MAX_ANSWER_COLUMNS) break
      answerCols.set(a.key, a.key === 'notes' ? safeT('columns.notes') : a.label || a.key)
    }
  }
  const answerKeys = [...answerCols.keys()]

  const headers = [...FIXED.map(([k]) => safeT(`columns.${k}`)), ...answerKeys.map((k) => answerCols.get(k) ?? k)]
  const out = rows.map((r) => {
    const byKey = new Map((r.answers ?? []).map((a) => [a.key, a.value]))
    return [
      ...FIXED.map(([, get]) => get(r, lookups, safeT, tz) ?? ''),
      ...answerKeys.map((k) => byKey.get(k) ?? ''),
    ]
  })
  return { headers, rows: out }
}

/** `leads-2026-12-04.csv` */
export function exportFileName(format: ExportFormat, now: Date, tz: string): string {
  return `leads-${formatExportTime(now.toISOString(), tz).slice(0, 10) || now.toISOString().slice(0, 10)}.${format}`
}
