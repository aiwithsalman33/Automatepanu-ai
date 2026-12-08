import { NextResponse } from 'next/server'
import { requireRole } from '@/lib/auth/account'
import { isSameOrigin } from '@/lib/api/same-origin'
import { crossOriginRefused } from '@/lib/meta/route-helpers'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { FORM_COLUMNS, toFormView, type FormRow } from '@/lib/forms/forms-api'
import { formsError, formsErrorResponse, readJson, UUID } from '@/lib/forms/route-helpers'

/**
 * POST /api/forms/:id/status {action: 'close' | 'reopen'} — stop or
 * resume taking responses. Only a published form can be closed and only
 * a closed one reopened (a draft goes live through Publish). Admins and
 * owners.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!isSameOrigin(request)) return crossOriginRefused()
  try {
    const { id } = await params
    const { db, accountId, userId } = await requireRole('admin')
    const limit = checkRateLimit(`forms-write:${userId}`, RATE_LIMITS.formsWrite)
    if (!limit.success) return rateLimitResponse(limit)
    if (!UUID.test(id)) return formsError('notFound', 404)

    const body = (await readJson(request)) as { action?: unknown } | undefined
    const action = body?.action
    if (action !== 'close' && action !== 'reopen') return formsError('invalidBody', 400)

    const from = action === 'close' ? 'published' : 'closed'
    const now = new Date().toISOString()
    const { data, error } = await db
      .from('forms')
      .update(action === 'close' ? { status: 'closed', closed_at: now } : { status: 'published', closed_at: null })
      .eq('account_id', accountId)
      .eq('id', id)
      .eq('status', from)
      .is('deleted_at', null)
      .select(FORM_COLUMNS)
      .maybeSingle()
    if (error) throw new Error(error.message)
    if (!data) return formsError(action === 'close' ? 'notPublished' : 'notClosed', 409)
    return NextResponse.json({ form: toFormView(data as unknown as FormRow) })
  } catch (err) {
    return formsErrorResponse(err, 'status')
  }
}
