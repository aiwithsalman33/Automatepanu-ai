import { describe, expect, it } from 'vitest'
import {
  LEAD_DEDUPE_DEFAULT_HOURS,
  firstName,
  leadRunAt,
  leadTriggerIssues,
  leadTriggerMatches,
  nextWithinHours,
  parseLeadTriggerConfig,
  renderLeadValue,
  usesLeadTokens,
} from './lead-auto-message-config'

describe('parseLeadTriggerConfig', () => {
  it('defaults: consent on, no delay, 24 h dedupe, no filters', () => {
    expect(parseLeadTriggerConfig(undefined)).toEqual({
      pageIds: [],
      formIds: [],
      campaignIds: [],
      requireConsent: true,
      delayMinutes: 0,
      businessHours: null,
      dedupeHours: LEAD_DEDUPE_DEFAULT_HOURS,
    })
  })

  it('reads stored values and drops bad ids', () => {
    const cfg = parseLeadTriggerConfig({
      page_ids: ['111', '111', 'abc', 5],
      form_ids: ['222'],
      campaign_ids: ['333'],
      require_consent: false,
      delay_minutes: '15',
      dedupe_hours: 0,
      business_hours: { start: '09:00', end: '18:00', timezone: 'Asia/Kolkata' },
    })
    expect(cfg.pageIds).toEqual(['111'])
    expect(cfg.formIds).toEqual(['222'])
    expect(cfg.campaignIds).toEqual(['333'])
    expect(cfg.requireConsent).toBe(false)
    expect(cfg.delayMinutes).toBe(15)
    expect(cfg.dedupeHours).toBe(0)
    expect(cfg.businessHours).toEqual({ start: '09:00', end: '18:00', timezone: 'Asia/Kolkata' })
  })

  it('clamps out-of-range numbers and ignores broken business hours', () => {
    const cfg = parseLeadTriggerConfig({
      delay_minutes: 99999,
      dedupe_hours: -3,
      business_hours: { start: '09:00', end: '09:00', timezone: 'UTC' },
    })
    expect(cfg.delayMinutes).toBe(1440)
    expect(cfg.dedupeHours).toBe(0)
    expect(cfg.businessHours).toBeNull()
    expect(parseLeadTriggerConfig({ business_hours: { start: '09:00', end: '17:00', timezone: 'Nowhere/City' } }).businessHours).toBeNull()
  })
})

describe('leadTriggerIssues', () => {
  it('accepts the recipe defaults', () => {
    expect(leadTriggerIssues({ require_consent: true, delay_minutes: 0, dedupe_hours: 24, business_hours: null })).toEqual([])
  })

  it('reports every bad field', () => {
    expect(
      leadTriggerIssues({
        page_ids: ['x'],
        form_ids: 'nope',
        delay_minutes: 1.5,
        dedupe_hours: 500,
        business_hours: { start: '9am', end: '18:00', timezone: 'UTC' },
      }),
    ).toEqual([
      { path: 'trigger.page_ids', issue: 'filterIdInvalid' },
      { path: 'trigger.form_ids', issue: 'filterIdInvalid' },
      { path: 'trigger.delay_minutes', issue: 'delayInvalid' },
      { path: 'trigger.dedupe_hours', issue: 'dedupeInvalid' },
      { path: 'trigger.business_hours', issue: 'businessHoursInvalid' },
    ])
  })

  it('reports a bad time zone separately', () => {
    expect(leadTriggerIssues({ business_hours: { start: '09:00', end: '18:00', timezone: 'Mars/Base' } })).toEqual([
      { path: 'trigger.business_hours.timezone', issue: 'businessHoursTimezone' },
    ])
  })
})

describe('leadTriggerMatches', () => {
  const ctx = { page_id: '1', form_id: '2', campaign_id: '3' }
  it('empty filters match every lead', () => {
    expect(leadTriggerMatches(parseLeadTriggerConfig({}), ctx)).toBe(true)
    expect(leadTriggerMatches(parseLeadTriggerConfig({}), undefined)).toBe(true)
  })
  it('each filter must contain the lead’s id', () => {
    expect(leadTriggerMatches(parseLeadTriggerConfig({ page_ids: ['1'], form_ids: ['2', '9'] }), ctx)).toBe(true)
    expect(leadTriggerMatches(parseLeadTriggerConfig({ form_ids: ['9'] }), ctx)).toBe(false)
    expect(leadTriggerMatches(parseLeadTriggerConfig({ campaign_ids: ['3'] }), { page_id: '1' })).toBe(false)
  })
})

