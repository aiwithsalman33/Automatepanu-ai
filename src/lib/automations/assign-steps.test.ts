import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from '@/lib/meta/testing/fake-db'

vi.mock('./admin-client', () => ({ adminDb: () => fake.db }))
vi.mock('./meta-send', () => ({ engineSendText: vi.fn(), engineSendTemplate: vi.fn(), engineSendInteractive: vi.fn() }))

import { runAutomationsForTrigger } from './engine'

let fake: FakeDb
const ACCOUNT = 'acc-a'
const OTHER = 'acc-b'
const CONTACT = '11111111-1111-4111-8111-111111111111'
const LEAD = '22222222-2222-4222-8222-222222222222'
const ASHA = '33333333-3333-4333-8333-333333333333'
const RAVI = '44444444-4444-4444-8444-444444444444'
const VIEWER = '55555555-5555-4555-8555-555555555555'
const STRANGER = '66666666-6666-4666-8666-666666666666'

/** Each call to pick_assignee returns the next of these, and records its scope. */
let rotation: (string | null)[] = []

function setup(stepType: 'assign_owner' | 'assign_conversation', stepConfig: Record<string, unknown>, trigger = 'new_contact_created') {
  rotation = [RAVI, ASHA]
  fake = makeFakeDb(
    {
      automations: [
        { id: 'a1', account_id: ACCOUNT, user_id: ASHA, trigger_type: trigger, trigger_config: {}, is_active: true },
      ],
      automation_steps: [
        { id: 's1', automation_id: 'a1', step_type: stepType, position: 0, parent_step_id: null, step_config: stepConfig },
      ],
      automation_logs: [],
      contacts: [{ id: CONTACT, account_id: ACCOUNT, assigned_to: null }],
      conversations: [{ id: 'conv-1', account_id: ACCOUNT, contact_id: CONTACT, assigned_agent_id: null }],
      meta_leads: [{ id: LEAD, account_id: ACCOUNT, contact_id: CONTACT, full_name: 'Priya', assigned_to: null }],
      account_members: [
        { account_id: ACCOUNT, user_id: ASHA, account_role: 'agent' },
        { account_id: ACCOUNT, user_id: RAVI, account_role: 'admin' },
        { account_id: ACCOUNT, user_id: VIEWER, account_role: 'viewer' },
        { account_id: OTHER, user_id: STRANGER, account_role: 'owner' },
      ],
      notifications: [],
    },
    { pick_assignee: () => rotation.shift() ?? null, increment_automation_execution_count: () => null },
  )
}

const run = (trigger = 'new_contact_created', context: Record<string, unknown> = {}) =>
  runAutomationsForTrigger({ accountId: ACCOUNT, triggerType: trigger as never, contactId: CONTACT, context })

const contact = () => fake.tables.contacts.find((c) => c.id === CONTACT)!
const lead = () => fake.tables.meta_leads.find((l) => l.id === LEAD)!
const picks = () => fake.rpcCalls.filter((c) => c.fn === 'pick_assignee')

describe('assign_owner step', () => {
  beforeEach(() => setup('assign_owner', { mode: 'round_robin' }))

  it("gives the contact the next teammate in the contacts rotation", async () => {
    await run()
    expect(contact().assigned_to).toBe(RAVI)
    expect(picks()).toEqual([{ fn: 'pick_assignee', args: { p_account_id: ACCOUNT, p_scope: 'contacts' } }])
    expect(lead().assigned_to).toBeNull()
  })

  it('for a lead run, uses the leads rotation and assigns the lead too, telling the new owner', async () => {
    setup('assign_owner', { mode: 'round_robin' }, 'meta_lead_received')
    await run('meta_lead_received', { lead_id: LEAD })
    expect(picks()[0].args).toEqual({ p_account_id: ACCOUNT, p_scope: 'leads' })
    expect(contact().assigned_to).toBe(RAVI)
    expect(lead().assigned_to).toBe(RAVI)
    expect(fake.tables.notifications).toEqual([
      expect.objectContaining({ account_id: ACCOUNT, user_id: RAVI, type: 'lead_assigned', lead_id: LEAD, title: 'Priya' }),
    ])
  })

  it("doesn't notify when the lead already belongs to that teammate", async () => {
    setup('assign_owner', { mode: 'round_robin' }, 'meta_lead_received')
    lead().assigned_to = RAVI
    await run('meta_lead_received', { lead_id: LEAD })
    expect(fake.tables.notifications).toEqual([])
  })

  it('assigns a specific teammate only if they are an owner, admin or agent of this workspace', async () => {
    for (const [agent, expected] of [
      [ASHA, ASHA],
      [VIEWER, null],
      [STRANGER, null],
    ] as const) {
      setup('assign_owner', { mode: 'specific', agent_id: agent })
      await run()
      expect(contact().assigned_to, agent).toBe(expected)
      expect(picks()).toEqual([])
    }
  })

  it('does nothing when nobody is in the rotation', async () => {
    rotation = [null]
    await run()
    expect(contact().assigned_to).toBeNull()
  })
})

describe('assign_conversation step', () => {
  it('round-robin now takes turns instead of always picking the same member', async () => {
    setup('assign_conversation', { mode: 'round_robin' })
    await run()
    const conv = () => fake.tables.conversations.find((c) => c.id === 'conv-1')!
    expect(conv().assigned_agent_id).toBe(RAVI)
    await run()
    expect(conv().assigned_agent_id).toBe(ASHA)
  })
})
