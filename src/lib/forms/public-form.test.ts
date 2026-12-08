import { describe, expect, it } from 'vitest'
import { makeFakeDb } from '@/lib/meta/testing/fake-db'
import type { DbClient } from '@/lib/db/types'
import { loadPublicAccount, loadPublicForm, publicSchema, publicSettings } from './public-form'
import { defaultSettings, type FormSchema } from './schema'

const CF = '22222222-2222-4222-8222-222222222222'
const DRAFT: FormSchema = { sections: [{ id: 's', title: '', fields: [{ id: 'a', type: 'short_text', label: 'Draft only' }] }] }
const LIVE: FormSchema = {
  sections: [
    {
      id: 's',
      title: '',
      fields: [
        { id: 'a', type: 'short_text', label: 'Budget', maps_to: { custom_field_id: CF } },
        { id: 'b', type: 'phone', label: 'Phone', maps_to: 'phone' },
      ],
    },
  ],
}
const row = (public_id: string, extra: Record<string, unknown> = {}) => ({
  id: `id-${public_id}`,
  account_id: 'A',
  public_id,
  title: 'T',
  description: null,
  status: 'published',
  version: 2,
  schema: DRAFT,
  published_schema: LIVE,
  settings: {},
  theme: {},
  response_count: 0,
  deleted_at: null,
  ...extra,
})

const db = () =>
  makeFakeDb({
    forms: [
      row('PublishedForm0001'),
      row('DraftFormxxxx0002', { status: 'draft', published_schema: null }),
      row('DeletedFormxx0003', { deleted_at: '2026-12-01T00:00:00Z' }),
      row('ClosedFormxxx0004', { status: 'closed' }),
      row('ExpiredFormxx0005', { settings: { close_at: '2026-01-01T00:00:00Z' } }),
    ],
    accounts: [{ id: 'A', name: ' Acme Kitchens ', lead_phone_country_code: '44' }],
  }).db as unknown as DbClient

describe('loadPublicForm', () => {
  it('serves the published schema, never the draft', async () => {
    const f = await loadPublicForm(db(), 'PublishedForm0001')
    expect(f).toMatchObject({ state: 'open', version: 2, accountId: 'A' })
    expect(f!.schema).toEqual(LIVE)
  })

  it('treats drafts, deleted forms and bad ids as missing', async () => {
    for (const id of ['DraftFormxxxx0002', 'DeletedFormxx0003', 'NoSuchFormxx9999', 'bad id!']) {
      expect(await loadPublicForm(db(), id)).toBeNull()
    }
  })

  it('reports closed, past-deadline forms', async () => {
    expect((await loadPublicForm(db(), 'ClosedFormxxx0004'))!.state).toBe('closed')
    expect((await loadPublicForm(db(), 'ExpiredFormxx0005', new Date('2026-12-08T00:00:00Z')))!.state).toBe('expired')
  })
})

describe('what the browser gets', () => {
  it('drops contact mappings (internal custom-field ids) from the schema', () => {
    const json = JSON.stringify(publicSchema(LIVE))
    expect(json).not.toContain(CF)
    expect(json).not.toContain('maps_to')
    expect(publicSchema(LIVE).sections[0].fields.map((f) => f.label)).toEqual(['Budget', 'Phone'])
  })

  it('only the page’s settings', () => {
    expect(Object.keys(publicSettings(defaultSettings())).sort()).toEqual(['language', 'privacy_url', 'purpose_text', 'require_captcha'])
  })

  it('the business name and phone country', async () => {
    expect(await loadPublicAccount(db(), 'A')).toEqual({ name: 'Acme Kitchens', countryCode: '44' })
  })
})
