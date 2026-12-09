import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from '@/lib/meta/testing/fake-db'

const h = vi.hoisted(() => ({
  getCurrentAccount: vi.fn(),
  requireRole: vi.fn(),
  role: 'admin',
  store: { put: vi.fn(), get: vi.fn(), delete: vi.fn() },
}))
vi.mock('@/lib/auth/account', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/auth/account')>()),
  getCurrentAccount: h.getCurrentAccount,
  requireRole: h.requireRole,
}))
vi.mock('@/lib/storage/s3', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/storage/s3')>()),
  objectStore: () => h.store,
}))

import { ForbiddenError } from '@/lib/auth/account'
import type { FormSchema } from '@/lib/forms/schema'
import { GET as LIST } from './route'
import { DELETE as DELETE_ONE, GET as DETAIL, PATCH as PATCH_ONE } from './[responseId]/route'
import { GET as FILE } from './[responseId]/files/[fileId]/route'
import { POST as BULK } from './bulk/route'
import { GET as EXPORT } from './export/route'
import { GET as SUMMARY } from './summary/route'

const F = '11111111-1111-4111-8111-111111111111'
const FB = '22222222-2222-4222-8222-222222222222'
const R1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1'
const R2 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2'
const R3 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3'
const RB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1'
const FILE1 = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1'
const TAG = 'dddddddd-dddd-4ddd-8ddd-ddddddddddd1'
const USER = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1'

const V1: FormSchema = {
  sections: [{ id: 's', title: '', fields: [{ id: 'old', type: 'short_text', label: 'Old question' }] }],
}
const V2: FormSchema = {
  sections: [
    {
      id: 's',
      title: '',
      fields: [
        { id: 'name', type: 'short_text', label: 'Name', maps_to: 'name' },
        { id: 'phone', type: 'phone', label: 'Phone', maps_to: 'phone' },
        { id: 'size', type: 'multiple_choice', label: 'Size', options: [{ id: 's', label: 'Small' }, { id: 'l', label: 'Large' }] },
        { id: 'cv', type: 'file_upload', label: 'CV' },
      ],
    },
  ],
}

const response = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  account_id: 'A',
  form_id: F,
  form_version: 2,
  reference: `F-${id.slice(-3)}`,
  submitted_at: '2026-12-08T10:00:00.000Z',
  name: 'Priya',
  email: 'priya@example.com',
  phone: '+919845012345',
  phone_raw: null,
  status: 'new',
  spam_reason: null,
  answers: { name: 'Priya', phone: '+919845012345', size: 's' },
  schema_snapshot: V2,
  utm: { utm_source: 'google', utm_campaign: 'diwali' },
  page_url: 'https://example.com/visit',
  referrer: null,
  contact_id: 'c1',
  lead_id: 'l1',
  conversation_id: null,
  whatsapp_consent: true,
  consent_text: 'OK to WhatsApp me',
  ingested_at: null,
  ingest_error: null,
  ...extra,
})

let fake: FakeDb
beforeEach(() => {
  h.role = 'admin'
  h.store.delete.mockReset()
  h.store.get.mockReset()
  fake = makeFakeDb({
    forms: [
      { id: F, account_id: 'A', title: 'Site visit', status: 'published', schema: V2, published_schema: V2, settings: {}, deleted_at: null },
      { id: FB, account_id: 'B', title: 'Other', status: 'published', schema: V2, published_schema: V2, settings: {}, deleted_at: null },
    ],
    form_responses: [
      response(R1, { submitted_at: '2026-12-08T10:00:03.000Z' }),
      response(R2, { submitted_at: '2026-12-08T10:00:02.000Z', name: 'Ravi', phone: null, email: null, contact_id: null, lead_id: null }),
      response(R3, { submitted_at: '2026-12-01T10:00:00.000Z', status: 'spam', spam_reason: 'honeypot', form_version: 1, schema_snapshot: V1, answers: { old: 'hello' } }),
      { ...response(RB), account_id: 'B', form_id: FB },
    ],
    form_response_files: [
      { id: FILE1, account_id: 'A', response_id: R1, field_id: 'cv', file_name: 'cv.pdf', mime: 'application/pdf', size_bytes: 1200, storage_path: 'A/f/r1/cv.pdf' },
    ],
    meta_leads: [{ id: 'l1', account_id: 'A', status: 'contacted', assigned_to: USER, auto_message_status: 'read', auto_message_error: null }],
    account_members: [{ account_id: 'A', user_id: USER, full_name: 'Asha', account_role: 'agent' }],
    contacts: [{ id: 'c1', account_id: 'A', name: 'Priya', phone: '919845012345' }],
    tags: [{ id: TAG, account_id: 'A', name: 'hot', color: null }],
    contact_tags: [],
  })
  const ctx = async () => ({ db: fake.db, accountId: 'A', userId: `u-${Math.random()}`, role: h.role })
  h.getCurrentAccount.mockImplementation(ctx)
  h.requireRole.mockImplementation(ctx)
})

