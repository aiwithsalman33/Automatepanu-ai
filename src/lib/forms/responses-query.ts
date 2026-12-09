/**
 * Listing a form's responses: the filters (search, dates, spam), keyset
 * pagination (newest first), the columns of the table and export, and
 * answers as people read them. The routes query as the signed-in user
 * (RLS) and always filter by account_id and form_id.
 */

import { phoneSearchDigits, sanitizeContactSearch } from '@/lib/contacts/search-filter'
import { dayStartIso } from '@/lib/meta/leads-query'
import { displayValue } from './answers'
import { answerFields, parseFormSchema, type AnswerValue, type FormField, type FormSchema } from './schema'

export const RESPONSE_PAGE_DEFAULT = 50
export const RESPONSE_PAGE_MAX = 100

/** Columns of a response in lists, the drawer and exports (no IP hash, no user agent). */
export const RESPONSE_COLUMNS =
  'id, form_id, form_version, reference, submitted_at, name, email, phone, phone_raw, status, spam_reason, answers, ' +
  'schema_snapshot, utm, page_url, referrer, contact_id, lead_id, conversation_id, whatsapp_consent, consent_text, ' +
  'ingested_at, ingest_error'

export type ResponseStatusFilter = 'new' | 'spam' | 'all'

export interface ResponsesQuery {
  q: string | null
  /** YYYY-MM-DD, in `tz`. */
  from: string | null
  to: string | null
  status: ResponseStatusFilter
  limit: number
  cursor: { at: string; id: string } | null
  ids: string[] | null
}

