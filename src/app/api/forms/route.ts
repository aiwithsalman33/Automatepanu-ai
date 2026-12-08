import { NextResponse } from 'next/server'
import { getCurrentAccount, requireRole } from '@/lib/auth/account'
import { hasMinRole } from '@/lib/auth/roles'
import { isSameOrigin } from '@/lib/api/same-origin'
import { crossOriginRefused } from '@/lib/meta/route-helpers'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { sanitizeContactSearch } from '@/lib/contacts/search-filter'
import { FORM_LIST_COLUMNS, isFormStatus, parseCreateBody, type FormListRow } from '@/lib/forms/forms-api'
import { newPublicId } from '@/lib/forms/schema'
import { formsError, formsErrorResponse, isUniqueViolation, readJson } from '@/lib/forms/route-helpers'

const MAX_FORMS = 500

/**
 * GET /api/forms?q=&status= — the Forms list: every live (not deleted)
 * form of the caller's workspace, newest first, with who made it.
 * Any member. RLS client, filtered by account_id.
 */
export async function GET(request: Request) {
  try {
    const { db, accountId, userId, role } = await getCurrentAccount()
    const limit = checkRateLimit(`forms-read:${userId}`, RATE_LIMITS.formsRead)
    if (!limit.success) return rateLimitResponse(limit)

    const params = new URL(request.url).searchParams
    const status = params.get('status')
    if (status && !isFormStatus(status)) return formsError('invalidQuery', 400)
    const q = sanitizeContactSearch(params.get('q') ?? '').replace(/_/g, '\\_').slice(0, 100)

    let query = db
      .from('forms')
      .select(FORM_LIST_COLUMNS)
      .eq('account_id', accountId)
      .is('deleted_at', null)
      .order('created_at', { ascending: false })
      .limit(MAX_FORMS)
    if (status) query = query.eq('status', status)
    if (q) query = query.ilike('title', `%${q}%`)

    const [formsRes, membersRes] = await Promise.all([
      query,
      db.from('account_members').select('user_id, full_name').eq('account_id', accountId),
    ])
    if (formsRes.error) throw new Error(formsRes.error.message)
    const names = new Map(
      ((membersRes.data ?? []) as { user_id: string; full_name: string | null }[]).map((m) => [m.user_id, m.full_name]),
    )
    const forms = ((formsRes.data ?? []) as unknown as FormListRow[]).map((f) => ({
      ...f,
      created_by_name: f.created_by ? (names.get(f.created_by) ?? null) : null,
    }))
    return NextResponse.json(
      { forms, canEdit: hasMinRole(role, 'admin'), canExport: hasMinRole(role, 'agent') },
      { headers: { 'Cache-Control': 'private, no-store' } },
    )
  } catch (err) {
    return formsErrorResponse(err, 'list')
  }
}

/**
 * POST /api/forms {title, description?, schema?, settings?, theme?} —
 * a new draft (blank, or from a template the client built). Admins and
 * owners. The public id is random; a clash (astronomically rare) retries.
 */
export async function POST(request: Request) {
  if (!isSameOrigin(request)) return crossOriginRefused()
  try {
    const { db, accountId, userId } = await requireRole('admin')
    const limit = checkRateLimit(`forms-write:${userId}`, RATE_LIMITS.formsWrite)
    if (!limit.success) return rateLimitResponse(limit)

    const input = parseCreateBody(await readJson(request))
    if ('error' in input) return formsError(input.error, 400)

    for (let attempt = 0; attempt < 3; attempt++) {
      const { data, error } = await db
        .from('forms')
        .insert({
          account_id: accountId,
          public_id: newPublicId(),
          title: input.title,
          description: input.description,
          schema: input.schema,
          settings: input.settings,
          theme: input.theme,
          created_by: userId,
        })
        .select('id, public_id')
        .single<{ id: string; public_id: string }>()
      if (!error && data) return NextResponse.json({ id: data.id, public_id: data.public_id }, { status: 201 })
      if (!isUniqueViolation(error)) throw new Error(error?.message ?? 'insert failed')
    }
    throw new Error('public id clash')
  } catch (err) {
    return formsErrorResponse(err, 'create')
  }
}
