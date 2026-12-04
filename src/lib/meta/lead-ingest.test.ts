import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DbClient } from '@/lib/db/server'
import { encrypt } from '@/lib/whatsapp/encryption'
import { MetaApiError } from './graph'
import { makeFakeDb, type Row, type Tables } from './testing/fake-db'

const h = vi.hoisted(() => ({
  fetchLead: vi.fn(),
  fetchForm: vi.fn(),
  runAutomations: vi.fn(),
  dispatch: vi.fn(),
  addTag: vi.fn(),
}))
vi.mock('@/lib/db/server', () => ({ serviceDb: () => fakeDb }))
vi.mock('./leads-graph', () => ({ fetchLead: h.fetchLead, fetchForm: h.fetchForm }))
vi.mock('@/lib/automations/engine', () => ({ runAutomationsForTrigger: h.runAutomations }))
vi.mock('@/lib/webhooks/deliver', () => ({ dispatchWebhookEvent: h.dispatch }))
vi.mock('@/lib/contacts/tag-write', () => ({ addContactTagIfAbsent: h.addTag }))

import { escapeLike, ingestLead } from './lead-ingest'

let tables: Tables
let fakeDb: DbClient
const NOW = new Date('2026-12-03T06:00:00Z')

const page = (accountId: string, pageId: string, extra: Row = {}): Row => ({
  id: `page-${accountId}-${pageId}`,
  account_id: accountId,
  page_id: pageId,
  name: 'Sharma Interiors',
  page_access_token: encrypt(`page-token-${accountId}`),
  is_selected: true,
  ...extra,
})

const metaLead = (id = '9001', fields: { name: string; values: string[] }[] = []) => ({
  id,
  created_time: '2026-12-03T05:58:00+0000',
  form_id: '700',
  campaign_id: '2385001',
  campaign_name: 'Modular Kitchen',
  ad_id: '55',
  platform: 'fb',
  field_data: fields.length
    ? fields
    : [
        { name: 'full_name', values: ['Priya Sharma'] },
        { name: 'phone_number', values: ['9876543210'] },
        { name: 'email', values: ['priya@example.com'] },
        { name: 'budget', values: ['5 lakh'] },
      ],
})

beforeEach(() => {
  const fake = makeFakeDb({
    meta_pages: [page('A', '111'), page('B', '222')],
    meta_connections: [{ account_id: 'A', status: 'connected', connected_by: 'admin-A' }],
    accounts: [{ id: 'A', owner_user_id: 'owner-A' }],
    account_members: [
      { account_id: 'A', user_id: 'owner-A', account_role: 'owner' },
      { account_id: 'A', user_id: 'agent-A', account_role: 'agent' },
      { account_id: 'A', user_id: 'viewer-A', account_role: 'viewer' },
      { account_id: 'B', user_id: 'owner-B', account_role: 'owner' },
    ],
    contacts: [],
    tags: [],
    meta_leads: [],
    meta_lead_events: [],
    meta_lead_forms: [],
    notifications: [],
  })
  tables = fake.tables
  fakeDb = fake.db
  for (const m of Object.values(h)) m.mockReset()
  h.runAutomations.mockResolvedValue(undefined)
  h.dispatch.mockResolvedValue(undefined)
  h.addTag.mockResolvedValue(true)
  h.fetchForm.mockResolvedValue({ id: '700', name: 'Kitchen enquiry', questions: [{ key: 'budget', label: 'Budget?', type: 'CUSTOM' }] })
})

const ingest = (extra: Partial<Parameters<typeof ingestLead>[0]> = {}) =>
  ingestLead({ accountId: 'A', pageId: '111', leadgenId: '9001', source: 'webhook', now: NOW, ...extra })

