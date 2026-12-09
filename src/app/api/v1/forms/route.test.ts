import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from '@/lib/meta/testing/fake-db'

const h = vi.hoisted(() => ({ requireApiKey: vi.fn() }))
vi.mock('@/lib/auth/api-context', () => ({ requireApiKey: h.requireApiKey }))

import { ApiError } from '@/lib/api/v1/respond'
import type { FormSchema } from '@/lib/forms/schema'
import { GET as LIST_FORMS } from './route'
import { GET as LIST_RESPONSES } from './[id]/responses/route'

const F1 = '11111111-1111-4111-8111-111111111111'
const F2 = '22222222-2222-4222-8222-222222222222'
const FB = '33333333-3333-4333-8333-333333333333'
const R1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1'
const R2 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2'

const schema: FormSchema = {
  sections: [{ id: 's', title: '', fields: [{ id: 'size', type: 'dropdown', label: 'Size', options: [{ id: 's', label: 'Small' }] }] }],
}

const form = (id: string, account: string, created_at: string, extra: Record<string, unknown> = {}) => ({
  id,
  account_id: account,
  public_id: id.slice(0, 6),
  title: `Form ${id.slice(0, 1)}`,
  status: 'published',
  version: 1,
  response_count: 0,
  last_response_at: null,
  created_by: 'u1',
  created_at,
  updated_at: created_at,
  published_at: created_at,
  closed_at: null,
  deleted_at: null,
  ...extra,
})

const response = (id: string, submitted_at: string, extra: Record<string, unknown> = {}) => ({
  id,
  account_id: 'A',
  form_id: F1,
  form_version: 1,
  reference: 'F-1',
  submitted_at,
  name: 'Priya',
  email: null,
  phone: '+919845012345',
  phone_raw: null,
  status: 'new',
  spam_reason: null,
  answers: { size: 's' },
  schema_snapshot: schema,
  utm: {},
  page_url: null,
  referrer: null,
  contact_id: null,
  lead_id: null,
  conversation_id: null,
  whatsapp_consent: null,
  consent_text: null,
  ingested_at: null,
  ingest_error: null,
  ...extra,
})

let fake: FakeDb
beforeEach(() => {
  fake = makeFakeDb({
    forms: [
      form(F1, 'A', '2026-12-02T10:00:00.000Z'),
      form(F2, 'A', '2026-12-03T10:00:00.000Z', { status: 'draft' }),
      form('44444444-4444-4444-8444-444444444444', 'A', '2026-12-04T10:00:00.000Z', { deleted_at: '2026-12-05T00:00:00Z' }),
      form(FB, 'B', '2026-12-05T10:00:00.000Z'),
    ],
    form_responses: [
      response(R1, '2026-12-08T10:00:00.000Z'),
      response(R2, '2026-12-07T10:00:00.000Z'),
      response('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3', '2026-12-06T10:00:00.000Z', { status: 'spam' }),
      response('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1', '2026-12-08T11:00:00.000Z', { account_id: 'B', form_id: FB }),
    ],
    form_response_files: [
      { id: 'f1', account_id: 'A', response_id: R1, field_id: 'cv', file_name: 'cv.pdf', mime: 'application/pdf', size_bytes: 10, storage_path: 'secret/path' },
    ],
  })
  h.requireApiKey.mockImplementation(async (_req: Request, scope: string) => {
    if (scope !== 'forms:read') throw new Error('wrong scope')
    return { db: fake.db, accountId: 'A' }
  })
})

const get = (path: string) => new Request(`https://x.test${path}`)
const p = (id: string) => ({ params: Promise.resolve({ id }) })

describe('GET /api/v1/forms', () => {
  it('lists live forms of the key’s workspace, newest first, paginated', async () => {
    const first = await (await LIST_FORMS(get('/api/v1/forms?limit=1'))).json()
    expect(first.data.map((f: { id: string }) => f.id)).toEqual([F2])
    expect(first.data[0]).not.toHaveProperty('created_by')
    const second = await (await LIST_FORMS(get(`/api/v1/forms?limit=1&cursor=${first.meta.next_cursor}`))).json()
    expect(second.data.map((f: { id: string }) => f.id)).toEqual([F1])
    expect(second.meta.next_cursor).toBeNull()
  })

  it('filters by status and checks it', async () => {
    const body = await (await LIST_FORMS(get('/api/v1/forms?status=published'))).json()
    expect(body.data.map((f: { id: string }) => f.id)).toEqual([F1])
    expect((await LIST_FORMS(get('/api/v1/forms?status=gone'))).status).toBe(400)
  })

  it('passes on a missing scope', async () => {
    h.requireApiKey.mockRejectedValueOnce(new ApiError('forbidden', "This API key is missing the 'forms:read' scope", 403))
    expect((await LIST_FORMS(get('/api/v1/forms'))).status).toBe(403)
  })
})

describe('GET /api/v1/forms/{id}/responses', () => {
  it('lists responses with labelled answers and files, without storage paths', async () => {
    const body = await (await LIST_RESPONSES(get('/api/v1/forms/x/responses'), p(F1))).json()
    expect(body.data.map((r: { id: string }) => r.id)).toEqual([R1, R2])
    expect(body.data[0].answers).toEqual([{ key: 'size', label: 'Size', type: 'dropdown', value: 's', text: 'Small' }])
    expect(body.data[0].files).toEqual([{ id: 'f1', field_id: 'cv', file_name: 'cv.pdf', mime: 'application/pdf', size_bytes: 10 }])
    expect(JSON.stringify(body)).not.toContain('secret/path')
    expect(body.data[0]).not.toHaveProperty('schema_snapshot')
  })

  it('pages, filters spam and searches', async () => {
    const first = await (await LIST_RESPONSES(get('/api/v1/forms/x/responses?limit=1'), p(F1))).json()
    const second = await (await LIST_RESPONSES(get(`/api/v1/forms/x/responses?limit=1&cursor=${first.meta.next_cursor}`), p(F1))).json()
    expect(second.data.map((r: { id: string }) => r.id)).toEqual([R2])
    const all = await (await LIST_RESPONSES(get('/api/v1/forms/x/responses?status=all'), p(F1))).json()
    expect(all.data).toHaveLength(3)
    const none = await (await LIST_RESPONSES(get('/api/v1/forms/x/responses?search=nobody'), p(F1))).json()
    expect(none.data).toEqual([])
    expect((await LIST_RESPONSES(get('/api/v1/forms/x/responses?from=yesterday'), p(F1))).status).toBe(400)
  })

  it('treats another workspace’s form as missing', async () => {
    const res = await LIST_RESPONSES(get('/api/v1/forms/x/responses'), p(FB))
    expect(res.status).toBe(404)
    expect((await res.json()).error.code).toBe('not_found')
  })
})
