import { describe, expect, it } from 'vitest'
import { serializeResponseV1, v1Answers } from './responses-v1'
import type { ResponseRow } from './responses-query'
import type { FormSchema } from './schema'

const schema: FormSchema = {
  sections: [
    {
      id: 's',
      title: '',
      fields: [
        { id: 'intro', type: 'heading', label: 'Hi' },
        { id: 'budget', type: 'dropdown', label: 'Budget', options: [{ id: 'b1', label: '5–10 lakh' }] },
        { id: 'days', type: 'checkboxes', label: 'Days', options: [{ id: 'mon', label: 'Mon' }, { id: 'tue', label: 'Tue' }] },
        { id: 'skip', type: 'short_text', label: 'Skipped' },
      ],
    },
  ],
}

describe('v1 responses', () => {
  it('labels answers with the version the person saw and skips empty ones', () => {
    expect(v1Answers(schema, { budget: 'b1', days: ['mon', 'tue'], skip: '', stray: 'x' })).toEqual([
      { key: 'budget', label: 'Budget', type: 'dropdown', value: 'b1', text: '5–10 lakh' },
      { key: 'days', label: 'Days', type: 'checkboxes', value: ['mon', 'tue'], text: 'Mon; Tue' },
    ])
    expect(v1Answers(null, { budget: 'b1' })).toEqual([])
  })

  it('leaves out the snapshot and anything internal', () => {
    const r = {
      id: 'r1',
      form_id: 'f1',
      form_version: 1,
      reference: 'F-1',
      submitted_at: '2026-12-08T10:00:00Z',
      name: 'Priya',
      email: null,
      phone: '+919845012345',
      phone_raw: null,
      status: 'new',
      spam_reason: null,
      answers: { budget: 'b1' },
      schema_snapshot: schema,
      utm: { utm_source: 'google' },
      page_url: 'https://example.com',
      referrer: null,
      contact_id: 'c1',
      lead_id: null,
      conversation_id: null,
      whatsapp_consent: null,
      consent_text: null,
      ingested_at: '2026-12-08T10:00:01Z',
      ingest_error: 'boom',
    } satisfies ResponseRow
    const out = serializeResponseV1(r, [])
    expect(out).not.toHaveProperty('schema_snapshot')
    expect(out).not.toHaveProperty('ingest_error')
    expect(out).not.toHaveProperty('spam_reason')
    expect(out.answers).toHaveLength(1)
    expect(out.utm).toEqual({ utm_source: 'google' })
  })
})
