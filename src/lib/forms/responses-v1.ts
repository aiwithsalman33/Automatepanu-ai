/**
 * Public API (v1) shapes for website forms and their responses. Pure:
 * the routes read the rows. No IP hash, user agent or storage paths.
 */

import type { FormListRow } from './forms-api'
import { answerText, responseColumns, type ResponseRow } from './responses-query'
import { parseFormSchema, type AnswerValue, type FormSchema } from './schema'

export const V1_FORM_COLUMNS = 'id, public_id, title, status, version, response_count, last_response_at, created_at, updated_at, published_at, closed_at'

export type V1FormRow = Omit<FormListRow, 'created_by'>

export function serializeFormV1(f: V1FormRow) {
  return {
    id: f.id,
    public_id: f.public_id,
    title: f.title,
    status: f.status,
    version: f.version,
    response_count: f.response_count,
    last_response_at: f.last_response_at,
    created_at: f.created_at,
    updated_at: f.updated_at,
    published_at: f.published_at,
    closed_at: f.closed_at,
  }
}

export interface V1Answer {
  key: string
  label: string
  type: string
  /** As stored: text, number, true/false, or a list (choices hold option ids; checkboxes and files are lists). */
  value: AnswerValue
  /** As people read it (checkbox answers joined with "; "). */
  text: string
}

export interface V1File {
  id: string
  field_id: string
  file_name: string
  mime: string
  size_bytes: number
}

/** Every answered question, labelled with the version the person saw. */
export function v1Answers(snapshot: FormSchema | null, answers: Record<string, AnswerValue>): V1Answer[] {
  if (!snapshot) return []
  const out: V1Answer[] = []
  for (const col of responseColumns(snapshot, [])) {
    const value = answers?.[col.id]
    if (value === undefined || value === null || value === '' || (Array.isArray(value) && !value.length)) continue
    out.push({ key: col.id, label: col.label, type: col.field.type, value, text: answerText(snapshot, col, answers, 'Yes', '; ') })
  }
  return out
}

export function serializeResponseV1(r: ResponseRow, files: readonly V1File[]) {
  return {
    id: r.id,
    form_id: r.form_id,
    form_version: r.form_version,
    reference: r.reference,
    submitted_at: r.submitted_at,
    status: r.status,
    name: r.name,
    email: r.email,
    phone: r.phone,
    phone_raw: r.phone_raw,
    answers: v1Answers(parseFormSchema(r.schema_snapshot), r.answers),
    files,
    utm: r.utm ?? {},
    page_url: r.page_url,
    referrer: r.referrer,
    contact_id: r.contact_id,
    lead_id: r.lead_id,
    conversation_id: r.conversation_id,
    whatsapp_consent: r.whatsapp_consent,
    consent_text: r.consent_text,
  }
}
