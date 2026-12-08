import { hasWhatsAppConsent } from './form-automation'
import { answerFields, isChoiceType, parseFormSchema, parseFormSettings, type FieldType } from './schema'

/** A question a form rule can filter on or use as `{{answer.<id>}}`. */
export interface AutomationFormField {
  id: string
  label: string
  type: FieldType
  options?: { id: string; label: string }[]
}

export interface AutomationFormOption {
  id: string
  title: string
  status: string
  createLead: boolean
  hasConsent: boolean
  fields: AutomationFormField[]
}

export interface AutomationFormRow {
  id: string
  title: string
  status: string
  settings: unknown
  schema: unknown
  published_schema: unknown
}

/** A form as the automation builder needs it: the live questions (else the draft's). */
export function toAutomationFormOption(row: AutomationFormRow): AutomationFormOption {
  const schema = parseFormSchema(row.published_schema ?? row.schema) ?? { sections: [] }
  return {
    id: row.id,
    title: row.title,
    status: row.status,
    createLead: parseFormSettings(row.settings).create_lead,
    hasConsent: hasWhatsAppConsent(row),
    fields: answerFields(schema)
      .filter((f) => f.type !== 'file_upload')
      .map((f) => ({
        id: f.id,
        label: f.label.trim() || f.id,
        type: f.type,
        ...(isChoiceType(f.type) ? { options: (f.options ?? []).map((o) => ({ id: o.id, label: o.label })) } : {}),
      })),
  }
}
