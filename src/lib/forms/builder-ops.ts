/**
 * Edits the form builder makes to a schema. Pure: each returns a new
 * schema and never mutates its input. Removing a question or a section
 * also drops the logic rules that pointed at it, so a draft never refers
 * to something that isn't there.
 */

import { newId, SUBMIT_TARGET, type FormField, type FormSchema, type FormSection, type MapsTo } from './schema'

function mapSections(schema: FormSchema, fn: (s: FormSection) => FormSection): FormSchema {
  return { ...schema, sections: schema.sections.map(fn) }
}

export function sectionOf(schema: FormSchema, fieldId: string): FormSection | undefined {
  return schema.sections.find((s) => s.fields.some((f) => f.id === fieldId))
}

function sameTarget(a: MapsTo | undefined, b: MapsTo | undefined): boolean {
  if (!a || !b) return false
  if (typeof a === 'string' || typeof b === 'string') return a === b
  return a.custom_field_id === b.custom_field_id
}

/** One question per contact field: giving `fieldId` a target takes it off any other question. */
function withoutMapping(field: FormField): FormField {
  const copy = { ...field }
  delete copy.maps_to
  return copy
}

function uniqueMapping(schema: FormSchema, fieldId: string, target: MapsTo | undefined): FormSchema {
  if (!target) return schema
  return mapSections(schema, (s) => ({
    ...s,
    fields: s.fields.map((f) => {
      if (f.id === fieldId || !sameTarget(f.maps_to, target)) return f
      return withoutMapping(f)
    }),
  }))
}

/** Rules (anywhere) that mention any of `ids`, as a source or a target, are dropped. */
function dropLogicFor(schema: FormSchema, ids: Set<string>): FormSchema {
  return mapSections(schema, (s) => ({
    ...s,
    fields: s.fields.map((f) => {
      if (!f.logic?.length) return f
      const logic = f.logic.filter((r) => !ids.has(r.when.fieldId) && !ids.has(r.target))
      return logic.length === f.logic.length ? f : { ...f, logic: logic.length ? logic : undefined }
    }),
  }))
}

/** Add `field` after `afterFieldId` in its section, or at the end of `sectionId` (default: the last section). */
export function addField(schema: FormSchema, field: FormField, opts: { sectionId?: string; afterFieldId?: string } = {}): FormSchema {
  const target =
    (opts.afterFieldId && sectionOf(schema, opts.afterFieldId)) ||
    schema.sections.find((s) => s.id === opts.sectionId) ||
    schema.sections[schema.sections.length - 1]
  // A new phone / email question doesn't steal the mapping from an existing one.
  const taken = schema.sections.some((s) => s.fields.some((f) => sameTarget(f.maps_to, field.maps_to)))
  const added = taken ? withoutMapping(field) : field
  if (!target) return { sections: [{ id: newId(), title: '', fields: [added] }] }
  return mapSections(schema, (s) => {
    if (s.id !== target.id) return s
    const at = opts.afterFieldId ? s.fields.findIndex((f) => f.id === opts.afterFieldId) : -1
    const fields = [...s.fields]
    fields.splice(at >= 0 ? at + 1 : fields.length, 0, added)
    return { ...s, fields }
  })
}

export function updateField(schema: FormSchema, fieldId: string, patch: Partial<FormField>): FormSchema {
  const next = mapSections(schema, (s) => ({
    ...s,
    fields: s.fields.map((f) => {
      if (f.id !== fieldId) return f
      const merged = { ...f, ...patch, id: f.id }
      // Drop keys set to undefined so the stored JSON stays tidy.
      for (const k of Object.keys(merged) as (keyof FormField)[]) if (merged[k] === undefined) delete merged[k]
      return merged
    }),
  }))
  return 'maps_to' in patch ? uniqueMapping(next, fieldId, patch.maps_to) : next
}

export function removeField(schema: FormSchema, fieldId: string): FormSchema {
  const next = mapSections(schema, (s) => ({ ...s, fields: s.fields.filter((f) => f.id !== fieldId) }))
  return dropLogicFor(next, new Set([fieldId]))
}

