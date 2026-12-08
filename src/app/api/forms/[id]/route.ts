import { NextResponse } from 'next/server'
import { getCurrentAccount, requireRole } from '@/lib/auth/account'
import { hasMinRole } from '@/lib/auth/roles'
import { isSameOrigin } from '@/lib/api/same-origin'
import { crossOriginRefused } from '@/lib/meta/route-helpers'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { FORM_COLUMNS, parsePatchBody, toFormView, type FormRow } from '@/lib/forms/forms-api'
import { formsError, formsErrorResponse, readJson, UUID } from '@/lib/forms/route-helpers'

type Ctx = { params: Promise<{ id: string }> }

/**
 * GET /api/forms/:id — the form for the editor: draft and published
 * schema, settings with defaults, theme. Any member (agents and viewers
 * see it read-only). Another workspace's form is a plain 404 (RLS).
 */
export async function GET(_request: Request, { params }: Ctx) {
  try {
    const { id } = await params
    const { db, accountId, userId, role } = await getCurrentAccount()
    const limit = checkRateLimit(`forms-read:${userId}`, RATE_LIMITS.formsRead)
    if (!limit.success) return rateLimitResponse(limit)
    if (!UUID.test(id)) return formsError('notFound', 404)

    const [formRes, fieldsRes, tagsRes, membersRes] = await Promise.all([
      db.from('forms').select(FORM_COLUMNS).eq('account_id', accountId).eq('id', id).is('deleted_at', null).maybeSingle(),
      // For the builder's pickers: "Save to contact field", default tags, assign to, notify.
      db.from('custom_fields').select('id, field_name').eq('account_id', accountId).order('field_name').limit(200),
      db.from('tags').select('id, name, color').eq('account_id', accountId).order('name').limit(500),
      db.from('account_members').select('user_id, full_name, account_role').eq('account_id', accountId),
    ])
    if (formRes.error) throw new Error(formRes.error.message)
    if (!formRes.data) return formsError('notFound', 404)
    return NextResponse.json(
      {
        form: toFormView(formRes.data as unknown as FormRow),
        canEdit: hasMinRole(role, 'admin'),
        canExport: hasMinRole(role, 'agent'),
        customFields: ((fieldsRes.data ?? []) as { id: string; field_name: string }[]).map((f) => ({ id: f.id, name: f.field_name })),
        tags: (tagsRes.data ?? []) as { id: string; name: string; color: string | null }[],
        members: ((membersRes.data ?? []) as { user_id: string; full_name: string | null; account_role: string }[])
          .filter((m) => m.account_role !== 'viewer')
          .map((m) => ({ userId: m.user_id, name: m.full_name, role: m.account_role })),
      },
      { headers: { 'Cache-Control': 'private, no-store' } },
    )
  } catch (err) {
    return formsErrorResponse(err, 'get')
  }
}

/**
 * PATCH /api/forms/:id {title?, description?, schema?, settings?, theme?}
 * — the editor's autosave. Changes the draft only: the public page keeps
 * showing the published schema until the next Publish. Admins and owners.
 */
export async function PATCH(request: Request, { params }: Ctx) {
  if (!isSameOrigin(request)) return crossOriginRefused()
  try {
    const { id } = await params
    const { db, accountId, userId } = await requireRole('admin')
    const limit = checkRateLimit(`forms-write:${userId}`, RATE_LIMITS.formsWrite)
    if (!limit.success) return rateLimitResponse(limit)
    if (!UUID.test(id)) return formsError('notFound', 404)

    const patch = parsePatchBody(await readJson(request))
    if ('error' in patch) return formsError(patch.error, 400)

    const { data, error } = await db
      .from('forms')
      .update(patch)
      .eq('account_id', accountId)
      .eq('id', id)
      .is('deleted_at', null)
      .select(FORM_COLUMNS)
      .maybeSingle()
    if (error) throw new Error(error.message)
    if (!data) return formsError('notFound', 404)
    return NextResponse.json({ form: toFormView(data as unknown as FormRow) })
  } catch (err) {
    return formsErrorResponse(err, 'update')
  }
}

/**
 * DELETE /api/forms/:id — a form nobody answered is deleted; one with
 * responses is closed and hidden (deleted_at), so its responses and the
 * leads they made keep their history. Admins and owners.
 */
export async function DELETE(request: Request, { params }: Ctx) {
  if (!isSameOrigin(request)) return crossOriginRefused()
  try {
    const { id } = await params
    const { db, accountId, userId } = await requireRole('admin')
    const limit = checkRateLimit(`forms-write:${userId}`, RATE_LIMITS.formsWrite)
    if (!limit.success) return rateLimitResponse(limit)
    if (!UUID.test(id)) return formsError('notFound', 404)

    const { count, error: countError } = await db
      .from('form_responses')
      .select('id', { count: 'exact', head: true })
      .eq('account_id', accountId)
      .eq('form_id', id)
    if (countError) throw new Error(countError.message)

    if (!count) {
      // response_count is bumped by the insert's own trigger, so a response
      // that lands after the count above makes this match nothing and the
      // form is soft-deleted below instead of cascading the new response away.
      const { count: removed, error } = await db
        .from('forms')
        .delete({ count: 'exact' })
        .eq('account_id', accountId)
        .eq('id', id)
        .eq('response_count', 0)
      if (error) throw new Error(error.message)
      if (removed) return NextResponse.json({ deleted: 'hard' })
    }
    const now = new Date().toISOString()
    const { data, error } = await db
      .from('forms')
      .update({ deleted_at: now, status: 'closed', closed_at: now })
      .eq('account_id', accountId)
      .eq('id', id)
      .is('deleted_at', null)
      .select('id')
    if (error) throw new Error(error.message)
    if (!data?.length) return formsError('notFound', 404)
    return NextResponse.json({ deleted: 'soft' })
  } catch (err) {
    return formsErrorResponse(err, 'delete')
  }
}
