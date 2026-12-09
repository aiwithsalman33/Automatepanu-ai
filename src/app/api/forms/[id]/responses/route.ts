import { NextResponse } from 'next/server'
import { getCurrentAccount } from '@/lib/auth/account'
import { hasMinRole } from '@/lib/auth/roles'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { formsError, formsErrorResponse, UUID } from '@/lib/forms/route-helpers'
import { filesFor, leadsFor, loadResponsesForm, memberNames, validTz } from '@/lib/forms/responses-api'
import {
  applyResponseFilters,
  encodeResponseCursor,
  parseResponsesQuery,
  RESPONSE_COLUMNS,
  versionSchemas,
  type ResponseRow,
} from '@/lib/forms/responses-query'

type Ctx = { params: Promise<{ id: string }> }

/**
 * GET /api/forms/:id/responses?q&from&to&status=new|spam|all&cursor&limit&tz
 *
 * One page of a form's responses, newest first, with each response's lead
 * (status, assignee, WhatsApp message status) and file count, and the
 * schema of every version on the page (so old answers keep their labels).
 * Any member may look; the caller's RLS client, filtered by account_id.
 */
export async function GET(request: Request, { params }: Ctx) {
  try {
    const { id } = await params
    const { db, accountId, userId, role } = await getCurrentAccount()
    const limit = checkRateLimit(`forms-read:${userId}`, RATE_LIMITS.formsRead)
    if (!limit.success) return rateLimitResponse(limit)
    if (!UUID.test(id)) return formsError('notFound', 404)

    const sp = new URL(request.url).searchParams
    const query = parseResponsesQuery(sp)
    if (!query) return formsError('invalidQuery', 400)
    const tz = validTz(sp.get('tz'))

    const form = await loadResponsesForm(db, accountId, id)
    if (!form) return formsError('notFound', 404)

    const [listRes, newCount, spamCount, tagsRes] = await Promise.all([
      applyResponseFilters(db.from('form_responses').select(RESPONSE_COLUMNS), accountId, id, query, tz).limit(query.limit + 1),
      db.from('form_responses').select('id', { count: 'exact', head: true }).eq('account_id', accountId).eq('form_id', id).eq('status', 'new'),
      db.from('form_responses').select('id', { count: 'exact', head: true }).eq('account_id', accountId).eq('form_id', id).eq('status', 'spam'),
      db.from('tags').select('id, name, color').eq('account_id', accountId).order('name').limit(500),
    ])
    if (listRes.error) throw new Error(listRes.error.message)
    const rows = (listRes.data ?? []) as ResponseRow[]
    const page = rows.slice(0, query.limit)

    const [leads, files, members] = await Promise.all([
      leadsFor(db, accountId, page.map((r) => r.lead_id).filter((x): x is string => Boolean(x))),
      filesFor(db, accountId, page.map((r) => r.id)),
      memberNames(db, accountId),
    ])
    const fileCount = new Map<string, number>()
    for (const f of files) fileCount.set(f.response_id, (fileCount.get(f.response_id) ?? 0) + 1)

    return NextResponse.json(
      {
        responses: page.map((r) => {
          // Snapshots go once per version in `versions`, not on every row.
          const row: Omit<ResponseRow, 'schema_snapshot'> & { schema_snapshot?: unknown } = { ...r }
          delete row.schema_snapshot
          return { ...row, lead: r.lead_id ? (leads.get(r.lead_id) ?? null) : null, file_count: fileCount.get(r.id) ?? 0 }
        }),
        versions: Object.fromEntries(versionSchemas(page)),
        nextCursor: rows.length > query.limit ? encodeResponseCursor(page[page.length - 1]) : null,
        counts: { new: newCount.count ?? 0, spam: spamCount.count ?? 0 },
        members: [...members].map(([userId, name]) => ({ userId, name })),
        tags: tagsRes.data ?? [],
        canEdit: hasMinRole(role, 'admin'),
        canExport: hasMinRole(role, 'agent'),
        canMarkSpam: hasMinRole(role, 'agent'),
        canDelete: hasMinRole(role, 'admin'),
      },
      { headers: { 'Cache-Control': 'private, no-store' } },
    )
  } catch (err) {
    return formsErrorResponse(err, 'responses list')
  }
}
