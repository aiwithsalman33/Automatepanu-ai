/**
 * Responses export (CSV / Excel): the columns and one row per response.
 * Pure: the route fetches the rows, the leads and the version schemas.
 *
 * Fixed columns first, then one column per question: the current
 * version's, then those only older versions asked ("(removed)"). Answers
 * use the schema they were submitted against; checkboxes are joined with
 * "; "; times are YYYY-MM-DD HH:mm in the given time zone; phones stay text.
 */

import { csvCell, csvPhoneCell, type Cell } from '@/lib/export/csv'
import { formatExportTime } from '@/lib/meta/leads-export'
import { answerText, responseColumns, type ResponseColumn, type ResponseRow } from './responses-query'
import type { ResponseLead } from './responses-api'
import type { FormSchema } from './schema'

export type Translate = (key: string, values?: Record<string, string | number>) => string

export const EXPORT_ANSWER_SEPARATOR = '; '

/** Fixed columns (keys under Forms.export.columns). `phone` is kept as text in CSV. */
export const FIXED_COLUMNS = [
  'submittedAt',
  'reference',
  'name',
  'phone',
  'email',
  'status',
  'leadStatus',
  'assignedTo',
  'whatsappMessage',
  'whatsappConsent',
  'utmSource',
  'utmMedium',
  'utmCampaign',
] as const

export interface ExportContext {
  current: FormSchema
  /** Older versions' schemas, newest first. */
  versions: Map<number, FormSchema>
  leads: Map<string, ResponseLead>
  memberName: Map<string, string | null>
  /** Forms.export translator. */
  t: Translate
  /** Leads.export translator, for lead and message statuses. */
  tLeads: Translate
  tz: string
}

export function exportColumns(ctx: Pick<ExportContext, 'current' | 'versions'>): ResponseColumn[] {
  return responseColumns(ctx.current, ctx.versions.values())
}

export function exportHeaders(columns: ResponseColumn[], t: Translate): string[] {
  return [
    ...FIXED_COLUMNS.map((k) => t(`columns.${k}`)),
    ...columns.map((c) => (c.removed ? t('removedColumn', { label: c.label }) : c.label)),
  ]
}

function safe(t: Translate, key: string): string {
  try {
    return t(key)
  } catch {
    return key.split('.').pop() ?? key
  }
}

export function exportRow(r: ResponseRow, columns: ResponseColumn[], ctx: ExportContext): Cell[] {
  const lead = r.lead_id ? ctx.leads.get(r.lead_id) : undefined
  const snapshot = ctx.versions.get(r.form_version) ?? null
  const yes = safe(ctx.t, 'yes')
  return [
    formatExportTime(r.submitted_at, ctx.tz),
    r.reference,
    r.name,
    r.phone ?? r.phone_raw,
    r.email,
    safe(ctx.t, `status.${r.status}`),
    lead ? safe(ctx.tLeads, `status.${lead.status}`) : '',
    lead?.assigned_to ? (ctx.memberName.get(lead.assigned_to) ?? '') : '',
    lead?.auto_message_status ? safe(ctx.tLeads, `autoMessage.${lead.auto_message_status}`) : '',
    r.whatsapp_consent === null ? '' : r.whatsapp_consent ? yes : safe(ctx.t, 'no'),
    r.utm?.utm_source ?? '',
    r.utm?.utm_medium ?? '',
    r.utm?.utm_campaign ?? '',
    ...columns.map((c) => answerText(snapshot, c, r.answers, yes, EXPORT_ANSWER_SEPARATOR)),
  ]
}

const PHONE_INDEX = FIXED_COLUMNS.indexOf('phone')

/** One CSV line (no line break), phone kept as text. */
export function csvLine(cells: readonly Cell[]): string {
  return cells.map((v, i) => (i === PHONE_INDEX && typeof v === 'string' ? csvPhoneCell(v) : csvCell(v))).join(',')
}

/** "course-enquiry-responses-2026-12-08.csv"; letters of any script are kept. */
export function responsesFileName(title: string, format: 'csv' | 'xlsx', now: Date, tz: string): string {
  const slug =
    title
      .normalize('NFKC')
      .toLowerCase()
      // \p{M}: vowel signs in Tamil, Hindi and other Indic scripts are marks.
      .replace(/[^\p{L}\p{M}\p{N}]+/gu, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60)
      .replace(/-+$/g, '') || 'form'
  const day = formatExportTime(now.toISOString(), tz).slice(0, 10) || now.toISOString().slice(0, 10)
  return `${slug}-responses-${day}.${format}`
}
