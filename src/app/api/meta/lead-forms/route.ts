import { NextResponse } from 'next/server'
import { getCurrentAccount, requireRole } from '@/lib/auth/account'
import { canEditSettings } from '@/lib/auth/roles'
import { isSameOrigin } from '@/lib/api/same-origin'
import { serviceDb } from '@/lib/db/server'
import { getT } from '@/lib/i18n/translate'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { cleanMapping, defaultTarget, type LeadQuestion } from '@/lib/meta/lead-fields'
import { crossOriginRefused, metaErrorResponse } from '@/lib/meta/route-helpers'

const t = getT('Api.leads')
const META_ID = /^[0-9]{1,30}$/

interface FormRow {
  form_id: string
  page_id: string
  name: string | null
  status: string | null
  questions: LeadQuestion[] | null
  field_mapping: Record<string, unknown> | null
}

/**
 * GET /api/meta/lead-forms — the workspace's lead forms with each
 * question's current target (saved mapping, else the default), for the
 * field-mapping panel in Settings → Meta Ads & Leads.
 */
export async function GET() {
  try {
    const { supabase, accountId, role } = await getCurrentAccount()
    const { data, error } = await supabase
      .from('meta_lead_forms')
      .select('form_id, page_id, name, status, questions, field_mapping')
      .eq('account_id', accountId)
      .order('name')
    if (error) throw new Error(error.message)
    const forms = ((data ?? []) as FormRow[]).map((f) => {
      const mapping = cleanMapping(f.field_mapping)
      return {
        formId: f.form_id,
        pageId: f.page_id,
        name: f.name,
        status: f.status,
        questions: (f.questions ?? []).map((q) => ({
          key: q.key,
          label: q.label ?? null,
          type: q.type ?? null,
          target: mapping[q.key] ?? defaultTarget(q.key, q.type),
          isDefault: !(q.key in mapping),
        })),
      }
    })
    return NextResponse.json({ forms, canManage: canEditSettings(role) }, { headers: { 'Cache-Control': 'private, no-store' } })
  } catch (err) {
    return metaErrorResponse(err, 'lead-forms GET')
  }
}

/**
 * PUT /api/meta/lead-forms  { formId, mapping: { [questionKey]: target } }
 * Owner/admin. Only keys that are questions of that form are kept. Applies
 * to leads captured from now on; stored leads keep their values.
 */
export async function PUT(request: Request) {
  if (!isSameOrigin(request)) return crossOriginRefused()
  try {
    const { accountId, userId } = await requireRole('admin')
    const limit = checkRateLimit(`meta-write:${userId}`, RATE_LIMITS.metaRead)
    if (!limit.success) return rateLimitResponse(limit)

    let body: { formId?: unknown; mapping?: unknown }
    try {
      body = await request.json()
    } catch {
      return NextResponse.json({ error: t('invalidBody') }, { status: 400 })
    }
    if (typeof body.formId !== 'string' || !META_ID.test(body.formId)) {
      return NextResponse.json({ error: t('invalidBody') }, { status: 400 })
    }

    const db = serviceDb()
    const { data: form } = await db
      .from('meta_lead_forms')
      .select('questions')
      .eq('account_id', accountId)
      .eq('form_id', body.formId)
      .maybeSingle<{ questions: LeadQuestion[] | null }>()
    if (!form) return NextResponse.json({ error: t('notFound') }, { status: 404 })

    const keys = new Set((form.questions ?? []).map((q) => q.key))
    const mapping = Object.fromEntries(Object.entries(cleanMapping(body.mapping)).filter(([k]) => keys.has(k)))
    const { error } = await db
      .from('meta_lead_forms')
      .update({ field_mapping: mapping })
      .eq('account_id', accountId)
      .eq('form_id', body.formId)
    if (error) throw new Error(error.message)
    return NextResponse.json({ ok: true, mapping })
  } catch (err) {
    return metaErrorResponse(err, 'lead-forms PUT')
  }
}
