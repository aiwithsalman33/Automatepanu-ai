import { NextResponse } from 'next/server'
import { getCurrentAccount, requireRole } from '@/lib/auth/account'
import { isSameOrigin } from '@/lib/api/same-origin'
import { crossOriginRefused } from '@/lib/meta/route-helpers'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { formsError, formsErrorResponse, readJson, UUID } from '@/lib/forms/route-helpers'
import { deleteResponses, filesFor, leadsFor, loadResponsesForm, memberNames } from '@/lib/forms/responses-api'
import { RESPONSE_COLUMNS, type ResponseRow } from '@/lib/forms/responses-query'
import { parseFormSchema } from '@/lib/forms/schema'

type Ctx = { params: Promise<{ id: string; responseId: string }> }

async function loadResponse(db: Awaited<ReturnType<typeof getCurrentAccount>>['db'], accountId: string, formId: string, responseId: string) {
  const { data, error } = await db
    .from('form_responses')
    .select(RESPONSE_COLUMNS)
    .eq('account_id', accountId)
    .eq('form_id', formId)
    .eq('id', responseId)
    .in('status', ['new', 'spam'])
    .maybeSingle()
  if (error) throw new Error(error.message)
  return (data as ResponseRow | null) ?? null
}

/**
 * GET /api/forms/:id/responses/:responseId — one response for the drawer:
 * every answer with the schema it was submitted against, its files (the
 * download goes through .../files/:fileId), lead, contact and chat.
 * Any member.
 */
export async function GET(_request: Request, { params }: Ctx) {
  try {
    const { id, responseId } = await params
    const { db, accountId, userId } = await getCurrentAccount()
    const limit = checkRateLimit(`forms-read:${userId}`, RATE_LIMITS.formsRead)
    if (!limit.success) return rateLimitResponse(limit)
    if (!UUID.test(id) || !UUID.test(responseId)) return formsError('notFound', 404)

    const response = await loadResponse(db, accountId, id, responseId)
    if (!response) return formsError('responseNotFound', 404)
    const [files, leads, members, contactRes] = await Promise.all([
      filesFor(db, accountId, [response.id]),
      leadsFor(db, accountId, response.lead_id ? [response.lead_id] : []),
      memberNames(db, accountId),
      response.contact_id
        ? db.from('contacts').select('id, name, phone').eq('account_id', accountId).eq('id', response.contact_id).maybeSingle()
        : Promise.resolve({ data: null }),
    ])
    const lead = response.lead_id ? (leads.get(response.lead_id) ?? null) : null
    const { schema_snapshot, ...rest } = response
    return NextResponse.json(
      {
        response: {
          ...rest,
          schema: parseFormSchema(schema_snapshot),
          files: files.map((f) => ({ id: f.id, response_id: f.response_id, field_id: f.field_id, file_name: f.file_name, mime: f.mime, size_bytes: f.size_bytes })),
          lead: lead ? { ...lead, assigned_name: lead.assigned_to ? (members.get(lead.assigned_to) ?? null) : null } : null,
          contact: contactRes.data ?? null,
        },
      },
      { headers: { 'Cache-Control': 'private, no-store' } },
    )
  } catch (err) {
    return formsErrorResponse(err, 'response read')
  }
}

/**
 * PATCH /api/forms/:id/responses/:responseId {status: 'spam' | 'new'} —
 * mark a response as spam or restore it. Agents and up (the column grant
 * lets members change `status` only). Spam doesn't count towards the
 * form's responses; its contact and lead stay.
 */
export async function PATCH(request: Request, { params }: Ctx) {
  if (!isSameOrigin(request)) return crossOriginRefused()
  try {
    const { id, responseId } = await params
    const { db, accountId, userId } = await requireRole('agent')
    const limit = checkRateLimit(`forms-write:${userId}`, RATE_LIMITS.formsWrite)
    if (!limit.success) return rateLimitResponse(limit)
    if (!UUID.test(id) || !UUID.test(responseId)) return formsError('notFound', 404)
    const body = (await readJson(request)) as { status?: unknown } | undefined
    if (body?.status !== 'spam' && body?.status !== 'new') return formsError('invalidBody', 400)

    const { data, error } = await db
      .from('form_responses')
      .update({ status: body.status })
      .eq('account_id', accountId)
      .eq('form_id', id)
      .eq('id', responseId)
      .in('status', ['new', 'spam'])
      .select('id, status')
      .maybeSingle()
    if (error) throw new Error(error.message)
    if (!data) return formsError('responseNotFound', 404)
    return NextResponse.json({ response: data })
  } catch (err) {
    return formsErrorResponse(err, 'response update')
  }
}

/**
 * DELETE /api/forms/:id/responses/:responseId — delete a response and its
 * files for good. Admins and owners. The contact and lead it made stay in
 * the CRM (delete the contact to remove the person's data everywhere).
 */
export async function DELETE(request: Request, { params }: Ctx) {
  if (!isSameOrigin(request)) return crossOriginRefused()
  try {
    const { id, responseId } = await params
    const { db, accountId, userId } = await requireRole('admin')
    const limit = checkRateLimit(`forms-write:${userId}`, RATE_LIMITS.formsWrite)
    if (!limit.success) return rateLimitResponse(limit)
    if (!UUID.test(id) || !UUID.test(responseId)) return formsError('notFound', 404)
    if (!(await loadResponsesForm(db, accountId, id))) return formsError('notFound', 404)

    const deleted = await deleteResponses(db, accountId, id, [responseId])
    if (!deleted) return formsError('responseNotFound', 404)
    return NextResponse.json({ deleted })
  } catch (err) {
    return formsErrorResponse(err, 'response delete')
  }
}
