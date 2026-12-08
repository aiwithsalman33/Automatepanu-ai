/**
 * The automatic WhatsApp template for a new lead: a Meta Lead Ads lead or
 * a website-form lead (both are `meta_leads` rows).
 *
 * Called by the automation engine for the first `send_template` step of a
 * `meta_lead_received` or `form_submitted` run. Before anything goes to
 * Meta it checks, in order:
 *
 *   1. this rule hasn't already messaged this lead (meta_lead_auto_messages,
 *      unique on lead_id + automation_id);
 *   2. WhatsApp consent, when the rule asks for it (the default);
 *   3. the lead has a phone number;
 *   4. the number didn't get an auto-message in the last N hours;
 *   5. the template is APPROVED and every variable has a value.
 *
 * A failed check ends the run (StopRun) with the reason on the lead, so no
 * follow-up step messages someone who shouldn't be messaged. A transient
 * Meta failure is retried with backoff (RetryStepLater); anything else
 * fails the step with Meta's error explained. Status updates from the
 * WhatsApp webhook then move the lead to delivered / read / failed.
 *
 * Service-role code: every query is scoped by account_id.
 */

import type { DbClient } from '@/lib/db/types'
import type { MessageTemplate } from '@/types'
import { getT } from '@/lib/i18n/translate'
import { RetryStepLater, StopRun } from '@/lib/automations/run-signals'
import { engineSendTemplate } from '@/lib/automations/meta-send'
import { explainSendError } from '@/lib/whatsapp/meta-error-explain'
import { findOrCreateConversation } from '@/lib/whatsapp/resolve-conversation'
import { resolveTemplateRow } from '@/lib/whatsapp/template-body'
import { buildSendComponents } from '@/lib/whatsapp/template-send-builder'
import { extractTemplateVariables } from '@/lib/whatsapp/template-validators'
import { formRuleActivationIssues, formVarsForRun, sendsWhatsApp } from '@/lib/forms/form-automation'
import {
  firstName,
  parseRunTiming,
  renderLeadValue,
  type LeadVars,
} from './lead-auto-message-config'

const t = getT('LeadAutoMessage')

/** Attempts in total for a transient failure, and the waits between them. */
export const LEAD_SEND_MAX_ATTEMPTS = 4
export const LEAD_RETRY_BACKOFF_MS = [60_000, 5 * 60_000, 30 * 60_000]

export interface LeadTemplateStep {
  template_name?: string
  language?: string
  /** Body variable → value, e.g. {"1": "{{lead.first_name | there}}"}. */
  variables?: Record<string, string>
  /** Value for a TEXT header with a variable. */
  header_text?: string
  /** Public URL for an image / video / document header (else the template's own). */
  header_media_url?: string
}

export interface LeadSendInput {
  db: DbClient
  automation: { id: string; account_id: string; user_id: string; trigger_config: unknown }
  contactId: string | null
  /** The run's context; conversation_id and lead_auto_message are set on success. */
  context: { lead_id?: string; form_response_id?: string; conversation_id?: string; lead_auto_message?: string }
  step: LeadTemplateStep
  now?: Date
  /** Injected in tests. */
  send?: typeof engineSendTemplate
}

interface LeadRow {
  id: string
  phone: string | null
  full_name: string | null
  email: string | null
  city: string | null
  company: string | null
  page_id: string | null
  form_id: string | null
  campaign_name: string | null
  adset_name: string | null
  ad_name: string | null
  whatsapp_consent: boolean | null
  /** Meta: {responses, received_at}; website form: {source, text, consented, received_at}. */
  consent_responses: { responses?: unknown; text?: string | null; received_at?: string } | null
}

interface LedgerRow {
  id: string
  status: string
  attempts: number
}

const LEAD_COLUMNS =
  'id, phone, full_name, email, city, company, page_id, form_id, campaign_name, adset_name, ad_name, whatsapp_consent, consent_responses'

/** Statuses another rule's skip/failure may overwrite on the lead row. */
const OVERWRITABLE = ['pending', 'skipped', 'failed']

