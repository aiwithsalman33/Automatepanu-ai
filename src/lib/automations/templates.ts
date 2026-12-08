import type {
  AutomationStepConfig,
  AutomationStepType,
  AutomationTriggerConfig,
  AutomationTriggerType,
} from '@/types'
import { getT } from '@/lib/i18n/translate'

export type TemplateSlug =
  | 'welcome_message'
  | 'out_of_office'
  | 'lead_qualifier'
  | 'follow_up_reminder'
  | 'welcome_meta_leads'
  | 'thank_form_submitters'
  | 'form_follow_up_no_reply'

export interface TemplateStepSeed {
  step_type: AutomationStepType
  step_config: AutomationStepConfig
  branch?: 'yes' | 'no' | null
  /** Index (within this seed list) of the Condition parent, if nested. */
  parent_index?: number | null
}

export interface AutomationTemplateDefinition {
  slug: TemplateSlug
  name: string
  description: string
  trigger_type: AutomationTriggerType
  trigger_config: AutomationTriggerConfig
  steps: TemplateStepSeed[]
}

const t = getT('StarterAutomations')

/** Tag the "Welcome new Meta leads" recipe puts on leads that never replied. */
export const LEAD_NO_REPLY_TAG = 'lead-no-reply'
/** Tags the website-form recipes put on people they messaged / who never replied. */
export const FORM_THANKED_TAG = 'form-thanked'
export const FORM_NO_REPLY_TAG = 'form-no-reply'

/**
 * Website-form rules start like Meta lead rules: only people who ticked the
 * form's WhatsApp consent box, a number messaged in the last 24 h skipped.
 */
const FORM_RULE_DEFAULTS = { form_ids: [], require_consent: true, delay_minutes: 0, dedupe_hours: 24, business_hours: null }

/** The first message after a form: an approved template, greeting by first name. */
const FORM_FIRST_TEMPLATE: TemplateStepSeed = {
  step_type: 'send_template',
  step_config: {
    template_name: '',
    language: 'en_US',
    variables: { '1': '{{first_name | there}}', '2': '{{form.title}}' },
  },
}

/** Comma-separated keyword list from the catalogue → trimmed array. */
function keywords(key: string): string[] {
  return t(key)
    .split(',')
    .map((k) => k.trim())
    .filter(Boolean)
}

