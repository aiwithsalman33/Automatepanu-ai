import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DbClient } from '@/lib/db/types'
import { makeFakeDb, type Row, type Tables } from '@/lib/meta/testing/fake-db'

const h = vi.hoisted(() => ({
  runAutomations: vi.fn(),
  dispatch: vi.fn(),
  addTag: vi.fn(),
  send: vi.fn(),
}))
vi.mock('@/lib/automations/engine', () => ({ runAutomationsForTrigger: h.runAutomations }))
vi.mock('@/lib/webhooks/deliver', () => ({ dispatchWebhookEvent: h.dispatch }))
vi.mock('@/lib/contacts/tag-write', () => ({ addContactTagIfAbsent: h.addTag }))
vi.mock('@/lib/email/mailer', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/email/mailer')>()),
  mailer: () => ({ send: h.send }),
}))

import type { FormSchema } from './schema'
import { formTagName, ingestFormResponse, MAX_INGEST_ATTEMPTS } from './ingest-response'

let tables: Tables
let db: DbClient
const NOW = new Date('2026-12-08T10:00:00Z')
const FORM = 'form-1'
const OWNER = '11111111-1111-4111-8111-111111111111'
const AGENT = '22222222-2222-4222-8222-222222222222'
const VIEWER = '77777777-7777-4777-8777-777777777777'
const CF = '33333333-3333-4333-8333-333333333333'
const TAG = '44444444-4444-4444-8444-444444444444'
const FOREIGN_TAG = '55555555-5555-4555-8555-555555555555'

const SCHEMA: FormSchema = {
  sections: [
    {
      id: 's1',
      title: '',
      fields: [
        { id: 'name1', type: 'short_text', label: 'Name', maps_to: 'name' },
        { id: 'phone1', type: 'phone', label: 'Phone', maps_to: 'phone' },
        { id: 'email1', type: 'email', label: 'Email', maps_to: 'email' },
        { id: 'city1', type: 'short_text', label: 'City', maps_to: 'city' },
        { id: 'budget', type: 'short_text', label: 'Budget', maps_to: { custom_field_id: CF } },
        {
          id: 'course',
          type: 'dropdown',
          label: 'Course',
          options: [
            { id: 'py', label: 'Python' },
            { id: 'js', label: 'JavaScript' },
          ],
        },
        { id: 'ok', type: 'consent', label: 'WhatsApp me.', whatsapp: true },
      ],
    },
  ],
}

const response = (extra: Row = {}): Row => ({
  id: 'resp-1',
  account_id: 'A',
  form_id: FORM,
  status: 'new',
  ingested_at: null,
  ingest_attempts: 0,
  ingest_error: null,
  answers: { name1: 'Asha', phone1: '+91 98765 43210', email1: 'asha@example.com', city1: 'Chennai', budget: '₹2L', course: 'py', ok: true },
  schema_snapshot: SCHEMA,
  name: 'Asha',
  email: 'asha@example.com',
  phone: '+919876543210',
  phone_raw: null,
  whatsapp_consent: true,
  consent_text: 'WhatsApp me.',
  utm: { utm_source: 'ig' },
  reference: 'AB12CD34',
  submitted_at: '2026-12-08T09:59:00.000Z',
  ...extra,
})

const settings = (extra: Row = {}) => ({ default_tags: [TAG, FOREIGN_TAG], notify: { in_app: true, email: false, member_ids: [] }, ...extra })

beforeEach(() => {
  h.runAutomations.mockReset().mockResolvedValue(undefined)
  h.dispatch.mockReset().mockResolvedValue(undefined)
  h.addTag.mockReset().mockResolvedValue(true)
  h.send.mockReset().mockResolvedValue(undefined)
  const fake = makeFakeDb({
    forms: [{ id: FORM, account_id: 'A', title: 'Course enquiry', settings: settings(), created_by: AGENT }],
    form_responses: [response()],
    accounts: [{ id: 'A', owner_user_id: OWNER }],
    account_members: [
      { account_id: 'A', user_id: OWNER, account_role: 'owner', email: 'owner@acme.test' },
      { account_id: 'A', user_id: AGENT, account_role: 'agent', email: 'agent@acme.test' },
      { account_id: 'A', user_id: VIEWER, account_role: 'viewer', email: 'viewer@acme.test' },
    ],
    contacts: [],
    tags: [
      { id: TAG, account_id: 'A', name: 'vip' },
      { id: FOREIGN_TAG, account_id: 'B', name: 'theirs' },
    ],
    custom_fields: [{ id: CF, account_id: 'A' }],
    contact_custom_values: [],
    meta_leads: [],
    notifications: [],
  })
  tables = fake.tables
  db = fake.db as unknown as DbClient
})

const run = () => ingestFormResponse(db, 'A', 'resp-1', NOW)

