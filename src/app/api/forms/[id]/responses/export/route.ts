import { NextResponse } from 'next/server'
import { requireRole } from '@/lib/auth/account'
import type { DbClient } from '@/lib/db/types'
import { getT } from '@/lib/i18n/translate'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { toXlsx } from '@/lib/export/xlsx'
import type { Cell } from '@/lib/export/csv'
import { isExportFormat, MAX_EXPORT_ROWS } from '@/lib/meta/leads-export'
import { attachmentHeader } from '@/lib/forms/files'
import { formsError, formsErrorResponse, UUID } from '@/lib/forms/route-helpers'
import { leadsFor, loadResponsesForm, memberNames, validTz } from '@/lib/forms/responses-api'
import {
  applyResponseFilters,
  parseResponsesQuery,
  RESPONSE_COLUMNS,
  type ResponsesQuery,
  type ResponseRow,
} from '@/lib/forms/responses-query'
import { csvLine, exportColumns, exportHeaders, exportRow, responsesFileName, type ExportContext } from '@/lib/forms/responses-export'
import { parseFormSchema, type FormSchema } from '@/lib/forms/schema'
import { logText } from '@/lib/forms/log'

type Ctx = { params: Promise<{ id: string }> }
const BATCH = 500

/** Each version's schema once: the versions the matching responses use, newest first. */
async function versionSchemas(db: DbClient, accountId: string, formId: string, query: ResponsesQuery, tz: string) {
  const { data, error } = await applyResponseFilters(db.from('form_responses').select('form_version'), accountId, formId, query, tz).limit(
    MAX_EXPORT_ROWS,
  )
  if (error) throw new Error(error.message)
  const versions = [...new Set(((data ?? []) as { form_version: number }[]).map((r) => r.form_version))].sort((a, b) => b - a)
  const out = new Map<number, FormSchema>()
  for (const v of versions) {
    const { data: one } = await db
      .from('form_responses')
      .select('schema_snapshot')
      .eq('account_id', accountId)
      .eq('form_id', formId)
      .eq('form_version', v)
      .limit(1)
      .maybeSingle()
    const schema = parseFormSchema((one as { schema_snapshot: unknown } | null)?.schema_snapshot)
    if (schema) out.set(v, schema)
  }
  return out
}

/** Pages of matching responses (newest first), at most MAX_EXPORT_ROWS in all. */
async function* responsePages(db: DbClient, accountId: string, formId: string, query: ResponsesQuery, tz: string) {
  let seen = 0
  const q = { ...query, cursor: null as ResponsesQuery['cursor'] }
  for (;;) {
    const size = Math.min(BATCH, MAX_EXPORT_ROWS - seen)
    if (size <= 0) return
    const { data, error } = await applyResponseFilters(db.from('form_responses').select(RESPONSE_COLUMNS), accountId, formId, q, tz).limit(size)
    if (error) throw new Error(error.message)
    const rows = (data ?? []) as ResponseRow[]
    if (rows.length) yield rows
    seen += rows.length
    if (rows.length < size) return
    const last = rows[rows.length - 1]
    q.cursor = { at: last.submitted_at, id: last.id }
  }
}

/**
 * GET /api/forms/:id/responses/export?format=csv|xlsx&from&to&status&q&ids&tz
 *
 * Download a form's responses (the Responses tab's filters, or only the
 * selected `ids`), newest first, at most MAX_EXPORT_ROWS. Agents and up:
 * an export takes personal data out of the app. Read with the caller's
 * RLS client, filtered by account_id and form_id.
 *
 * CSV is UTF-8 with a BOM (Excel shows Tamil, Hindi and ₹ correctly),
 * RFC 4180, formula-looking cells escaped, phones kept as text, and
 * streamed page by page. Excel files are built in memory.
 */
export async function GET(request: Request, { params }: Ctx) {
  try {
    const { id } = await params
    const { db, accountId, userId } = await requireRole('agent')
    const limit = checkRateLimit(`forms-export:${userId}`, RATE_LIMITS.leadsExport)
    if (!limit.success) return rateLimitResponse(limit)
    if (!UUID.test(id)) return formsError('notFound', 404)

    const sp = new URL(request.url).searchParams
    const format = sp.get('format') ?? 'csv'
    sp.delete('cursor')
    sp.delete('limit')
    const query = parseResponsesQuery(sp)
    if (!isExportFormat(format) || !query) return formsError('invalidQuery', 400)
    const tz = validTz(sp.get('tz'))

    const form = await loadResponsesForm(db, accountId, id)
    if (!form) return formsError('notFound', 404)

    const t = getT('Forms.export')
    const tLeads = getT('Leads.export')
    const [versions, members] = await Promise.all([versionSchemas(db, accountId, id, query, tz), memberNames(db, accountId)])
    const ctx: Omit<ExportContext, 'leads'> = { current: form.schema, versions, memberName: members, t, tLeads, tz }
    const columns = exportColumns(ctx)
    const headers = exportHeaders(columns, t)
    const filename = responsesFileName(form.title, format, new Date(), tz)
    const baseHeaders = {
      'Cache-Control': 'private, no-store',
      'Content-Disposition': attachmentHeader(filename),
      'X-Content-Type-Options': 'nosniff',
    }

    if (format === 'xlsx') {
      const rows: Cell[][] = []
      for await (const page of responsePages(db, accountId, id, query, tz)) {
        const leads = await leadsFor(db, accountId, page.map((r) => r.lead_id).filter((x): x is string => Boolean(x)))
        for (const r of page) rows.push(exportRow(r, columns, { ...ctx, leads }))
      }
      const bytes = toXlsx(t('sheetName'), headers, rows)
      return new NextResponse(bytes as unknown as BodyInit, {
        headers: {
          ...baseHeaders,
          'X-Export-Rows': String(rows.length),
          'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        },
      })
    }

    const enc = new TextEncoder()
    const pages = responsePages(db, accountId, id, query, tz)
    let started = false
    const stream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          if (!started) {
            started = true
            controller.enqueue(enc.encode('﻿' + csvLine(headers) + '\r\n'))
            return
          }
          const next = await pages.next()
          if (next.done) {
            controller.close()
            return
          }
          const leads = await leadsFor(db, accountId, next.value.map((r) => r.lead_id).filter((x): x is string => Boolean(x)))
          controller.enqueue(enc.encode(next.value.map((r) => csvLine(exportRow(r, columns, { ...ctx, leads })) + '\r\n').join('')))
        } catch (err) {
          console.error(`[forms] export of form ${id} failed:`, logText(err))
          controller.error(err)
        }
      },
      async cancel() {
        await pages.return(undefined)
      },
    })
    return new NextResponse(stream, { headers: { ...baseHeaders, 'Content-Type': 'text/csv; charset=utf-8' } })
  } catch (err) {
    return formsErrorResponse(err, 'responses export')
  }
}
