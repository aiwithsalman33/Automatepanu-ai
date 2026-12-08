import { describe, expect, it } from 'vitest'
import {
  contactFieldIds,
  defaultSettings,
  emptySchema,
  evaluateLogic,
  isSafePattern,
  LIMITS,
  newId,
  newPublicId,
  newReference,
  nextSection,
  parseFormSchema,
  parseFormSettings,
  parseFormTheme,
  PUBLIC_ID,
  publishIssues,
  removedFields,
  SUBMIT_TARGET,
  validateAnswers,
  type FormField,
  type FormSchema,
} from './schema'

const opts = (...labels: string[]) => labels.map((label, i) => ({ id: `o${i + 1}`, label }))

function form(...sections: FormField[][]): FormSchema {
  return { sections: sections.map((fields, i) => ({ id: `s${i + 1}`, title: `Section ${i + 1}`, fields })) }
}

const name: FormField = { id: 'name', type: 'short_text', label: 'Name', required: true, maps_to: 'name' }
const phone: FormField = { id: 'phone', type: 'phone', label: 'Phone', required: true, maps_to: 'phone' }
const email: FormField = { id: 'email', type: 'email', label: 'Email', maps_to: 'email' }

describe('ids', () => {
  it('public ids are URL-safe, 16 characters and different every time', () => {
    const a = newPublicId()
    expect(a).toMatch(PUBLIC_ID)
    expect(a).toHaveLength(16)
    expect(newPublicId()).not.toBe(a)
  })

  it('field ids and references use their own alphabets', () => {
    expect(newId()).toMatch(/^[A-Za-z0-9_-]{10}$/)
    expect(newReference()).toMatch(/^[A-HJ-NP-Z2-9]{8}$/)
  })
})

describe('parseFormSchema', () => {
  it('accepts a valid form and the empty starter', () => {
    expect(parseFormSchema(form([name, phone]))).not.toBeNull()
    expect(parseFormSchema(emptySchema())).not.toBeNull()
  })

  it('rejects unknown keys, unknown types and duplicate ids', () => {
    expect(parseFormSchema({ sections: [], extra: 1 })).toBeNull()
    expect(parseFormSchema(form([{ ...name, type: 'signature' as never }]))).toBeNull()
    expect(parseFormSchema(form([name], [{ ...phone, id: 'name' }]))).toBeNull()
    expect(parseFormSchema({ sections: [{ id: 'dup', fields: [{ ...name, id: 'dup' }] }] })).toBeNull()
  })

  it('rejects ids that are not URL-safe', () => {
    expect(parseFormSchema(form([{ ...name, id: 'a b' }]))).toBeNull()
  })

  it('caps the number of fields', () => {
    const many = Array.from({ length: LIMITS.fieldsPerForm + 1 }, (_, i) => ({ ...email, id: `f${i}` }))
    expect(parseFormSchema(form(many))).toBeNull()
  })
})

describe('settings and theme', () => {
  it('fills defaults', () => {
    const s = defaultSettings()
    expect(s.create_lead).toBe(true)
    expect(s.require_captcha).toBe(true)
    expect(s.assign_to).toBe('auto')
    expect(s.language).toBe('en')
    expect(s.confirmation).toEqual({ message: '', redirect_url: null })
  })

  it('keeps the valid keys when one is broken', () => {
    const s = parseFormSettings({ create_lead: false, language: 'xx', max_responses: 10 })
    expect(s.create_lead).toBe(false)
    expect(s.language).toBe('en')
    expect(s.max_responses).toBe(10)
  })

  it('allows only http(s) redirect and privacy links', () => {
    expect(parseFormSettings({ confirmation: { message: '', redirect_url: 'javascript:alert(1)' } }).confirmation.redirect_url).toBeNull()
    expect(parseFormSettings({ confirmation: { message: 'Hi', redirect_url: 'https://x.test/thanks' } }).confirmation).toEqual({
      message: 'Hi',
      redirect_url: 'https://x.test/thanks',
    })
    expect(parseFormSettings({ privacy_url: 'data:text/html,x' }).privacy_url).toBeNull()
  })

  it('theme drops invalid values', () => {
    expect(parseFormTheme({ accent: '#12abef', button_text: 'Send' })).toEqual({ accent: '#12abef', button_text: 'Send' })
    expect(parseFormTheme({ accent: 'red' })).toEqual({})
    expect(parseFormTheme({ logo_url: 'javascript:x' })).toEqual({})
  })
})

