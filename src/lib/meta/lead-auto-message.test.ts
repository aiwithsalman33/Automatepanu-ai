import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/automations/meta-send', () => ({ engineSendTemplate: vi.fn() }))

import type { DbClient } from '@/lib/db/types'
import { RetryStepLater, StopRun } from '@/lib/automations/run-signals'
import {
  LEAD_RETRY_BACKOFF_MS,
  leadHasReplied,
  leadRuleActivationIssues,
  sendLeadTemplate,
  syncLeadAutoMessageStatus,
  type LeadSendInput,
} from './lead-auto-message'
import { makeFakeDb, type Tables } from './testing/fake-db'

const NOW = new Date('2026-12-03T10:00:00.000Z')
let tables: Tables
let db: DbClient
let send: ReturnType<typeof vi.fn>

function lead(overrides: Record<string, unknown> = {}) {
  return {
    id: 'lead-1',
    account_id: 'A',
    contact_id: 'c1',
    phone: '+919876543210',
    full_name: 'Priya Sharma',
    email: 'priya@example.com',
    city: 'Bengaluru',
    company: null,
    page_id: '111',
    form_id: '222',
    campaign_name: 'Modular Kitchen',
    adset_name: null,
    ad_name: null,
    whatsapp_consent: true,
    consent_responses: { responses: [{ checkbox_key: 'wa', is_checked: '1' }], received_at: '2026-12-03T09:59:00.000Z' },
    auto_message_status: null,
    replied_at: null,
    ...overrides,
  }
}

beforeEach(() => {
  const fake = makeFakeDb({
    meta_leads: [lead(), lead({ id: 'lead-B', account_id: 'B' })],
    meta_lead_forms: [{ account_id: 'A', form_id: '222', name: 'Kitchen enquiry' }],
    meta_pages: [{ account_id: 'A', page_id: '111', name: 'Sharma Interiors' }],
    message_templates: [
      {
        id: 't1',
        account_id: 'A',
        name: 'lead_welcome',
        user_id: 'u1',
        language: 'en_US',
        status: 'APPROVED',
        category: 'Marketing',
        body_text: 'Hi {{1}}, thanks for your {{2}} enquiry!',
        header_type: null,
      },
      { id: 't2', account_id: 'A', user_id: 'u1', name: 'draft_one', language: 'en_US', status: 'PENDING', body_text: 'Hi', header_type: null },
    ],
    conversations: [{ id: 'conv-1', account_id: 'A', contact_id: 'c1', created_at: '2026-12-01T00:00:00.000Z' }],
    messages: [{ id: 'msg-1', conversation_id: 'conv-1', message_id: 'wamid.OK' }],
    meta_lead_auto_messages: [],
    whatsapp_config: [{ id: 'wc', account_id: 'A' }],
  })
  tables = fake.tables
  db = fake.db
  send = vi.fn().mockResolvedValue({ whatsapp_message_id: 'wamid.OK' })
})

function input(overrides: Partial<LeadSendInput> = {}, triggerConfig: Record<string, unknown> = {}): LeadSendInput {
  return {
    db,
    automation: { id: 'auto-1', account_id: 'A', user_id: 'u1', trigger_config: triggerConfig },
    contactId: 'c1',
    context: { lead_id: 'lead-1' },
    step: {
      template_name: 'lead_welcome',
      language: 'en_US',
      variables: { '1': '{{lead.first_name | there}}', '2': '{{form.name}}' },
    },
    now: NOW,
    send: send as unknown as LeadSendInput['send'],
    ...overrides,
  }
}

const theLead = () => tables.meta_leads.find((l) => l.id === 'lead-1')!
const ledger = () => tables.meta_lead_auto_messages