export const AUTOMATION_TEMPLATES: Record<TemplateSlug, AutomationTemplateDefinition> = {
  welcome_message: {
    slug: 'welcome_message',
    name: t('welcome_message.name'),
    description: t('welcome_message.description'),
    // first_inbound_message (added in PR #33) catches both brand-new
    // contacts AND manually-added/imported contacts on their first-ever
    // reply, which is what a user setting up a "welcome" automation
    // almost always wants. new_contact_created would miss the
    // manually-imported case.
    trigger_type: 'first_inbound_message',
    trigger_config: {},
    steps: [
      {
        step_type: 'send_message',
        step_config: {
          text: t('welcome_message.text'),
        },
      },
      {
        step_type: 'add_tag',
        step_config: { tag_id: '' },
      },
    ],
  },
  out_of_office: {
    slug: 'out_of_office',
    name: t('out_of_office.name'),
    description: t('out_of_office.description'),
    trigger_type: 'new_message_received',
    trigger_config: {},
    steps: [
      {
        step_type: 'condition',
        step_config: {
          subject: 'time_of_day',
          operand: '18:00-09:00',
        },
      },
      {
        step_type: 'send_message',
        step_config: {
          text: t('out_of_office.text'),
        },
        parent_index: 0,
        branch: 'yes',
      },
    ],
  },
  lead_qualifier: {
    slug: 'lead_qualifier',
    name: t('lead_qualifier.name'),
    description: t('lead_qualifier.description'),
    trigger_type: 'keyword_match',
    trigger_config: {
      keywords: keywords('lead_qualifier.keywords'),
      match_type: 'contains',
    },
    steps: [
      {
        step_type: 'send_message',
        step_config: {
          text: t('lead_qualifier.text'),
        },
      },
      {
        step_type: 'wait',
        step_config: { amount: 10, unit: 'minutes' },
      },
      {
        step_type: 'assign_conversation',
        step_config: { mode: 'round_robin' },
      },
    ],
  },
  follow_up_reminder: {
    slug: 'follow_up_reminder',
    name: t('follow_up_reminder.name'),
    description: t('follow_up_reminder.description'),
    trigger_type: 'new_message_received',
    trigger_config: {},
    steps: [
      {
        step_type: 'wait',
        step_config: { amount: 1, unit: 'days' },
      },
      {
        step_type: 'send_message',
        step_config: {
          text: t('follow_up_reminder.text'),
        },
      },
    ],
  },
  welcome_meta_leads: {
    slug: 'welcome_meta_leads',
    name: t('welcome_meta_leads.name'),
    description: t('welcome_meta_leads.description'),
    // Every new lead from Meta Lead Ads, any Page / form / campaign. Only
    // leads who ticked the WhatsApp opt-in are messaged; a number that got
    // an auto-message in the last 24 h is skipped.
    trigger_type: 'meta_lead_received',
    trigger_config: { require_consent: true, delay_minutes: 0, dedupe_hours: 24, business_hours: null },
    steps: [
      {
        // The first message to a lead must be an approved template. The
        // person picks it in the builder; {{1}} greets by first name.
        step_type: 'send_template',
        step_config: {
          template_name: '',
          language: 'en_US',
          variables: { '1': '{{lead.first_name | there}}', '2': '{{form.name}}' },
        },
      },
      // Give the lead a few hours to answer (well inside WhatsApp's 24 h window).
      { step_type: 'wait', step_config: { amount: 4, unit: 'hours' } },
      { step_type: 'condition', step_config: { subject: 'lead_replied' } },
      // No reply: hand it to a person and tag it, so the team can follow up.
      { step_type: 'assign_conversation', step_config: { mode: 'round_robin' }, parent_index: 2, branch: 'no' },
      {
        step_type: 'add_tag',
        // tag_name: the new-automation page finds or creates this tag and
        // fills tag_id before the builder opens.
        step_config: { tag_id: '', tag_name: LEAD_NO_REPLY_TAG },
        parent_index: 2,
        branch: 'no',
      },
    ],
  },
  thank_form_submitters: {
    slug: 'thank_form_submitters',
    name: t('thank_form_submitters.name'),
    description: t('thank_form_submitters.description'),
    // Every response to any form (pick forms in the builder). The person
    // hasn't written to the business, so the first message is a template.
    trigger_type: 'form_submitted',
    trigger_config: { ...FORM_RULE_DEFAULTS },
    steps: [
      FORM_FIRST_TEMPLATE,
      { step_type: 'add_tag', step_config: { tag_id: '', tag_name: FORM_THANKED_TAG } },
      // Their reply lands with a teammate.
      { step_type: 'assign_conversation', step_config: { mode: 'round_robin' } },
    ],
  },
  form_follow_up_no_reply: {
    slug: 'form_follow_up_no_reply',
    name: t('form_follow_up_no_reply.name'),
    description: t('form_follow_up_no_reply.description'),
    trigger_type: 'form_submitted',
    trigger_config: { ...FORM_RULE_DEFAULTS },
    steps: [
      FORM_FIRST_TEMPLATE,
      { step_type: 'wait', step_config: { amount: 24, unit: 'hours' } },
      { step_type: 'condition', step_config: { subject: 'lead_replied' } },
      // No reply in 24 h: WhatsApp's window is closed, so the follow-up is a
      // template too (pick it in the builder), and the contact is tagged.
      {
        step_type: 'send_template',
        step_config: { template_name: '', language: 'en_US', variables: { '1': '{{first_name | there}}' } },
        parent_index: 2,
        branch: 'no',
      },
      { step_type: 'add_tag', step_config: { tag_id: '', tag_name: FORM_NO_REPLY_TAG }, parent_index: 2, branch: 'no' },
    ],
  },
}

export function getTemplate(slug: string): AutomationTemplateDefinition | null {
  return AUTOMATION_TEMPLATES[slug as TemplateSlug] ?? null
}
