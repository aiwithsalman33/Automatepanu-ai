import { NextResponse } from 'next/server'
import type { DbClient } from '@/lib/db/types'
import { getCurrentAccount } from '@/lib/auth/account'
import { canEditSettings, hasMinRole } from '@/lib/auth/roles'
import { getT } from '@/lib/i18n/translate'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { metaErrorResponse } from '@/lib/meta/route-helpers'
import { LEAD_COLUMNS, type LeadRow } from '@/lib/meta/leads-query'
import { listContactTags } from '@/lib/meta/lead-tags'

const t = getT('Api.leads')
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * GET /api/leads/:id — everything the lead drawer shows: the lead, its
 * form's questions (to label raw answers), the linked contact and its
 * conversation (for "Open chat"), the auto-message (for the timeline) and
 * the first pipeline (for "Create deal"), and the contact's tags. Admins also see the capture event.
 * RLS client: another workspace's lead is a plain 404.
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params
    const { db, accountId, userId, role } = await getCurrentAccount()
    const limit = checkRateLimit(`leads-read:${userId}`, RATE_LIMITS.metaRead)
    if (!limit.success) return rateLimitResponse(limit)
    if (!UUID.test(id)) return NextResponse.json({ error: t('notFound') }, { status: 404 })

    const { data: lead, error } = await db
      .from('meta_leads')
      .select(`${LEAD_COLUMNS}, field_data, auto_message_id, consent_responses`)
      .eq('account_id', accountId)
      .eq('id', id)
      .maybeSingle()
    if (error) throw new Error(error.message)
    if (!lead) return NextResponse.json({ error: t('notFound') }, { status: 404 })
    const row = lead as unknown as LeadRow & { field_data: unknown; auto_message_id: string | null }

    const [form, contact, conversation, event, autoMessage, pipeline, tags] = await Promise.all([
      row.form_id
        ? db.from('meta_lead_forms').select('form_id, name, questions').eq('account_id', accountId).eq('form_id', row.form_id).maybeSingle()
        : Promise.resolve({ data: null }),
      row.contact_id
        ? db.from('contacts').select('id, name, phone, email, company').eq('account_id', accountId).eq('id', row.contact_id).maybeSingle()
        : Promise.resolve({ data: null }),
      row.contact_id
        ? db
            .from('conversations')
            .select('id')
            .eq('account_id', accountId)
            .eq('contact_id', row.contact_id)
            .order('created_at', { ascending: true })
            .limit(1)
        : Promise.resolve({ data: [] }),
      // Manual leads have no Meta capture event.
      canEditSettings(role) && row.leadgen_id
        ? db
            .from('meta_lead_events')
            .select('status, attempts, last_error, received_at, processed_at, source')
            .eq('account_id', accountId)
            .eq('leadgen_id', row.leadgen_id)
            .maybeSingle()
        : Promise.resolve({ data: null }),
      // messages has no account_id: scope through the lead's own contact's
      // conversations (RLS applies too).
      row.auto_message_id && row.contact_id
        ? db
            .from('messages')
            .select('id, status, created_at, conversation_id, conversations!inner(account_id, contact_id)')
            .eq('id', row.auto_message_id)
            .eq('conversations.account_id', accountId)
            .eq('conversations.contact_id', row.contact_id)
            .maybeSingle()
        : Promise.resolve({ data: null }),
      hasMinRole(role, 'agent')
        ? db
            .from('pipelines')
            .select('id, name, pipeline_stages(id, pipeline_id, name, position, color, created_at)')
            .eq('account_id', accountId)
            .order('created_at')
            .limit(1)
        : Promise.resolve({ data: [] }),
      // Tags belong to contacts: a lead's tags are its contact's.
      row.contact_id ? listContactTags(db, accountId, row.contact_id).catch(() => []) : Promise.resolve([]),
    ])
    // Website-form leads: the form's title and the response that made the lead.
    const websiteForm = row.website_form_id ? await websiteFormFor(db, accountId, row.website_form_id, row.id) : null
    const am = autoMessage.data as { id: string; status: string; created_at: string } | null
    const pl = ((pipeline.data ?? []) as {
      id: string
      name: string
      pipeline_stages: { id: string; pipeline_id: string; name: string; position: number; color: string; created_at: string }[]
    }[])[0]

    return NextResponse.json(
      {
        lead: row,
        form: form.data ?? null,
        websiteForm,
        contact: contact.data ?? null,
        tags,
        conversationId: ((conversation.data ?? []) as { id: string }[])[0]?.id ?? null,
        event: event.data ?? null,
        autoMessage: am ? { id: am.id, status: am.status, sentAt: am.created_at } : null,
        pipeline: pl
          ? { id: pl.id, name: pl.name, stages: [...(pl.pipeline_stages ?? [])].sort((a, b) => a.position - b.position) }
          : null,
        canEdit: hasMinRole(role, 'agent'),
      },
      { headers: { 'Cache-Control': 'private, no-store' } },
    )
  } catch (err) {
    return metaErrorResponse(err, 'lead GET')
  }
}

async function websiteFormFor(db: DbClient, accountId: string, formId: string, leadId: string) {
  const [form, response] = await Promise.all([
    db.from('forms').select('id, title').eq('account_id', accountId).eq('id', formId).maybeSingle(),
    db
      .from('form_responses')
      .select('id')
      .eq('account_id', accountId)
      .eq('lead_id', leadId)
      .order('submitted_at', { ascending: false })
      .limit(1)
      .maybeSingle(),
  ])
  const f = form.data as { id: string; title: string } | null
  return { id: formId, title: f?.title ?? null, responseId: (response.data as { id: string } | null)?.id ?? null }
}
