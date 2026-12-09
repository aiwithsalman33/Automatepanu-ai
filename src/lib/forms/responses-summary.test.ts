import { describe, expect, it } from 'vitest'
import { summarizeResponses } from './responses-summary'
import type { AnswerValue, FormSchema } from './schema'

const schema: FormSchema = {
  sections: [
    {
      id: 's',
      title: '',
      fields: [
        { id: 'name', type: 'short_text', label: 'Name', maps_to: 'name' },
        { id: 'size', type: 'multiple_choice', label: 'Size', options: [{ id: 's', label: 'Small' }, { id: 'l', label: 'Large' }] },
        { id: 'days', type: 'checkboxes', label: 'Days', options: [{ id: 'mon', label: 'Mon' }, { id: 'tue', label: 'Tue' }] },
        { id: 'nps', type: 'linear_scale', label: 'How likely?', scale: { min: 1, max: 5 } },
        { id: 'stars', type: 'rating', label: 'Rating', stars: 3 },
        { id: 'note', type: 'paragraph', label: 'Anything else?' },
        { id: 'cv', type: 'file_upload', label: 'CV' },
        { id: 'src', type: 'hidden', label: 'src' },
      ],
    },
  ],
}

describe('summarizeResponses', () => {
  const rows: { answers: Record<string, AnswerValue> | null }[] = [
    { answers: { name: 'Priya', size: 's', days: ['mon', 'tue'], nps: 5, stars: 3, note: 'Call after 6', cv: ['a.pdf'] } },
    { answers: { name: 'Ravi', size: 'l', days: ['mon'], nps: '4', note: '' } },
    { answers: { size: 's', nps: 9, stars: 2 } },
    { answers: null },
  ]
  const out = summarizeResponses(schema, rows)
  const by = (id: string) => out.find((q) => q.id === id)!

  it('counts choices per option', () => {
    expect(by('size')).toMatchObject({ kind: 'choice', answered: 3, options: [{ id: 's', count: 2 }, { id: 'l', count: 1 }] })
    expect(by('days')).toMatchObject({ kind: 'choice', answered: 2, options: [{ id: 'mon', count: 2 }, { id: 'tue', count: 1 }] })
  })

  it('counts scale points, ignores out-of-range values, and averages', () => {
    const nps = by('nps')
    expect(nps).toMatchObject({ kind: 'scale', min: 1, max: 5, average: 4.5 })
    if (nps.kind !== 'scale') throw new Error()
    expect(nps.counts.find((c) => c.value === 5)?.count).toBe(1)
    expect(nps.counts.find((c) => c.value === 4)?.count).toBe(1)
    expect(by('stars')).toMatchObject({ kind: 'scale', min: 1, max: 3, average: 2.5 })
  })

  it('samples text, but never contact details, files or hidden fields', () => {
    expect(by('note')).toMatchObject({ kind: 'text', answered: 1, samples: ['Call after 6'] })
    expect(by('name')).toMatchObject({ kind: 'count', answered: 2 })
    expect(by('name')).not.toHaveProperty('samples')
    expect(by('cv')).toMatchObject({ kind: 'count', answered: 1 })
    expect(out.find((q) => q.id === 'src')).toBeUndefined()
  })
})