describe('validateAnswers', () => {
  const schema = form([
    name,
    phone,
    email,
    { id: 'course', type: 'dropdown', label: 'Course', required: true, options: opts('Python', 'Java') },
    { id: 'days', type: 'checkboxes', label: 'Days', options: opts('Mon', 'Tue', 'Wed'), validation: { max: 2 } },
    { id: 'about', type: 'paragraph', label: 'About you' },
    { id: 'age', type: 'number', label: 'Age', validation: { min: 18, max: 99 } },
    { id: 'score', type: 'linear_scale', label: 'Score', scale: { min: 1, max: 5 } },
    { id: 'stars', type: 'rating', label: 'Stars', stars: 5 },
    { id: 'when', type: 'date', label: 'Date' },
    { id: 'at', type: 'time', label: 'Time' },
    { id: 'ok', type: 'consent', label: 'I agree to WhatsApp messages', required: true, whatsapp: true },
    { id: 'src', type: 'hidden', label: '', param: 'utm_source' },
    { id: 'title', type: 'heading', label: 'More about you' },
  ])
  const good = { name: '  Asha ', phone: '+91 98765 43210', course: 'o1', ok: true }

  it('accepts a good submission, trims text and strips unknown keys', () => {
    const r = validateAnswers(schema, { ...good, injected: 'x', title: 'nope' })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.answers.name).toBe('Asha')
    expect(r.answers).not.toHaveProperty('injected')
    expect(r.answers).not.toHaveProperty('title')
    expect(r.path).toEqual(['s1'])
  })

  it('reports required fields, including an unticked consent', () => {
    const r = validateAnswers(schema, { name: '   ', course: 'o1' })
    expect(r).toEqual({ ok: false, errors: { name: 'required', phone: 'required', ok: 'required' } })
  })

  it('requires a blank required number to say required, not invalid', () => {
    const s = form([{ id: 'n', type: 'number', label: 'N', required: true }])
    expect(validateAnswers(s, { n: '' })).toEqual({ ok: false, errors: { n: 'required' } })
    expect(validateAnswers(s, { n: 'abc' })).toEqual({ ok: false, errors: { n: 'invalid' } })
  })

  it('checks option ids, not labels', () => {
    expect(validateAnswers(schema, { ...good, course: 'Python' })).toEqual({ ok: false, errors: { course: 'invalid_option' } })
    expect(validateAnswers(schema, { ...good, days: ['o1', 'o9'] })).toEqual({ ok: false, errors: { days: 'invalid_option' } })
  })

  it('checks checkbox counts and drops repeats', () => {
    expect(validateAnswers(schema, { ...good, days: ['o1', 'o2', 'o3'] })).toEqual({ ok: false, errors: { days: 'too_many' } })
    const r = validateAnswers(schema, { ...good, days: ['o1', 'o1'] })
    expect(r.ok && r.answers.days).toEqual(['o1'])
  })

  it('checks number ranges, scales, ratings, dates and times', () => {
    expect(validateAnswers(schema, { ...good, age: 12 })).toEqual({ ok: false, errors: { age: 'too_small' } })
    expect(validateAnswers(schema, { ...good, score: 6 })).toEqual({ ok: false, errors: { score: 'too_large' } })
    expect(validateAnswers(schema, { ...good, stars: 2.5 })).toEqual({ ok: false, errors: { stars: 'invalid' } })
    expect(validateAnswers(schema, { ...good, when: '2026-13-40' })).toEqual({ ok: false, errors: { when: 'invalid' } })
    expect(validateAnswers(schema, { ...good, at: '25:00' })).toEqual({ ok: false, errors: { at: 'invalid' } })
    const r = validateAnswers(schema, { ...good, age: '30', score: '4', when: '2026-12-08', at: '09:30' })
    expect(r.ok && [r.answers.age, r.answers.score]).toEqual([30, 4])
  })

  it('limits paragraph length to 5 000 characters', () => {
    const r = validateAnswers(schema, { ...good, about: 'x'.repeat(LIMITS.paragraph + 1) })
    expect(r).toEqual({ ok: false, errors: { about: 'too_long' } })
  })

  it('validates and lower-cases email', () => {
    expect(validateAnswers(schema, { ...good, email: 'not-an-email' })).toEqual({ ok: false, errors: { email: 'invalid' } })
    const r = validateAnswers(schema, { ...good, email: 'Asha@Example.COM' })
    expect(r.ok && r.answers.email).toBe('asha@example.com')
  })

  it('keeps hidden URL values', () => {
    const r = validateAnswers(schema, { ...good, src: 'instagram' })
    expect(r.ok && r.answers.src).toBe('instagram')
  })

  it('applies a safe pattern and ignores an unsafe one', () => {
    const pin: FormField = { id: 'pin', type: 'short_text', label: 'PIN', validation: { pattern: '^[0-9]{6}$' } }
    expect(validateAnswers(form([pin]), { pin: '12ab' })).toEqual({ ok: false, errors: { pin: 'pattern' } })
    expect(validateAnswers(form([pin]), { pin: '600001' }).ok).toBe(true)
    const evil: FormField = { ...pin, validation: { pattern: '^(a+)+$' } }
    expect(validateAnswers(form([evil]), { pin: 'a'.repeat(40) + 'b' }).ok).toBe(true)
  })

  it('rejects a non-object body', () => {
    expect(validateAnswers(form([name]), ['x'])).toEqual({ ok: false, errors: { name: 'required' } })
  })
})