describe('sendLeadTemplate', () => {
  it('sends the template with lead values and records it', async () => {
    const run = input()
    const detail = await sendLeadTemplate(run)
    expect(detail).toContain('wamid.OK')
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        accountId: 'A',
        conversationId: 'conv-1',
        contactId: 'c1',
        templateName: 'lead_welcome',
        params: ['Priya', 'Kitchen enquiry'],
      }),
    )
    expect(ledger()).toHaveLength(1)
    expect(ledger()[0]).toMatchObject({
      lead_id: 'lead-1',
      automation_id: 'auto-1',
      status: 'sent',
      attempts: 1,
      message_id: 'msg-1',
      wamid: 'wamid.OK',
    })
    expect(ledger()[0].consent_proof).toMatchObject({ required: true, whatsapp_consent: true, received_at: '2026-12-03T09:59:00.000Z' })
    expect(theLead()).toMatchObject({ auto_message_status: 'sent', auto_message_id: 'msg-1', auto_message_error: null })
    expect(run.context).toMatchObject({ conversation_id: 'conv-1', lead_auto_message: 'sent' })
  })

  it('a website-form lead: form tokens, answers and the exact consent wording', async () => {
    const FORM = '11111111-1111-4111-8111-111111111111'
    tables.meta_leads.push(
      lead({
        id: 'lead-F',
        page_id: null,
        form_id: null,
        campaign_name: 'Course enquiry',
        full_name: 'Asha Rao',
        consent_responses: { source: 'website_form', text: 'WhatsApp me about my course.', consented: true, received_at: '2026-12-03T09:58:00.000Z' },
      }),
    )
    tables.forms = [{ id: FORM, account_id: 'A', title: 'Course enquiry' }]
    tables.form_responses = [
      {
        id: 'resp-1',
        account_id: 'A',
        form_id: FORM,
        name: 'Asha Rao',
        answers: { course: 'py' },
        schema_snapshot: {
          sections: [{ id: 's1', title: '', fields: [{ id: 'course', type: 'dropdown', label: 'Course', options: [{ id: 'py', label: 'Python' }] }] }],
        },
      },
    ]
    await sendLeadTemplate(
      input({
        context: { lead_id: 'lead-F', form_response_id: 'resp-1' },
        step: { template_name: 'lead_welcome', language: 'en_US', variables: { '1': '{{first_name | there}}', '2': '{{answer.course}} ({{form.title}})' } },
      }),
    )
    expect(send.mock.calls[0][0].params).toEqual(['Asha', 'Python (Course enquiry)'])
    expect(ledger()[0].consent_proof).toMatchObject({ whatsapp_consent: true, text: 'WhatsApp me about my course.' })
  })

  it('uses the fallback when the lead has no name', async () => {
    theLead().full_name = null
    await sendLeadTemplate(input())
    expect(send.mock.calls[0][0].params).toEqual(['there', 'Kitchen enquiry'])
  })

  it('a second run of the same rule for the same lead stops without sending', async () => {
    await sendLeadTemplate(input())
    await expect(sendLeadTemplate(input())).rejects.toBeInstanceOf(StopRun)
    expect(send).toHaveBeenCalledTimes(1)
    expect(ledger()).toHaveLength(1)
  })

  it('skips a lead without consent, with the reason and the proof', async () => {
    theLead().whatsapp_consent = false
    await expect(sendLeadTemplate(input())).rejects.toBeInstanceOf(StopRun)
    expect(send).not.toHaveBeenCalled()
    expect(theLead().auto_message_status).toBe('skipped')
    expect(theLead().auto_message_error).toMatch(/didn’t tick/)
    expect(ledger()[0]).toMatchObject({ status: 'skipped' })
    expect(ledger()[0].consent_proof).toMatchObject({ required: true, whatsapp_consent: false })
  })

  it('a form without a consent question is skipped too, unless the rule allows it', async () => {
    theLead().whatsapp_consent = null
    await expect(sendLeadTemplate(input())).rejects.toThrow(/no WhatsApp consent checkbox/)
    tables.meta_lead_auto_messages = []
    theLead().auto_message_status = null
    await expect(sendLeadTemplate(input({}, { require_consent: false }))).resolves.toContain('wamid.OK')
  })

  it('skips a lead without a phone', async () => {
    theLead().phone = null
    await expect(sendLeadTemplate(input())).rejects.toThrow(/no valid phone/)
    expect(send).not.toHaveBeenCalled()
  })

  it('skips a number that already got an auto-message within the window', async () => {
    tables.meta_lead_auto_messages.push({
      id: 'old',
      account_id: 'A',
      lead_id: 'lead-0',
      automation_id: 'auto-2',
      phone: '+919876543210',
      status: 'delivered',
      attempts: 1,
      created_at: '2026-12-03T00:00:00.000Z',
    })
    await expect(sendLeadTemplate(input())).rejects.toThrow(/last 24 h/)
    expect(send).not.toHaveBeenCalled()
  })

  it('ignores older messages, failed ones and other workspaces when deduping', async () => {
    const base = { lead_id: 'lead-0', automation_id: 'auto-2', phone: '+919876543210', attempts: 1 }
    tables.meta_lead_auto_messages.push(
      { id: 'o1', account_id: 'A', status: 'sent', created_at: '2026-12-01T00:00:00.000Z', ...base },
      { id: 'o2', account_id: 'A', status: 'failed', created_at: '2026-12-03T09:00:00.000Z', ...base },
      { id: 'o3', account_id: 'B', status: 'sent', created_at: '2026-12-03T09:00:00.000Z', ...base },
    )
    await expect(sendLeadTemplate(input())).resolves.toContain('wamid.OK')
  })

  it('fails when the template isn’t approved', async () => {
    await expect(sendLeadTemplate(input({ step: { template_name: 'draft_one', language: 'en_US' } }))).rejects.toThrow(
      /isn’t approved/,
    )
    expect(send).not.toHaveBeenCalled()
    expect(theLead().auto_message_status).toBe('failed')
  })

  it('fails when a variable has no value and no fallback', async () => {
    tables.meta_lead_forms = []
    await expect(sendLeadTemplate(input())).rejects.toThrow(/\{\{2\}\} has no value/)
    expect(send).not.toHaveBeenCalled()
  })

  it('retries a transient Meta error with backoff', async () => {
    send.mockRejectedValueOnce(Object.assign(new Error('Service temporarily unavailable'), { code: 131000 }))
    const err = await sendLeadTemplate(input()).catch((e) => e)
    expect(err).toBeInstanceOf(RetryStepLater)
    expect((err as RetryStepLater).delayMs).toBe(LEAD_RETRY_BACKOFF_MS[0])
    expect(ledger()[0]).toMatchObject({ status: 'pending', attempts: 1, error_code: 131000 })
    expect(theLead().auto_message_status).toBe('pending')

    // The resumed run reuses the pending row and sends.
    await expect(sendLeadTemplate(input())).resolves.toContain('wamid.OK')
    expect(ledger()).toHaveLength(1)
    expect(ledger()[0]).toMatchObject({ status: 'sent', attempts: 2 })
  })

  it('gives up after the last attempt', async () => {
    tables.meta_lead_auto_messages.push({
      id: 'l1', account_id: 'A', lead_id: 'lead-1', automation_id: 'auto-1', phone: '+919876543210', status: 'pending', attempts: 3,
    })
    send.mockRejectedValueOnce(Object.assign(new Error('Too many'), { code: 130429 }))
    await expect(sendLeadTemplate(input())).rejects.not.toBeInstanceOf(RetryStepLater)
    expect(ledger()[0]).toMatchObject({ status: 'failed', attempts: 4 })
  })

  it('never retries a hard failure and explains it', async () => {
    send.mockRejectedValueOnce(Object.assign(new Error('Message undeliverable'), { code: 131026 }))
    const err = await sendLeadTemplate(input()).catch((e) => e)
    expect(err).not.toBeInstanceOf(RetryStepLater)
    expect(String(err.message)).toMatch(/isn’t on WhatsApp.*\(131026\)/)
    expect(ledger()[0]).toMatchObject({ status: 'failed', error_code: 131026 })
    expect(theLead().auto_message_status).toBe('failed')
  })

  it('never reads another workspace’s lead', async () => {
    await expect(sendLeadTemplate(input({ context: { lead_id: 'lead-B' } }))).rejects.toThrow(/no longer exists/)
  })
})

