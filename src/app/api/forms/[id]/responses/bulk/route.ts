import { NextResponse } from 'next/server'
import { requireRole } from '@/lib/auth/account'
import { hasMinRole } from '@/lib/auth/roles'
import { isSameOrigin } from '@/lib/api/same-origin'
import { crossOriginRefused } from '@/lib/meta/route-helpers'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { addTagsToContact, ensureTags, parseTagNames } from '@/lib/meta/lead-tags'
import { formsError, formsErrorResponse, readJson, UUID } from '@/lib/forms/route-helpers'
import { deleteResponses, loadResponsesForm } from '@/lib/forms/responses-api'
import { MAX_RESPONSE_IDS } from '@/lib/forms/responses-query'

type Ctx = { params: Promise<{ id: string }> }
const ACTIONS = ['spam', 'restore', 'delete', 'tag'] as const
type Action = (typeof ACTIONS)[number]

/**
 * POST /api/forms/:id/responses/bulk {action, ids, tagId? | newTag?}
 *
 *   spam / restore  mark as spam or back to new (agents and up)
 *   tag             add a tag to the responses' contacts (agents and up;
 *                   a new tag needs an admin, as everywhere)
 *   delete          delete for good, with their files (admins and owners)
 *
 * At most MAX_RESPONSE_IDS ids. Only this form's responses in the
 * caller's account are touched.
 */
export async function POST(request: Request, { params }: Ctx) {
  if (!isSameOrigin(request)) return crossOriginRefused()
  try {
    const { id } = await params
    const { db, accountId, userId, role } = await requireRole('agent')
    const limit = checkRateLimit(`forms-write:${userId}`, RATE_LIMITS.formsWrite)
    if (!limit.success) return rateLimitResponse(limit)
    if (!UUID.test(id)) return formsError('notFound', 404)

    const body = (await readJson(request)) as { action?: unknown; ids?: unknown; tagId?: unknown; newTag?: unknown } | undefined
    const action = body?.action as Action
    const ids = Array.isArray(body?.ids) ? [...new Set(body.ids)] : null
    if (!ACTIONS.includes(action) || !ids || ids.length === 0 || ids.length > MAX_RESPONSE_IDS || !ids.every((x) => typeof x === 'string' && UUID.test(x))) {
      return formsError('invalidBody', 400)
    }
    const responseIds = ids as string[]
    if (!(await loadResponsesForm(db, accountId, id))) return formsError('notFound', 404)

    if (action === 'delete') {
      if (!hasMinRole(role, 'admin')) return formsError('deleteNeedsAdmin', 403)
      return NextResponse.json({ deleted: await deleteResponses(db, accountId, id, responseIds) })
    }

    if (action === 'spam' || action === 'restore') {
      const { data, error } = await db
        .from('form_responses')
        .update({ status: action === 'spam' ? 'spam' : 'new' })
        .eq('account_id', accountId)
        .eq('form_id', id)
        .in('id', responseIds)
        .in('status', ['new', 'spam'])
        .select('id')
      if (error) throw new Error(error.message)
      return NextResponse.json({ updated: (data ?? []).length })
    }

    // tag
    let tagId: string | null = null
    if (typeof body?.tagId === 'string' && UUID.test(body.tagId)) {
      const { data: tag } = await db.from('tags').select('id').eq('account_id', accountId).eq('id', body.tagId).maybeSingle()
      if (!tag) return formsError('invalidBody', 400)
      tagId = body.tagId
    } else if (body?.newTag !== undefined) {
      const names = typeof body.newTag === 'string' ? parseTagNames([body.newTag]) : null
      if (!names || names.length !== 1) return formsError('invalidBody', 400)
      if (!hasMinRole(role, 'admin')) return formsError('createTagNeedsAdmin', 403)
      ;[tagId] = await ensureTags(db, accountId, userId, names)
    }
    if (!tagId) return formsError('invalidBody', 400)

    const { data: rows, error } = await db
      .from('form_responses')
      .select('contact_id')
      .eq('account_id', accountId)
      .eq('form_id', id)
      .in('id', responseIds)
      .not('contact_id', 'is', null)
    if (error) throw new Error(error.message)
    const contacts = [...new Set(((rows ?? []) as { contact_id: string }[]).map((r) => r.contact_id))]
    let tagged = 0
    for (const contactId of contacts) tagged += await addTagsToContact(db, accountId, contactId, [tagId])
    return NextResponse.json({ tagged, contacts: contacts.length, tagId })
  } catch (err) {
    return formsErrorResponse(err, 'responses bulk')
  }
}
