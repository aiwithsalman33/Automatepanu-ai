/**
 * The Responses tab's summary: for each question of the current version,
 * how the answers split (choice questions, scales, ratings) or the latest
 * few answers (text). Pure: the route reads the latest responses.
 *
 * Contact questions (name, phone, email) and file uploads get no list, so
 * the summary doesn't put personal details on screen at a glance.
 */

import { answerFields, type AnswerValue, type FormField, type FormSchema } from './schema'

/** Most responses one summary reads (the newest). */
export const SUMMARY_MAX_ROWS = 2000
const TEXT_SAMPLES = 5

export type QuestionSummary =
  | { id: string; label: string; type: FormField['type']; kind: 'choice'; answered: number; options: { id: string; label: string; count: number }[] }
  | { id: string; label: string; type: FormField['type']; kind: 'scale'; answered: number; min: number; max: number; counts: { value: number; count: number }[]; average: number | null }
  | { id: string; label: string; type: FormField['type']; kind: 'text'; answered: number; samples: string[] }
  | { id: string; label: string; type: FormField['type']; kind: 'count'; answered: number }

const TEXT_TYPES = new Set(['short_text', 'paragraph', 'number', 'date', 'time'])
const PERSONAL = new Set(['name', 'first_name', 'last_name', 'phone', 'email'])

function answered(v: AnswerValue | undefined): boolean {
  return v !== undefined && v !== null && v !== '' && !(Array.isArray(v) && v.length === 0)
}

export function summarizeResponses(schema: FormSchema, rows: readonly { answers: Record<string, AnswerValue> | null }[]): QuestionSummary[] {
  return answerFields(schema)
    .filter((f) => f.type !== 'hidden')
    .map((f): QuestionSummary => {
      const values = rows.map((r) => r.answers?.[f.id]).filter(answered) as AnswerValue[]
      const base = { id: f.id, label: f.label.trim() || f.id, type: f.type, answered: values.length }

      if (f.type === 'dropdown' || f.type === 'multiple_choice' || f.type === 'checkboxes') {
        const counts = new Map((f.options ?? []).map((o) => [o.id, 0]))
        for (const v of values) for (const id of Array.isArray(v) ? v : [String(v)]) if (counts.has(id)) counts.set(id, counts.get(id)! + 1)
        return { ...base, kind: 'choice', options: (f.options ?? []).map((o) => ({ id: o.id, label: o.label, count: counts.get(o.id) ?? 0 })) }
      }

      if (f.type === 'linear_scale' || f.type === 'rating') {
        const min = f.type === 'rating' ? 1 : (f.scale?.min ?? 1)
        const max = f.type === 'rating' ? (f.stars ?? 5) : (f.scale?.max ?? 5)
        const counts = new Map<number, number>()
        for (let n = min; n <= max; n++) counts.set(n, 0)
        let sum = 0
        let n = 0
        for (const v of values) {
          const x = Number(v)
          if (!Number.isInteger(x) || !counts.has(x)) continue
          counts.set(x, counts.get(x)! + 1)
          sum += x
          n++
        }
        return {
          ...base,
          kind: 'scale',
          min,
          max,
          counts: [...counts].map(([value, count]) => ({ value, count })),
          average: n ? Math.round((sum / n) * 10) / 10 : null,
        }
      }

      const personal = typeof f.maps_to === 'string' && PERSONAL.has(f.maps_to)
      if (TEXT_TYPES.has(f.type) && !personal) {
        return { ...base, kind: 'text', samples: values.slice(0, TEXT_SAMPLES).map((v) => String(v).slice(0, 300)) }
      }
      return { ...base, kind: 'count' }
    })
}