describe('syncLeadAutoMessageStatus', () => {
  beforeEach(async () => {
    await sendLeadTemplate(input())
  })

  it('moves the lead and the ledger to delivered / read', async () => {
    await syncLeadAutoMessageStatus(db, 'A', ['msg-1'], 'delivered', null)
    expect(theLead().auto_message_status).toBe('delivered')
    expect(ledger()[0].status).toBe('delivered')
    await syncLeadAutoMessageStatus(db, 'A', ['msg-1'], 'read', null)
    expect(theLead().auto_message_status).toBe('read')
  })

  it('explains a failed status', async () => {
    await syncLeadAutoMessageStatus(db, 'A', ['msg-1'], 'failed', { code: 131049, title: 'x', details: null })
    expect(theLead()).toMatchObject({ auto_message_status: 'failed' })
    expect(theLead().auto_message_error).toMatch(/\(131049\)/)
    expect(ledger()[0]).toMatchObject({ status: 'failed', error_code: 131049 })
  })

  it('only touches the given workspace and ignores other statuses', async () => {
    await syncLeadAutoMessageStatus(db, 'B', ['msg-1'], 'read', null)
    await syncLeadAutoMessageStatus(db, 'A', ['msg-1'], 'pending', null)
    expect(theLead().auto_message_status).toBe('sent')
  })

  it('never throws', async () => {
    const broken = { from: () => { throw new Error('down') } } as unknown as DbClient
    await expect(syncLeadAutoMessageStatus(broken, 'A', ['x'], 'read', null)).resolves.toBeUndefined()
  })
})