async function loadLead(db: DbClient, accountId: string, leadId: string): Promise<LeadRow | null> {
  const { data } = await db.from('meta_leads').select(LEAD_COLUMNS).eq('account_id', accountId).eq('id', leadId).maybeSingle()
  return (data as LeadRow | null) ?? null
}

/** Token values for a lead: its answers plus the form, campaign, ad and Page names. */
export async function leadTemplateVars(db: DbClient, accountId: string, lead: LeadRow): Promise<LeadVars> {
  const [form, page] = await Promise.all([
    lead.form_id
      ? db.from('meta_lead_forms').select('name').eq('account_id', accountId).eq('form_id', lead.form_id).maybeSingle()
      : Promise.resolve({ data: null }),
    lead.page_id
      ? db.from('meta_pages').select('name').eq('account_id', accountId).eq('page_id', lead.page_id).limit(1).maybeSingle()
      : Promise.resolve({ data: null }),
  ])
  return {
    first_name: firstName(lead.full_name),
    'lead.first_name': firstName(lead.full_name),
    'lead.full_name': lead.full_name,
    'lead.phone': lead.phone,
    'lead.email': lead.email,
    'lead.city': lead.city,
    'lead.company': lead.company,
    'form.name': (form.data as { name: string | null } | null)?.name ?? null,
    'campaign.name': lead.campaign_name,
    'adset.name': lead.adset_name,
    'ad.name': lead.ad_name,
    'page.name': (page.data as { name: string | null } | null)?.name ?? null,
  }
}

/** Token values for the run's lead, or null when the run has none (or it's gone). */
export async function leadVarsForRun(db: DbClient, accountId: string, leadId: string | undefined): Promise<LeadVars | null> {
  if (!leadId) return null
  const lead = await loadLead(db, accountId, leadId)
  return lead ? leadTemplateVars(db, accountId, lead) : null
}

/** Both sets of tokens; for a key in both, the first non-empty value wins. */
export function mergeVars(...sets: (LeadVars | null)[]): LeadVars | null {
  const present = sets.filter((s): s is LeadVars => Boolean(s))
  if (!present.length) return null
  const out: LeadVars = {}
  for (const set of present) {
    for (const [k, v] of Object.entries(set)) if (!out[k]?.trim() && v?.trim()) out[k] = v
  }
  return out
}

/**
 * Tokens for a run: the lead's (Meta or website form) and, for a form
 * run, the form's title and answers. Null when the run has neither.
 */
export async function runTemplateVars(
  db: DbClient,
  accountId: string,
  context: { lead_id?: string; form_response_id?: string },
): Promise<LeadVars | null> {
  const [lead, form] = await Promise.all([
    leadVarsForRun(db, accountId, context.lead_id),
    formVarsForRun(db, accountId, context.form_response_id),
  ])
  return mergeVars(lead, form)
}

/** Mark a lead whose run waits for its delay / business hours. */
export async function markLeadQueued(db: DbClient, accountId: string, leadId: string, at: Date): Promise<void> {
  const { error } = await db
    .from('meta_leads')
    .update({ auto_message_status: 'pending', auto_message_error: null, auto_message_at: at.toISOString() })
    .eq('account_id', accountId)
    .eq('id', leadId)
    .is('auto_message_status', null)
  if (error) console.warn('[lead-auto-message] queue mark failed:', error.message)
}

async function updateLead(db: DbClient, accountId: string, leadId: string, patch: Record<string, unknown>, onlyIfOverwritable: boolean) {
  let q = db.from('meta_leads').update(patch).eq('account_id', accountId).eq('id', leadId)
  if (onlyIfOverwritable) q = q.or(`auto_message_status.is.null,auto_message_status.in.(${OVERWRITABLE.join(',')})`)
  const { error } = await q
  if (error) console.warn('[lead-auto-message] lead update failed:', error.message)
}

