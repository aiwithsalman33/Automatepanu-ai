import { describe, expect, it } from 'vitest'
import { answerMatches, formTriggerIssues, formTriggerMatches, parseFormTriggerConfig } from './form-trigger-config'

const F1 = '11111111-1111-4111-8111-111111111111'
const F2 = '22222222-2222-4222-8222-222222222222'

describe('parseFormTriggerConfig', () => {
  it('defaults: any form, no answer filter, consent required, now, 24 h duplicates', () => {
    expect(parseFormTriggerConfig(undefined)).toEqual({
      formIds: [],
      answerFilter: null,
      requireConsent: true,
      delayMinutes: 0,
      businessHours: null,
      dedupeHours: 24,
    })
  })

  it('keeps valid form ids (deduped, lower-case) and a complete answer filter', () => {
    const cfg = parseFormTriggerConfig({
      form_ids: [F1, F1.toUpperCase(), 'nope', 7],
      answer_filter: { field_id: 'course', value: ' Python ' },
      require_consent: false,
      delay_minutes: 15,
    })
    expect(cfg).toMatchObject({ formIds: [F1], answerFilter: { fieldId: 'course', value: 'Python' }, requireConsent: false, delayMinutes: 15 })
  })

  it('drops an answer filter without a value or with a bad question id', () => {
    expect(parseFormTriggerConfig({ answer_filter: { field_id: 'course', value: '' } }).answerFilter).toBeNull()
    expect(parseFormTriggerConfig({ answer_filter: { field_id: 'bad id!', value: 'x' } }).answerFilter).toBeNull()
  })
})

describe('formTriggerIssues', () => {
  it('flags what the lenient parse would fix', () => {
    expect(formTriggerIssues({})).toEqual([])
    expect(formTriggerIssues({ form_ids: [F1], answer_filter: null, delay_minutes: 0 })).toEqual([])
    expect(formTriggerIssues({ form_ids: ['123'], answer_filter: { field_id: 'q', value: '' }, delay_minutes: -1 })).toEqual([
      { path: 'trigger.form_ids', issue: 'filterIdInvalid' },
      { path: 'trigger.answer_filter', issue: 'answerFilterInvalid' },
      { path: 'trigger.delay_minutes', issue: 'delayInvalid' },
    ])
  })
})

describe('answerMatches', () => {
  it('compares text case-insensitively, finds ticked checkboxes, reads yes/no and numbers', () => {
    expect(answerMatches(' Python ', 'python')).toBe(true)
    expect(answerMatches('Java', 'python')).toBe(false)
    expect(answerMatches(['opt_a', 'opt_b'], 'opt_b')).toBe(true)
    expect(answerMatches(['opt_a'], 'opt_b')).toBe(false)
    expect(answerMatches(true, 'yes')).toBe(true)
    expect(answerMatches(false, 'yes')).toBe(false)
    expect(answerMatches(5, '5')).toBe(true)
    expect(answerMatches(undefined, 'x')).toBe(false)
  })
})

describe('formTriggerMatches', () => {
  it('needs the response’s form, and the picked forms when there are any', () => {
    expect(formTriggerMatches(parseFormTriggerConfig({}), { website_form_id: F2 }, null)).toBe(true)
    expect(formTriggerMatches(parseFormTriggerConfig({}), {}, null)).toBe(false)
    expect(formTriggerMatches(parseFormTriggerConfig({ form_ids: [F1] }), { website_form_id: F2 }, null)).toBe(false)
    expect(formTriggerMatches(parseFormTriggerConfig({ form_ids: [F1] }), { website_form_id: F1.toUpperCase() }, null)).toBe(true)
  })

  it('applies the answer filter to the stored answers', () => {
    const cfg = parseFormTriggerConfig({ form_ids: [F1], answer_filter: { field_id: 'course', value: 'opt_py' } })
    expect(formTriggerMatches(cfg, { website_form_id: F1 }, { course: 'opt_py' })).toBe(true)
    expect(formTriggerMatches(cfg, { website_form_id: F1 }, { course: 'opt_java' })).toBe(false)
    expect(formTriggerMatches(cfg, { website_form_id: F1 }, null)).toBe(false)
  })
})
