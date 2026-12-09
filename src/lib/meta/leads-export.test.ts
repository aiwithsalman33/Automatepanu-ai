import { describe, expect, it } from 'vitest'
import { getT } from '@/lib/i18n/translate'
import { buildLeadExport, exportFileName, formatExportTime, isExportFormat, type ExportLeadRow } from './leads-export'

const t = getT('Leads.export')

const row = (extra: Partial<ExportLeadRow> = {}): ExportLeadRow => ({
  id: 'l1',
  leadgen_id: '9001',
  form_id: '700',
  ad_name: 'Ad 1',
  adset_name: 'Set 1',
  campaign_name: 'Kitchen',
  platform: 'ig',
  is_organic: false,
  created_time: '2026-12-01T10:00:00.000Z',
  full_name: 'Priya',
  email: 'p@example.com',
  phone: '+919845012345',
  city: 'Kochi',
  company: null,
  answers: [
    { key: 'full_name', label: 'Full name', value: 'Priya' },
    { key: 'budget', label: 'Budget?', value: '5 lakh' },
  ],
  status: 'qualified',
  assigned_to: 'u1',
  source: 'webhook',
  website_form_id: null,
  whatsapp_consent: true,
  auto_message_status: 'delivered',
  replied_at: null,
  ...extra,
})

const lookups = { formName: new Map([['700', 'Kitchen enquiry']]), memberName: new Map([['u1', 'Asha']]) }

describe('buildLeadExport', () => {
  it('names the website form of a website-form lead', () => {
    const FORM = '11111111-1111-4111-8111-111111111111'
    const { headers, rows } = buildLeadExport(
      [row({ source: 'website_form', form_id: null, leadgen_id: null, website_form_id: FORM })],
      { ...lookups, websiteFormName: new Map([[FORM, 'Course enquiry']]) },
      t,
      'UTC',
    )
    expect(rows[0][headers.indexOf('Form')]).toBe('Course enquiry')
  })

  it('labels the fixed columns and adds one column per form question', () => {
    const { headers, rows } = buildLeadExport([row()], lookups, t, 'Asia/Kolkata')
    expect(headers.slice(0, 4)).toEqual(['Created', 'Name', 'Phone', 'Email'])
    expect(headers).toContain('Budget?')
    expect(headers).not.toContain('Full name') // already the Name column
    const cells = Object.fromEntries(headers.map((h, i) => [h, rows[0][i]]))
    expect(cells).toMatchObject({
      Created: '2026-12-01 15:30',
      Status: 'Qualified',
      'Assigned to': 'Asha',
      Source: 'Meta lead form',
      Form: 'Kitchen enquiry',
      Platform: 'Instagram',
      'WhatsApp consent': 'Yes',
      'WhatsApp auto-message': 'Delivered',
      'Meta lead ID': '9001',
      'Budget?': '5 lakh',
    })
  })

  it('handles manual and organic leads, blanks and unknown values', () => {
    const { headers, rows } = buildLeadExport(
      [
        row({
          source: 'manual',
          leadgen_id: null,
          form_id: null,
          platform: 'xyz',
          is_organic: true,
          assigned_to: null,
          whatsapp_consent: null,
          auto_message_status: null,
          answers: [{ key: 'notes', label: 'Notes', value: 'Walk-in' }],
        }),
      ],
      lookups,
      t,
      'UTC',
    )
    const cells = Object.fromEntries(headers.map((h, i) => [h, rows[0][i]]))
    expect(cells).toMatchObject({
      Source: 'Added by hand',
      Ad: 'Organic',
      Form: '',
      Platform: 'xyz',
      'Assigned to': '',
      'WhatsApp consent': '',
      'WhatsApp auto-message': '',
      'Meta lead ID': '',
      Notes: 'Walk-in',
    })
  })

  it('lines answers up by question across forms', () => {
    const { headers, rows } = buildLeadExport(
      [
        row({ answers: [{ key: 'budget', label: 'Budget?', value: '5' }] }),
        row({ answers: [{ key: 'size', label: 'Size', value: 'L' }] }),
      ],
      lookups,
      t,
      'UTC',
    )
    const b = headers.indexOf('Budget?')
    const s = headers.indexOf('Size')
    expect([rows[0][b], rows[0][s], rows[1][b], rows[1][s]]).toEqual(['5', '', '', 'L'])
  })
})

describe('helpers', () => {
  it('formats times in the time zone and names the file by date', () => {
    expect(formatExportTime('2026-12-04T20:00:00.000Z', 'Asia/Kolkata')).toBe('2026-12-05 01:30')
    expect(formatExportTime(null, 'UTC')).toBe('')
    expect(exportFileName('xlsx', new Date('2026-12-04T20:00:00.000Z'), 'Asia/Kolkata')).toBe('leads-2026-12-05.xlsx')
    expect(isExportFormat('csv') && isExportFormat('xlsx') && !isExportFormat('pdf')).toBe(true)
  })
})