async function updateLedger(db: DbClient, accountId: string, id: string, patch: Record<string, unknown>) {
  const { error } = await db.from('meta_lead_auto_messages').update(patch).eq('account_id', accountId).eq('id', id)
  if (error) console.warn('[lead-auto-message] ledger update failed:', error.message)
}

/** Claim (lead, rule). Null when this rule already finished with this lead. */
async function claim(db: DbClient, accountId: string, input: LeadSendInput, lead: LeadRow): Promise<LedgerRow | null> {
  const { data: inserted, error } = await db
    .from('meta_lead_auto_messages')
    .upsert(
      {
        account_id: accountId,
        lead_id: lead.id,
        automation_id: input.automation.id,
        phone: lead.phone,
        template_name: input.step.template_name ?? null,
        status: 'pending',
        attempts: 0,
      },
      { onConflict: 'lead_id,automation_id', ignoreDuplicates: true },
    )
    .select('id, status, attempts')
  if (error) throw new Error(t('ledgerFailed', { message: error.message }))
  const row = (inserted as LedgerRow[] | null)?.[0]
  if (row) return row
  const { data: existing } = await db
    .from('meta_lead_auto_messages')
    .select('id, status, attempts')
    .eq('account_id', accountId)
    .eq('lead_id', lead.id)
    .eq('automation_id', input.automation.id)
    .maybeSingle()
  const ex = existing as LedgerRow | null
  // A pending row is this rule's own earlier attempt, parked for a retry.
  return ex && ex.status === 'pending' ? ex : null
}

/**
 * Send the rule's first template to the run's lead. Returns the step
 * detail for the automation log; throws StopRun / RetryStepLater / Error.
 */
