import { NextResponse } from 'next/server'
import { getCurrentAccount } from '@/lib/auth/account'
import { canEditSettings, hasMinRole } from '@/lib/auth/roles'
import { getT } from '@/lib/i18n/translate'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { metaErrorResponse } from '@/lib/meta/route-helpers'
import { LEAD_COLUMNS, type LeadRow } from '@/lib/meta/leads-query'

const t = getT('Api.leads')
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * GET /api/leads/:id — everything the lead drawer shows: the lead, its
 * form's questions (to label raw answers), the linked contact and its
 * conversation (for "Open chat"). Admins also see the capture event.
 * RLS client: another workspace's lead is a plain 404.
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params
    const { supabase, accountId, userId, role } = await getCurrentAccount()
    const limit = checkRateLimit(`leads-read:${userId}`, RATE_LIMITS.metaRead)
    if (!limit.success) return rateLimitResponse(limit)
    if (!UUID.test(id)) return NextResponse.json({ error: t('notFound') }, { status: 404 })

    const { data: lead, error } = await supabase
      .from('meta_leads')
      .select(`${LEAD_COLUMNS}, field_data`)
      .eq('account_id', accountId)
      .eq('id', id)
      .maybeSingle()
    if (error) throw new Error(error.message)
    if (!lead) return NextResponse.json({ error: t('notFound') }, { status: 404 })
    const row = lead as LeadRow & { field_data: unknown }

    const [form, contact, conversation, event] = await Promise.all([
      row.form_id
        ? supabase.from('meta_lead_forms').select('form_id, name, questions').eq('account_id', accountId).eq('form_id', row.form_id).maybeSingle()
        : Promise.resolve({ data: null }),
      row.contact_id
        ? supabase.from('contacts').select('id, name, phone, email').eq('account_id', accountId).eq('id', row.contact_id).maybeSingle()
        : Promise.resolve({ data: null }),
      row.contact_id
        ? supabase
            .from('conversations')
            .select('id')
            .eq('account_id', accountId)
            .eq('contact_id', row.contact_id)
            .order('created_at', { ascending: true })
            .limit(1)
        : Promise.resolve({ data: [] }),
      canEditSettings(role)
        ? supabase
            .from('meta_lead_events')
            .select('status, attempts, last_error, received_at, processed_at, source')
            .eq('account_id', accountId)
            .eq('leadgen_id', row.leadgen_id)
            .maybeSingle()
        : Promise.resolve({ data: null }),
    ])

    return NextResponse.json(
      {
        lead: row,
        form: form.data ?? null,
        contact: contact.data ?? null,
        conversationId: ((conversation.data ?? []) as { id: string }[])[0]?.id ?? null,
        event: event.data ?? null,
        canEdit: hasMinRole(role, 'agent'),
      },
      { headers: { 'Cache-Control': 'private, no-store' } },
    )
  } catch (err) {
    return metaErrorResponse(err, 'lead GET')
  }
}
