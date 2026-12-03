/**
 * Lead Ads answers → CRM fields. Pure, no I/O.
 *
 * Meta sends a lead's answers as `field_data: [{name, values[]}]`, where
 * `name` is the form question's key: standard keys for prefilled
 * questions (full_name, email, phone_number, city…) and a generated key
 * for custom questions. A form's `field_mapping` (set in Settings) can
 * override where any key goes; keys it doesn't mention use
 * {@link defaultTarget}.
 */

export const FIELD_TARGETS = ['name', 'first_name', 'last_name', 'email', 'phone', 'city', 'company', 'custom', 'ignore'] as const
export type BaseFieldTarget = (typeof FIELD_TARGETS)[number]
/** `field:<uuid>` = one of the workspace's contact custom fields. */
export type FieldTarget = BaseFieldTarget | `field:${string}`

const CUSTOM_FIELD_TARGET = /^field:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/** The custom field id of a `field:<uuid>` target, else null. */
export function customFieldId(target: string): string | null {
  return CUSTOM_FIELD_TARGET.test(target) ? target.slice(6) : null
}

export interface MetaFieldData {
  name: string
  values?: string[]
}

export interface LeadQuestion {
  key: string
  label?: string
  type?: string
}

export interface LeadAnswer {
  key: string
  label: string
  value: string
  /** Set when the question is mapped to a contact custom field. */
  fieldId?: string
}

export interface MappedLead {
  fullName: string | null
  email: string | null
  /** E.164 with a leading +, or null when there was no usable number. */
  phone: string | null
  /** The number as typed, kept only when it didn't parse. */
  phoneRaw: string | null
  city: string | null
  company: string | null
  /**
   * Everything not mapped to a contact column, in form order: `custom`,
   * unknown keys and custom-field answers (those carry `fieldId`).
   */
  answers: LeadAnswer[]
}

export function isFieldTarget(v: unknown): v is FieldTarget {
  return typeof v === 'string' && ((FIELD_TARGETS as readonly string[]).includes(v) || CUSTOM_FIELD_TARGET.test(v))
}

const DEFAULTS: Record<string, FieldTarget> = {
  full_name: 'name',
  name: 'name',
  first_name: 'first_name',
  last_name: 'last_name',
  email: 'email',
  work_email: 'email',
  phone_number: 'phone',
  phone: 'phone',
  work_phone_number: 'phone',
  city: 'city',
  company_name: 'company',
  company: 'company',
}

/** Where a question goes when the form's mapping doesn't say. */
export function defaultTarget(key: string, type?: string): FieldTarget {
  const k = key.toLowerCase()
  if (DEFAULTS[k]) return DEFAULTS[k]
  switch ((type ?? '').toUpperCase()) {
    case 'FULL_NAME':
      return 'name'
    case 'FIRST_NAME':
      return 'first_name'
    case 'LAST_NAME':
      return 'last_name'
    case 'EMAIL':
    case 'WORK_EMAIL':
      return 'email'
    case 'PHONE':
    case 'WORK_PHONE_NUMBER':
      return 'phone'
    case 'CITY':
      return 'city'
    case 'COMPANY_NAME':
      return 'company'
    default:
      return 'custom'
  }
}

/** Keep only valid `key → target` entries from a stored or submitted mapping. */
export function cleanMapping(input: unknown): Record<string, FieldTarget> {
  const out: Record<string, FieldTarget> = {}
  if (!input || typeof input !== 'object' || Array.isArray(input)) return out
  for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
    if (k.length > 0 && k.length <= 200 && isFieldTarget(v)) out[k] = v
  }
  return out
}

/**
 * Turn a typed phone number into E.164 (`+919876543210`), or null.
 *
 * Lead forms prefill the number from the person's profile, usually with
 * a country code, but people edit it: "098765 43210", "9876543210",
 * "0091 98765 43210". Numbers without a country code get
 * `defaultCountryCode` (91 = India): a national number of exactly
 * `nationalLength` digits, optionally with one trunk `0` in front.
 */
export function toE164(
  raw: string | null | undefined,
  defaultCountryCode = '91',
  nationalLength = 10,
): string | null {
  if (!raw) return null
  let s = raw.trim().replace(/[\s().\- ]/g, '')
  if (!s) return null
  if (s.startsWith('00')) s = `+${s.slice(2)}`
  if (s.startsWith('+')) {
    const digits = s.slice(1)
    return /^[1-9]\d{7,14}$/.test(digits) ? `+${digits}` : null
  }
  if (!/^\d+$/.test(s)) return null
  if (s.length === nationalLength + 1 && s.startsWith('0')) s = s.slice(1)
  if (s.length === nationalLength && !s.startsWith('0')) return `+${defaultCountryCode}${s}`
  // Country code typed without the +.
  if (s.startsWith(defaultCountryCode) && s.length === defaultCountryCode.length + nationalLength) return `+${s}`
  return null
}

const MAX_VALUE = 2000

function joined(values: string[] | undefined): string {
  return (values ?? [])
    .map((v) => String(v).trim())
    .filter(Boolean)
    .join(', ')
    .slice(0, MAX_VALUE)
}