export async function sendLeadTemplate(input: LeadSendInput): Promise<string> {
  const { db, automation, step } = input
  const accountId = automation.account_id
  const now = input.now ?? new Date()
  const nowIso = now.toISOString()
  const leadId = input.context.lead_id
  if (!leadId) throw new Error(t('leadMissing'))
  const lead = await loadLead(db, accountId, leadId)
  if (!lead) throw new Error(t('leadMissing'))
  if (!input.contactId) throw new Error(t('noContact'))
  if (!step.template_name) throw new Error(t('noTemplate'))

  const cfg = parseRunTiming(automation.trigger_config)
  const ledger = await claim(db, accountId, input, lead)
  if (!ledger) throw new StopRun(t('alreadySent'))

  const consentProof = {
    required: cfg.requireConsent,
    whatsapp_consent: lead.whatsapp_consent,
    responses: lead.consent_responses?.responses ?? null,
    // A website form keeps the exact consent wording the person ticked.
    ...(lead.consent_responses?.text ? { text: lead.consent_responses.text } : {}),
    received_at: lead.consent_responses?.received_at ?? null,
    checked_at: nowIso,
  }

  const skip = async (reason: string): Promise<never> => {
    await updateLedger(db, accountId, ledger.id, { status: 'skipped', error: reason, consent_proof: consentProof })
    await updateLead(db, accountId, lead.id, { auto_message_status: 'skipped', auto_message_error: reason, auto_message_at: nowIso }, true)
    throw new StopRun(reason)
  }
  const fail = async (reason: string, code: number | null = null): Promise<never> => {
    await updateLedger(db, accountId, ledger.id, {
      status: 'failed',
      error: reason,
      error_code: code,
      attempts: ledger.attempts + 1,
      consent_proof: consentProof,
    })
    await updateLead(db, accountId, lead.id, { auto_message_status: 'failed', auto_message_error: reason, auto_message_at: nowIso }, true)
    throw new Error(reason)
  }

  // 2–4: consent, phone, recent duplicate.
  if (cfg.requireConsent && lead.whatsapp_consent !== true) {
    await skip(lead.whatsapp_consent === false ? t('consentDeclined') : t('consentMissing'))
  }
  if (!lead.phone) await skip(t('noPhone'))
  if (cfg.dedupeHours > 0) {
    const since = new Date(now.getTime() - cfg.dedupeHours * 3_600_000).toISOString()
    const { data: recent } = await db
      .from('meta_lead_auto_messages')
      .select('id')
      .eq('account_id', accountId)
      .eq('phone', lead.phone)
      .neq('lead_id', lead.id)
      .in('status', ['pending', 'sent', 'delivered', 'read'])
      .gte('created_at', since)
      .limit(1)
    if ((recent as unknown[] | null)?.length) await skip(t('duplicatePhone', { hours: cfg.dedupeHours }))
  }

  // 5: approved template, every variable filled.
  const { row: template } = await resolveTemplateRow(db, accountId, step.template_name, step.language)
  if (!template || template.status !== 'APPROVED') await fail(t('templateNotApproved', { name: step.template_name }))
  const tpl = template as MessageTemplate
  const vars =
    mergeVars(await leadTemplateVars(db, accountId, lead), await formVarsForRun(db, accountId, input.context.form_response_id)) ?? {}
  const keys = extractTemplateVariables(tpl.body_text ?? '')
  const body: string[] = []
  for (const key of keys) {
    const value = renderLeadValue(step.variables?.[key] ?? '', vars)
    if (!value) await fail(t('variableEmpty', { variable: `{{${key}}}` }))
    body.push(value.slice(0, 1024))
  }
  const headerText = step.header_text ? renderLeadValue(step.header_text, vars) || undefined : undefined
  const headerMediaUrl = step.header_media_url?.trim() || undefined
  try {
    buildSendComponents(tpl, { body, headerText, headerMediaUrl })
  } catch (err) {
    await fail(err instanceof Error ? err.message : String(err))
  }

  // Send. The conversation is the contact's inbox thread; the reply lands there.
  const conversation = await findOrCreateConversation(db, accountId, input.contactId, automation.user_id)
  input.context.conversation_id = conversation.id
  const send = input.send ?? engineSendTemplate
  let wamid: string
  try {
    const res = await send({
      accountId,
      userId: automation.user_id,
      conversationId: conversation.id,
      contactId: input.contactId,
      templateName: step.template_name,
      language: step.language || tpl.language,
      params: body,
      headerText,
      headerMediaUrl,
    })
    wamid = res.whatsapp_message_id
  } catch (err) {
    const why = explainSendError(err)
    const attempts = ledger.attempts + 1
    if (why.retryable && attempts < LEAD_SEND_MAX_ATTEMPTS) {
      const delay = LEAD_RETRY_BACKOFF_MS[Math.min(attempts - 1, LEAD_RETRY_BACKOFF_MS.length - 1)]
      await updateLedger(db, accountId, ledger.id, { attempts, error: why.summary, error_code: why.code })
      await updateLead(
        db,
        accountId,
        lead.id,
        { auto_message_status: 'pending', auto_message_error: t('retrying', { reason: why.summary }), auto_message_at: nowIso },
        true,
      )
      throw new RetryStepLater(delay, t('retrying', { reason: why.summary }))
    }
    return fail(why.summary, why.code)
  }

  const { data: msg } = await db
    .from('messages')
    .select('id')
    .eq('conversation_id', conversation.id)
    .eq('message_id', wamid)
    .limit(1)
    .maybeSingle()
  const messageId = (msg as { id: string } | null)?.id ?? null
  await updateLedger(db, accountId, ledger.id, {
    status: 'sent',
    attempts: ledger.attempts + 1,
    message_id: messageId,
    wamid,
    sent_at: nowIso,
    error: null,
    error_code: null,
    consent_proof: consentProof,
  })
  await updateLead(
    db,
    accountId,
    lead.id,
    { auto_message_status: 'sent', auto_message_id: messageId, auto_message_error: null, auto_message_at: nowIso },
    false,
  )
  input.context.lead_auto_message = 'sent'
  return t('sentDetail', { id: wamid })
}

const SYNCED = new Set(['sent', 'delivered', 'read', 'failed'])

/**
 * Mirror a WhatsApp status update onto the leads (and ledger rows) whose
 * auto-message it is. `messageIds` are rows the status sync just advanced,
 * so the order sent → delivered → read is already enforced. Never throws.
 */