describe('leadHasReplied', () => {
  it('reads replied_at on the run’s lead', async () => {
    expect(await leadHasReplied(db, 'A', 'lead-1')).toBe(false)
    theLead().replied_at = NOW.toISOString()
    expect(await leadHasReplied(db, 'A', 'lead-1')).toBe(true)
    expect(await leadHasReplied(db, 'B', 'lead-1')).toBe(false)
    expect(await leadHasReplied(db, 'A', undefined)).toBe(false)
  })
})

describe('leadRuleActivationIssues', () => {
  const steps = [
    { step_type: 'send_template', step_config: { template_name: 'lead_welcome', language: 'en_US' } },
    {
      step_type: 'condition',
      step_config: { subject: 'lead_replied' },
      branches: { yes: [], no: [{ step_type: 'send_template', step_config: { template_name: 'draft_one', language: 'en_US' } }] },
    },
  ]

  it('ignores other triggers', async () => {
    expect(await leadRuleActivationIssues(db, 'A', 'new_message_received', steps)).toEqual([])
  })

  it('needs approved templates, in branches too', async () => {
    expect(await leadRuleActivationIssues(db, 'A', 'meta_lead_received', steps)).toEqual([
      { path: 'steps[1].no.steps[0].template_name', message: expect.stringContaining('draft_one') },
    ])
  })

  it('form rules: no checks when nothing is sent; otherwise the forms are checked too', async () => {
    const FORM = '11111111-1111-4111-8111-111111111111'
    tables.forms = [{ id: FORM, account_id: 'A', title: 'Feedback', settings: { create_lead: false }, schema: { sections: [] }, published_schema: null, deleted_at: null }]
    const tagOnly = [{ step_type: 'add_tag', step_config: { tag_id: 't' } }]
    tables.whatsapp_config = []
    expect(await leadRuleActivationIssues(db, 'A', 'form_submitted', tagOnly, { form_ids: [FORM] })).toEqual([])
    const issues = await leadRuleActivationIssues(db, 'A', 'form_submitted', steps.slice(0, 1), { form_ids: [FORM] })
    expect(issues.map((i) => i.path)).toEqual(['trigger.form_ids', 'trigger.form_ids', 'trigger'])
  })

  it('needs WhatsApp connected', async () => {
    tables.whatsapp_config = []
    const issues = await leadRuleActivationIssues(db, 'A', 'meta_lead_received', steps.slice(0, 1))
    expect(issues).toEqual([{ path: 'trigger', message: expect.stringMatching(/Connect WhatsApp/) }])
  })
})
