import { beforeEach, describe, expect, it } from 'vitest'
import { makeFakeDb, type FakeDb } from '@/lib/meta/testing/fake-db'
import type { DbClient } from '@/lib/db/types'
import { formRuleActivationIssues, formVarsForRun, hasWhatsAppConsent, responseAnswersForTrigger, sendsWhatsApp } from './form-automation'
import { toAutomationFormOption } from './automation-options'
import { formsConsentContext } from './publish-context'
import type { FormSchema } from './schema'

const F1 = '11111111-1111-4111-8111-111111111111'
const F2 = '22222222-2222-4222-8222-222222222222'
const GONE = '33333333-3333-4333-8333-333333333333'

const SCHEMA: FormSchema = {
  sections: [
    {
      id: 's1',
      title: '',
      fields: [
        { id: 'name1', type: 'short_text', label: 'Your name', maps_to: 'name' },
        {
          id: 'course',
          type: 'dropdown',
          label: 'Course',
          options: [
            { id: 'py', label: 'Python' },
            { id: 'js', label: 'JavaScript' },
          ],
        },
        { id: 'cv', type: 'file_upload', label: 'CV', file: { kinds: ['pdf'], maxSizeMb: 5, maxFiles: 1 } },
        { id: 'ok', type: 'consent', label: 'WhatsApp me', whatsapp: true },
      ],
    },
  ],
}
const NO_CONSENT: FormSchema = { sections: [{ id: 's1', title: '', fields: [SCHEMA.sections[0].fields[0]] }] }

let fake: FakeDb
const db = () => fake.db as unknown as DbClient

beforeEach(() => {
  fake = makeFakeDb({
    forms: [
      { id: F1, account_id: 'A', title: 'Course enquiry', status: 'published', settings: {}, schema: SCHEMA, published_schema: SCHEMA, deleted_at: null },
      { id: F2, account_id: 'A', title: 'Feedback', status: 'draft', settings: { create_lead: false }, schema: NO_CONSENT, published_schema: null, deleted_at: null },
      { id: GONE, account_id: 'B', title: 'Other workspace', status: 'published', settings: {}, schema: SCHEMA, published_schema: SCHEMA, deleted_at: null },
    ],
    form_responses: [
      {
        id: 'resp-1',
        account_id: 'A',
        form_id: F1,
        name: 'Asha Rao',
        answers: { name1: 'Asha Rao', course: 'py', cv: ['cv.pdf'], ok: true },
        schema_snapshot: SCHEMA,
      },
    ],
    automations: [],
    automation_steps: [],
  })
})

const templateStep = { step_type: 'send_template', step_config: { template_name: 'thanks' } }

describe('formVarsForRun', () => {
  it('gives form.title, first_name and answers as people read them (no files)', async () => {
    expect(await formVarsForRun(db(), 'A', 'resp-1')).toEqual({
      'form.title': 'Course enquiry',
      first_name: 'Asha',
      'answer.name1': 'Asha Rao',
      'answer.course': 'Python',
      'answer.ok': 'Yes',
    })
  })

  it('is null without a response, or for another workspace', async () => {
    expect(await formVarsForRun(db(), 'A', undefined)).toBeNull()
    expect(await formVarsForRun(db(), 'B', 'resp-1')).toBeNull()
  })
})

describe('responseAnswersForTrigger', () => {
  it('reads the stored answers in the run’s workspace only', async () => {
    expect(await responseAnswersForTrigger(db(), 'A', 'resp-1')).toMatchObject({ course: 'py' })
    expect(await responseAnswersForTrigger(db(), 'B', 'resp-1')).toBeNull()
    expect(await responseAnswersForTrigger(db(), 'A', undefined)).toBeNull()
  })
})

describe('sendsWhatsApp / hasWhatsAppConsent', () => {
  it('looks into condition branches', () => {
    expect(sendsWhatsApp([{ step_type: 'add_tag', step_config: {} }])).toBe(false)
    expect(sendsWhatsApp([{ step_type: 'condition', step_config: {}, branches: { no: [templateStep] } }])).toBe(true)
  })
  it('needs a consent question marked as the WhatsApp opt-in', () => {
    expect(hasWhatsAppConsent({ schema: SCHEMA, published_schema: null })).toBe(true)
    expect(hasWhatsAppConsent({ schema: SCHEMA, published_schema: NO_CONSENT })).toBe(false)
  })
})

describe('formRuleActivationIssues', () => {
  it('nothing to check for rules that send nothing or pick no form', async () => {
    expect(await formRuleActivationIssues(db(), 'A', { form_ids: [F2] }, [{ step_type: 'add_tag', step_config: {} }])).toEqual([])
    expect(await formRuleActivationIssues(db(), 'A', {}, [templateStep])).toEqual([])
  })

  it('every picked form must exist here, create leads and (with consent on) have an opt-in', async () => {
    const issues = await formRuleActivationIssues(db(), 'A', { form_ids: [F1, F2, GONE] }, [templateStep])
    expect(issues.map((i) => i.message)).toEqual([
      expect.stringContaining('“Feedback” doesn’t create leads'),
      expect.stringContaining('“Feedback” has no WhatsApp opt-in box'),
      expect.stringContaining('no longer exists'),
    ])
    const noConsentNeeded = await formRuleActivationIssues(db(), 'A', { form_ids: [F2], require_consent: false }, [templateStep])
    expect(noConsentNeeded).toHaveLength(1)
  })
})

describe('formsConsentContext', () => {
  const rule = (id: string, trigger_config: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
    id,
    account_id: 'A',
    trigger_type: 'form_submitted',
    is_active: true,
    trigger_config,
    ...extra,
  })

  it('asks for consent when an active rule names the form, needs consent and sends messages', async () => {
    fake.tables.automations.push(rule('a1', { form_ids: [F1] }))
    expect(await formsConsentContext(db(), 'A', F1)).toEqual({})
    fake.tables.automation_steps.push({ automation_id: 'a1', step_type: 'send_template' })
    expect(await formsConsentContext(db(), 'A', F1)).toEqual({ needsConsent: true })
    expect(await formsConsentContext(db(), 'A', F2)).toEqual({})
  })

  it('ignores paused rules, "any form" rules and rules without consent', async () => {
    fake.tables.automations.push(
      rule('a1', { form_ids: [F1] }, { is_active: false }),
      rule('a2', {}),
      rule('a3', { form_ids: [F1], require_consent: false }),
    )
    for (const id of ['a1', 'a2', 'a3']) fake.tables.automation_steps.push({ automation_id: id, step_type: 'send_template' })
    expect(await formsConsentContext(db(), 'A', F1)).toEqual({})
  })
})

describe('toAutomationFormOption', () => {
  it('lists the live questions with options, never file uploads', () => {
    const option = toAutomationFormOption(fake.tables.forms[0] as never)
    expect(option).toMatchObject({ id: F1, title: 'Course enquiry', createLead: true, hasConsent: true })
    expect(option.fields.map((f) => f.id)).toEqual(['name1', 'course', 'ok'])
    expect(option.fields[1].options).toEqual([
      { id: 'py', label: 'Python' },
      { id: 'js', label: 'JavaScript' },
    ])
    expect(toAutomationFormOption(fake.tables.forms[1] as never)).toMatchObject({ createLead: false, hasConsent: false })
  })
})
