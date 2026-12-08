/**
 * The `meta_lead_received` trigger's settings and the lead template
 * tokens. Pure (no I/O): shared by the automation engine, the activation
 * validator and the automation builder.
 *
 * trigger_config (snake_case, as stored on `automations.trigger_config`):
 *   page_ids / form_ids / campaign_ids  only leads from these (empty = any)
 *   require_consent                     send only when the lead ticked the
 *                                       WhatsApp opt-in (default true)
 *   delay_minutes                       wait before the first step (0 = now)
 *   business_hours                      {start:"09:00", end:"18:00", timezone}
 *                                       or null; outside it the run waits
 *                                       for the next opening
 *   dedupe_hours                        skip a number that got an
 *                                       auto-message this recently (default
 *                                       24, 0 = never skip)
 */

import { isValidTimeZone, minutesInTimeZone } from '@/lib/automations/time-of-day'

export const LEAD_DEDUPE_DEFAULT_HOURS = 24
export const LEAD_DEDUPE_MAX_HOURS = 168
export const LEAD_DELAY_MAX_MINUTES = 1440

export interface LeadBusinessHours {
  start: string
  end: string
  timezone: string
}

/**
 * Consent, timing and duplicate settings every lead-style rule shares
 * (Meta leads and website forms): how the first template is guarded and
 * when the run starts.
 */
export interface RunTiming {
  requireConsent: boolean
  delayMinutes: number
  businessHours: LeadBusinessHours | null
  dedupeHours: number
}

export interface LeadTriggerConfig extends RunTiming {
  pageIds: string[]
  formIds: string[]
  campaignIds: string[]
}

const META_ID = /^[0-9]{1,30}$/
const CLOCK = /^([01][0-9]|2[0-3]):[0-5][0-9]$/

function ids(v: unknown): string[] {
  return Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === 'string' && META_ID.test(x)))] : []
}

function intIn(v: unknown, min: number, max: number, fallback: number): number {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : fallback
}

export function asConfigObject(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
}

/** The shared consent / delay / business hours / duplicate settings, leniently. */
export function parseRunTiming(raw: unknown): RunTiming {
  const c = asConfigObject(raw)
  const bh = c.business_hours as Record<string, unknown> | null | undefined
  const businessHours =
    bh && typeof bh === 'object' && typeof bh.start === 'string' && typeof bh.end === 'string' &&
    CLOCK.test(bh.start) && CLOCK.test(bh.end) && bh.start !== bh.end && isValidTimeZone(bh.timezone)
      ? { start: bh.start, end: bh.end, timezone: bh.timezone as string }
      : null
  return {
    requireConsent: c.require_consent !== false,
    delayMinutes: intIn(c.delay_minutes, 0, LEAD_DELAY_MAX_MINUTES, 0),
    businessHours,
    dedupeHours: intIn(c.dedupe_hours, 0, LEAD_DEDUPE_MAX_HOURS, LEAD_DEDUPE_DEFAULT_HOURS),
  }
}

/** Read a stored trigger_config leniently; bad values fall back to defaults. */
export function parseLeadTriggerConfig(raw: unknown): LeadTriggerConfig {
  const c = asConfigObject(raw)
  return {
    pageIds: ids(c.page_ids),
    formIds: ids(c.form_ids),
    campaignIds: ids(c.campaign_ids),
    ...parseRunTiming(c),
  }
}

export type LeadTriggerIssue =
  | 'delayInvalid'
  | 'dedupeInvalid'
  | 'businessHoursInvalid'
  | 'businessHoursTimezone'
  | 'filterIdInvalid'

/** Strict check for activation: what parseLeadTriggerConfig would silently fix. */
export function leadTriggerIssues(raw: unknown): { path: string; issue: LeadTriggerIssue }[] {
  const c = asConfigObject(raw)
  const out: { path: string; issue: LeadTriggerIssue }[] = []
  for (const key of ['page_ids', 'form_ids', 'campaign_ids']) {
    const v = c[key]
    if (v !== undefined && (!Array.isArray(v) || v.some((x) => typeof x !== 'string' || !META_ID.test(x)))) {
      out.push({ path: `trigger.${key}`, issue: 'filterIdInvalid' })
    }
  }
  return [...out, ...runTimingIssues(c)]
}

/** Strict check of the shared settings: what parseRunTiming would silently fix. */
export function runTimingIssues(raw: unknown): { path: string; issue: LeadTriggerIssue }[] {
  const c = asConfigObject(raw)
  const out: { path: string; issue: LeadTriggerIssue }[] = []
  if (c.delay_minutes !== undefined) {
    const n = c.delay_minutes
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 0 || n > LEAD_DELAY_MAX_MINUTES) {
      out.push({ path: 'trigger.delay_minutes', issue: 'delayInvalid' })
    }
  }
  if (c.dedupe_hours !== undefined) {
    const n = c.dedupe_hours
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 0 || n > LEAD_DEDUPE_MAX_HOURS) {
      out.push({ path: 'trigger.dedupe_hours', issue: 'dedupeInvalid' })
    }
  }
  const bh = c.business_hours
  if (bh !== undefined && bh !== null) {
    const b = bh as Record<string, unknown>
    if (typeof b !== 'object' || typeof b.start !== 'string' || typeof b.end !== 'string' ||
        !CLOCK.test(b.start) || !CLOCK.test(b.end) || b.start === b.end) {
      out.push({ path: 'trigger.business_hours', issue: 'businessHoursInvalid' })
    } else if (!isValidTimeZone(b.timezone)) {
      out.push({ path: 'trigger.business_hours.timezone', issue: 'businessHoursTimezone' })
    }
  }
  return out
}

