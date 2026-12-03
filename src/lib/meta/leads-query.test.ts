import { describe, expect, it } from 'vitest'
import {
  dayStartIso,
  decodeLeadCursor,
  encodeLeadCursor,
  leadSearchFilter,
  parseLeadsQuery,
  serializeLead,
  type LeadRow,
} from './leads-query'

const qs = (s: string) => parseLeadsQuery(new URLSearchParams(s))

describe('parseLeadsQuery', () => {
  it('reads filters with defaults', () => {
    expect(qs('')).toEqual({ q: null, statuses: [], formId: null, campaignId: null, from: null, to: null, limit: 50, cursor: null })
    expect(qs('status=new,contacted,new&form=12&campaign_id=34&from=2026-11-01&to=2026-11-30&limit=500&q=priya')).toMatchObject({
      statuses: ['new', 'contacted'],
      formId: '12',
      campaignId: '34',
      from: '2026-11-01',
      to: '2026-11-30',
      limit: 100,
      q: 'priya',
    })
  })

  it('rejects malformed filters', () => {
    expect(qs('status=hot')).toBeNull()
    expect(qs('form=abc')).toBeNull()
    expect(qs('from=2026-13-01')).toBeNull()
    expect(qs('from=2026-11-10&to=2026-11-01')).toBeNull()
  })

  it('strips characters that would break a PostgREST or()', () => {
    expect(qs('q=a,b(c)*')?.q).toBe('abc')
  })
})

describe('cursor', () => {
  it('round-trips and rejects tampering', () => {
    const row = { created_time: '2026-12-01T10:00:00.000Z', id: '6a1f6c1e-5b8a-4c7e-9d3e-0f1a2b3c4d5e' }
    expect(decodeLeadCursor(encodeLeadCursor(row))).toEqual({ createdTime: row.created_time, id: row.id })
    expect(decodeLeadCursor(Buffer.from('2026-12-01|not-a-uuid').toString('base64url'))).toBeNull()
    expect(decodeLeadCursor('%%%')).toBeNull()
    // PostgREST's microsecond timestamps survive the round trip…
    const micro = { created_time: '2026-12-02T04:13:53.100635+00:00', id: row.id }
    expect(decodeLeadCursor(encodeLeadCursor(micro))?.createdTime).toBe(micro.created_time)
    // …but nothing that could break out of the quoted filter value does.
    expect(decodeLeadCursor(Buffer.from(`2026-12-01T00:00:00Z",id.gt.0|${row.id}`).toString('base64url'))).toBeNull()
    expect(decodeLeadCursor(null)).toBeNull()
  })
})

describe('dayStartIso', () => {
  it('gives the start of the day in the given time zone', () => {
    expect(dayStartIso('2026-12-03', 'Asia/Kolkata')).toBe('2026-12-02T18:30:00.000Z')
    expect(dayStartIso('2026-12-03', 'UTC')).toBe('2026-12-03T00:00:00.000Z')
    expect(dayStartIso('2026-12-03', 'Nope/Zone')).toBe('2026-12-03T00:00:00.000Z')
  })
})

describe('leadSearchFilter', () => {
  it('searches name, email and phone digits', () => {
    expect(leadSearchFilter('98765 43')).toBe('full_name.ilike.*98765 43*,email.ilike.*98765 43*,phone.ilike.*9876543*')
    expect(leadSearchFilter('ravi_k')).toBe('full_name.ilike.*ravi\\_k*,email.ilike.*ravi\\_k*,phone.ilike.*ravi\\_k*')
    expect(leadSearchFilter('(),')).toBeNull()
  })
})

describe('serializeLead', () => {
  it('produces the public shape without internal columns', () => {
    const out = serializeLead({ id: 'l1', leadgen_id: '9', full_name: 'A', answers: null, assigned_to: 'u1' } as unknown as LeadRow, 'Kitchen form')
    expect(out).toMatchObject({ id: 'l1', leadgen_id: '9', name: 'A', answers: [], form_name: 'Kitchen form' })
    expect(out).not.toHaveProperty('assigned_to')
    expect(out).not.toHaveProperty('field_data')
  })
})