describe('logic', () => {
  const contact: FormField = {
    id: 'how',
    type: 'multiple_choice',
    label: 'How should we contact you?',
    required: true,
    options: opts('WhatsApp', 'Email'),
    logic: [
      { when: { fieldId: 'how', op: 'equals', value: 'o2' }, then: 'show', target: 'mail' },
      { when: { fieldId: 'how', op: 'equals', value: 'o1' }, then: 'go_to_section', target: 's3' },
    ],
  }
  const mail: FormField = { id: 'mail', type: 'email', label: 'Email', required: true }
  const schema = form(
    [contact, mail],
    [{ id: 'extra', type: 'short_text', label: 'Only for email people', required: true }],
    [{ id: 'final', type: 'short_text', label: 'Anything else?' }],
  )

  it('hides a show-target until its rule matches, and drops it from answers', () => {
    expect(evaluateLogic(schema, { how: 'o1' }).visible.has('mail')).toBe(false)
    expect(evaluateLogic(schema, { how: 'o2' }).visible.has('mail')).toBe(true)
    const r = validateAnswers(schema, { how: 'o1', mail: 'sneaky@x.test', extra: 'skipped' })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.answers).toEqual({ how: 'o1' })
    expect(r.path).toEqual(['s1', 's3'])
  })

  it('requires fields on the sections the person goes through', () => {
    expect(validateAnswers(schema, { how: 'o2', mail: 'a@b.test' })).toEqual({ ok: false, errors: { extra: 'required' } })
  })

  it('works out the next section', () => {
    expect(nextSection(schema, 's1', { how: 'o1' })).toBe('s3')
    expect(nextSection(schema, 's1', { how: 'o2' })).toBe('s2')
    expect(nextSection(schema, 's3', { how: 'o2' })).toBeNull()
  })

  it('ends the form on a submit jump and survives loops', () => {
    const end = form(
      [{ ...contact, logic: [{ when: { fieldId: 'how', op: 'equals', value: 'o1' }, then: 'go_to_section', target: SUBMIT_TARGET }] }],
      [{ id: 'later', type: 'short_text', label: 'Later', required: true }],
    )
    expect(evaluateLogic(end, { how: 'o1' }).path).toEqual(['s1'])
    const loop = form([{ ...contact, logic: [{ when: { fieldId: 'how', op: 'is_not_empty' }, then: 'go_to_section', target: 's1' }] }])
    expect(evaluateLogic(loop, { how: 'o1' }).path).toEqual(['s1'])
  })

  it('hide rules and contains / gt operators', () => {
    const s = form([
      { id: 'tags', type: 'checkboxes', label: 'Tags', options: opts('A', 'B') },
      { id: 'n', type: 'number', label: 'N' },
      {
        id: 'x',
        type: 'short_text',
        label: 'X',
        logic: [
          { when: { fieldId: 'tags', op: 'contains', value: 'o2' }, then: 'hide', target: 'x' },
          { when: { fieldId: 'n', op: 'gt', value: 10 }, then: 'hide', target: 'x' },
        ],
      },
    ])
    expect(evaluateLogic(s, { tags: ['o1'] }).visible.has('x')).toBe(true)
    expect(evaluateLogic(s, { tags: ['o1', 'o2'] }).visible.has('x')).toBe(false)
    expect(evaluateLogic(s, { n: 11 }).visible.has('x')).toBe(false)
    expect(evaluateLogic(s, { n: 'abc' }).visible.has('x')).toBe(true)
  })
})