describe('ingestLead', () => {
  it('signs the Graph read with the workspace’s own app secret when it saved one', async () => {
    tables.meta_connections[0].app_secret = encrypt('c'.repeat(32))
    h.fetchLead.mockResolvedValue(metaLead())
    await ingest()
    expect(h.fetchLead).toHaveBeenCalledWith('9001', 'page-token-A', 'c'.repeat(32))
  })

  it('stores the lead, creates the contact and tells everyone', async () => {
    h.fetchLead.mockResolvedValue(metaLead())
    const out = await ingest()

    expect(out).toMatchObject({ status: 'created', contactCreated: true })
    expect(h.fetchLead).toHaveBeenCalledWith('9001', 'page-token-A', null)

    const [lead] = tables.meta_leads
    expect(lead).toMatchObject({
      account_id: 'A',
      leadgen_id: '9001',
      full_name: 'Priya Sharma',
      phone: '+919876543210',
      email: 'priya@example.com',
      campaign_name: 'Modular Kitchen',
      answers: [{ key: 'budget', label: 'Budget?', value: '5 lakh' }],
      contact_created: true,
      source: 'webhook',
      company: null,
      whatsapp_consent: null,
    })
    expect(tables.contacts).toEqual([
      expect.objectContaining({ account_id: 'A', user_id: 'admin-A', phone: '+919876543210', name: 'Priya Sharma' }),
    ])
    expect(tables.meta_lead_forms[0]).toMatchObject({ account_id: 'A', form_id: '700', name: 'Kitchen enquiry' })
    expect(tables.meta_lead_events[0]).toMatchObject({ status: 'processed', attempts: 1 })

    // Tags: meta-lead + the form name + the campaign name
    expect(tables.tags.map((t) => t.name)).toEqual(['meta-lead', 'Kitchen enquiry', 'Modular Kitchen'])
    expect(h.addTag).toHaveBeenCalledTimes(3)

    // new_contact_created (new contact) + meta_lead_received (every lead)
    expect(h.runAutomations.mock.calls.map((c) => c[0].triggerType)).toEqual(['new_contact_created', 'meta_lead_received'])
    expect(h.runAutomations.mock.calls[1][0]).toMatchObject({
      accountId: 'A',
      contactId: lead.contact_id,
      context: { lead_id: lead.id, form_id: '700', campaign_id: '2385001' },
    })

    // Notifications for owner + agent, not the viewer, not account B
    expect(tables.notifications.map((n) => n.user_id).sort()).toEqual(['agent-A', 'owner-A'])
    expect(tables.notifications[0]).toMatchObject({ type: 'lead_received', lead_id: lead.id, title: 'Priya Sharma' })

    expect(h.dispatch).toHaveBeenCalledWith(fakeDb, 'A', 'lead.created', expect.objectContaining({ lead_id: lead.id, phone: '+919876543210' }))
  })

  it('does nothing the second time (Meta retries, reconciler overlap)', async () => {
    h.fetchLead.mockResolvedValue(metaLead())
    await ingest()
    h.runAutomations.mockClear()
    h.dispatch.mockClear()

    expect(await ingest()).toEqual({ status: 'duplicate' })
    expect(await ingest({ source: 'reconcile' })).toEqual({ status: 'duplicate' })
    expect(tables.meta_leads).toHaveLength(1)
    expect(tables.notifications).toHaveLength(2)
    expect(h.fetchLead).toHaveBeenCalledTimes(1)
    expect(h.runAutomations).not.toHaveBeenCalled()
    expect(h.dispatch).not.toHaveBeenCalled()
  })

  it('links an existing contact by phone, fills blanks, and fires only meta_lead_received', async () => {
    tables.contacts.push({ id: 'c-1', account_id: 'A', phone: '+91 98765 43210', phone_normalized: '919876543210', name: 'Priya', email: null })
    h.fetchLead.mockResolvedValue(metaLead())
    const out = await ingest()
    expect(out).toMatchObject({ status: 'created', contactId: 'c-1', contactCreated: false })
    expect(tables.contacts).toHaveLength(1)
    expect(tables.contacts[0]).toMatchObject({ name: 'Priya', email: 'priya@example.com' })
    expect(h.runAutomations.mock.calls.map((c) => c[0].triggerType)).toEqual(['meta_lead_received'])
  })

  it('never links a contact from another workspace', async () => {
    tables.contacts.push({ id: 'c-B', account_id: 'B', phone: '+919876543210', phone_normalized: '919876543210', email: 'priya@example.com' })
    h.fetchLead.mockResolvedValue(metaLead())
    const out = await ingest()
    expect(out).toMatchObject({ status: 'created', contactCreated: true })
    expect(tables.meta_leads[0].contact_id).not.toBe('c-B')
  })

  it('keeps an email-only lead without making a contact', async () => {
    h.fetchLead.mockResolvedValue(metaLead('9002', [{ name: 'email', values: ['ravi@example.com'] }]))
    const out = await ingest({ leadgenId: '9002' })
    expect(out).toMatchObject({ status: 'created', contactId: null })
    expect(tables.contacts).toHaveLength(0)
    expect(h.runAutomations).not.toHaveBeenCalled()
    expect(tables.notifications[0]).toMatchObject({ title: 'ravi@example.com' })
  })

  it("reads numbers without a country code with the workspace's code", async () => {
    tables.accounts[0].lead_phone_country_code = '1'
    h.fetchLead.mockResolvedValue(metaLead('9010', [{ name: 'phone_number', values: ['4155550100'] }]))
    await ingest({ leadgenId: '9010' })
    expect(tables.meta_leads[0].phone).toBe('+14155550100')
  })

  it('stores WhatsApp consent with its proof, and company', async () => {
    h.fetchLead.mockResolvedValue({
      ...metaLead('9011', [
        { name: 'full_name', values: ['Ravi'] },
        { name: 'phone_number', values: ['9876500000'] },
        { name: 'company_name', values: ['Kumar Builders'] },
      ]),
      custom_disclaimer_responses: [{ checkbox_key: 'whatsapp_optin', is_checked: '1' }],
    })
    await ingest({ leadgenId: '9011' })
    const [lead] = tables.meta_leads
    expect(lead).toMatchObject({ whatsapp_consent: true, company: 'Kumar Builders' })
    expect(lead.consent_responses).toEqual({
      responses: [{ checkbox_key: 'whatsapp_optin', is_checked: true }],
      received_at: NOW.toISOString(),
    })
    expect(tables.contacts[0]).toMatchObject({ company: 'Kumar Builders' })
  })

  it("fills the contact's empty custom fields from mapped answers, own workspace only", async () => {
    const OWN = '11111111-1111-4111-8111-111111111111'
    const FOREIGN = '22222222-2222-4222-8222-222222222222'
    const FILLED = '33333333-3333-4333-8333-333333333333'
    tables.custom_fields = [
      { id: OWN, account_id: 'A' },
      { id: FILLED, account_id: 'A' },
      { id: FOREIGN, account_id: 'B' },
    ]
    tables.contacts.push({ id: 'c-1', account_id: 'A', phone: '+919876543210', phone_normalized: '919876543210', name: 'Priya', email: null })
    tables.contact_custom_values = [{ contact_id: 'c-1', custom_field_id: FILLED, value: 'kept' }]
    tables.meta_lead_forms.push({
      account_id: 'A',
      form_id: '700',
      name: 'Kitchen enquiry',
      questions: [
        { key: 'budget', label: 'Budget?', type: 'CUSTOM' },
        { key: 'rooms', label: 'Rooms', type: 'CUSTOM' },
        { key: 'when', label: 'When?', type: 'CUSTOM' },
      ],
      field_mapping: { budget: `field:${OWN}`, rooms: `field:${FOREIGN}`, when: `field:${FILLED}` },
    })
    h.fetchLead.mockResolvedValue(
      metaLead('9012', [
        { name: 'phone_number', values: ['9876543210'] },
        { name: 'budget', values: ['5 lakh'] },
        { name: 'rooms', values: ['Kitchen'] },
        { name: 'when', values: ['Soon'] },
      ]),
    )
    await ingest({ leadgenId: '9012' })
    expect(tables.contact_custom_values).toEqual([
      { contact_id: 'c-1', custom_field_id: FILLED, value: 'kept' },
      expect.objectContaining({ contact_id: 'c-1', custom_field_id: OWN, value: '5 lakh' }),
    ])
  })

  it('uses a prefetched lead without calling Meta for it', async () => {
    const out = await ingest({ lead: metaLead(), source: 'backfill' })
    expect(out.status).toBe('created')
    expect(h.fetchLead).not.toHaveBeenCalled()
    expect(tables.meta_leads[0].source).toBe('backfill')
  })

  it('fails (for a later retry) when the Page is not selected in this workspace', async () => {
    // Page 222 belongs to workspace B.
    const out = await ingest({ pageId: '222' })
    expect(out).toEqual({ status: 'failed', error: 'page_not_selected' })
    expect(h.fetchLead).not.toHaveBeenCalled()
    expect(tables.meta_lead_events[0]).toMatchObject({ account_id: 'A', status: 'failed', last_error: 'page_not_selected', attempts: 1 })
  })

  it('records Meta errors with a readable key and counts attempts', async () => {
    h.fetchLead.mockRejectedValue(new MetaApiError('Permissions error', { code: 200, httpStatus: 403 }))
    expect((await ingest()).status).toBe('failed')
    expect((await ingest()).status).toBe('failed')
    expect(tables.meta_lead_events[0]).toMatchObject({ status: 'failed', attempts: 2 })
    expect(tables.meta_leads).toHaveLength(0)
  })
})

describe('helpers', () => {
  it('escapes LIKE wildcards', () => {
    expect(escapeLike('a_b%c\\d@x.com')).toBe('a\\_b\\%c\\\\d@x.com')
  })
})