describe('ingestFormResponse', () => {
  it('creates the contact and a website_form lead, then marks the response done', async () => {
    const r = await run()
    expect(r).toMatchObject({ status: 'done', leadCreated: true })
    expect(tables.contacts).toEqual([
      expect.objectContaining({ account_id: 'A', user_id: AGENT, phone: '+919876543210', name: 'Asha', email: 'asha@example.com' }),
    ])
    const [lead] = tables.meta_leads
    expect(lead).toMatchObject({
      account_id: 'A',
      source: 'website_form',
      leadgen_id: null,
      website_form_id: FORM,
      form_response_id: 'resp-1',
      created_time: '2026-12-08T09:59:00.000Z',
      full_name: 'Asha',
      phone: '+919876543210',
      city: 'Chennai',
      campaign_name: 'Course enquiry',
      contact_id: tables.contacts[0].id,
      contact_created: true,
      whatsapp_consent: true,
      assigned_to: null,
    })
    expect(lead.answers).toContainEqual({ key: 'course', label: 'Course', value: 'Python' })
    expect(lead.answers).toContainEqual({ key: 'ok', label: 'WhatsApp me.', value: 'Yes' })
    expect(lead.answers).toContainEqual({ key: 'budget', label: 'Budget', value: '₹2L', fieldId: CF })
    expect(tables.form_responses[0]).toMatchObject({
      contact_id: tables.contacts[0].id,
      lead_id: lead.id,
      ingested_at: NOW.toISOString(),
      ingest_attempts: 1,
      ingest_error: null,
    })
  })

  it('tags the contact, fills empty mapped custom fields and keeps foreign tags out', async () => {
    await run()
    const contactId = tables.contacts[0].id
    const names = tables.tags.filter((t) => t.account_id === 'A').map((t) => t.name)
    expect(names).toEqual(expect.arrayContaining(['website-form', 'form: Course enquiry', 'vip']))
    const tagged = h.addTag.mock.calls.map(([, input]) => (input as { tagId: string }).tagId)
    expect(tagged).toContain(TAG)
    expect(tagged).not.toContain(FOREIGN_TAG)
    expect(tables.contact_custom_values).toEqual([expect.objectContaining({ contact_id: contactId, custom_field_id: CF, value: '₹2L' })])
  })

  it('links an existing contact by phone without overwriting it', async () => {
    tables.contacts.push({ id: 'c-1', account_id: 'A', phone: '+91 98765 43210', phone_normalized: '919876543210', name: 'Asha R', email: null })
    const r = await run()
    expect(r).toMatchObject({ status: 'done', contactId: 'c-1' })
    expect(tables.contacts).toHaveLength(1)
    expect(tables.contacts[0]).toMatchObject({ name: 'Asha R', email: 'asha@example.com' })
    expect(tables.meta_leads[0]).toMatchObject({ contact_id: 'c-1', contact_created: false })
    // Not a new contact: only the form's own trigger fires.
    expect(h.runAutomations.mock.calls.map(([i]) => i.triggerType)).toEqual(['form_submitted'])
  })

  it('announces: automations for a new contact, notifications, form.submitted and lead.created', async () => {
    await run()
    expect(h.runAutomations).toHaveBeenCalledWith(
      expect.objectContaining({ triggerType: 'new_contact_created', context: expect.objectContaining({ website_form_id: FORM, form_response_id: 'resp-1' }) }),
    )
    expect(h.runAutomations).toHaveBeenCalledWith({
      accountId: 'A',
      triggerType: 'form_submitted',
      contactId: expect.any(String),
      context: { website_form_id: FORM, form_response_id: 'resp-1', lead_id: tables.meta_leads[0].id },
    })
    expect(tables.notifications.map((n) => n.user_id).sort()).toEqual([OWNER, AGENT])
    expect(tables.notifications[0]).toMatchObject({
      type: 'lead_received',
      title: 'Asha',
      body: 'Website form · Course enquiry',
      form_response_id: 'resp-1',
      lead_id: tables.meta_leads[0].id,
    })
    const events = h.dispatch.mock.calls.map(([, , e]) => e)
    expect(events).toEqual(['form.submitted', 'lead.created'])
    const submitted = h.dispatch.mock.calls[0][3] as Record<string, unknown>
    expect(submitted).toMatchObject({ form_id: FORM, response_id: 'resp-1', reference: 'AB12CD34', utm: { utm_source: 'ig' } })
    expect(h.send).not.toHaveBeenCalled()
  })

  it('without a lead: a form_response notification, no lead.created', async () => {
    tables.forms[0].settings = settings({ create_lead: false })
    const r = await run()
    expect(r).toMatchObject({ status: 'done', leadId: null, leadCreated: false })
    expect(tables.meta_leads).toHaveLength(0)
    expect(tables.notifications[0]).toMatchObject({ type: 'form_response', title: 'Course enquiry — Asha', form_response_id: 'resp-1' })
    expect(h.dispatch.mock.calls.map(([, , e]) => e)).toEqual(['form.submitted'])
  })

  it('notifies only the chosen members (never viewers), by email too when asked', async () => {
    tables.forms[0].settings = settings({ notify: { in_app: true, email: true, member_ids: [AGENT, VIEWER] } })
    await run()
    expect(tables.notifications.map((n) => n.user_id)).toEqual([AGENT])
    expect(h.send).toHaveBeenCalledTimes(1)
    const mail = h.send.mock.calls[0][0] as { to: string; subject: string; text: string }
    expect(mail.to).toBe('agent@acme.test')
    expect(mail.subject).toContain('Course enquiry')
    expect(mail.text).toContain('/forms/responses/resp-1')
    expect(mail.text).not.toContain('Python')
  })

  it('assigns to the form’s chosen teammate while they are still a member', async () => {
    tables.forms[0].settings = settings({ assign_to: '66666666-6666-4666-8666-666666666666' })
    await run()
    expect(tables.meta_leads[0].assigned_to).toBeNull()

    tables.form_responses[0] = response({ id: 'resp-1' })
    tables.meta_leads.length = 0
    tables.account_members.push({ account_id: 'A', user_id: '66666666-6666-4666-8666-666666666666', account_role: 'agent' })
    await run()
    expect(tables.meta_leads[0].assigned_to).toBe('66666666-6666-4666-8666-666666666666')
  })

  it('is idempotent: a second run does nothing', async () => {
    await run()
    h.dispatch.mockClear()
    expect(await run()).toEqual({ status: 'skipped', reason: 'done' })
    expect(tables.meta_leads).toHaveLength(1)
    expect(tables.notifications).toHaveLength(2)
    expect(h.dispatch).not.toHaveBeenCalled()
  })

  it('skips spam, missing responses, ones that gave up and ones another run claimed', async () => {
    tables.form_responses[0].status = 'spam'
    expect(await run()).toEqual({ status: 'skipped', reason: 'spam' })
    tables.form_responses[0].status = 'new'
    tables.form_responses[0].ingest_attempts = MAX_INGEST_ATTEMPTS
    expect(await run()).toEqual({ status: 'skipped', reason: 'gave_up' })
    expect(await ingestFormResponse(db, 'B', 'resp-1', NOW)).toEqual({ status: 'skipped', reason: 'missing' })

    // Another run bumps the counter between our read and our claim.
    tables.form_responses[0].ingest_attempts = 0
    const realFrom = db.from.bind(db)
    let reads = 0
    db.from = ((t: string) => {
      const b = realFrom(t as never) as unknown as { select: (...a: unknown[]) => unknown }
      // (A new object: the fake hands out its rows by reference.)
      if (t === 'form_responses' && reads++ === 1) tables.form_responses[0] = { ...tables.form_responses[0], ingest_attempts: 1 }
      return b
    }) as unknown as typeof db.from
    expect(await run()).toEqual({ status: 'skipped', reason: 'claimed' })
    expect(tables.meta_leads).toHaveLength(0)
  })

  it('refreshes the existing lead when the response is ingested again (replaced answers)', async () => {
    tables.meta_leads.push({ id: 'lead-old', account_id: 'A', form_response_id: 'resp-1', full_name: 'Old', source: 'website_form' })
    const realFrom = db.from.bind(db)
    db.from = ((t: string) => {
      const b = realFrom(t as never) as unknown as Record<string, unknown>
      if (t !== 'meta_leads') return b
      const insert = b.insert as (r: Row) => unknown
      b.insert = (r: Row) =>
        tables.meta_leads.some((l) => l.form_response_id === r.form_response_id)
          ? { select: () => ({ single: async () => ({ data: null, error: { code: '23505', message: 'duplicate' } }) }) }
          : insert(r)
      return b
    }) as unknown as typeof db.from
    const r = await run()
    expect(r).toMatchObject({ status: 'done', leadId: 'lead-old', leadCreated: false })
    expect(tables.meta_leads).toHaveLength(1)
    expect(tables.meta_leads[0]).toMatchObject({ full_name: 'Asha' })
    expect(h.dispatch.mock.calls.map(([, , e]) => e)).toEqual(['form.submitted'])
    expect(tables.notifications[0].type).toBe('form_response')
  })

  it('records a failure for the cron to retry', async () => {
    tables.forms.length = 0
    expect(await run()).toEqual({ status: 'failed', error: 'form_missing' })
    expect(tables.form_responses[0]).toMatchObject({ ingested_at: null, ingest_attempts: 1, ingest_error: 'form_missing' })
  })
})

describe('formTagName', () => {
  it('fits the tag length limit', () => {
    expect(formTagName('Contact us')).toBe('form: Contact us')
    expect(formTagName('x'.repeat(80))).toHaveLength(50)
  })
})
