/**
 * Server side of the `form_submitted` automation trigger: the response's
 * answers for the trigger's answer filter, the form tokens a template can
 * use, and the guard rails for switching a form rule on.
 *
 * Service-role code: every query is scoped by account_id. Answers are
 * read into memory only, never logged.
 */

import type { DbClient } from '@/lib/db/types'
import { getT } from '@/lib/i18n/translate'
import { ANSWER_TOKEN_PREFIX, firstName, type LeadVars } from '@/lib/meta/lead-auto-message-config'
import { displayValue } from './answers'
import { parseFormTriggerConfig } from './form-trigger-config'
import { answerFields, parseFormSchema, parseFormSettings, type AnswerValue, type FormSchema } from './schema'
import { logText } from './log'

interface ResponseRow {
  form_id: string
  answers: Record<string, AnswerValue> | null
  schema_snapshot: unknown
  name: string | null
}

async function loadResponse(db: DbClient, accountId: string, responseId: string): Promise<ResponseRow | null> {
  const { data, error } = await db
    .from('form_responses')
    .select('form_id, answers, schema_snapshot, name')
    .eq('account_id', accountId)
    .eq('id', responseId)
    .maybeSingle()
  if (error) throw new Error(error.message)
  return (data as ResponseRow | null) ?? null
}

/** The response's stored answers, for the trigger's answer filter (null when gone). */
export async function responseAnswersForTrigger(
  db: DbClient,
  accountId: string,
  responseId: string | undefined,
): Promise<Record<string, unknown> | null> {
  if (!responseId) return null
  try {
    return (await loadResponse(db, accountId, responseId))?.answers ?? null
  } catch (err) {
    console.warn('[forms] trigger answers failed:', logText(err))
    return null
  }
}

/**
 * Form tokens for a run: `form.title`, `first_name` and one
 * `answer.<fieldId>` per answered question (option labels, not ids).
 * Null when the run has no response, or it's gone.
 */
export async function formVarsForRun(db: DbClient, accountId: string, responseId: string | undefined): Promise<LeadVars | null> {
  if (!responseId) return null
  const response = await loadResponse(db, accountId, responseId)
  if (!response) return null
  const { data: form } = await db
    .from('forms')
    .select('title')
    .eq('account_id', accountId)
    .eq('id', response.form_id)
    .maybeSingle()
  const schema: FormSchema = parseFormSchema(response.schema_snapshot) ?? { sections: [] }
  const yes = getT('Forms')('answerYes')
  const vars: LeadVars = {
    'form.title': (form as { title: string } | null)?.title ?? null,
    first_name: firstName(response.name),
  }
  for (const f of answerFields(schema)) {
    if (f.type === 'file_upload') continue
    const value = displayValue(f, response.answers?.[f.id], yes)
    if (value) vars[`${ANSWER_TOKEN_PREFIX}${f.id}`] = value.slice(0, 1024)
  }
  return vars
}

interface StepNode {
  step_type: string
  step_config: Record<string, unknown>
  branches?: { yes?: StepNode[]; no?: StepNode[] }
}

const SEND_STEPS = new Set(['send_message', 'send_buttons', 'send_list', 'send_template'])

/** Does the rule send anything on WhatsApp (in any branch)? */
export function sendsWhatsApp(steps: StepNode[]): boolean {
  return (Array.isArray(steps) ? steps : []).some(
    (s) => SEND_STEPS.has(s.step_type) || sendsWhatsApp(s.branches?.yes ?? []) || sendsWhatsApp(s.branches?.no ?? []),
  )
}

interface FormCheckRow {
  id: string
  title: string
  settings: unknown
  schema: unknown
  published_schema: unknown
}

/** A WhatsApp consent box on the form (the live version, else the draft). */
export function hasWhatsAppConsent(form: Pick<FormCheckRow, 'schema' | 'published_schema'>): boolean {
  const schema = parseFormSchema(form.published_schema ?? form.schema)
  return Boolean(schema && answerFields(schema).some((f) => f.type === 'consent' && f.whatsapp))
}

/**
 * Form-specific guard rails for switching a `form_submitted` rule on that
 * sends WhatsApp messages. The first message goes to someone who has not
 * written to the business, so it is a template sent through the lead
 * (consent, duplicate checks, status): every picked form must exist,
 * create leads, and, when the rule asks for consent, have a WhatsApp
 * consent box. Rules that send nothing (tags, webhooks) need none of it.
 */
export async function formRuleActivationIssues(
  db: DbClient,
  accountId: string,
  triggerConfig: unknown,
  steps: StepNode[],
): Promise<{ path: string; message: string }[]> {
  if (!sendsWhatsApp(steps)) return []
  const cfg = parseFormTriggerConfig(triggerConfig)
  if (!cfg.formIds.length) return []
  const tv = getT('Validation.automations')
  const { data, error } = await db
    .from('forms')
    .select('id, title, settings, schema, published_schema')
    .eq('account_id', accountId)
    .in('id', cfg.formIds)
    .is('deleted_at', null)
  if (error) throw new Error(error.message)
  const forms = new Map(((data ?? []) as FormCheckRow[]).map((f) => [f.id, f]))
  const issues: { path: string; message: string }[] = []
  for (const id of cfg.formIds) {
    const form = forms.get(id)
    if (!form) {
      issues.push({ path: 'trigger.form_ids', message: tv('formMissing') })
      continue
    }
    if (!parseFormSettings(form.settings).create_lead) {
      issues.push({ path: 'trigger.form_ids', message: tv('formNoLeads', { form: form.title }) })
    }
    if (cfg.requireConsent && !hasWhatsAppConsent(form)) {
      issues.push({ path: 'trigger.form_ids', message: tv('formNoConsent', { form: form.title }) })
    }
  }
  return issues
}