/** A copy right below the original, with new ids for it and its options (and no contact mapping). */
export function duplicateField(schema: FormSchema, fieldId: string): { schema: FormSchema; newFieldId: string | null } {
  const section = sectionOf(schema, fieldId)
  const field = section?.fields.find((f) => f.id === fieldId)
  if (!section || !field) return { schema, newFieldId: null }
  const optionIds = new Map((field.options ?? []).map((o) => [o.id, newId()]))
  const copy: FormField = {
    ...field,
    id: newId(),
    maps_to: undefined,
    options: field.options?.map((o) => ({ ...o, id: optionIds.get(o.id)! })),
    // Rules on the copy that read the original now read the copy.
    logic: field.logic?.map((r) => ({
      ...r,
      when: {
        ...r.when,
        fieldId: r.when.fieldId === field.id ? '' : r.when.fieldId,
        value: typeof r.when.value === 'string' && optionIds.has(r.when.value) ? optionIds.get(r.when.value) : r.when.value,
      },
    })),
  }
  if (copy.logic) copy.logic = copy.logic.map((r) => ({ ...r, when: { ...r.when, fieldId: r.when.fieldId || copy.id } }))
  if (!copy.maps_to) delete copy.maps_to
  if (!copy.options) delete copy.options
  if (!copy.logic) delete copy.logic
  return { schema: addField(schema, copy, { afterFieldId: fieldId }), newFieldId: copy.id }
}

/** Move a question to `toIndex` of `toSectionId` (same or another section). */
export function moveField(schema: FormSchema, fieldId: string, toSectionId: string, toIndex: number): FormSchema {
  const from = sectionOf(schema, fieldId)
  const field = from?.fields.find((f) => f.id === fieldId)
  if (!from || !field || !schema.sections.some((s) => s.id === toSectionId)) return schema
  const without = mapSections(schema, (s) => (s.id === from.id ? { ...s, fields: s.fields.filter((f) => f.id !== fieldId) } : s))
  return mapSections(without, (s) => {
    if (s.id !== toSectionId) return s
    const fields = [...s.fields]
    fields.splice(Math.max(0, Math.min(toIndex, fields.length)), 0, field)
    return { ...s, fields }
  })
}

export function addSection(schema: FormSchema, afterSectionId?: string): { schema: FormSchema; sectionId: string } {
  const section: FormSection = { id: newId(), title: '', fields: [] }
  const at = afterSectionId ? schema.sections.findIndex((s) => s.id === afterSectionId) : -1
  const sections = [...schema.sections]
  sections.splice(at >= 0 ? at + 1 : sections.length, 0, section)
  return { schema: { ...schema, sections }, sectionId: section.id }
}

export function updateSection(schema: FormSchema, sectionId: string, patch: Partial<Pick<FormSection, 'title' | 'description'>>): FormSchema {
  return mapSections(schema, (s) => (s.id === sectionId ? { ...s, ...patch } : s))
}

/**
 * Remove a section. `keepFields` moves its questions to the end of the
 * section before it (or the next one, for the first); otherwise they go
 * too. The last section can't be removed.
 */
export function removeSection(schema: FormSchema, sectionId: string, keepFields: boolean): FormSchema {
  const i = schema.sections.findIndex((s) => s.id === sectionId)
  if (i < 0 || schema.sections.length <= 1) return schema
  const gone = schema.sections[i]
  const sections = schema.sections.filter((s) => s.id !== sectionId)
  const removed = new Set<string>([sectionId])
  if (keepFields && gone.fields.length) {
    const host = i > 0 ? i - 1 : 0
    sections[host] = { ...sections[host], fields: [...sections[host].fields, ...gone.fields] }
  } else {
    for (const f of gone.fields) removed.add(f.id)
  }
  return dropLogicFor({ ...schema, sections }, removed)
}

export function moveSection(schema: FormSchema, sectionId: string, delta: -1 | 1): FormSchema {
  const i = schema.sections.findIndex((s) => s.id === sectionId)
  const j = i + delta
  if (i < 0 || j < 0 || j >= schema.sections.length) return schema
  const sections = [...schema.sections]
  ;[sections[i], sections[j]] = [sections[j], sections[i]]
  return { ...schema, sections }
}

/** go_to_section targets for a rule on a field of `sectionId`: later sections, or the end. */
export function jumpTargets(schema: FormSchema, sectionId: string): { id: string; index: number }[] {
  const i = schema.sections.findIndex((s) => s.id === sectionId)
  return [
    ...schema.sections.map((s, index) => ({ id: s.id, index })).filter((s) => s.index > i),
    { id: SUBMIT_TARGET, index: -1 },
  ]
}
