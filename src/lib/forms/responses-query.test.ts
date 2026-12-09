import { describe, expect, it } from 'vitest'
import { makeFakeDb } from '@/lib/meta/testing/fake-db'
import {
  answerText,
  applyResponseFilters,
  decodeResponseCursor,
  encodeResponseCursor,
  parseResponsesQuery,
  responseColumns,
  RESPONSE_COLUMNS,
  responseSearchFilter,
  versionSchemas,
  type ResponsesQuery,
} from './responses-query'
import type { FormSchema } from './schema'

const ID1 = '11111111-1111-4111-8111-111111111111'
const ID2 = '22222222-2222-4222-8222-222222222222'
const ID3 = '33333333-3333-4333-8333-333333333333'

const v1: FormSchema = {
  sections: [
    {
      id: 's',
      title: '',
      fields: [
        { id: 'name', type: 'short_text', label: 'Name', maps_to: 'name' },
        { id: 'size', type: 'dropdown', label: 'Size', options: [{ id: 's', label: 'Small' }, { id: 'l', label: 'Large' }] },
        { id: 'old', type: 'short_text', label: 'Old question' },
      ],
    },
  ],
}
const v2: FormSchema = {
  sections: [
    {
      id: 's',
      title: '',
      fields: [
        { id: 'intro', type: 'heading', label: 'Hello' },
        { id: 'name', type: 'short_text', label: 'Your name', maps_to: 'name' },
        { id: 'size', type: 'dropdown', label: 'Size', options: [{ id: 's', label: 'Petite' }, { id: 'l', label: 'Large' }] },
        { id: 'days', type: 'checkboxes', label: 'Days', options: [{ id: 'mon', label: 'Mon' }, { id: 'tue', label: 'Tue' }] },
      ],
    },
  ],
}

describe('RESPONSE_COLUMNS', () => {
  it('never reads the IP hash or user agent', () => {
    const cols = RESPONSE_COLUMNS.split(',').map((c) => c.trim())
    expect(cols).not.toContain('ip_hash')
    expect(cols).not.toContain('user_agent')
    expect(cols).toContain('consent_text')
  })
})

describe('response cursors', () => {
  it('round-trip the timestamp verbatim, microseconds included', () => {
    const at = '2026-12-08 10:15:30.123456+00'
    const c = encodeResponseCursor({ submitted_at: at, id: ID1 })
    expect(decodeResponseCursor(c)).toEqual({ at, id: ID1 })
  })

  it('reject anything not minted by the server', () => {
    expect(decodeResponseCursor(null)).toBeNull()
    expect(decodeResponseCursor('nope')).toBeNull()
    expect(decodeResponseCursor(Buffer.from(`2026-12-08T10:00:00Z|not-a-uuid`).toString('base64url'))).toBeNull()
    // PostgREST syntax smuggled into the timestamp.
    const evil = Buffer.from(`2026-12-08T10:00:00Z",id.neq.x|${ID1}`).toString('base64url')
    expect(decodeResponseCursor(evil)).toBeNull()
    expect(decodeResponseCursor('x'.repeat(300))).toBeNull()
  })
})

describe('parseResponsesQuery', () => {
  const p = (s: string) => parseResponsesQuery(new URLSearchParams(s))

  it('defaults to new responses, 50 a page', () => {
    expect(p('')).toEqual({ q: null, from: null, to: null, status: 'new', limit: 50, cursor: null, ids: null })
  })

  it('reads every filter', () => {
    const q = p(`status=all&from=2026-12-01&to=2026-12-08&limit=10&q=%20priya%20&ids=${ID1},${ID2},${ID1}`)
    expect(q).toMatchObject({ status: 'all', from: '2026-12-01', to: '2026-12-08', limit: 10, q: 'priya', ids: [ID1, ID2] })
  })

  it('refuses malformed values instead of guessing', () => {
    expect(p('status=deleted')).toBeNull()
    expect(p('from=08-12-2026')).toBeNull()
    expect(p('limit=0')).toBeNull()
    expect(p('limit=101')).toBeNull()
    expect(p('cursor=garbage')).toBeNull()
    expect(p('ids=1,2')).toBeNull()
  })
})

