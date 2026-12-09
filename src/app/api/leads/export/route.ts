import { NextResponse } from 'next/server'
import { requireRole } from '@/lib/auth/account'
import { getT } from '@/lib/i18n/translate'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { metaErrorResponse } from '@/lib/meta/route-helpers'
import { toCsv } from '@/lib/export/csv'
import { websiteFormTitles } from '@/lib/forms/responses-api'
import { toXlsx } from '@/lib/export/xlsx'
import { applyLeadFilters, encodeLeadCursor, decodeLeadCursor, parseLeadsQuery } from '@/lib/meta/leads-query'
import {
  buildLeadExport,
  EXPORT_LEAD_COLUMNS,
  exportFileName,
  isExportFormat,
  MAX_EXPORT_ROWS,
  type ExportLeadRow,
} from '@/lib/meta/leads-export'

const t = getT('Api.leads')
const tExport = getT('Leads.export')
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MAX_IDS = 500
const BATCH = 1000

function validTz(tz: string | null): string {
  if (!tz || tz.length > 64) return 'UTC'
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz })
    return tz
  } catch {
    return 'UTC'
  }
}

/**
 * GET /api/leads/export?format=csv|xlsx&<the Leads page filters>&ids=&tz=
 *
 * Download the leads matching the Leads page filters (or only the
 * selected `ids`) as CSV or Excel, newest first, at most MAX_EXPORT_ROWS.
 * Agent or above: an export takes contact details out of the app, so
 * viewers can look at leads but not download them. Read with the
 * caller's RLS client and always filtered by their account_id.
 */
export async function GET(request: Request) {
  try {
    const { db, accountId, userId } = await requireRole('agent')
    const limit = checkRateLimit(`leads-export:${userId}`, RATE_LIMITS.leadsExport)
    if (!limit.success) return rateLimitResponse(limit)

    const params = new URL(request.url).searchParams
    const format = params.get('format') ?? 'csv'
    if (!isExportFormat(format)) return NextResponse.json({ error: t('invalidQuery') }, { status: 400 })
    // The export walks every page itself: an incoming cursor or limit is ignored.
    params.delete('cursor')
    params.delete('limit')
    const query = parseLeadsQuery(params, { userId })
    if (!query) return NextResponse.json({ error: t('invalidQuery') }, { status: 400 })
    const tz = validTz(params.get('tz'))

    const rawIds = params.get('ids')
    const ids = rawIds ? [...new Set(rawIds.split(',').filter(Boolean))] : null
    if (ids && (ids.length === 0 || ids.length > MAX_IDS || !ids.every((id) => UUID.test(id)))) {
      return NextResponse.json({ error: t('invalidQuery') }, { status: 400 })
    }

    const rows: ExportLeadRow[] = []
    let truncated = false
    for (;;) {
      let q = applyLeadFilters(db.from('meta_leads').select(EXPORT_LEAD_COLUMNS), accountId, query, tz)
      if (ids) q = q.in('id', ids)
      const { data, error } = await q.limit(BATCH)
      if (error) throw new Error(error.message)
      const batch = (data ?? []) as ExportLeadRow[]
      const room = MAX_EXPORT_ROWS - rows.length
      rows.push(...batch.slice(0, room))
      if (batch.length > room) {
        truncated = true
        break
      }
      if (batch.length < BATCH) break
      if (rows.length >= MAX_EXPORT_ROWS) {
        // A full last batch at the cap: there may be more.
        truncated = true
        break
      }
      const last = batch[batch.length - 1]
      query.cursor = decodeLeadCursor(encodeLeadCursor(last))
      if (!query.cursor) break
    }

    const [formsRes, membersRes] = await Promise.all([
      db.from('meta_lead_forms').select('form_id, name').eq('account_id', accountId),
      db.from('account_members').select('user_id, full_name').eq('account_id', accountId),
    ])
    const websiteFormName = await websiteFormTitles(db, accountId, rows.map((r) => r.website_form_id))
    const table = buildLeadExport(
      rows,
      {
        websiteFormName,
        formName: new Map(((formsRes.data ?? []) as { form_id: string; name: string | null }[]).map((f) => [f.form_id, f.name])),
        memberName: new Map(
          ((membersRes.data ?? []) as { user_id: string; full_name: string | null }[]).map((m) => [m.user_id, m.full_name]),
        ),
      },
      (key) => tExport(key),
      tz,
    )

    const filename = exportFileName(format, new Date(), tz)
    const headers: Record<string, string> = {
      'Cache-Control': 'private, no-store',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'X-Export-Rows': String(rows.length),
      'X-Content-Type-Options': 'nosniff',
    }
    if (truncated) headers['X-Export-Truncated'] = '1'

    if (format === 'xlsx') {
      const bytes = toXlsx(tExport('sheetName'), table.headers, table.rows)
      return new NextResponse(bytes as unknown as BodyInit, {
        headers: { ...headers, 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
      })
    }
    return new NextResponse(toCsv(table.headers, table.rows), {
      headers: { ...headers, 'Content-Type': 'text/csv; charset=utf-8' },
    })
  } catch (err) {
    return metaErrorResponse(err, 'leads export')
  }
}
