/**
 * The `form_submitted` automation trigger's settings. Pure (no I/O):
 * shared by the automation engine, the activation validator and the
 * automation builder.
 *
 * trigger_config (snake_case, as stored on `automations.trigger_config`):
 *   form_ids          only responses to these forms (forms.id; empty = any form)
 *   answer_filter     {field_id, value} or null: only when that question's
 *                     answer is `value` (an option id for choice questions,
 *                     ticked for checkboxes, case-insensitive text otherwise)
 *   require_consent   send the first template only when the person ticked
 *                     the form's WhatsApp consent box (default true)
 *   delay_minutes, business_hours, dedupe_hours
 *                     as for Meta lead rules (lead-auto-message-config.ts)
 */

import {
  asConfigObject,
  parseRunTiming,
  runTimingIssues,
  type LeadTriggerIssue,
  type RunTiming,
} from '@/lib/meta/lead-auto-message-config'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const FIELD_ID = /^[A-Za-z0-9_-]{1,64}$/
export const ANSWER_FILTER_MAX = 500

export interface AnswerFilter {
  fieldId: string
  value: string
}

export interface FormTriggerConfig extends RunTiming {
  formIds: string[]
  answerFilter: AnswerFilter | null
}

function uuids(v: unknown): string[] {
  return Array.isArray(v)
    ? [...new Set(v.filter((x): x is string => typeof x === 'string' && UUID.test(x)).map((x) => x.toLowerCase()))]
    : []
}

function answerFilter(v: unknown): AnswerFilter | null {
  const a = asConfigObject(v)
  if (typeof a.field_id !== 'string' || !FIELD_ID.test(a.field_id)) return null
  if (typeof a.value !== 'string' || !a.value.trim() || a.value.length > ANSWER_FILTER_MAX) return null
  return { fieldId: a.field_id, value: a.value.trim() }
}

/** Read a stored trigger_config leniently; bad values fall back to defaults. */
export function parseFormTriggerConfig(raw: unknown): FormTriggerConfig {
  const c = asConfigObject(raw)
  return { formIds: uuids(c.form_ids), answerFilter: answerFilter(c.answer_filter), ...parseRunTiming(c) }
}

export type FormTriggerIssue = LeadTriggerIssue | 'answerFilterInvalid'

/** Strict check for activation: what parseFormTriggerConfig would silently fix. */
export function formTriggerIssues(raw: unknown): { path: string; issue: FormTriggerIssue }[] {
  const c = asConfigObject(raw)
  const out: { path: string; issue: FormTriggerIssue }[] = []
  const ids = c.form_ids
  if (ids !== undefined && (!Array.isArray(ids) || ids.some((x) => typeof x !== 'string' || !UUID.test(x)))) {
    out.push({ path: 'trigger.form_ids', issue: 'filterIdInvalid' })
  }
  if (c.answer_filter !== undefined && c.answer_filter !== null && !answerFilter(c.answer_filter)) {
    out.push({ path: 'trigger.answer_filter', issue: 'answerFilterInvalid' })
  }
  return [...out, ...runTimingIssues(c)]
}

export interface FormTriggerContext {
  website_form_id?: string
}

/** One stored answer against the filter's value. */
export function answerMatches(answer: unknown, value: string): boolean {
  const want = value.trim().toLowerCase()
  if (answer === undefined || answer === null) return false
  if (Array.isArray(answer)) return answer.some((a) => typeof a === 'string' && a.trim().toLowerCase() === want)
  if (typeof answer === 'boolean') return answer === (want === 'true' || want === 'yes')
  if (typeof answer === 'number') return String(answer) === want
  return typeof answer === 'string' && answer.trim().toLowerCase() === want
}

/**
 * Does this response pass the rule's form and answer filters? `answers`
 * is the response's stored answers (needed only for an answer filter;
 * without them a rule with one never matches).
 */
export function formTriggerMatches(
  cfg: FormTriggerConfig,
  ctx: FormTriggerContext | undefined,
  answers: Record<string, unknown> | null | undefined,
): boolean {
  const formId = ctx?.website_form_id?.toLowerCase()
  if (!formId) return false
  if (cfg.formIds.length && !cfg.formIds.includes(formId)) return false
  if (cfg.answerFilter) return Boolean(answers) && answerMatches(answers![cfg.answerFilter.fieldId], cfg.answerFilter.value)
  return true
}