describe('responseSearchFilter', () => {
  it('searches name, email, phone digits and the reference', () => {
    const f = responseSearchFilter('98450 12345')!
    expect(f).toContain('name.ilike.*98450 12345*')
    expect(f).toContain('phone.ilike.*9845012345*')
    expect(responseSearchFilter('f-7k2')).toContain('reference.ilike.*F-7K2*')
  })

  it('drops PostgREST syntax', () => {
    expect(responseSearchFilter('a,b(c)')).not.toMatch(/[()]/)
  })
})

describe('applyResponseFilters', () => {
  const rows = [
    { id: ID1, account_id: 'A', form_id: 'F', status: 'new', submitted_at: '2026-12-08T10:00:00.000002Z', name: 'Priya', email: null, phone: '+919845012345', reference: 'F-AAA' },
    { id: ID2, account_id: 'A', form_id: 'F', status: 'new', submitted_at: '2026-12-08T10:00:00.000002Z', name: 'Ravi', email: 'ravi@x.in', phone: null, reference: 'F-BBB' },
    { id: ID3, account_id: 'A', form_id: 'F', status: 'spam', submitted_at: '2026-12-01T10:00:00Z', name: 'Bot', email: null, phone: null, reference: 'F-CCC' },
    { id: 'x', account_id: 'B', form_id: 'F', status: 'new', submitted_at: '2026-12-08T11:00:00Z', name: 'Other', email: null, phone: null, reference: 'F-DDD' },
  ]
  const base: ResponsesQuery = { q: null, from: null, to: null, status: 'new', limit: 50, cursor: null, ids: null }
  const run = async (f: Partial<ResponsesQuery>) => {
    const { db } = makeFakeDb({ form_responses: rows.map((r) => ({ ...r })) })
    const { data } = await applyResponseFilters(db.from('form_responses').select('*'), 'A', 'F', { ...base, ...f })
    return (data as { id: string }[]).map((r) => r.id)
  }

  it('keeps to the account and form, newest first, spam hidden by default', async () => {
    expect(await run({})).toEqual([ID2, ID1])
    expect(await run({ status: 'all' })).toEqual([ID2, ID1, ID3])
    expect(await run({ status: 'spam' })).toEqual([ID3])
  })

  it('pages past a cursor on a tied timestamp', async () => {
    expect(await run({ cursor: { at: '2026-12-08T10:00:00.000002Z', id: ID2 } })).toEqual([ID1])
  })

  it('filters by day, search and ids', async () => {
    expect(await run({ status: 'all', to: '2026-12-02' })).toEqual([ID3])
    expect(await run({ status: 'all', from: '2026-12-08' })).toEqual([ID2, ID1])
    expect(await run({ q: 'priya' })).toEqual([ID1])
    expect(await run({ ids: [ID1] })).toEqual([ID1])
  })
})

describe('columns and answers', () => {
  it('lists the current questions first, then removed ones', () => {
    const cols = responseColumns(v2, [v1])
    expect(cols.map((c) => [c.id, c.label, c.removed])).toEqual([
      ['name', 'Your name', false],
      ['size', 'Size', false],
      ['days', 'Days', false],
      ['old', 'Old question', true],
    ])
  })

  it('reads each version once, newest first', () => {
    const m = versionSchemas([
      { form_version: 1, schema_snapshot: v1 },
      { form_version: 2, schema_snapshot: v2 },
      { form_version: 1, schema_snapshot: v1 },
      { form_version: 3, schema_snapshot: 'broken' },
    ])
    expect([...m.keys()]).toEqual([2, 1])
  })

  it('labels an answer with the version it was given in', () => {
    const [, size, days] = responseColumns(v2, [v1])
    expect(answerText(v1, size, { size: 's' }, 'Yes')).toBe('Small')
    expect(answerText(v2, size, { size: 's' }, 'Yes')).toBe('Petite')
    expect(answerText(null, size, { size: 's' }, 'Yes')).toBe('Petite')
    expect(answerText(v2, days, { days: ['mon', 'tue'] }, 'Yes', '; ')).toBe('Mon; Tue')
    expect(answerText(v2, days, {}, 'Yes')).toBe('')
  })
})
