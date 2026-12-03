import { NextResponse } from 'next/server'
import { getCurrentAccount, requireRole } from '@/lib/auth/account'
import { canEditSettings, hasMinRole } from '@/lib/auth/roles'
import { isSameOrigin } from '@/lib/api/same-origin'
import { serviceDb } from '@/lib/db/server'
import { getT } from '@/lib/i18n/translate'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { crossOriginRefused, metaErrorResponse } from '@/lib/meta/route-helpers'
import { addContactTagIfAbsent } from '@/lib/contacts/tag-write'
import {
  applyLeadFilters,
  encodeLeadCursor,
  isLeadStatus,
  LEAD_COLUMNS,
  parseLeadsQuery,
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
    const { supabase, accountId, userId, role } = await getCurrentAccount()
    const limit = checkRateLimit(`leads-read:${userId}`, RATE_LIMITS.metaRead)
    if (!limit.success) return rateLimitResponse(limit)

    const params = new URL(request.url).searchParams
    const query = parseLeadsQuery(params)
    if (!query) return NextResponse.json({ error: t('invalidQuery') }, { status: 400 })
    const tz = validTz(params.get('tz'))

    const [leadsRes, formsRes, campaignsRes, membersRes, connRes, pagesRes, tagsRes] = await Promise.all([
      applyLeadFilters(supabase.from('meta_leads').select(LEAD_COLUMNS), accountId, query, tz).limit(query.limit + 1),
      supabase.from('meta_lead_forms').select('form_id, name, page_id').eq('account_id', accountId).order('name'),
      supabase
        .from('meta_leads')
        .select('campaign_id, campaign_name')
        .eq('account_id', accountId)
        .not('campaign_id', 'is', null)
        .order('created_time', { ascending: false })
        .limit(1000),
      supabase.from('account_members').select('user_id, full_name, account_role').eq('account_id', accountId),
      supabase.from('meta_connections').select('status').eq('account_id', accountId).neq('status', 'disconnected').maybeSingle(),
      supabase
        .from('meta_pages')
        .select('page_id, name, leads_synced_at, leads_backfill_requested_at, leads_backfilled_at, leads_sync_error')
        .eq('account_id', accountId)
        .eq('is_selected', true),
      supabase.from('tags').select('id, name, color').eq('account_id', accountId).order('name').limit(500),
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
    const campaigns = new Map<string, string | null>()
    for (const c of (campaignsRes.data ?? []) as { campaign_id: string; campaign_name: string | null }[]) {
      if (!campaigns.has(c.campaign_id)) campaigns.set(c.campaign_id, c.campaign_name)
    }

    return NextResponse.json(
      {
        leads: page.map((r) => ({ ...r, form_name: r.form_id ? (formName.get(r.form_id) ?? null) : null })),
        nextCursor: rows.length > query.limit ? encodeLeadCursor(page[page.length - 1]) : null,
        forms,
        campaigns: [...campaigns].map(([campaignId, name]) => ({ campaignId, name })),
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
        canEdit: hasMinRole(role, 'agent'),
        canManage: canEditSettings(role),
      },
      { headers: { 'Cache-Control': 'private, no-store' } },
    )
  } catch (err) {
    return metaErrorResponse(err, 'leads GET')
  }
}

/**
 * PATCH /api/leads  { ids: uuid[], status?: LeadStatus, assignedTo?: uuid | null, addTagId?: uuid }
 *
 * Bulk status change / assignment (also used for a single lead from the
 * drawer), and tagging the leads' contacts. Agent or above. Writes with the service role, scoped by the
 * caller's account, so ids from another workspace simply match nothing.
 */
export async function PATCH(request: Request) {
  if (!isSameOrigin(request)) return crossOriginRefused()
  try {
    const { accountId } = await requireRole('agent')
    let body: { ids?: unknown; status?: unknown; assignedTo?: unknown; addTagId?: unknown }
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
    if (Object.keys(patch).length === 0 && !tagId) return NextResponse.json({ error: t('invalidBody') }, { status: 400 })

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
    return NextResponse.json(tagId ? { updated, tagged } : { updated })
  } catch (err) {
    return metaErrorResponse(err, 'leads PATCH')
  }
}
