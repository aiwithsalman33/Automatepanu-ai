import type { DbClient } from '@/lib/db/types'
import { parseFormTriggerConfig } from './form-trigger-config'
import type { PublishContext } from './schema'

const SEND_STEPS = ['send_message', 'send_buttons', 'send_list', 'send_template']

/**
 * What else Publish must check for this form, beyond the form itself:
 * whether an active `form_submitted` automation that names this form,
 * asks for consent and sends WhatsApp messages runs on its responses. If
 * one does, the form needs a WhatsApp consent box. Rules for "any form"
 * don't count (they skip responses without consent, with the reason).
 */
export async function formsConsentContext(db: DbClient, accountId: string, formId: string): Promise<PublishContext> {
  const { data: rules, error } = await db
    .from('automations')
    .select('id, trigger_config')
    .eq('account_id', accountId)
    .eq('trigger_type', 'form_submitted')
    .eq('is_active', true)
  if (error) throw new Error(error.message)
  const ids = ((rules ?? []) as { id: string; trigger_config: unknown }[])
    .filter((r) => {
      const cfg = parseFormTriggerConfig(r.trigger_config)
      return cfg.requireConsent && cfg.formIds.includes(formId.toLowerCase())
    })
    .map((r) => r.id)
  if (!ids.length) return {}
  const { data: steps, error: stepsError } = await db
    .from('automation_steps')
    .select('automation_id')
    .in('automation_id', ids)
    .in('step_type', SEND_STEPS)
    .limit(1)
  if (stepsError) throw new Error(stepsError.message)
  return (steps ?? []).length ? { needsConsent: true } : {}
}
