import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from '@/lib/meta/testing/fake-db'

const h = vi.hoisted(() => ({ put: vi.fn(async () => {}), store: true }))
vi.mock('@/lib/db/server', () => ({ serviceDb: () => fake.db }))
vi.mock('@/lib/storage/s3', () => ({
  objectStore: () => (h.store ? { put: h.put, get: vi.fn(), delete: vi.fn() } : null),
}))

import { __resetRateLimitForTests } from '@/lib/rate-limit'
import { verifyUploadToken } from '@/lib/forms/public-secrets'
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
        { id: 'name1', type: 'short_text', label: 'Name' },
        { id: 'cv', type: 'file_upload', label: 'CV', file: { kinds: ['pdf'], maxSizeMb: 1, maxFiles: 1 } },
      ],
    },
  ],
}
const PDF = new Uint8Array([...'%PDF-1.7\n'].map((c) => c.charCodeAt(0)))

beforeEach(() => {
  process.env.AUTH_SECRET = 'z'.repeat(40)
  __resetRateLimitForTests()
  h.put.mockClear()
  h.store = true
  fake = makeFakeDb({
    forms: [
      {
        id: FORM,
        account_id: 'A',
        public_id: PUB,
        title: 'Jobs',
        description: null,
        status: 'published',
        version: 1,
        published_schema: SCHEMA,
        settings: {},
        theme: {},
        response_count: 0,
        deleted_at: null,
      },
    ],
  })
})

const upload = (field: string, file: File, origin = 'http://app.test') => {
  const body = new FormData()
  body.set('field', field)
  body.set('file', file)
  return POST(
    new Request(`http://app.test/api/forms/${PUB}/upload`, {
      method: 'POST',
      headers: { host: 'app.test', origin, 'x-real-ip': '198.51.100.1' },
      body,
    }),
    { params: Promise.resolve({ id: PUB }) },
  )
}

describe('POST /api/forms/:publicId/upload', () => {
  it('stores the file privately under the account prefix and returns a token for it', async () => {
    const res = await upload('cv', new File([PDF], 'My CV.pdf', { type: 'application/pdf' }))
    expect(res.status).toBe(201)
    const body = await res.json()
    expect(body).toMatchObject({ ok: true, name: 'My CV.pdf', size: PDF.length })
    const [bucket, path, , mime] = h.put.mock.calls[0] as unknown as [string, string, Uint8Array, string]
    expect(bucket).toBe('form-files')
    expect(path).toMatch(new RegExp(`^account-A/forms/${FORM}/`))
    expect(mime).toBe('application/pdf')
    expect(verifyUploadToken(body.token)).toMatchObject({ form: FORM, field: 'cv', path, name: 'My CV.pdf' })
  })

  it('refuses the wrong type, a disguised file, an oversized one and non-file questions', async () => {
    const html = new TextEncoder().encode('<html><script>x</script>')
    expect((await upload('cv', new File([PDF], 'a.png', { type: 'image/png' }))).status).toBe(415)
    expect((await upload('cv', new File([html], 'cv.pdf', { type: 'application/pdf' }))).status).toBe(415)
    const big = new Uint8Array(1024 * 1024 + 1)
    big.set(PDF)
    expect((await upload('cv', new File([big], 'big.pdf', { type: 'application/pdf' }))).status).toBe(413)
    expect((await upload('name1', new File([PDF], 'a.pdf', { type: 'application/pdf' }))).status).toBe(400)
    expect(h.put).not.toHaveBeenCalled()
  })

  it('refuses cross-origin calls and closed forms, and says when storage is missing', async () => {
    const file = () => new File([PDF], 'a.pdf', { type: 'application/pdf' })
    expect((await upload('cv', file(), 'https://evil.test')).status).toBe(403)
    fake.tables.forms[0].status = 'closed'
    expect((await upload('cv', file())).status).toBe(410)
    h.store = false
    expect((await upload('cv', file())).status).toBe(503)
  })
})
