import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from '@/lib/meta/testing/fake-db'

const h = vi.hoisted(() => ({
  verify: vi.fn(async () => true),
  ingest: vi.fn(async () => ({ status: 'done' })),
  afterTasks: [] as (() => Promise<void>)[],
}))
vi.mock('next/server', async (importActual) => ({
  ...(await importActual<typeof import('next/server')>()),
  after: (fn: () => Promise<void>) => {
    h.afterTasks.push(fn)
  },
}))
vi.mock('@/lib/forms/ingest-response', () => ({ ingestFormResponse: h.ingest }))
vi.mock('@/lib/db/server', () => ({ serviceDb: () => fake.db }))
vi.mock('@/lib/forms/turnstile', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/forms/turnstile')>()),
  verifyTurnstile: h.verify,
}))

import { __resetRateLimitForTests } from '@/lib/rate-limit'
import { signUploadToken } from '@/lib/forms/public-secrets'
import type { FormSchema } from '@/lib/forms/schema'
import { POST } from './route'

let fake: FakeDb
const PUB = 'AbCdEfGhIjKl1234'
const FORM = '11111111-1111-4111-8111-111111111111'

const SCHEMA: FormSchema = {
  sections: [
    {
      id: 's1',
      title: '',
      fields: [
        { id: 'name1', type: 'short_text', label: 'Name', required: true, maps_to: 'name' },
        { id: 'phone1', type: 'phone', label: 'Phone', required: true, maps_to: 'phone' },
        { id: 'cv', type: 'file_upload', label: 'CV', file: { kinds: ['pdf'], maxSizeMb: 5, maxFiles: 2 } },
        { id: 'ok', type: 'consent', label: 'WhatsApp me.', whatsapp: true },
      ],
    },
  ],
}

const formRow = (extra: Record<string, unknown> = {}) => ({
  id: FORM,
  account_id: 'A',
  public_id: PUB,
  title: 'Enquiry',
  description: null,
  status: 'published',
  version: 3,
  schema: SCHEMA,
  published_schema: SCHEMA,
  settings: { require_captcha: false, confirmation: { message: 'Thanks!', redirect_url: null } },
  theme: {},
  response_count: 0,
  deleted_at: null,
  ...extra,
})

beforeEach(() => {
  process.env.AUTH_SECRET = 'z'.repeat(40)
  delete process.env.TURNSTILE_SECRET_KEY
  delete process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY
  __resetRateLimitForTests()
  h.verify.mockReset().mockResolvedValue(true)
  h.ingest.mockClear()
  h.afterTasks.length = 0
  fake = makeFakeDb({
    forms: [formRow()],
    accounts: [{ id: 'A', name: 'Acme', lead_phone_country_code: '91' }],
    form_responses: [],
    form_response_files: [],
  })
})
afterEach(() => vi.restoreAllMocks())

let ipSeq = 0
const submit = (body: Record<string, unknown>, opts: { origin?: string; ip?: string } = {}) =>
  POST(
    new Request(`http://app.test/api/forms/${PUB}/submit`, {
      method: 'POST',
      headers: {
        host: 'app.test',
        origin: opts.origin ?? 'http://app.test',
        'content-type': 'application/json',
        'x-real-ip': opts.ip ?? `198.51.100.${++ipSeq}`,
      },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id: PUB }) },
  )

const good = (extra: Record<string, unknown> = {}) => ({
  answers: { name1: 'Asha', phone1: '+91 98765 43210', ok: true },
  elapsed_ms: 9000,
  website: '',
  utm: { utm_source: 'ig' },
  ...extra,
})

