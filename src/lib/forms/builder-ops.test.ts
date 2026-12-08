import { describe, expect, it } from 'vitest'
import {
  addField,
  addSection,
  duplicateField,
  jumpTargets,
  moveField,
  moveSection,
  removeField,
  removeSection,
  updateField,
} from './builder-ops'
import { allFields, parseFormSchema, SUBMIT_TARGET, type FormField, type FormSchema } from './schema'

const f = (id: string, extra: Partial<FormField> = {}): FormField => ({ id, type: 'short_text', label: id, ...extra })
const schema = (): FormSchema => ({
  sections: [
    { id: 's1', title: 'One', fields: [f('a'), f('b', { type: 'phone', maps_to: 'phone' })] },
    { id: 's2', title: 'Two', fields: [f('c')] },
  ],
})
const ids = (s: FormSchema) => s.sections.map((sec) => `${sec.id}:${sec.fields.map((x) => x.id).join(',')}`)

describe('addField', () => {
  it('adds after a given field, or at the end of a section', () => {
    expect(ids(addField(schema(), f('x'), { afterFieldId: 'a' }))).toEqual(['s1:a,x,b', 's2:c'])
    expect(ids(addField(schema(), f('x'), { sectionId: 's1' }))).toEqual(['s1:a,b,x', 's2:c'])
    expect(ids(addField(schema(), f('x')))).toEqual(['s1:a,b', 's2:c,x'])
  })

  it("doesn't steal an existing contact mapping", () => {
    const next = addField(schema(), f('p2', { type: 'phone', maps_to: 'phone' }))
    expect(allFields(next).find((x) => x.id === 'p2')?.maps_to).toBeUndefined()
    expect(allFields(next).find((x) => x.id === 'b')?.maps_to).toBe('phone')
  })

  it('does not mutate its input', () => {
    const s = schema()
    addField(s, f('x'))
    expect(ids(s)).toEqual(['s1:a,b', 's2:c'])
  })
})

describe('updateField', () => {
  it('moves a contact mapping from another question', () => {
    const next = updateField(schema(), 'c', { maps_to: 'phone' })
    expect(allFields(next).find((x) => x.id === 'c')?.maps_to).toBe('phone')
    expect(allFields(next).find((x) => x.id === 'b')).not.toHaveProperty('maps_to')
  })

  it('treats custom fields by id', () => {
    const cf = { custom_field_id: '0b6f2a1e-1111-4222-8333-444455556666' }
    const s = updateField(updateField(schema(), 'a', { maps_to: cf }), 'c', { maps_to: { ...cf } })
    expect(allFields(s).find((x) => x.id === 'a')).not.toHaveProperty('maps_to')
  })

  it('drops keys set to undefined and keeps the id', () => {
    const next = updateField(schema(), 'b', { maps_to: undefined, id: 'hacked' } as Partial<FormField>)
    const b = allFields(next).find((x) => x.id === 'b')!
    expect(b).not.toHaveProperty('maps_to')
  })
})

describe('removeField / removeSection', () => {
  const withLogic = (): FormSchema => ({
    sections: [
      {
        id: 's1',
        fields: [
          f('a', {
            logic: [
              { when: { fieldId: 'a', op: 'is_not_empty' }, then: 'show', target: 'b' },
              { when: { fieldId: 'a', op: 'equals', value: 'x' }, then: 'go_to_section', target: 's2' },
            ],
          }),
          f('b'),
        ],
      },
      { id: 's2', fields: [f('c')] },
    ],
  })

  it('removing a field drops rules that target it', () => {
    const next = removeField(withLogic(), 'b')
    expect(allFields(next)[0].logic).toEqual([{ when: { fieldId: 'a', op: 'equals', value: 'x' }, then: 'go_to_section', target: 's2' }])
  })

  it('removing a section drops jumps to it and, unless kept, its questions', () => {
    const gone = removeSection(withLogic(), 's2', false)
    expect(ids(gone)).toEqual(['s1:a,b'])
    expect(allFields(gone)[0].logic).toHaveLength(1)
    expect(ids(removeSection(withLogic(), 's2', true))).toEqual(['s1:a,b,c'])
    expect(ids(removeSection(withLogic(), 's1', true))).toEqual(['s2:c,a,b'])
  })

  it('keeps the last section', () => {
    const one: FormSchema = { sections: [{ id: 's1', fields: [] }] }
    expect(removeSection(one, 's1', false)).toBe(one)
  })
})

describe('duplicateField', () => {
  it('copies with new ids, no mapping, and options remapped in its own rules', () => {
    const s: FormSchema = {
      sections: [
        {
          id: 's1',
          fields: [
            f('q', {
              type: 'dropdown',
              maps_to: 'city',
              options: [{ id: 'o1', label: 'A' }],
              logic: [{ when: { fieldId: 'q', op: 'equals', value: 'o1' }, then: 'hide', target: 'z' }],
            }),
            f('z'),
          ],
        },
      ],
    }
    const { schema: next, newFieldId } = duplicateField(s, 'q')
    const copy = allFields(next).find((x) => x.id === newFieldId)!
    expect(ids(next)).toEqual([`s1:q,${newFieldId},z`])
    expect(copy).not.toHaveProperty('maps_to')
    expect(copy.options![0].id).not.toBe('o1')
    expect(copy.logic![0].when).toEqual({ fieldId: newFieldId, op: 'equals', value: copy.options![0].id })
    expect(parseFormSchema(next)).not.toBeNull()
  })
})

describe('moveField / moveSection / addSection', () => {
  it('moves within and across sections', () => {
    expect(ids(moveField(schema(), 'b', 's1', 0))).toEqual(['s1:b,a', 's2:c'])
    expect(ids(moveField(schema(), 'a', 's2', 1))).toEqual(['s1:b', 's2:c,a'])
    expect(ids(moveField(schema(), 'a', 'nope', 0))).toEqual(['s1:a,b', 's2:c'])
  })

  it('reorders sections and adds one after another', () => {
    expect(ids(moveSection(schema(), 's2', -1))).toEqual(['s2:c', 's1:a,b'])
    expect(moveSection(schema(), 's1', -1).sections[0].id).toBe('s1')
    const { schema: next, sectionId } = addSection(schema(), 's1')
    expect(next.sections.map((s) => s.id)).toEqual(['s1', sectionId, 's2'])
  })

  it('offers later sections and the end as jump targets', () => {
    expect(jumpTargets(schema(), 's1').map((x) => x.id)).toEqual(['s2', SUBMIT_TARGET])
    expect(jumpTargets(schema(), 's2').map((x) => x.id)).toEqual([SUBMIT_TARGET])
  })
})
