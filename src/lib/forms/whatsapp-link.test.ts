import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from '@/lib/meta/testing/fake-db'
import type { SharedDb } from '@/lib/db/types'
import { linkFormReference, referenceCandidates } from './whatsapp-link'

const AT = '2026-12-08T10:00:00.000Z'
let fake: FakeDb

const response = (extra: Record<string, unknown> = {}) => ({
  id: 'r1',
  account_id: 'A',
  reference: 'K7QM2XRT',
  status: 'new',
  conversation_id: null,
  contact_id: null,
  lead_id: 'lead-1',
  submitted_at: '2026-12-08T09:55:00.000Z',
  ...extra,
})

beforeEach(() => {
  fake = makeFakeDb({
    form_responses: [response()],
    meta_leads: [{ id: 'lead-1', account_id: 'A', replied_at: null }],
  })
})

const link = (text: string, accountId = 'A') =>
  linkFormReference(fake.db as unknown as SharedDb, { accountId, contactId: 'c-9', conversationId: 'conv-9', text, at: AT })

describe('referenceCandidates', () => {
  it('finds 8-character references, not words with I/O/0/1 or longer runs', () => {
    expect(referenceCandidates('Hi! I just filled in “Enquiry”.\nReference: K7QM2XRT')).toEqual(['K7QM2XRT'])
    expect(referenceCandidates('HELLO123 K7QM2XRTX k7qm2xrt')).toEqual([])
    expect(referenceCandidates(null)).toEqual([])
  })
})

describe('linkFormReference', () => {
  it('links the chat to the response, fills its contact and marks the lead replied', async () => {
    expect(await link('Reference: K7QM2XRT')).toBe('r1')
    expect(fake.tables.form_responses[0]).toMatchObject({ conversation_id: 'conv-9', whatsapp_linked_at: AT, contact_id: 'c-9' })
    expect(fake.tables.meta_leads[0].replied_at).toBe(AT)
  })

  it('keeps a contact the response already has', async () => {
    fake.tables.form_responses[0].contact_id = 'c-1'
    await link('K7QM2XRT')
    expect(fake.tables.form_responses[0]).toMatchObject({ conversation_id: 'conv-9', contact_id: 'c-1' })
  })

  it('ignores other accounts, linked, spam and old responses', async () => {
    expect(await link('K7QM2XRT', 'B')).toBeNull()
    for (const extra of [{ conversation_id: 'conv-1' }, { status: 'spam' }, { submitted_at: '2026-10-01T00:00:00.000Z' }]) {
      fake.tables.form_responses = [response(extra)]
      expect(await link('K7QM2XRT')).toBeNull()
    }
  })

  it('never throws', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const broken = { from: () => { throw new Error('db down') } } as unknown as SharedDb
    await expect(linkFormReference(broken, { accountId: 'A', contactId: 'c', conversationId: 'v', text: 'K7QM2XRT', at: AT })).resolves.toBeNull()
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })
})