describe('POST /api/forms/:publicId/submit', () => {
  it('stores a response in the form’s account and confirms', async () => {
    const res = await submit(good({ account_id: 'B', form_id: 'x' }))
    expect(res.status).toBe(201)
    const body = await res.json()
    expect(body).toEqual({
      ok: true,
      confirmation: { message: 'Thanks!', redirect_url: null, reference: expect.stringMatching(/^[A-Z0-9]{8}$/), whatsapp: null },
    })
    const [row] = fake.tables.form_responses
    expect(row).toMatchObject({
      account_id: 'A',
      form_id: FORM,
      form_version: 3,
      status: 'new',
      name: 'Asha',
      phone: '+919876543210',
      whatsapp_consent: true,
      consent_text: 'WhatsApp me.',
      utm: { utm_source: 'ig' },
      reference: body.confirmation.reference,
    })
    expect(row.ip_hash).toMatch(/^[a-f0-9]{64}$/)
    expect(row.schema_snapshot).toEqual(SCHEMA)

    // The CRM step runs after the reply.
    expect(h.ingest).not.toHaveBeenCalled()
    for (const task of h.afterTasks) await task()
    expect(h.ingest).toHaveBeenCalledWith(fake.db, 'A', row.id)
  })

  it('offers "Continue on WhatsApp" with the reference, in the form’s language', async () => {
    fake.tables.forms[0].settings = {
      require_captcha: false,
      language: 'es',
      whatsapp_cta: { enabled: true, text: '', button_label: 'Chatea', phone: '34612345678' },
    }
    const { confirmation } = await (await submit(good())).json()
    expect(confirmation.whatsapp.label).toBe('Chatea')
    const url = new URL(confirmation.whatsapp.url)
    expect(url.origin + url.pathname).toBe('https://wa.me/34612345678')
    expect(url.searchParams.get('text')).toBe(`¡Hola! Acabo de rellenar «Enquiry».\nReferencia: ${confirmation.reference}`)
  })

  it('refuses cross-origin posts, unknown and draft forms, and closed ones', async () => {
    expect((await submit(good(), { origin: 'https://evil.test' })).status).toBe(403)
    fake.tables.forms[0].status = 'draft'
    expect((await submit(good())).status).toBe(404)
    fake.tables.forms[0].status = 'closed'
    const closed = await submit(good())
    expect(closed.status).toBe(410)
    expect(await closed.json()).toMatchObject({ code: 'closed' })
    fake.tables.forms[0].status = 'published'
    fake.tables.forms[0].settings = { require_captcha: false, max_responses: 1 }
    fake.tables.forms[0].response_count = 1
    expect(await (await submit(good())).json()).toMatchObject({ code: 'closed', state: 'full' })
    expect(fake.tables.form_responses).toHaveLength(0)
  })

  it('returns per-question errors for bad answers', async () => {
    const res = await submit(good({ answers: { name1: '', phone1: 'abc' } }))
    expect(res.status).toBe(422)
    expect((await res.json()).errors).toEqual({ name1: 'required', phone1: 'invalid' })
  })

  it('saves honeypot and too-fast submits as spam, with the same success reply', async () => {
    const res = await submit(good({ website: 'http://buy.example' }))
    expect(res.status).toBe(201)
    expect((await res.json()).confirmation.reference).toBeNull()
    await submit(good({ elapsed_ms: 300 }))
    expect(fake.tables.form_responses.map((r) => [r.status, r.spam_reason])).toEqual([
      ['spam', 'honeypot'],
      ['spam', 'too_fast'],
    ])
    expect(h.afterTasks).toHaveLength(0) // spam never reaches the CRM
  })

  describe('captcha', () => {
    beforeEach(() => {
      process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY = 'site'
      process.env.TURNSTILE_SECRET_KEY = 'secret'
      fake.tables.forms[0].settings = { require_captcha: true }
    })

    it('needs a token Cloudflare accepts', async () => {
      expect(await (await submit(good())).json()).toMatchObject({ code: 'captcha_required' })
      h.verify.mockResolvedValueOnce(false)
      const bad = await submit(good({ captcha: 'tok' }))
      expect(bad.status).toBe(400)
      expect(await bad.json()).toMatchObject({ code: 'captcha_failed' })
      expect((await submit(good({ captcha: 'tok' }))).status).toBe(201)
      expect(h.verify).toHaveBeenLastCalledWith('tok', expect.any(String), 'secret')
    })

    it('is skipped for forms that turned it off', async () => {
      fake.tables.forms[0].settings = { require_captcha: false }
      expect((await submit(good())).status).toBe(201)
      expect(h.verify).not.toHaveBeenCalled()
    })
  })

  it('rate-limits rapid submits from one IP', async () => {
    const codes: number[] = []
    for (let i = 0; i < 7; i++) codes.push((await submit(good(), { ip: '203.0.113.9' })).status)
    expect(codes.slice(0, 5).every((c) => c === 201)).toBe(true)
    expect(codes.slice(5)).toEqual([429, 429])
  })

  describe('one response per phone', () => {
    beforeEach(() => {
      fake.tables.forms[0].settings = { require_captcha: false, limit_one_per: 'phone' }
    })

    it('refuses a second response', async () => {
      expect((await submit(good())).status).toBe(201)
      const again = await submit(good())
      expect(again.status).toBe(409)
      expect(await again.json()).toMatchObject({ code: 'already_responded' })
      expect(fake.tables.form_responses).toHaveLength(1)
    })

    it('or replaces the first one', async () => {
      fake.tables.forms[0].settings = { require_captcha: false, limit_one_per: 'phone', duplicate_action: 'update' }
      const first = await (await submit(good())).json()
      fake.tables.form_responses[0].ingested_at = '2026-12-08T00:00:00Z'
      const second = await (await submit(good({ answers: { name1: 'Asha R', phone1: '+91 98765 43210' } }))).json()
      expect(fake.tables.form_responses).toHaveLength(1)
      expect(fake.tables.form_responses[0]).toMatchObject({ name: 'Asha R', ingested_at: null })
      expect(second.confirmation.reference).toBe(first.confirmation.reference)
    })
  })

  describe('files', () => {
    const token = (extra: Record<string, unknown> = {}) =>
      signUploadToken({
        form: FORM,
        field: 'cv',
        path: 'account-A/forms/f/abc-cv.pdf',
        name: 'cv.pdf',
        mime: 'application/pdf',
        size: 999,
        exp: Date.now() + 60_000,
        ...extra,
      })

    it('attaches uploaded files and stores their names as the answer', async () => {
      const res = await submit(good({ answers: { name1: 'Asha', phone1: '9876543210', cv: [token()] } }))
      expect(res.status).toBe(201)
      expect(fake.tables.form_responses[0].answers).toMatchObject({ cv: ['cv.pdf'] })
      expect(fake.tables.form_response_files).toEqual([
        expect.objectContaining({
          account_id: 'A',
          response_id: fake.tables.form_responses[0].id,
          field_id: 'cv',
          storage_path: 'account-A/forms/f/abc-cv.pdf',
          size_bytes: 999,
        }),
      ])
    })

    it('rejects tokens for another form, another question, or that expired', async () => {
      for (const t of [token({ form: 'other' }), token({ field: 'name1' }), token({ exp: Date.now() - 1 }), 'forged.token']) {
        const res = await submit(good({ answers: { name1: 'Asha', phone1: '9876543210', cv: [t] } }))
        expect(res.status).toBe(422)
        expect((await res.json()).errors).toEqual({ cv: 'invalid' })
      }
      expect(fake.tables.form_response_files).toHaveLength(0)
    })
  })
})
