import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from './testing/fake-db'

const h = vi.hoisted(() => ({ ingestLead: vi.fn() }))
vi.mock('./lead-ingest', () => ({ ingestLead: h.ingestLead }))
vi.mock('@/lib/db/server', () => ({ serviceDb: () => fake.db }))

import { processLeadgenChanges } from './lead-webhook'

let fake: FakeDb
beforeEach(() => {
  fake = makeFakeDb({
    meta_pages: [
      { account_id: 'A', page_id: '111', is_selected: true },
      { account_id: 'B', page_id: '111', is_selected: false }, // B unpicked it
      { account_id: 'B', page_id: '222', is_selected: true },
    ],
  })
  h.ingestLead.mockReset().mockResolvedValue({ status: 'created' })
})

const change = (pageId: string, leadgenId: string) => ({ pageId, leadgenId, formId: '7', adId: null, adgroupId: null, createdTime: 1 })

describe('processLeadgenChanges', () => {
  it('routes each lead to the workspace that selected its Page', async () => {
    await processLeadgenChanges([change('111', '1'), change('222', '2'), change('333', '3')])
    expect(h.ingestLead.mock.calls.map((c) => [c[0].accountId, c[0].pageId, c[0].leadgenId, c[0].source])).toEqual([
      ['A', '111', '1', 'webhook'],
      ['B', '222', '2', 'webhook'],
    ])
  })
})
