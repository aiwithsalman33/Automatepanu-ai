import { describe, expect, it } from 'vitest'
import {
  cleanMapping,
  customFieldId,
  defaultTarget,
  humanizeKey,
  isFieldTarget,
  mapLeadFields,
  parseConsent,
  parseLeadgenWebhook,
  toE164,
} from './lead-fields'

describe('toE164', () => {
  it('keeps numbers that already have a country code', () => {
    expect(toE164('+91 98765 43210')).toBe('+919876543210')
    expect(toE164('+1 (415) 555-1212')).toBe('+14155551212')
    expect(toE164('0091 98765-43210')).toBe('+919876543210')
  })

  it('adds the default country to national numbers', () => {
    expect(toE164('9876543210')).toBe('+919876543210')
    expect(toE164('09876543210')).toBe('+919876543210')
    expect(toE164('919876543210')).toBe('+919876543210')
    expect(toE164('4155551212', '1')).toBe('+14155551212')
  })

  it('refuses what it cannot read', () => {
    expect(toE164('')).toBeNull()
    expect(toE164(null)).toBeNull()
    expect(toE164('12345')).toBeNull()
    expect(toE164('call me')).toBeNull()
    expect(toE164('+0123456789')).toBeNull()
    expect(toE164('0987654321')).toBeNull() // 10 digits starting with 0
  })
})

describe('defaultTarget / cleanMapping', () => {
  it('maps standard keys and question types', () => {
    expect(defaultTarget('full_name')).toBe('name')
    expect(defaultTarget('phone_number')).toBe('phone')
    expect(defaultTarget('EMAIL')).toBe('email')
    expect(defaultTarget('whats_your_budget?')).toBe('custom')
    expect(defaultTarget('q_17', 'CITY')).toBe('city')
  })

  it('drops unknown targets and junk', () => {
    expect(cleanMapping({ a: 'email', b: 'password', c: 3, '': 'name' })).toEqual({ a: 'email' })
    expect(cleanMapping(null)).toEqual({})
    expect(cleanMapping(['email'])).toEqual({})
  })

  it('humanizes keys', () => {
    expect(humanizeKey('preferred_visit_time')).toBe('Preferred visit time')
  })
})

describe('mapLeadFields', () => {
  const fieldData = [
    { name: 'full_name', values: ['Priya Sharma'] },
    { name: 'email', values: ['Priya@Example.com'] },
    { name: 'phone_number', values: ['098765 43210'] },
    { name: 'city', values: ['Bengaluru'] },
    { name: 'budget', values: ['5-8 lakh'] },
    { name: 'rooms', values: ['Kitchen', 'Wardrobe'] },
    { name: 'empty', values: [] },
  ]
  const questions = [{ key: 'budget', label: 'What is your budget?', type: 'CUSTOM' }]

  it('fills the standard fields and keeps the rest as answers', () => {
    expect(mapLeadFields(fieldData, questions)).toEqual({
      fullName: 'Priya Sharma',
      email: 'priya@example.com',
      phone: '+919876543210',
      phoneRaw: null,
      city: 'Bengaluru',
      company: null,
      answers: [
        { key: 'budget', label: 'What is your budget?', value: '5-8 lakh' },
        { key: 'rooms', label: 'Rooms', value: 'Kitchen, Wardrobe' },
      ],
    })
  })

  it('follows the form mapping over the defaults', () => {
    const out = mapLeadFields(fieldData, questions, { city: 'custom', budget: 'ignore', rooms: 'ignore' })
    expect(out.city).toBeNull()
    expect(out.answers).toEqual([{ key: 'city', label: 'City', value: 'Bengaluru' }])
  })

  it('joins first and last names, keeps an unreadable phone as typed, and a bad email as an answer', () => {
    const out = mapLeadFields([
      { name: 'first_name', values: ['Ravi'] },
      { name: 'last_name', values: ['Kumar'] },
      { name: 'phone_number', values: ['12345'] },
      { name: 'email', values: ['not-an-email'] },
    ])
    expect(out.fullName).toBe('Ravi Kumar')
    expect(out.phone).toBeNull()
    expect(out.phoneRaw).toBe('12345')
    expect(out.email).toBeNull()
    expect(out.answers).toEqual([{ key: 'email', label: 'Email', value: 'not-an-email' }])
  })

  it('survives garbage', () => {
    expect(mapLeadFields(undefined).answers).toEqual([])
    expect(mapLeadFields([{ name: 5 } as never, null as never]).fullName).toBeNull()
  })
})