const get = (path: string) => new Request(`http://app.test${path}`)
const send = (method: string, body?: unknown, origin = 'http://app.test') =>
  new Request('http://app.test/api/forms/x/responses', {
    method,
    headers: { host: 'app.test', origin, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
const p = (extra: { responseId?: string; fileId?: string } = {}) => ({
  params: Promise.resolve({ id: F, responseId: '', fileId: '', ...extra }),
})

describe('GET responses', () => {
  it('lists the form’s responses newest first, without spam or snapshots', async () => {
    const res = await LIST(get('/x?tz=Asia/Kolkata'), p())
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.responses.map((r: { id: string }) => r.id)).toEqual([R1, R2])
    expect(body.responses[0]).not.toHaveProperty('schema_snapshot')
    expect(body.responses[0].lead).toMatchObject({ status: 'contacted', auto_message_status: 'read' })
    expect(body.responses[0].file_count).toBe(1)
    expect(Object.keys(body.versions)).toEqual(['2'])
    expect(body.counts).toEqual({ new: 2, spam: 1 })
    expect(body).toMatchObject({ canEdit: true, canExport: true, canMarkSpam: true, canDelete: true })
  })

  it('pages with a cursor and shows spam on request', async () => {
    const first = await (await LIST(get('/x?limit=1'), p())).json()
    expect(first.responses).toHaveLength(1)
    const second = await (await LIST(get(`/x?limit=1&cursor=${first.nextCursor}`), p())).json()
    expect(second.responses.map((r: { id: string }) => r.id)).toEqual([R2])
    const all = await (await LIST(get('/x?status=all'), p())).json()
    expect(all.responses.map((r: { id: string }) => r.id)).toEqual([R1, R2, R3])
    expect(Object.keys(all.versions).sort()).toEqual(['1', '2'])
  })

  it('tells viewers what they may do, and hides other workspaces’ forms', async () => {
    h.role = 'viewer'
    const body = await (await LIST(get('/x'), p())).json()
    expect(body).toMatchObject({ canEdit: false, canExport: false, canMarkSpam: false, canDelete: false })
    expect((await LIST(get('/x'), { params: Promise.resolve({ id: FB }) })).status).toBe(404)
    expect((await LIST(get('/x?status=deleted'), p())).status).toBe(400)
  })
})

describe('one response', () => {
  it('returns answers with their schema and files without storage paths', async () => {
    const res = await DETAIL(get('/x'), p({ responseId: R1 }))
    const { response: r } = await res.json()
    expect(r.schema).toEqual(V2)
    expect(r.files).toEqual([{ id: FILE1, response_id: R1, field_id: 'cv', file_name: 'cv.pdf', mime: 'application/pdf', size_bytes: 1200 }])
    expect(r.lead.assigned_name).toBe('Asha')
    expect(r.contact).toMatchObject({ id: 'c1' })
    expect((await DETAIL(get('/x'), { params: Promise.resolve({ id: FB, responseId: RB }) })).status).toBe(404)
    expect((await DETAIL(get('/x'), p({ responseId: RB }))).status).toBe(404)
  })

  it('marks spam and restores; refuses cross-origin and bad values', async () => {
    expect((await PATCH_ONE(send('PATCH', { status: 'spam' }), p({ responseId: R1 }))).status).toBe(200)
    expect(fake.tables.form_responses.find((r) => r.id === R1)!.status).toBe('spam')
    expect((await PATCH_ONE(send('PATCH', { status: 'new' }), p({ responseId: R1 }))).status).toBe(200)
    expect(fake.tables.form_responses.find((r) => r.id === R1)!.status).toBe('new')
    expect((await PATCH_ONE(send('PATCH', { status: 'deleted' }), p({ responseId: R1 }))).status).toBe(400)
    expect((await PATCH_ONE(send('PATCH', { status: 'spam' }, 'http://evil.test'), p({ responseId: R1 }))).status).toBe(403)
  })

  it('deletes a response for good (admins only)', async () => {
    h.requireRole.mockRejectedValueOnce(new ForbiddenError())
    expect((await DELETE_ONE(send('DELETE'), p({ responseId: R1 }))).status).toBe(403)
    const res = await DELETE_ONE(send('DELETE'), p({ responseId: R1 }))
    expect(await res.json()).toEqual({ deleted: 1 })
    // The stored file is queued by a DB trigger and removed by the cron (tests/db, forms-cron.test).
    expect(h.store.delete).not.toHaveBeenCalled()
    expect(fake.tables.form_responses.some((r) => r.id === R1)).toBe(false)
    expect((await DELETE_ONE(send('DELETE'), p({ responseId: R1 }))).status).toBe(404)
  })

  it('streams a file as a sandboxed download', async () => {
    h.store.get.mockResolvedValue(new Response('PDFDATA'))
    const res = await FILE(get('/x'), p({ responseId: R1, fileId: FILE1 }))
    expect(res.status).toBe(200)
    expect(res.headers.get('content-disposition')).toContain('attachment; filename="cv.pdf"')
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    expect(await res.text()).toBe('PDFDATA')
    expect((await FILE(get('/x'), p({ responseId: R2, fileId: FILE1 }))).status).toBe(404)
  })
})

describe('bulk actions', () => {
  it('marks spam, restores and tags contacts', async () => {
    expect(await (await BULK(send('POST', { action: 'spam', ids: [R1, R2] }), p())).json()).toEqual({ updated: 2 })
    expect(await (await BULK(send('POST', { action: 'restore', ids: [R1, R2] }), p())).json()).toEqual({ updated: 2 })
    const tagged = await (await BULK(send('POST', { action: 'tag', ids: [R1, R2], tagId: TAG }), p())).json()
    expect(tagged).toMatchObject({ contacts: 1, tagId: TAG })
  })

  it('keeps deleting and new tags to admins', async () => {
    h.role = 'agent'
    expect((await BULK(send('POST', { action: 'delete', ids: [R1] }), p())).status).toBe(403)
    expect((await BULK(send('POST', { action: 'tag', ids: [R1], newTag: 'vip' }), p())).status).toBe(403)
    expect((await BULK(send('POST', { action: 'nuke', ids: [R1] }), p())).status).toBe(400)
    expect((await BULK(send('POST', { action: 'spam', ids: ['x'] }), p())).status).toBe(400)
    h.role = 'admin'
    expect(await (await BULK(send('POST', { action: 'delete', ids: [R1, R2, RB] }), p())).json()).toEqual({ deleted: 2 })
    expect(fake.tables.form_responses.some((r) => r.id === RB)).toBe(true)
  })
})

describe('export', () => {
  it('streams CSV with a BOM, the account’s time zone, phones as text and removed questions', async () => {
    const res = await EXPORT(get('/x?format=csv&status=all&tz=Asia/Kolkata'), p())
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('text/csv; charset=utf-8')
    expect(res.headers.get('content-disposition')).toMatch(/filename="site-visit-responses-\d{4}-\d{2}-\d{2}\.csv"/)
    const bytes = new Uint8Array(await res.arrayBuffer())
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf])
    const lines = new TextDecoder().decode(bytes).replace(/^﻿/, '').trim().split('\r\n')
    expect(lines).toHaveLength(4)
    expect(lines[0]).toContain('Old question (removed)')
    expect(lines[1]).toContain('2026-12-08 15:30')
    expect(lines[1]).toContain('"=""+919845012345"""')
    expect(lines[1]).toContain('Small')
    expect(lines[3]).toContain('hello')
  })

  it('exports only the selected responses, as Excel', async () => {
    const res = await EXPORT(get(`/x?format=xlsx&ids=${R2}`), p())
    expect(res.status).toBe(200)
    expect(res.headers.get('x-export-rows')).toBe('1')
    expect(res.headers.get('content-type')).toContain('spreadsheetml')
  })

  it('is for agents and up, and checks its query', async () => {
    h.requireRole.mockRejectedValueOnce(new ForbiddenError())
    expect((await EXPORT(get('/x?format=csv'), p())).status).toBe(403)
    expect((await EXPORT(get('/x?format=pdf'), p())).status).toBe(400)
    expect((await EXPORT(get('/x?format=csv'), { params: Promise.resolve({ id: FB }) })).status).toBe(404)
  })
})

describe('summary', () => {
  it('counts and summarises the non-spam responses', async () => {
    const body = await (await SUMMARY(get('/x?tz=UTC'), p())).json()
    expect(body.counts).toMatchObject({ total: 2, spam: 1 })
    expect(body.sampled).toBe(2)
    const size = body.questions.find((q: { id: string }) => q.id === 'size')
    expect(size).toMatchObject({ kind: 'choice', answered: 2, options: [{ id: 's', count: 2 }, { id: 'l', count: 0 }] })
  })
})
