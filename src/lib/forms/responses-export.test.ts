import { describe, expect, it } from 'vitest'
import { csvLine, exportColumns, exportHeaders, exportRow, FIXED_COLUMNS, responsesFileName, type ExportContext } from './responses-export'
import type { ResponseRow } from './responses-query'
import type { FormSchema } from './schema'

const current: FormSchema = {
  sections: [
    {
      id: 's',
      title: '',
      fields: [
        { id: 'name', type: 'short_text', label: 'Name', maps_to: 'name' },
        { id: 'days', type: 'checkboxes', label: 'Days', options: [{ id: 'mon', label: 'Mon' }, { id: 'tue', label: 'Tue' }] },
      ],
    },
  ],
}
const older: FormSchema = {
  sections: [{ id: 's', title: '', fields: [{ id: 'note', type: 'paragraph', label: 'Note' }] }],
}

const t = (key: string, values?: Record<string, string | number>) =>
  key === 'removedColumn' ? `${values?.label} (removed)` : key === 'yes' ? 'Yes' : key === 'no' ? 'No' : key
const tLeads = (key: string) => `L:${key}`

const row = (extra: Partial<ResponseRow> = {}): ResponseRow => ({
  id: 'r1',
  form_id: 'f1',
  form_version: 2,
  reference: 'F-7K2Q9',
  submitted_at: '2026-12-08T04:35:00Z',
  name: 'Priya',
  email: 'priya@example.com',
  phone: '+919845012345',
  phone_raw: null,
  status: 'new',
  spam_reason: null,
  answers: { name: 'Priya', days: ['mon', 'tue'], note: '=cmd()' },
  schema_snapshot: current,
  utm: { utm_source: 'google', utm_medium: 'cpc', utm_campaign: 'diwali' },
  page_url: null,
  referrer: null,
  contact_id: 'c1',
  lead_id: 'l1',
  conversation_id: null,
  whatsapp_consent: true,
  consent_text: 'OK',
  ingested_at: null,
  ingest_error: null,
  ...extra,
})

const ctx: ExportContext = {
  current,
  versions: new Map([
    [2, current],
    [1, older],
  ]),
  leads: new Map([['l1', { id: 'l1', status: 'contacted', assigned_to: 'u1', auto_message_status: 'read', auto_message_error: null }]]),
  memberName: new Map([['u1', 'Asha']]),
  t,
  tLeads,
  tz: 'Asia/Kolkata',
}

describe('responses export', () => {
  const columns = exportColumns(ctx)

  it('puts the fixed columns first, then questions, removed ones marked', () => {
    const headers = exportHeaders(columns, t)
    expect(headers.slice(0, FIXED_COLUMNS.length)).toEqual(FIXED_COLUMNS.map((k) => `columns.${k}`))
    expect(headers.slice(FIXED_COLUMNS.length)).toEqual(['Name', 'Days', 'Note (removed)'])
  })

  it('writes a row in the account time zone, checkboxes joined with "; "', () => {
    const cells = exportRow(row(), columns, ctx)
    expect(cells).toEqual([
      '2026-12-08 10:05',
      'F-7K2Q9',
      'Priya',
      '+919845012345',
      'priya@example.com',
      'status.new',
      'L:status.contacted',
      'Asha',
      'L:autoMessage.read',
      'Yes',
      'google',
      'cpc',
      'diwali',
      'Priya',
      'Mon; Tue',
      '=cmd()',
    ])
  })

  it('leaves lead columns empty for a response without a lead', () => {
    const cells = exportRow(row({ lead_id: null, whatsapp_consent: null, utm: {} }), columns, ctx)
    expect(cells.slice(6, 13)).toEqual(['', '', '', '', '', '', ''])
  })

  it('keeps phones as text and escapes formulas in CSV', () => {
    const line = csvLine(exportRow(row(), columns, ctx))
    expect(line).toContain('"=""+919845012345"""')
    expect(line).toContain("'=cmd()")
    expect(line).toContain('Mon; Tue')
  })

  it('names the file after the form and the day', () => {
    const now = new Date('2026-12-08T20:00:00Z')
    expect(responsesFileName('Course enquiry!', 'csv', now, 'UTC')).toBe('course-enquiry-responses-2026-12-08.csv')
    expect(responsesFileName('Course enquiry', 'xlsx', now, 'Asia/Kolkata')).toBe('course-enquiry-responses-2026-12-09.xlsx')
    expect(responsesFileName('தொடர்பு படிவம்', 'csv', now, 'UTC')).toMatch(/^தொடர்பு-படிவம்-responses-/)
    expect(responsesFileName('***', 'csv', now, 'UTC')).toBe('form-responses-2026-12-08.csv')
  })
})
