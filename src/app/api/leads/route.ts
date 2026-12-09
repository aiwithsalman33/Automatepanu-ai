import { NextResponse } from 'next/server'
import { websiteFormTitles } from '@/lib/forms/responses-api'
import { getCurrentAccount, requireRole } from '@/lib/auth/account'
import { canEditSettings, hasMinRole } from '@/lib/auth/roles'
import { isSameOrigin } from '@/lib/api/same-origin'
import { serviceDb } from '@/lib/db/server'
import { getT } from '@/lib/i18n/translate'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { crossOriginRefused, metaErrorResponse } from '@/lib/meta/route-helpers'
import { addContactTagIfAbsent } from '@/lib/contacts/tag-write'
import { createManualLead, ManualLeadError } from '@/lib/meta/lead-ingest'
import { ensureTags, parseTagIds, parseTagNames, tagsBelongToAccount } from '@/lib/meta/lead-tags'
import {
  applyLeadFilters,
  encodeLeadCursor,
  isLeadStatus,
  LEAD_COLUMNS,
  parseLeadsQuery,
  WEBSITE_FORM_SOURCE,
  type LeadRow,
} from '@/lib/meta/leads-query'

const t = getT('Api.leads')
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MAX_BULK = 200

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
 * GET /api/leads?q=&status=new,contacted&form=&campaign=&page=&auto_message=&from=&to=&cursor=&tz=
 *
 * The Leads page: one page of leads (newest first, keyset cursor) plus
 * what the filters and bulk actions need. Any member may read; the RLS
 * client enforces tenant isolation on top of the account filter.
 */
