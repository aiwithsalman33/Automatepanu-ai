import { beforeEach, describe, expect, it } from 'vitest'
import type { SharedDb } from '@/lib/db/types'
import { markLeadReplied } from './lead-reply'
import { makeFakeDb, type Tables } from './testing/fake-db'

let tables: Tables
let db: SharedDb
const AT = '2026-12-03T10:00:00.000Z'

beforeEach(() => {
  const fake = makeFakeDb({
    meta_leads: [
      { id: 'l-new', account_id: 'A', contact_id: 'c1', status: 'new', replied_at: null, created_time: '2026-12-03T09:00:00.000Z' },
      { id: 'l-won', account_id: 'A', contact_id: 'c1', status: 'won', replied_at: null, created_time: '2026-12-02T09:00:00.000Z' },
      { id: 'l-old-reply', account_id: 'A', contact_id: 'c1', status: 'contacted', replied_at: '2026-12-01T00:00:00.000Z', created_time: '2026-11-30T00:00:00.000Z' },
      { id: 'l-later', account_id: 'A', contact_id: 'c1', status: 'new', replied_at: null, created_time: '2026-12-03T11:00:00.000Z' },
      { id: 'l-other', account_id: 'A', contact_id: 'c2', status: 'new', replied_at: null, created_time: '2026-12-03T09:00:00.000Z' },
      { id: 'l-B', account_id: 'B', contact_id: 'c1', status: 'new', replied_at: null, created_time: '2026-12-03T09:00:00.000Z' },
    ],
  })
  tables = fake.tables
  db = fake.db as unknown as SharedDb
})

const lead = (id: string) => tables.meta_leads.find((l) => l.id === id)!

describe('markLeadReplied', () => {
  it("marks the contact's earlier leads replied and moves New to Contacted", async () => {
    await markLeadReplied(db, 'A', 'c1', AT)
    expect(lead('l-new')).toMatchObject({ replied_at: AT, status: 'contacted', status_changed_at: AT })
    // A lead someone already moved on keeps its status, but counts as replied.
    expect(lead('l-won')).toMatchObject({ replied_at: AT, status: 'won' })
    // The first reply is kept.
    expect(lead('l-old-reply').replied_at).toBe('2026-12-01T00:00:00.000Z')
  })

  it('leaves later leads, other contacts and other workspaces alone', async () => {
    await markLeadReplied(db, 'A', 'c1', AT)
    expect(lead('l-later')).toMatchObject({ replied_at: null, status: 'new' })
    expect(lead('l-other')).toMatchObject({ replied_at: null, status: 'new' })
    expect(lead('l-B')).toMatchObject({ replied_at: null, status: 'new' })
  })

  it('never throws', async () => {
    const broken = { from: () => { throw new Error('db down') } } as unknown as SharedDb
    await expect(markLeadReplied(broken, 'A', 'c1', AT)).resolves.toBeUndefined()
  })
})
