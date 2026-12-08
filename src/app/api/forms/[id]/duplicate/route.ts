import { NextResponse } from 'next/server'
import { requireRole } from '@/lib/auth/account'
import { getT } from '@/lib/i18n/translate'
import { isSameOrigin } from '@/lib/api/same-origin'
import { crossOriginRefused } from '@/lib/meta/route-helpers'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { copyTitle, FORM_COLUMNS, toFormView, type FormRow } from '@/lib/forms/forms-api'
import { newPublicId } from '@/lib/forms/schema'
import { formsError, formsErrorResponse, isUniqueViolation, UUID } from '@/lib/forms/route-helpers'

const t = getT('Api.forms')

/**
 * POST /api/forms/:id/duplicate — a new draft with the same questions
 * (the draft, not only what is published), settings and theme, a new
 * public link and no responses. Admins and owners.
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
    const source = toFormView(row as unknown as FormRow)

    for (let attempt = 0; attempt < 3; attempt++) {
      const { data, error: insertError } = await db
        .from('forms')
        .insert({
          account_id: accountId,
          public_id: newPublicId(),
          title: copyTitle(source.title, t('copySuffix')),
          description: source.description,
          schema: source.schema,
          settings: source.settings,
          theme: source.theme,
          created_by: userId,
        })
        .select('id, public_id')
        .single<{ id: string; public_id: string }>()
      if (!insertError && data) return NextResponse.json(data, { status: 201 })
      if (!isUniqueViolation(insertError)) throw new Error(insertError?.message ?? 'insert failed')
    }
    throw new Error('public id clash')
  } catch (err) {
    return formsErrorResponse(err, 'duplicate')
  }
}