describe('parseLeadgenWebhook', () => {
  it('reads leadgen changes and skips everything else', () => {
    const body = {
      object: 'page',
      entry: [
        {
          id: '111',
          changes: [
            { field: 'leadgen', value: { leadgen_id: '999', page_id: '111', form_id: '222', ad_id: '333', created_time: 1764720000 } },
            { field: 'feed', value: { leadgen_id: '1' } },
            { field: 'leadgen', value: { leadgen_id: 'abc', page_id: '111' } },
            { field: 'leadgen', value: { leadgen_id: 1000 } }, // page from entry.id
          ],
        },
      ],
    }
    expect(parseLeadgenWebhook(body)).toEqual([
      { pageId: '111', formId: '222', leadgenId: '999', adId: '333', adgroupId: null, createdTime: 1764720000 },
      { pageId: '111', formId: null, leadgenId: '1000', adId: null, adgroupId: null, createdTime: null },
    ])
  })

  it('ignores non-page objects and junk', () => {
    expect(parseLeadgenWebhook({ object: 'whatsapp_business_account', entry: [] })).toEqual([])
    expect(parseLeadgenWebhook(null)).toEqual([])
    expect(parseLeadgenWebhook({ object: 'page', entry: [{ changes: 'x' }] })).toEqual([])
  })
})

describe('custom-field targets and company', () => {
  const FIELD = 'field:2b1f6a8e-1c2d-4e5f-8a9b-0c1d2e3f4a5b'

  it('recognises field:<uuid> targets only', () => {
    expect(isFieldTarget(FIELD)).toBe(true)
    expect(customFieldId(FIELD)).toBe('2b1f6a8e-1c2d-4e5f-8a9b-0c1d2e3f4a5b')
    expect(isFieldTarget('field:nope')).toBe(false)
    expect(customFieldId('company')).toBeNull()
    expect(isFieldTarget('company')).toBe(true)
  })

  it('maps company by default and custom-field answers with their field id', () => {
    const out = mapLeadFields(
      [
        { name: 'company_name', values: ['Sharma Interiors'] },
        { name: 'budget', values: ['5 lakh'] },
      ],
      [{ key: 'budget', label: 'Budget?', type: 'CUSTOM' }],
      { budget: FIELD },
    )
    expect(out.company).toBe('Sharma Interiors')
    expect(out.answers).toEqual([
      { key: 'budget', label: 'Budget?', value: '5 lakh', fieldId: '2b1f6a8e-1c2d-4e5f-8a9b-0c1d2e3f4a5b' },
    ])
  })
})

describe('parseConsent', () => {
  it('is unknown without responses', () => {
    expect(parseConsent(undefined)).toEqual({ consent: null, responses: null })
    expect(parseConsent([])).toEqual({ consent: null, responses: null })
    expect(parseConsent('yes')).toEqual({ consent: null, responses: null })
  })

  it('prefers a WhatsApp checkbox over the others', () => {
    const out = parseConsent([
      { checkbox_key: 'terms', is_checked: '1' },
      { checkbox_key: 'whatsapp_optin', is_checked: false },
    ])
    expect(out.consent).toBe(false)
    expect(out.responses).toHaveLength(2)
    expect(parseConsent([{ checkbox_key: 'WhatsApp updates', is_checked: true }]).consent).toBe(true)
  })

  it('falls back to any ticked disclaimer when none mentions WhatsApp', () => {
    expect(parseConsent([{ checkbox_key: 'marketing', is_checked: '1' }]).consent).toBe(true)
    expect(parseConsent([{ checkbox_key: 'marketing', is_checked: '0' }]).consent).toBe(false)
  })
})