export interface ResponseRow {
  id: string
  form_id: string
  form_version: number
  reference: string | null
  submitted_at: string
  name: string | null
  email: string | null
  phone: string | null
  phone_raw: string | null
  status: 'new' | 'spam' | 'deleted'
  spam_reason: string | null
  answers: Record<string, AnswerValue>
  schema_snapshot: unknown
  utm: Record<string, string>
  page_url: string | null
  referrer: string | null
  contact_id: string | null
  lead_id: string | null
  conversation_id: string | null
  whatsapp_consent: boolean | null
  consent_text: string | null
  ingested_at: string | null
  ingest_error: string | null
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const DAY = /^\d{4}-\d{2}-\d{2}$/
export const MAX_RESPONSE_IDS = 500

export function encodeResponseCursor(r: Pick<ResponseRow, 'submitted_at' | 'id'>): string {
  return Buffer.from(`${r.submitted_at}|${r.id}`).toString('base64url')
}

export function decodeResponseCursor(raw: string | null): { at: string; id: string } | null {
  if (!raw || raw.length > 200) return null
  const [at, id] = Buffer.from(raw, 'base64url').toString('utf8').split('|')
  if (!at || Number.isNaN(Date.parse(at)) || !id || !UUID.test(id)) return null
  // Kept verbatim (not via toISOString): Postgres stores microseconds, and
  // rounding to milliseconds would skip rows inside that millisecond. The
  // whitelist keeps it safe inside a quoted .or() value.
  return /^[0-9T:.+\- Z]+$/.test(at) ? { at, id } : null
}

/** Read list / export parameters. Null when one is malformed. */
export function parseResponsesQuery(params: URLSearchParams): ResponsesQuery | null {
  const status = params.get('status') ?? 'new'
  if (status !== 'new' && status !== 'spam' && status !== 'all') return null
  const from = params.get('from')
  const to = params.get('to')
  if ((from && !DAY.test(from)) || (to && !DAY.test(to))) return null
  const rawLimit = params.get('limit')
  const limit = rawLimit ? Number(rawLimit) : RESPONSE_PAGE_DEFAULT
  if (!Number.isInteger(limit) || limit < 1 || limit > RESPONSE_PAGE_MAX) return null
  const rawCursor = params.get('cursor')
  const cursor = decodeResponseCursor(rawCursor)
  if (rawCursor && !cursor) return null
  const rawIds = params.get('ids')
  const ids = rawIds ? [...new Set(rawIds.split(',').filter(Boolean))] : null
  if (ids && (ids.length === 0 || ids.length > MAX_RESPONSE_IDS || !ids.every((i) => UUID.test(i)))) return null
  const q = (params.get('q') ?? '').trim().slice(0, 100) || null
  return { q, from, to, status, limit, cursor, ids }
}

/** Search on name, email, phone (digits too) and reference. */
export function responseSearchFilter(q: string): string | null {
  const term = sanitizeContactSearch(q).replace(/_/g, '\\_')
  if (!term) return null
  const digits = phoneSearchDigits(q)
  return [
    `name.ilike.*${term}*`,
    `email.ilike.*${term}*`,
    `phone.ilike.*${digits ?? term}*`,
    `reference.ilike.*${term.toUpperCase()}*`,
  ].join(',')
}

// Loosely typed: PostgREST builders differ between our clients.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Builder = any

/** Filters + keyset (newest first) on a `from('form_responses').select(…)` builder. */
export function applyResponseFilters(query: Builder, accountId: string, formId: string, f: ResponsesQuery, tz = 'UTC'): Builder {
  let q = query.eq('account_id', accountId).eq('form_id', formId)
  q = f.status === 'all' ? q.in('status', ['new', 'spam']) : q.eq('status', f.status)
  if (f.ids) q = q.in('id', f.ids)
  if (f.from) q = q.gte('submitted_at', dayStartIso(f.from, tz))
  if (f.to) {
    const next = new Date(Date.parse(`${f.to}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10)
    q = q.lt('submitted_at', dayStartIso(next, tz))
  }
  if (f.q) {
    const search = responseSearchFilter(f.q)
    if (search) q = q.or(search)
  }
  // Quoted: the timestamp holds : and ., which PostgREST's logic-tree parser reserves.
  if (f.cursor) q = q.or(`submitted_at.lt."${f.cursor.at}",and(submitted_at.eq."${f.cursor.at}",id.lt.${f.cursor.id})`)
  return q.order('submitted_at', { ascending: false }).order('id', { ascending: false })
}

// ── Columns ────────────────────────────────────────────────────────────

export interface ResponseColumn {
  id: string
  label: string
  field: FormField
  /** Asked by an older version only ("removed" in the table). */
  removed: boolean
}

/**
 * One column per question: the current version's first, in form order,
 * then questions only older versions asked (newest version first). File
 * uploads are listed by name; display-only items have no column.
 */
export function responseColumns(current: FormSchema | null, older: Iterable<FormSchema>): ResponseColumn[] {
  const cols: ResponseColumn[] = []
  const seen = new Set<string>()
  const add = (schema: FormSchema, removed: boolean) => {
    for (const f of answerFields(schema)) {
      if (seen.has(f.id)) continue
      seen.add(f.id)
      cols.push({ id: f.id, label: f.label.trim() || f.id, field: f, removed })
    }
  }
  if (current) add(current, false)
  for (const s of older) add(s, true)
  return cols
}

/** Each version's schema once (from the responses' snapshots), newest version first. */
export function versionSchemas(rows: readonly Pick<ResponseRow, 'form_version' | 'schema_snapshot'>[]): Map<number, FormSchema> {
  const out = new Map<number, FormSchema>()
  for (const r of [...rows].sort((a, b) => b.form_version - a.form_version)) {
    if (out.has(r.form_version)) continue
    const schema = parseFormSchema(r.schema_snapshot)
    if (schema) out.set(r.form_version, schema)
  }
  return out
}

/**
 * An answer as text, labelled with the schema it was submitted against
 * (its snapshot), so edits to the form never change an old answer.
 * Checkboxes and files are joined with `sep`.
 */
export function answerText(
  snapshot: FormSchema | null,
  column: ResponseColumn,
  answers: Record<string, AnswerValue>,
  yes: string,
  sep = ', ',
): string {
  const value = answers?.[column.id]
  if (value === undefined || value === null || value === '') return ''
  const field = (snapshot && answerFields(snapshot).find((f) => f.id === column.id)) || column.field
  return displayValue(field, value, yes, sep)
}
