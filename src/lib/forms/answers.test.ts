import { describe, expect, it } from 'vitest'
import { displayValue, labelledAnswers, mappedDetails } from './answers'
import type { FormField, FormSchema } from './schema'

const choice: FormField = {
  id: 'c',
  type: 'checkboxes',
  label: 'Sessions',
  options: [
    { id: 'am', label: 'Morning' },
    { id: 'pm', label: 'Evening' },
  ],
}

describe('displayValue', () => {
  it('shows option labels, joined lists, yes for consent and file names', () => {
    expect(displayValue(choice, ['am', 'pm'], 'Yes')).toBe('Morning, Evening')
    expect(displayValue({ ...choice, type: 'dropdown' }, 'pm', 'Yes')).toBe('Evening')
    expect(displayValue({ ...choice, type: 'dropdown' }, 'gone', 'Yes')).toBe('gone')
    expect(displayValue({ id: 'k', type: 'consent', label: 'OK' }, true, 'Sí')).toBe('Sí')
    expect(displayValue({ id: 'f', type: 'file_upload', label: 'CV' }, ['a.pdf', 'b.pdf'], 'Yes')).toBe('a.pdf, b.pdf')
    expect(displayValue({ id: 'n', type: 'number', label: 'N' }, 0, 'Yes')).toBe('0')
    expect(displayValue({ id: 'n', type: 'short_text', label: 'N' }, undefined, 'Yes')).toBe('')
  })
})

describe('labelledAnswers', () => {
  const schema: FormSchema = {
    sections: [
      {
        id: 's',
        title: '',
        fields: [
          { id: 'h', type: 'heading', label: 'About you' },
          { id: 'city', type: 'short_text', label: 'City', maps_to: 'city' },
          { id: 'co', type: 'short_text', label: 'Company', maps_to: 'company' },
          { id: 'b', type: 'short_text', label: 'Budget', maps_to: { custom_field_id: 'cf-1' } },
          choice,
          { id: 'skip', type: 'short_text', label: 'Unanswered' },
        ],
      },
    ],
  }
  const answers = { city: 'Madurai', co: 'Acme', b: '2L', c: ['am'] }

  it('lists answered questions in order, with custom-field links', () => {
    expect(labelledAnswers(schema, answers, 'Yes')).toEqual([
      { key: 'city', label: 'City', value: 'Madurai' },
      { key: 'co', label: 'Company', value: 'Acme' },
      { key: 'b', label: 'Budget', value: '2L', fieldId: 'cf-1' },
      { key: 'c', label: 'Sessions', value: 'Morning' },
    ])
  })

  it('pulls out city and company', () => {
    expect(mappedDetails(schema, answers)).toEqual({ city: 'Madurai', company: 'Acme' })
    expect(mappedDetails(schema, {})).toEqual({ city: null, company: null })
  })
})