export async function GET(request: Request) {
  try {
    const { db, accountId, userId, role } = await getCurrentAccount()
    const limit = checkRateLimit(`leads-read:${userId}`, RATE_LIMITS.metaRead)
    if (!limit.success) return rateLimitResponse(limit)

    const params = new URL(request.url).searchParams
    const query = parseLeadsQuery(params, { userId })
    if (!query) return NextResponse.json({ error: t('invalidQuery') }, { status: 400 })
    const tz = validTz(params.get('tz'))

    const [leadsRes, formsRes, campaignsRes, membersRes, connRes, pagesRes, tagsRes, metaCampaignsRes, allCountRes, manualCountRes, formCountRes, autoAssignRes] = await Promise.all([
      applyLeadFilters(db.from('meta_leads').select(LEAD_COLUMNS), accountId, query, tz).limit(query.limit + 1),
      db.from('meta_lead_forms').select('form_id, name, page_id').eq('account_id', accountId).order('name'),
      db
        .from('meta_leads')
        .select('campaign_id, campaign_name')
        .eq('account_id', accountId)
        .not('campaign_id', 'is', null)
        .order('created_time', { ascending: false })
        .limit(1000),
      db.from('account_members').select('user_id, full_name, account_role').eq('account_id', accountId),
      db.from('meta_connections').select('status').eq('account_id', accountId).neq('status', 'disconnected').maybeSingle(),
      db
        .from('meta_pages')
        .select('page_id, name, leads_synced_at, leads_backfill_requested_at, leads_backfilled_at, leads_sync_error')
        .eq('account_id', accountId)
        .eq('is_selected', true),
      db.from('tags').select('id, name, color').eq('account_id', accountId).order('name').limit(500),
      // Every campaign of the ad accounts (paused ones too), not only those with leads.
      db.from('meta_campaigns').select('campaign_id, name').eq('account_id', accountId).order('name').limit(1000),
      // Tab counts (All · From Meta · Added by hand · Website forms), for the whole workspace.
      db.from('meta_leads').select('id', { count: 'exact', head: true }).eq('account_id', accountId),
      db.from('meta_leads').select('id', { count: 'exact', head: true }).eq('account_id', accountId).eq('source', 'manual'),
      db.from('meta_leads').select('id', { count: 'exact', head: true }).eq('account_id', accountId).eq('source', WEBSITE_FORM_SOURCE),
      // Settings → Auto-assign: new leads go to the next teammate in turn.
      db.from('assignment_rules').select('enabled').eq('account_id', accountId).eq('scope', 'leads').maybeSingle(),
    ])
    if (leadsRes.error) throw new Error(leadsRes.error.message)

    const rows = (leadsRes.data ?? []) as LeadRow[]
    const page = rows.slice(0, query.limit)
    const forms = ((formsRes.data ?? []) as { form_id: string; name: string | null; page_id: string }[]).map((f) => ({
      formId: f.form_id,
      name: f.name,
      pageId: f.page_id,
    }))
    const formName = new Map(forms.map((f) => [f.formId, f.name]))
    const websiteForms = await websiteFormTitles(db, accountId, page.map((r) => r.website_form_id))
    const campaigns = new Map<string, string | null>()
    for (const c of (metaCampaignsRes.data ?? []) as { campaign_id: string; name: string | null }[]) {
      campaigns.set(c.campaign_id, c.name)
    }
    for (const c of (campaignsRes.data ?? []) as { campaign_id: string; campaign_name: string | null }[]) {
      if (!campaigns.has(c.campaign_id)) campaigns.set(c.campaign_id, c.campaign_name)
    }
    const campaignList = [...campaigns]
      .map(([campaignId, name]) => ({ campaignId, name }))
      .sort((a, b) => (a.name ?? a.campaignId).localeCompare(b.name ?? b.campaignId))

    return NextResponse.json(
      {
        leads: page.map((r) => ({
          ...r,
          form_name: r.form_id
            ? (formName.get(r.form_id) ?? null)
            : r.website_form_id
              ? (websiteForms.get(r.website_form_id) ?? null)
              : null,
        })),
        nextCursor: rows.length > query.limit ? encodeLeadCursor(page[page.length - 1]) : null,
        forms,
        campaigns: campaignList,
        members: ((membersRes.data ?? []) as { user_id: string; full_name: string | null; account_role: string }[])
          .filter((m) => m.account_role !== 'viewer')
          .map((m) => ({ userId: m.user_id, name: m.full_name })),
        connection: (connRes.data as { status?: string } | null)?.status ?? 'not_connected',
        pages: ((pagesRes.data ?? []) as Record<string, string | null>[]).map((p) => ({
          pageId: p.page_id,
          name: p.name,
          syncedAt: p.leads_synced_at,
          backfillRequestedAt: p.leads_backfill_requested_at,
          backfilledAt: p.leads_backfilled_at,
          syncError: p.leads_sync_error,
        })),
        tags: (tagsRes.data ?? []) as { id: string; name: string; color: string | null }[],
        counts: sourceCounts(allCountRes, manualCountRes, formCountRes),
        canEdit: hasMinRole(role, 'agent'),
        canCreateTags: hasMinRole(role, 'admin'),
        canManage: canEditSettings(role),
        autoAssign: Boolean((autoAssignRes.data as { enabled?: boolean } | null)?.enabled),
      },
      { headers: { 'Cache-Control': 'private, no-store' } },
    )
  } catch (err) {
    return metaErrorResponse(err, 'leads GET')
  }
}

type CountRes = { count?: number | null; error?: unknown }