/** A question key turned into a readable label when the form has none. */
export function humanizeKey(key: string): string {
  const s = key.replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim()
  return s ? s[0].toUpperCase() + s.slice(1) : key
}

export function mapLeadFields(
  fieldData: readonly MetaFieldData[] | null | undefined,
  questions: readonly LeadQuestion[] = [],
  mapping: Record<string, FieldTarget> = {},
  defaultCountryCode = '91',
): MappedLead {
  const byKey = new Map(questions.map((q) => [q.key, q]))
  let fullName: string | null = null
  let first: string | null = null
  let last: string | null = null
  let email: string | null = null
  let phoneTyped: string | null = null
  let city: string | null = null
  let company: string | null = null
  const answers: LeadAnswer[] = []

  for (const f of fieldData ?? []) {
    if (!f || typeof f.name !== 'string') continue
    const value = joined(f.values)
    if (!value) continue
    const q = byKey.get(f.name)
    const target = mapping[f.name] ?? defaultTarget(f.name, q?.type)
    switch (target) {
      case 'name':
        fullName ??= value
        break
      case 'first_name':
        first ??= value
        break
      case 'last_name':
        last ??= value
        break
      case 'email':
        if (!email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) email = value.toLowerCase()
        else answers.push({ key: f.name, label: q?.label || humanizeKey(f.name), value })
        break
      case 'phone':
        phoneTyped ??= value
        break
      case 'city':
        city ??= value
        break
      case 'company':
        company ??= value.slice(0, 200)
        break
      case 'ignore':
        break
      default: {
        const fieldId = customFieldId(target)
        answers.push({ key: f.name, label: q?.label || humanizeKey(f.name), value, ...(fieldId ? { fieldId } : {}) })
      }
    }
  }

  const name = fullName ?? ([first, last].filter(Boolean).join(' ') || null)
  const phone = toE164(phoneTyped, defaultCountryCode)
  return {
    fullName: name ? name.slice(0, 200) : null,
    email,
    phone,
    phoneRaw: phone ? null : phoneTyped,
    city,
    company,
    answers,
  }
}

export interface ConsentResult {
  /** true = ticked, false = shown but not ticked, null = no checkbox on the form. */
  consent: boolean | null
  /** What Meta sent, kept as proof (null when there was nothing). */
  responses: { checkbox_key: string; is_checked: boolean }[] | null
}

const ticked = (v: unknown) => v === true || v === 1 || v === '1' || v === 'true'

/**
 * WhatsApp opt-in from a lead's `custom_disclaimer_responses`
 * (`[{checkbox_key, is_checked: "1"}]`). When a checkbox key mentions
 * WhatsApp, only those count; otherwise any ticked checkbox does, since a
 * form usually has a single "I agree to be contacted" box.
 */
export function parseConsent(raw: unknown): ConsentResult {
  if (!Array.isArray(raw)) return { consent: null, responses: null }
  const responses = raw
    .filter((r): r is { checkbox_key?: unknown; is_checked?: unknown } => !!r && typeof r === 'object')
    .map((r) => ({ checkbox_key: String(r.checkbox_key ?? '').slice(0, 200), is_checked: ticked(r.is_checked) }))
  if (responses.length === 0) return { consent: null, responses: null }
  const whatsapp = responses.filter((r) => /whats\s*app/i.test(r.checkbox_key))
  const relevant = whatsapp.length ? whatsapp : responses
  return { consent: relevant.some((r) => r.is_checked), responses }
}

export interface LeadgenChange {
  pageId: string
  formId: string | null
  leadgenId: string
  adId: string | null
  adgroupId: string | null
  createdTime: number | null
}

const ID = /^[0-9]{1,30}$/

function idOrNull(v: unknown): string | null {
  const s = typeof v === 'number' ? String(v) : v
  return typeof s === 'string' && ID.test(s) ? s : null
}

/**
 * Pull the leadgen changes out of a Page webhook body:
 * `{object:'page', entry:[{id, changes:[{field:'leadgen', value:{…}}]}]}`.
 * Anything malformed is skipped; ids must be numeric.
 */
export function parseLeadgenWebhook(body: unknown): LeadgenChange[] {
  const out: LeadgenChange[] = []
  if (!body || typeof body !== 'object') return out
  const b = body as { object?: unknown; entry?: unknown }
  if (b.object !== 'page' || !Array.isArray(b.entry)) return out
  for (const entry of b.entry) {
    const changes = (entry as { changes?: unknown })?.changes
    if (!Array.isArray(changes)) continue
    for (const change of changes) {
      const c = change as { field?: unknown; value?: Record<string, unknown> }
      if (c?.field !== 'leadgen' || !c.value || typeof c.value !== 'object') continue
      const leadgenId = idOrNull(c.value.leadgen_id)
      const pageId = idOrNull(c.value.page_id) ?? idOrNull((entry as { id?: unknown }).id)
      if (!leadgenId || !pageId) continue
      const created = Number(c.value.created_time)
      out.push({
        pageId,
        formId: idOrNull(c.value.form_id),
        leadgenId,
        adId: idOrNull(c.value.ad_id),
        adgroupId: idOrNull(c.value.adgroup_id),
        createdTime: Number.isFinite(created) && created > 0 ? created : null,
      })
    }
  }
  return out
}
