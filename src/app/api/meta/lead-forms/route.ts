import { NextResponse } from 'next/server'
import { getCurrentAccount, requireRole } from '@/lib/auth/account'
import { canEditSettings } from '@/lib/auth/roles'
import { isSameOrigin } from '@/lib/api/same-origin'
import { serviceDb } from '@/lib/db/server'
import { getT } from '@/lib/i18n/translate'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { cleanMapping, customFieldId, defaultTarget, type LeadQuestion } from '@/lib/meta/lead-fields'
import { crossOriginRefused, metaErrorResponse } from '@/lib/meta/route-helpers'

const t = getT('Api.leads')
const META_ID = /^[0-9]{1,30}$/
const COUNTRY_CODE = /^[1-9][0-9]{0,3}$/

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
 * question's current target (saved mapping, else the default), the contact
 * custom fields a question can map to, and the default country code, for
 * the lead settings in Settings → Meta Ads & Leads.
 */
export async function GET() {
  try {
    const { supabase, accountId, role } = await getCurrentAccount()
    const [{ data, error }, fieldsRes, accountRes] = await Promise.all([
      supabase
        .from('meta_lead_forms')
        .select('form_id, page_id, name, status, questions, field_mapping')
        .eq('account_id', accountId)
        .order('name'),
      supabase.from('custom_fields').select('id, field_name').eq('account_id', accountId).order('field_name'),
      supabase.from('accounts').select('lead_phone_country_code').eq('id', accountId).maybeSingle(),
    ])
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
    return NextResponse.json(
      {
        forms,
        customFields: ((fieldsRes.data ?? []) as { id: string; field_name: string }[]).map((f) => ({ id: f.id, name: f.field_name })),
        countryCode: (accountRes.data as { lead_phone_country_code: string | null } | null)?.lead_phone_country_code ?? null,
        canManage: canEditSettings(role),
      },
      { headers: { 'Cache-Control': 'private, no-store' } },
    )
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
    const cleaned = Object.entries(cleanMapping(body.mapping)).filter(([k]) => keys.has(k))
    // A custom-field target must be one of this workspace's fields.
    const wantedFields = [...new Set(cleaned.map(([, v]) => customFieldId(v)).filter((id): id is string => Boolean(id)))]
    let ownFields = new Set<string>()
    if (wantedFields.length) {
      const { data: fields } = await db.from('custom_fields').select('id').eq('account_id', accountId).in('id', wantedFields)
      ownFields = new Set(((fields ?? []) as { id: string }[]).map((f) => f.id))
    }
    const mapping = Object.fromEntries(
      cleaned.filter(([, v]) => {
        const id = customFieldId(v)
        return !id || ownFields.has(id)
      }),
    )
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

/**
 * PATCH /api/meta/lead-forms  { countryCode: "91" | null }
 * Owner/admin. The country code for lead phone numbers typed without one;
 * null falls back to META_LEADS_DEFAULT_COUNTRY_CODE, else 91.
 */
export async function PATCH(request: Request) {
  if (!isSameOrigin(request)) return crossOriginRefused()
  try {
    const { accountId, userId } = await requireRole('admin')
    const limit = checkRateLimit(`meta-write:${userId}`, RATE_LIMITS.metaRead)
    if (!limit.success) return rateLimitResponse(limit)

    let body: { countryCode?: unknown }
    try {
      body = await request.json()
    } catch {
      return NextResponse.json({ error: t('invalidBody') }, { status: 400 })
    }
    const raw = typeof body.countryCode === 'string' ? body.countryCode.trim().replace(/^\+/, '') : body.countryCode
    if (!(raw === null || raw === '' || (typeof raw === 'string' && COUNTRY_CODE.test(raw)))) {
      return NextResponse.json({ error: t('invalidBody') }, { status: 400 })
    }
    const countryCode = raw ? (raw as string) : null
    const { error } = await serviceDb().from('accounts').update({ lead_phone_country_code: countryCode }).eq('id', accountId)
    if (error) throw new Error(error.message)
    return NextResponse.json({ ok: true, countryCode })
  } catch (err) {
    return metaErrorResponse(err, 'lead-forms PATCH')
  }
}