describe('publishIssues', () => {
  it('passes a form with a mapped phone', () => {
    expect(publishIssues(form([name, phone]), defaultSettings())).toEqual([])
  })

  it('needs a mapped phone or email when it creates leads', () => {
    expect(publishIssues(form([name]), defaultSettings())).toEqual([{ code: 'no_contact_field' }])
    expect(publishIssues(form([name, { ...phone, maps_to: undefined }]), defaultSettings())).toEqual([
      { code: 'contact_field_unmapped' },
    ])
    expect(publishIssues(form([name]), { ...defaultSettings(), create_lead: false })).toEqual([])
  })

  it('settings can point at the contact fields instead of maps_to', () => {
    const s = { ...defaultSettings(), collect_contact: { phone: 'phone' } }
    const schema = form([name, { ...phone, maps_to: undefined }])
    expect(contactFieldIds(schema, s).phone).toBe('phone')
    expect(publishIssues(schema, s)).toEqual([])
  })

  it('a WhatsApp automation needs the WhatsApp opt-in, not just any consent box', () => {
    const terms = { id: 't', type: 'consent' as const, label: 'I accept the terms' }
    expect(publishIssues(form([name, phone, terms]), defaultSettings(), { needsConsent: true })).toEqual([{ code: 'consent_required' }])
    expect(publishIssues(form([name, phone, { ...terms, whatsapp: true }]), defaultSettings(), { needsConsent: true })).toEqual([])
  })

  it('the “Continue on WhatsApp” button needs a valid business number', () => {
    const cta = (phone: string) => ({ ...defaultSettings(), whatsapp_cta: { enabled: true, text: '', button_label: '', phone } })
    expect(publishIssues(form([name, phone]), cta(''))).toEqual([{ code: 'whatsapp_cta_phone' }])
    expect(publishIssues(form([name, phone]), cta('0987654321'))).toEqual([{ code: 'whatsapp_cta_phone' }])
    expect(publishIssues(form([name, phone]), cta('919876543210'))).toEqual([])
  })

  it('flags empty forms, options, labels, unsafe patterns, bad logic and missing consent', () => {
    expect(publishIssues(form([]), { ...defaultSettings(), create_lead: false })).toEqual([{ code: 'no_fields' }])
    const issues = publishIssues(
      form([
        phone,
        { id: 'c', type: 'dropdown', label: 'Pick', options: [] },
        { id: 'l', type: 'short_text', label: '  ' },
        { id: 'p', type: 'short_text', label: 'P', validation: { pattern: '(a|aa)+' } },
        { id: 'g', type: 'short_text', label: 'G', logic: [{ when: { fieldId: 'nope', op: 'is_empty' }, then: 'hide', target: 'g' }] },
        { id: 'f', type: 'file_upload', label: 'CV' },
      ]),
      defaultSettings(),
      { needsConsent: true },
    )
    expect(issues).toEqual([
      { code: 'empty_options', fieldId: 'c' },
      { code: 'empty_label', fieldId: 'l' },
      { code: 'unsafe_pattern', fieldId: 'p' },
      { code: 'bad_logic', fieldId: 'g' },
      { code: 'missing_file_settings', fieldId: 'f' },
      { code: 'consent_required' },
    ])
  })
})

describe('isSafePattern', () => {
  it.each(['^[0-9]{6}$', '^[A-Z]{5}[0-9]{4}[A-Z]$', '^\\+?[0-9 ]{8,15}$', '^(Mr|Ms)\\.? .+$'])('allows %s', (p) => {
    expect(isSafePattern(p)).toBe(true)
  })
  it.each(['(a+)+', '(a|aa)*', '(\\d{2})+$', '((a)+)+', '(x)\\1', '[', ''])('refuses %s', (p) => {
    expect(isSafePattern(p)).toBe(false)
  })
})

describe('removedFields', () => {
  it('lists published answer fields the draft dropped', () => {
    expect(removedFields(form([name, phone]), form([name])).map((f) => f.id)).toEqual(['phone'])
    expect(removedFields(null, form([name]))).toEqual([])
  })
})
