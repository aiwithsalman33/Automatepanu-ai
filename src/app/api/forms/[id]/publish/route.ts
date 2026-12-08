import { NextResponse } from 'next/server'
import { requireRole } from '@/lib/auth/account'
import { isSameOrigin } from '@/lib/api/same-origin'
import { crossOriginRefused } from '@/lib/meta/route-helpers'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { FORM_COLUMNS, toFormView, type FormRow } from '@/lib/forms/forms-api'
import { publishIssues } from '@/lib/forms/schema'
import { formsConsentContext } from '@/lib/forms/publish-context'
import { formsError, formsErrorResponse, UUID } from '@/lib/forms/route-helpers'

/**
 * POST /api/forms/:id/publish — make the draft live: copy `schema` to
 * `published_schema` and bump `version`. Refused (422, with the list)
 * while publishIssues() finds anything to fix. A closed form stays
 * closed (its next opening shows the new version). Admins and owners.
 *
 * The version bump is guarded by the version we read, so two Publish
 * clicks at once can't both claim the same number.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!isSameOrigin(request)) return crossOriginRefused()
  try {
    const { id } = await params
    const { db, accountId, userId } = await requireRole('admin')
    const limit = checkRateLimit(`forms-write:${userId}`, RATE_LIMITS.formsWrite)
    if (!limit.success) return rateLimitResponse(limit)
    if (!UUID.test(id)) return formsError('notFound', 404)

    const { data: row, error } = await db
      .from('forms')
      .select(FORM_COLUMNS)
      .eq('account_id', accountId)
      .eq('id', id)
      .is('deleted_at', null)
      .maybeSingle()
    if (error) throw new Error(error.message)
    if (!row) return formsError('notFound', 404)
    const form = toFormView(row as unknown as FormRow)

    const issues = publishIssues(form.schema, form.settings, await formsConsentContext(db, accountId, id))
    if (issues.length) return formsError('notReady', 422, { issues })

    const now = new Date().toISOString()
    const { data: updated, error: updateError } = await db
      .from('forms')
      .update({
        published_schema: form.schema,
        version: form.version + 1,
        status: form.status === 'closed' ? 'closed' : 'published',
        published_at: now,
      })
      .eq('account_id', accountId)
      .eq('id', id)
      .eq('version', form.version)
      .select(FORM_COLUMNS)
      .maybeSingle()
    if (updateError) throw new Error(updateError.message)
    if (!updated) return formsError('publishConflict', 409)
    return NextResponse.json({ form: toFormView(updated as unknown as FormRow) })
  } catch (err) {
    return formsErrorResponse(err, 'publish')
  }
}