export async function syncLeadAutoMessageStatus(
  db: DbClient,
  accountId: string,
  messageIds: string[],
  status: string,
  failure: { code: number; title: string; details: string | null } | null,
): Promise<void> {
  if (!messageIds.length || !SYNCED.has(status)) return
  try {
    const why = status === 'failed' ? explainSendError(failure ?? {}) : null
    const leadPatch: Record<string, unknown> = { auto_message_status: status }
    const ledgerPatch: Record<string, unknown> = { status }
    if (why) {
      leadPatch.auto_message_error = why.summary
      ledgerPatch.error = why.summary
      ledgerPatch.error_code = why.code
    }
    const [leads, ledger] = await Promise.all([
      db.from('meta_leads').update(leadPatch).eq('account_id', accountId).in('auto_message_id', messageIds),
      db.from('meta_lead_auto_messages').update(ledgerPatch).eq('account_id', accountId).in('message_id', messageIds),
    ])
    if (leads.error) console.warn('[lead-auto-message] lead status sync failed:', leads.error.message)
    if (ledger.error) console.warn('[lead-auto-message] ledger status sync failed:', ledger.error.message)
  } catch (err) {
    console.warn('[lead-auto-message] status sync failed:', err instanceof Error ? err.message : err)
  }
}

/** Has the run's lead replied on WhatsApp (for the `lead_replied` condition)? */
export async function leadHasReplied(db: DbClient, accountId: string, leadId: string | undefined): Promise<boolean> {
  if (!leadId) return false
  const { data } = await db.from('meta_leads').select('replied_at').eq('account_id', accountId).eq('id', leadId).maybeSingle()
  return Boolean((data as { replied_at: string | null } | null)?.replied_at)
}

interface StepNode {
  step_type: string
  step_config: Record<string, unknown>
  branches?: { yes?: StepNode[]; no?: StepNode[] }
}

function templateSteps(steps: StepNode[], prefix = ''): { path: string; name: string; language: string | null }[] {
  const out: { path: string; name: string; language: string | null }[] = []
  steps.forEach((s, i) => {
    const path = `${prefix}steps[${i}]`
    if (s.step_type === 'send_template' && typeof s.step_config?.template_name === 'string' && s.step_config.template_name) {
      out.push({ path, name: s.step_config.template_name, language: (s.step_config.language as string) || null })
    }
    if (s.branches?.yes) out.push(...templateSteps(s.branches.yes, `${path}.yes.`))
    if (s.branches?.no) out.push(...templateSteps(s.branches.no, `${path}.no.`))
  })
  return out
}

/**
 * Guard rails for switching a lead rule on: WhatsApp must be connected and
 * every template it sends must be APPROVED. A form rule gets the same
 * checks when it sends anything, plus its forms' (formRuleActivationIssues).
 * Other triggers: no checks.
 */
export async function leadRuleActivationIssues(
  db: DbClient,
  accountId: string,
  triggerType: string,
  steps: StepNode[],
  triggerConfig: unknown = {},
): Promise<{ path: string; message: string }[]> {
  if (triggerType !== 'meta_lead_received' && triggerType !== 'form_submitted') return []
  if (triggerType === 'form_submitted' && !sendsWhatsApp(steps)) return []
  const tv = getT('Validation.automations')
  const issues: { path: string; message: string }[] = []
  if (triggerType === 'form_submitted') issues.push(...(await formRuleActivationIssues(db, accountId, triggerConfig, steps)))
  const { data: config } = await db.from('whatsapp_config').select('id').eq('account_id', accountId).maybeSingle()
  if (!config) issues.push({ path: 'trigger', message: tv('leadWhatsAppNotConnected') })
  for (const s of templateSteps(Array.isArray(steps) ? steps : [])) {
    const { row } = await resolveTemplateRow(db, accountId, s.name, s.language)
    if (!row || row.status !== 'APPROVED') {
      issues.push({ path: `${s.path}.template_name`, message: tv('leadTemplateNotApproved', { name: s.name }) })
    }
  }
  return issues
}
