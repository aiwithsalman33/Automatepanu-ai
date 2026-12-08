import { describe, expect, it } from 'vitest'
import {
  applyLeadFilters,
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
    expect(qs('')).toEqual({ q: null, statuses: [], formId: null, campaignId: null, pageId: null, autoMessage: null, source: null, assignee: null, from: null, to: null, limit: 50, cursor: null })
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

  it('reads the Page and auto-message filters', () => {
    expect(qs('page=111&auto_message=failed')).toMatchObject({ pageId: '111', autoMessage: 'failed' })
    expect(qs('page_id=222&auto_message=none')).toMatchObject({ pageId: '222', autoMessage: 'none' })
    expect(qs('status=won,lost,invalid')?.statuses).toEqual(['won', 'lost', 'invalid'])
  })

  it('reads the assignee filter', () => {
    const me = '11111111-1111-4111-8111-111111111111'
    const other = '22222222-2222-4222-8222-222222222222'
    expect(parseLeadsQuery(new URLSearchParams('assigned=me'), { userId: me })?.assignee).toBe(me)
    expect(qs(`assigned=${other}`)?.assignee).toBe(other)
    expect(qs('assigned=none')?.assignee).toBe('none')
    // No signed-in user (API keys): "me" means nothing.
    expect(qs('assigned=me')).toBeNull()
    expect(qs('assigned=bob')).toBeNull()
  })

  it('reads the source filter (Meta form or added by hand)', () => {
    expect(qs('source=manual')?.source).toBe('manual')
    expect(qs('source=meta')?.source).toBe('meta')
    expect(qs('source=form')?.source).toBe('form')
    expect(qs('source=webhook')).toBeNull()
  })

  it('rejects malformed filters', () => {
    expect(qs('page=abc')).toBeNull()
    expect(qs('auto_message=bounced')).toBeNull()
    expect(qs('status=converted')).toBeNull()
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

  it('includes consent and auto-message state, and keeps custom-field ids internal', () => {
    const out = serializeLead({
      id: 'l1',
      leadgen_id: '9',
      company: 'Sharma Interiors',
      whatsapp_consent: true,
      auto_message_status: 'failed',
      auto_message_error: 'Not a WhatsApp number',
      replied_at: null,
      answers: [{ key: 'budget', label: 'Budget', value: '5 lakh', fieldId: 'f1' }],
    } as unknown as LeadRow)
    expect(out).toMatchObject({
      company: 'Sharma Interiors',
      whatsapp_consent: true,
      auto_message_status: 'failed',
      auto_message_error: 'Not a WhatsApp number',
      replied_at: null,
      answers: [{ key: 'budget', label: 'Budget', value: '5 lakh' }],
    })
    expect(out.answers[0]).not.toHaveProperty('fieldId')
  })
})

describe('applyLeadFilters', () => {
  const recorder = () => {
    const calls: unknown[][] = []
    const b: Record<string, (...a: unknown[]) => unknown> = {}
    for (const m of ['eq', 'in', 'is', 'gte', 'lt', 'or', 'order', 'limit']) {
      b[m] = (...a: unknown[]) => {
        calls.push([m, ...a])
        return b
      }
    }
    return { b, calls }
  }

  it('scopes to the account and filters by Page and auto-message status', () => {
    const { b, calls } = recorder()
    applyLeadFilters(b, 'A', qs('page=111&auto_message=read')!)
    expect(calls).toContainEqual(['eq', 'account_id', 'A'])
    expect(calls).toContainEqual(['eq', 'page_id', '111'])
    expect(calls).toContainEqual(['eq', 'auto_message_status', 'read'])
  })

  it('source=meta matches only Meta capture paths, not manual or website-form leads', () => {
    const { b, calls } = recorder()
    applyLeadFilters(b, 'A', qs('source=meta')!)
    expect(calls).toContainEqual(['in', 'source', ['webhook', 'reconcile', 'backfill']])
  })

  it('source=form matches website-form leads, source=manual hand-added ones', () => {
    const form = recorder()
    applyLeadFilters(form.b, 'A', qs('source=form')!)
    expect(form.calls).toContainEqual(['eq', 'source', 'website_form'])
    const manual = recorder()
    applyLeadFilters(manual.b, 'A', qs('source=manual')!)
    expect(manual.calls).toContainEqual(['eq', 'source', 'manual'])
  })

  it('"none" means no auto-message was attempted', () => {
    const { b, calls } = recorder()
    applyLeadFilters(b, 'A', qs('auto_message=none')!)
    expect(calls).toContainEqual(['is', 'auto_message_status', null])
    expect(calls.some((c) => c[0] === 'eq' && c[1] === 'auto_message_status')).toBe(false)
  })
})