/** null when a count failed: the tabs then show no numbers. */
function sourceCounts(all: CountRes, manual: CountRes, form: CountRes) {
  const ok = (r: CountRes): r is { count: number } => !r.error && typeof r.count === 'number'
  if (!ok(all) || !ok(manual) || !ok(form)) return null
  return { all: all.count, meta: all.count - manual.count - form.count, manual: manual.count, form: form.count }
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const text = (v: unknown, max: number): string | null | undefined => {
  if (v === undefined || v === null) return null
  if (typeof v !== 'string') return undefined
  const s = v.trim()
  if (s.length > max) return undefined
  return s || null
}

/**
 * POST /api/leads  { fullName?, phone?, email?, city?, company?, notes?, status?, assignedTo?, tagIds?, newTags? }
 *
 * Add a lead by hand (a call, a walk-in). Agent or above. Needs a name, a
 * phone number or an email. Linked to a contact like a Meta lead; no
 * automation or auto-message runs. Service role, scoped by the caller's
 * account.
 *
 * Tags go on the linked contact (tags belong to contacts): `tagIds` are
 * existing tags of this workspace; `newTags` are names to create, which
 * needs admin or owner, the same rule as creating tags anywhere else. A
 * name that already exists (ignoring case) reuses that tag.
 */
export async function POST(request: Request) {
  if (!isSameOrigin(request)) return crossOriginRefused()
  try {
    const { accountId, userId, role } = await requireRole('agent')
    const limit = checkRateLimit(`leads-write:${userId}`, RATE_LIMITS.leadsWrite)
    if (!limit.success) return rateLimitResponse(limit)

    let body: Record<string, unknown>
    try {
      body = await request.json()
    } catch {
      return NextResponse.json({ error: t('invalidBody') }, { status: 400 })
    }
    const fullName = text(body.fullName, 120)
    const phone = text(body.phone, 32)
    const email = text(body.email, 254)
    const city = text(body.city, 120)
    const company = text(body.company, 120)
    const notes = text(body.notes, 2000)
    if ([fullName, phone, email, city, company, notes].some((v) => v === undefined)) {
      return NextResponse.json({ error: t('invalidBody') }, { status: 400 })
    }
    if (!fullName && !phone && !email) return NextResponse.json({ error: t('manualNeedsContact') }, { status: 400 })
    if (email && !EMAIL.test(email)) return NextResponse.json({ error: t('invalidEmail') }, { status: 400 })
    const status = body.status === undefined ? 'new' : body.status
    if (!isLeadStatus(status)) return NextResponse.json({ error: t('invalidBody') }, { status: 400 })

    const db = serviceDb()
    let assignedTo: string | null = null
    if (body.assignedTo !== undefined && body.assignedTo !== null) {
      if (typeof body.assignedTo !== 'string' || !UUID.test(body.assignedTo)) {
        return NextResponse.json({ error: t('invalidBody') }, { status: 400 })
      }
      const { data: member } = await db
        .from('account_members')
        .select('user_id')
        .eq('account_id', accountId)
        .eq('user_id', body.assignedTo)
        .neq('account_role', 'viewer')
        .maybeSingle()
      if (!member) return NextResponse.json({ error: t('notAMember') }, { status: 400 })
      assignedTo = body.assignedTo
    }

    const tagIds = parseTagIds(body.tagIds)
    const newTags = parseTagNames(body.newTags)
    if (!tagIds || !newTags) return NextResponse.json({ error: t('invalidBody') }, { status: 400 })
    if (!(await tagsBelongToAccount(db, accountId, tagIds))) return NextResponse.json({ error: t('unknownTag') }, { status: 400 })
    if (newTags.length > 0 && !hasMinRole(role, 'admin')) {
      return NextResponse.json({ error: t('createTagNeedsAdmin') }, { status: 403 })
    }

    try {
      const created = await createManualLead(db, accountId, userId, {
        fullName: fullName ?? null,
        phone: phone ?? null,
        email: email ?? null,
        city: city ?? null,
        company: company ?? null,
        notes: notes ?? null,
        status,
        assignedTo,
        tagIds,
        newTags,
      })
      return NextResponse.json(created, { status: 201 })
    } catch (err) {
      if (err instanceof ManualLeadError && err.key === 'invalid_phone') {
        return NextResponse.json({ error: t('invalidPhone') }, { status: 400 })
      }
      throw err
    }
  } catch (err) {
    return metaErrorResponse(err, 'leads POST')
  }
}

/**
 * DELETE /api/leads  { ids: uuid[] }
 *
 * Delete leads. Owner or admin. The linked contacts and their chats are
 * kept. A deleted Meta lead is not imported again: its capture event stays
 * processed. Service role, scoped by the caller's account, so ids from
 * another workspace match nothing.
 */
export async function DELETE(request: Request) {
  if (!isSameOrigin(request)) return crossOriginRefused()
  try {
    const { accountId, userId } = await requireRole('admin')
    const limit = checkRateLimit(`leads-write:${userId}`, RATE_LIMITS.leadsWrite)
    if (!limit.success) return rateLimitResponse(limit)

    let body: { ids?: unknown }
    try {
      body = await request.json()
    } catch {
      return NextResponse.json({ error: t('invalidBody') }, { status: 400 })
    }
    const ids = Array.isArray(body.ids) ? [...new Set(body.ids)] : []
    if (ids.length === 0 || ids.length > MAX_BULK || !ids.every((id) => typeof id === 'string' && UUID.test(id))) {
      return NextResponse.json({ error: t('invalidBody') }, { status: 400 })
    }
    const { count, error } = await serviceDb()
      .from('meta_leads')
      .delete({ count: 'exact' })
      .eq('account_id', accountId)
      .in('id', ids as string[])
    if (error) throw new Error(error.message)
    return NextResponse.json({ deleted: count ?? 0 })
  } catch (err) {
    return metaErrorResponse(err, 'leads DELETE')
  }
}

/**
 * PATCH /api/leads  { ids: uuid[], status?: LeadStatus, assignedTo?: uuid | null, addTagId?: uuid, newTag?: string }
 *
 * newTag creates a tag (or reuses one with the same name) and adds it like
 * addTagId: admin or owner only. Assigning a lead to someone else tells
 * them with a lead_assigned notification.
 *
 * Bulk status change / assignment (also used for a single lead from the
 * drawer), and tagging the leads' contacts. Agent or above. Writes with the service role, scoped by the
 * caller's account, so ids from another workspace simply match nothing.
 */
export async function PATCH(request: Request) {
  if (!isSameOrigin(request)) return crossOriginRefused()
  try {
    const { accountId, userId, role } = await requireRole('agent')
    let body: { ids?: unknown; status?: unknown; assignedTo?: unknown; addTagId?: unknown; newTag?: unknown }
    try {
      body = await request.json()
    } catch {
      return NextResponse.json({ error: t('invalidBody') }, { status: 400 })
    }
    const ids = Array.isArray(body.ids) ? [...new Set(body.ids)] : []
    if (ids.length === 0 || ids.length > MAX_BULK || !ids.every((id) => typeof id === 'string' && UUID.test(id))) {
      return NextResponse.json({ error: t('invalidBody') }, { status: 400 })
    }

    const patch: Record<string, unknown> = {}
    if (body.status !== undefined) {
      if (!isLeadStatus(body.status)) return NextResponse.json({ error: t('invalidBody') }, { status: 400 })
      patch.status = body.status
      patch.status_changed_at = new Date().toISOString()
    }
    const db = serviceDb()
    if (body.assignedTo !== undefined) {
      if (body.assignedTo === null) {
        patch.assigned_to = null
      } else if (typeof body.assignedTo === 'string' && UUID.test(body.assignedTo)) {
        const { data: member } = await db
          .from('account_members')
          .select('user_id')
          .eq('account_id', accountId)
          .eq('user_id', body.assignedTo)
          .neq('account_role', 'viewer')
          .maybeSingle()
        if (!member) return NextResponse.json({ error: t('notAMember') }, { status: 400 })
        patch.assigned_to = body.assignedTo
      } else {
        return NextResponse.json({ error: t('invalidBody') }, { status: 400 })
      }
    }
    let tagId: string | null = null
    if (body.addTagId !== undefined) {
      if (typeof body.addTagId !== 'string' || !UUID.test(body.addTagId)) {
        return NextResponse.json({ error: t('invalidBody') }, { status: 400 })
      }
      const { data: tag } = await db.from('tags').select('id').eq('account_id', accountId).eq('id', body.addTagId).maybeSingle()
      if (!tag) return NextResponse.json({ error: t('invalidBody') }, { status: 400 })
      tagId = body.addTagId
    }
    if (body.newTag !== undefined) {
      const names = typeof body.newTag === 'string' ? parseTagNames([body.newTag]) : null
      if (!names || names.length !== 1 || tagId) return NextResponse.json({ error: t('invalidBody') }, { status: 400 })
      if (!hasMinRole(role, 'admin')) return NextResponse.json({ error: t('createTagNeedsAdmin') }, { status: 403 })
      ;[tagId] = await ensureTags(db, accountId, userId, names)
    }
    if (Object.keys(patch).length === 0 && !tagId) return NextResponse.json({ error: t('invalidBody') }, { status: 400 })

    // Who held these leads before, to tell a new assignee only about leads that changed hands.
    let reassigned: { id: string; title: string }[] = []
    if (typeof patch.assigned_to === 'string' && patch.assigned_to !== userId) {
      const { data: before, error } = await db
        .from('meta_leads')
        .select('id, full_name, phone, email, assigned_to')
        .eq('account_id', accountId)
        .in('id', ids as string[])
      if (error) throw new Error(error.message)
      reassigned = ((before ?? []) as { id: string; full_name: string | null; phone: string | null; email: string | null; assigned_to: string | null }[])
        .filter((l) => l.assigned_to !== patch.assigned_to)
        .map((l) => ({ id: l.id, title: l.full_name ?? l.phone ?? l.email ?? t('unnamedLead') }))
    }

    let updated = 0
    if (Object.keys(patch).length > 0) {
      const { data, error } = await db
        .from('meta_leads')
        .update(patch)
        .eq('account_id', accountId)
        .in('id', ids as string[])
        .select('id')
      if (error) throw new Error(error.message)
      updated = (data ?? []).length
    }
    if (reassigned.length > 0 && typeof patch.assigned_to === 'string') {
      await notifyAssignee(db, accountId, userId, patch.assigned_to, reassigned)
    }

    let tagged = 0
    if (tagId) {
      const { data: leads, error } = await db
        .from('meta_leads')
        .select('contact_id')
        .eq('account_id', accountId)
        .in('id', ids as string[])
        .not('contact_id', 'is', null)
      if (error) throw new Error(error.message)
      const contactIds = [...new Set(((leads ?? []) as { contact_id: string }[]).map((l) => l.contact_id))]
      for (const contactId of contactIds) {
        await addContactTagIfAbsent(db, { accountId, contactId, tagId })
        tagged++
      }
    }
    return NextResponse.json(tagId ? { updated, tagged, tagId } : { updated })
  } catch (err) {
    return metaErrorResponse(err, 'leads PATCH')
  }
}

/**
 * Tell a teammate that leads were assigned to them. One lead: a
 * notification that opens it. Several at once: one notification for the
 * batch, which opens their leads. Best effort: the assignment is saved.
 */
async function notifyAssignee(
  db: ReturnType<typeof serviceDb>,
  accountId: string,
  actorId: string,
  assigneeId: string,
  leads: { id: string; title: string }[],
) {
  try {
    const { data: actor } = await db
      .from('account_members')
      .select('full_name')
      .eq('account_id', accountId)
      .eq('user_id', actorId)
      .maybeSingle()
    const by = (actor as { full_name?: string | null } | null)?.full_name ?? null
    const single = leads.length === 1
    const { error } = await db.from('notifications').insert({
      account_id: accountId,
      user_id: assigneeId,
      actor_user_id: actorId,
      type: 'lead_assigned',
      lead_id: single ? leads[0].id : null,
      title: (single ? leads[0].title : t('assignedManyTitle', { count: leads.length })).slice(0, 200),
      body: by ? t('assignedBy', { name: by }).slice(0, 300) : null,
    })
    if (error) console.warn('[leads] assignment notification failed:', error.message)
  } catch (err) {
    console.warn('[leads] assignment notification failed:', err instanceof Error ? err.message : err)
  }
}