export interface LeadTriggerContext {
  page_id?: string
  form_id?: string
  campaign_id?: string
}

/** Does this lead pass the rule's Page / form / campaign filters? */
export function leadTriggerMatches(cfg: LeadTriggerConfig, ctx: LeadTriggerContext | undefined): boolean {
  if (cfg.pageIds.length && !(ctx?.page_id && cfg.pageIds.includes(ctx.page_id))) return false
  if (cfg.formIds.length && !(ctx?.form_id && cfg.formIds.includes(ctx.form_id))) return false
  if (cfg.campaignIds.length && !(ctx?.campaign_id && cfg.campaignIds.includes(ctx.campaign_id))) return false
  return true
}

function clockMinutes(s: string): number {
  const [h, m] = s.split(':').map(Number)
  return h * 60 + m
}

/**
 * The first moment at or after `at` inside the daily window (which may
 * wrap midnight, e.g. 20:00–08:00), to the minute.
 */
export function nextWithinHours(at: Date, hours: LeadBusinessHours): Date {
  const mins = minutesInTimeZone(at, hours.timezone)
  const start = clockMinutes(hours.start)
  const end = clockMinutes(hours.end)
  const inside = start < end ? mins >= start && mins < end : mins >= start || mins < end
  if (inside) return at
  const wait = (start - mins + 1440) % 1440
  const next = new Date(at.getTime() + wait * 60_000)
  next.setUTCSeconds(0, 0)
  return next
}

/** When a lead's run should start: after the delay, inside business hours. */
export function leadRunAt(cfg: Pick<RunTiming, 'delayMinutes' | 'businessHours'>, now: Date): Date {
  const after = new Date(now.getTime() + cfg.delayMinutes * 60_000)
  return cfg.businessHours ? nextWithinHours(after, cfg.businessHours) : after
}

// ------------------------------------------------------------
// Template values
// ------------------------------------------------------------

/** Tokens a lead template variable can use, e.g. `{{lead.first_name | there}}`. */
export const LEAD_TOKENS = [
  'lead.first_name',
  'lead.full_name',
  'lead.phone',
  'lead.email',
  'lead.city',
  'lead.company',
  'form.name',
  'campaign.name',
  'adset.name',
  'ad.name',
  'page.name',
] as const

/**
 * Website-form tokens: a bare `{{first_name}}`, the form's title and any
 * answer by question id,
 * e.g. `{{answer.course | your course}}` (the builder lists the questions).
 */
export const FORM_TOKENS = ['first_name', 'form.title'] as const
export const ANSWER_TOKEN_PREFIX = 'answer.'

export type LeadToken = (typeof LEAD_TOKENS)[number] | (typeof FORM_TOKENS)[number]
/** Token → value. `answer.<fieldId>` keys keep the question id's case. */
export type LeadVars = Partial<Record<LeadToken, string | null>> & Record<string, string | null | undefined>

/** Bare (undotted) tokens. Anything else without a dot is left alone. */
const BARE_TOKENS = new Set(['first_name'])

/**
 * Dotted keys (`lead.city`, `answer.Q_1a`) plus the bare ones above, so
 * WhatsApp's own `{{1}}` / `{{name}}` never match.
 */
const TOKEN = /\{\{\s*([a-z_]+(?:\.[a-z0-9_-]+)?)\s*(?:\|\s*([^}]*?)\s*)?\}\}/gi

/** The vars key for a token as written: namespace lower-cased, answer ids kept as is. */
function tokenKey(raw: string): string | null {
  const dot = raw.indexOf('.')
  if (dot < 0) return BARE_TOKENS.has(raw.toLowerCase()) ? raw.toLowerCase() : null
  const ns = raw.slice(0, dot).toLowerCase()
  return ns === 'answer' ? `${ANSWER_TOKEN_PREFIX}${raw.slice(dot + 1)}` : raw.toLowerCase()
}

/**
 * Fill `{{lead.first_name | there}}`-style tokens. A token with no value
 * uses its fallback (text after `|`), else becomes empty. Text outside
 * tokens is kept, so a fixed value like "your enquiry" passes through.
 */
export function renderLeadValue(raw: string, vars: LeadVars): string {
  return raw
    .replace(TOKEN, (whole: string, key: string, fallback?: string) => {
      const k = tokenKey(key)
      if (!k) return whole
      const v = vars[k]
      return v && v.trim() ? v.trim() : (fallback ?? '')
    })
    .trim()
}

/** First word of a name, for a friendly greeting. */
export function firstName(fullName: string | null | undefined): string | null {
  const first = (fullName ?? '').trim().split(/\s+/)[0]
  return first || null
}

/** True when the value uses at least one lead token. */
export function usesLeadTokens(raw: string): boolean {
  for (const m of raw.matchAll(TOKEN)) if (tokenKey(m[1])) return true
  return false
}
