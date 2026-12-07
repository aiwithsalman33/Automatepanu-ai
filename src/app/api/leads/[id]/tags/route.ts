import { NextResponse } from 'next/server'
import { requireRole } from '@/lib/auth/account'
import { hasMinRole } from '@/lib/auth/roles'
import { isSameOrigin } from '@/lib/api/same-origin'
import { serviceDb } from '@/lib/db/server'
import { getT } from '@/lib/i18n/translate'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { crossOriginRefused, metaErrorResponse } from '@/lib/meta/route-helpers'
import { ContactTagWriteError, removeContactTag } from '@/lib/contacts/tag-write'
import {
  addTagsToContact,
  ensureTags,
  listContactTags,
  parseTagIds,
  parseTagNames,
  tagsBelongToAccount,
} from '@/lib/meta/lead-tags'

const t = getT('Api.leads')
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

type Ctx = { params: Promise<{ id: string }> }

/**
 * Tags on one lead, from the lead drawer. Tags belong to contacts, so these
 * are the tags of the lead's linked contact.
 *
 * POST   /api/leads/:id/tags  { tagIds?: uuid[], newTags?: string[] }
 * DELETE /api/leads/:id/tags  { tagId: uuid }
 *
 * Agent or above; creating a new tag needs admin or owner. Writes use the
 * service role and are always scoped by the caller's account_id: a lead or
 * tag from another workspace is a 404 or 400, never a write.
 */
export async function POST(request: Request, { params }: Ctx) {
  if (!isSameOrigin(request)) return crossOriginRefused()
  try {
    const start = await begin(request, params)
    if (start instanceof NextResponse) return start
    const { db, accountId, userId, role, contactId, body } = start

    const tagIds = parseTagIds(body.tagIds)
    const newTags = parseTagNames(body.newTags)
    if (!tagIds || !newTags || tagIds.length + newTags.length === 0) {
      return NextResponse.json({ error: t('invalidBody') }, { status: 400 })
    }
    if (!(await tagsBelongToAccount(db, accountId, tagIds))) return NextResponse.json({ error: t('unknownTag') }, { status: 400 })
    if (newTags.length > 0 && !hasMinRole(role, 'admin')) {
      return NextResponse.json({ error: t('createTagNeedsAdmin') }, { status: 403 })
    }

    const ids = [...tagIds, ...(await ensureTags(db, accountId, userId, newTags))]
    const added = await addTagsToContact(db, accountId, contactId, ids)
    return NextResponse.json({ added, tags: await listContactTags(db, accountId, contactId) })
  } catch (err) {
    return metaErrorResponse(err, 'lead tags POST')
  }
}

export async function DELETE(request: Request, { params }: Ctx) {
  if (!isSameOrigin(request)) return crossOriginRefused()
  try {
    const start = await begin(request, params)
    if (start instanceof NextResponse) return start
    const { db, accountId, contactId, body } = start

    if (typeof body.tagId !== 'string' || !UUID.test(body.tagId)) {
      return NextResponse.json({ error: t('invalidBody') }, { status: 400 })
    }
    try {
      await removeContactTag(db, { accountId, contactId, tagId: body.tagId })
    } catch (err) {
      if (err instanceof ContactTagWriteError && err.status < 500) {
        return NextResponse.json({ error: t('unknownTag') }, { status: 400 })
      }
      throw err
    }
    return NextResponse.json({ tags: await listContactTags(db, accountId, contactId) })
  } catch (err) {
    return metaErrorResponse(err, 'lead tags DELETE')
  }
}

/** Shared checks: role, rate limit, body, and the lead's contact in this workspace. */
async function begin(request: Request, params: Ctx['params']) {
  const { id } = await params
  const { accountId, userId, role } = await requireRole('agent')
  const limit = checkRateLimit(`leads-write:${userId}`, RATE_LIMITS.leadsWrite)
  if (!limit.success) return rateLimitResponse(limit)
  if (!UUID.test(id)) return NextResponse.json({ error: t('notFound') }, { status: 404 })

  let body: Record<string, unknown>
  try {
    const parsed: unknown = await request.json()
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error()
    body = parsed as Record<string, unknown>
  } catch {
    return NextResponse.json({ error: t('invalidBody') }, { status: 400 })
  }

  const db = serviceDb()
  const { data: lead, error } = await db
    .from('meta_leads')
    .select('contact_id')
    .eq('account_id', accountId)
    .eq('id', id)
    .maybeSingle<{ contact_id: string | null }>()
  if (error) throw new Error(error.message)
  if (!lead) return NextResponse.json({ error: t('notFound') }, { status: 404 })
  if (!lead.contact_id) return NextResponse.json({ error: t('tagsNeedContact') }, { status: 409 })
  return { db, accountId, userId, role, contactId: lead.contact_id, body }
}