describe('nextWithinHours / leadRunAt', () => {
  const hours = { start: '09:00', end: '18:00', timezone: 'UTC' }
  it('keeps a time inside the window', () => {
    const at = new Date('2026-12-03T10:30:00Z')
    expect(nextWithinHours(at, hours)).toBe(at)
  })
  it('moves an evening lead to the next opening', () => {
    expect(nextWithinHours(new Date('2026-12-03T19:15:20Z'), hours).toISOString()).toBe('2026-12-04T09:00:00.000Z')
  })
  it('moves an early lead to the same morning', () => {
    expect(nextWithinHours(new Date('2026-12-03T07:00:00Z'), hours).toISOString()).toBe('2026-12-03T09:00:00.000Z')
  })
  it('handles windows that cross midnight', () => {
    const night = { start: '20:00', end: '08:00', timezone: 'UTC' }
    const late = new Date('2026-12-03T23:00:00Z')
    expect(nextWithinHours(late, night)).toBe(late)
    expect(nextWithinHours(new Date('2026-12-03T12:00:00Z'), night).toISOString()).toBe('2026-12-03T20:00:00.000Z')
  })
  it('respects the window’s time zone', () => {
    // 03:00 UTC is 08:30 in Kolkata, half an hour before opening.
    const kolkata = { start: '09:00', end: '18:00', timezone: 'Asia/Kolkata' }
    expect(nextWithinHours(new Date('2026-12-03T03:00:00Z'), kolkata).toISOString()).toBe('2026-12-03T03:30:00.000Z')
  })
  it('leadRunAt adds the delay, then applies business hours', () => {
    const now = new Date('2026-12-03T17:50:00Z')
    expect(leadRunAt(parseLeadTriggerConfig({ delay_minutes: 5 }), now).toISOString()).toBe('2026-12-03T17:55:00.000Z')
    expect(
      leadRunAt(parseLeadTriggerConfig({ delay_minutes: 15, business_hours: hours }), now).toISOString(),
    ).toBe('2026-12-04T09:00:00.000Z')
  })
})

describe('renderLeadValue', () => {
  it('fills tokens and uses fallbacks for empty values', () => {
    expect(renderLeadValue('{{lead.first_name | there}}', { 'lead.first_name': 'Priya' })).toBe('Priya')
    expect(renderLeadValue('{{lead.first_name | there}}', { 'lead.first_name': '  ' })).toBe('there')
    expect(renderLeadValue('{{ lead.first_name|there }}', {})).toBe('there')
    expect(renderLeadValue('{{form.name}}', {})).toBe('')
  })
  it('keeps fixed text and WhatsApp placeholders', () => {
    expect(renderLeadValue('your enquiry', {})).toBe('your enquiry')
    expect(renderLeadValue('Hi {{1}}', {})).toBe('Hi {{1}}')
    expect(renderLeadValue('About {{form.name}} on {{page.name}}', { 'form.name': 'Kitchen', 'page.name': 'Acme' })).toBe(
      'About Kitchen on Acme',
    )
  })
  it('form tokens: bare first_name, form.title and answers by question id (case kept)', () => {
    const vars = { first_name: 'Asha', 'form.title': 'Course enquiry', 'answer.Q_1a': 'Python' }
    expect(renderLeadValue('{{first_name | there}}', vars)).toBe('Asha')
    expect(renderLeadValue('{{ FIRST_NAME }}', {})).toBe('')
    expect(renderLeadValue('{{form.title}}: {{answer.Q_1a | a course}}', vars)).toBe('Course enquiry: Python')
    expect(renderLeadValue('{{answer.q_1a | a course}}', vars)).toBe('a course')
    expect(renderLeadValue('{{ANSWER.Q_1a}}', vars)).toBe('Python')
    // Other bare names are WhatsApp's own placeholders: left alone.
    expect(renderLeadValue('Hi {{name}}', vars)).toBe('Hi {{name}}')
  })
  it('usesLeadTokens / firstName', () => {
    expect(usesLeadTokens('{{lead.city}}')).toBe(true)
    expect(usesLeadTokens('{{first_name}}')).toBe(true)
    expect(usesLeadTokens('{{answer.course}}')).toBe(true)
    expect(usesLeadTokens('{{name}}')).toBe(false)
    expect(usesLeadTokens('{{1}}')).toBe(false)
    expect(usesLeadTokens('{{lead.city}}')).toBe(true)
    expect(firstName('  Priya   Sharma ')).toBe('Priya')
    expect(firstName('')).toBeNull()
    expect(firstName(null)).toBeNull()
  })
})
