import type { LeadAnswer } from '@/lib/meta/lead-fields'
import { answerFields, type AnswerValue, type FormField, type FormSchema } from './schema'

/**
 * Answers as people read them: option labels instead of option ids,
 * lists joined with `sep`, a ticked consent as `yes`. Pure; uses the schema the
 * response was submitted against (its snapshot), so edits to the form
 * later never change what an old response says.
 */

export function displayValue(field: FormField, value: AnswerValue | undefined, yes: string, sep = ', '): string {
  if (value === undefined || value === null || value === '') return ''
  const label = (id: string) => field.options?.find((o) => o.id === id)?.label ?? id
  switch (field.type) {
    case 'dropdown':
    case 'multiple_choice':
      return label(String(value))
    case 'checkboxes':
      return (Array.isArray(value) ? value : [String(value)]).map(label).join(sep)
    case 'consent':
      return value === true ? yes : ''
    case 'file_upload':
      return (Array.isArray(value) ? value : [String(value)]).join(sep)
    default:
      return Array.isArray(value) ? value.join(sep) : String(value)
  }
}

/** One entry per answered question, in form order, in the Leads drawer's shape. */
export function labelledAnswers(schema: FormSchema, answers: Record<string, AnswerValue>, yes: string): LeadAnswer[] {
  const out: LeadAnswer[] = []
  for (const f of answerFields(schema)) {
    const value = displayValue(f, answers[f.id], yes).slice(0, 2000)
    if (!value) continue
    const fieldId = f.maps_to && typeof f.maps_to === 'object' ? f.maps_to.custom_field_id : undefined
    out.push({ key: f.id, label: (f.label.trim() || f.id).slice(0, 500), value, ...(fieldId ? { fieldId } : {}) })
  }
  return out
}

/** City and company, when questions are mapped to them. */
export function mappedDetails(schema: FormSchema, answers: Record<string, AnswerValue>): { city: string | null; company: string | null } {
  const find = (t: 'city' | 'company') => {
    const f = answerFields(schema).find((x) => x.maps_to === t)
    const v = f ? displayValue(f, answers[f.id], '') : ''
    return v.slice(0, 200) || null
  }
  return { city: find('city'), company: find('company') }
}
