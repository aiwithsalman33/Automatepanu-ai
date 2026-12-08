/**
 * Starter forms for "New form". Built on the client with the user's own
 * translations (labels become the form's text, in their language), then
 * sent to POST /api/forms like any other schema. Pure.
 */

import { newId, type FormField, type FormSchema, type FormSettings } from './schema'

export const FORM_TEMPLATES = ['blank', 'contact', 'enquiry', 'event', 'feedback', 'appointment'] as const
export type FormTemplateId = (typeof FORM_TEMPLATES)[number]

/** Looks up a key under Forms.templates (e.g. "contact.title"). */
export type TemplateT = (key: string) => string

export interface TemplateResult {
  title: string
  description: string
  schema: FormSchema
  settings: Partial<FormSettings>
}

const field = (f: Omit<FormField, 'id'>): FormField => ({ id: newId(), ...f })
const options = (...labels: string[]) => labels.map((label) => ({ id: newId(), label }))

function nameField(t: TemplateT): FormField {
  return field({ type: 'short_text', label: t('fields.name'), required: true, maps_to: 'name' })
}
function phoneField(t: TemplateT, required = true): FormField {
  return field({ type: 'phone', label: t('fields.phone'), required, maps_to: 'phone' })
}
function emailField(t: TemplateT, required = false): FormField {
  return field({ type: 'email', label: t('fields.email'), required, maps_to: 'email' })
}
function consentField(t: TemplateT): FormField {
  return field({ type: 'consent', label: t('fields.whatsappConsent'), required: false, whatsapp: true })
}
function sourceField(): FormField {
  return field({ type: 'hidden', label: 'utm_source', param: 'utm_source' })
}

function section(fields: FormField[], title = ''): FormSchema['sections'][number] {
  return { id: newId(), title, fields }
}

export function buildTemplate(id: FormTemplateId, t: TemplateT): TemplateResult {
  switch (id) {
    case 'blank':
      return {
        title: t('blank.title'),
        description: '',
        schema: { sections: [section([nameField(t), phoneField(t), emailField(t)])] },
        settings: {},
      }
    case 'contact':
      return {
        title: t('contact.title'),
        description: t('contact.description'),
        schema: {
          sections: [
            section([
              nameField(t),
              phoneField(t),
              emailField(t),
              field({ type: 'paragraph', label: t('contact.message'), required: true }),
              consentField(t),
              sourceField(),
            ]),
          ],
        },
        settings: { confirmation: { message: t('contact.thanks'), redirect_url: null } },
      }
    case 'enquiry':
      return {
        title: t('enquiry.title'),
        description: t('enquiry.description'),
        schema: {
          sections: [
            section([nameField(t), phoneField(t), emailField(t), field({ type: 'short_text', label: t('fields.city'), maps_to: 'city' })]),
            section(
              [
                field({
                  type: 'dropdown',
                  label: t('enquiry.interest'),
                  required: true,
                  options: options(t('enquiry.optionA'), t('enquiry.optionB'), t('enquiry.optionC')),
                }),
                field({
                  type: 'multiple_choice',
                  label: t('enquiry.budget'),
                  options: options(t('enquiry.budgetLow'), t('enquiry.budgetMid'), t('enquiry.budgetHigh')),
                }),
                field({
                  type: 'multiple_choice',
                  label: t('enquiry.timeline'),
                  options: options(t('enquiry.timelineNow'), t('enquiry.timelineMonth'), t('enquiry.timelineLater')),
                }),
                field({ type: 'paragraph', label: t('enquiry.notes') }),
                consentField(t),
                sourceField(),
              ],
              t('enquiry.sectionDetails'),
            ),
          ],
        },
        settings: { confirmation: { message: t('enquiry.thanks'), redirect_url: null } },
      }
    case 'event':
      return {
        title: t('event.title'),
        description: t('event.description'),
        schema: {
          sections: [
            section([
              nameField(t),
              phoneField(t),
              emailField(t, true),
              field({ type: 'short_text', label: t('fields.company'), maps_to: 'company' }),
              field({ type: 'number', label: t('event.guests'), validation: { min: 1, max: 10 } }),
              field({
                type: 'checkboxes',
                label: t('event.sessions'),
                options: options(t('event.sessionMorning'), t('event.sessionAfternoon'), t('event.sessionEvening')),
              }),
              consentField(t),
              sourceField(),
            ]),
          ],
        },
        settings: { limit_one_per: 'phone', confirmation: { message: t('event.thanks'), redirect_url: null } },
      }
    case 'feedback':
      return {
        title: t('feedback.title'),
        description: t('feedback.description'),
        schema: {
          sections: [
            section([
              field({ type: 'rating', label: t('feedback.overall'), required: true, stars: 5 }),
              field({
                type: 'linear_scale',
                label: t('feedback.recommend'),
                scale: { min: 0, max: 10, minLabel: t('feedback.notLikely'), maxLabel: t('feedback.veryLikely') },
              }),
              field({ type: 'paragraph', label: t('feedback.better') }),
              field({ type: 'short_text', label: t('fields.name'), maps_to: 'name' }),
              phoneField(t, false),
            ]),
          ],
        },
        settings: { create_lead: false, confirmation: { message: t('feedback.thanks'), redirect_url: null } },
      }
    case 'appointment':
      return {
        title: t('appointment.title'),
        description: t('appointment.description'),
        schema: {
          sections: [
            section([
              nameField(t),
              phoneField(t),
              emailField(t),
              field({ type: 'date', label: t('appointment.date'), required: true }),
              field({ type: 'time', label: t('appointment.time'), required: true }),
              field({ type: 'paragraph', label: t('appointment.reason') }),
              consentField(t),
              sourceField(),
            ]),
          ],
        },
        settings: { confirmation: { message: t('appointment.thanks'), redirect_url: null } },
      }
  }
}

/** A new field of `type` with sensible defaults, for the builder's palette. */
export function newField(type: FormField['type'], t: TemplateT): FormField {
  const base: FormField = { id: newId(), type, label: t(`newField.${type}`) }
  switch (type) {
    case 'dropdown':
    case 'multiple_choice':
    case 'checkboxes':
      return { ...base, options: options(`${t('newField.option')} 1`, `${t('newField.option')} 2`) }
    case 'linear_scale':
      return { ...base, scale: { min: 1, max: 5 } }
    case 'rating':
      return { ...base, stars: 5 }
    case 'file_upload':
      return { ...base, file: { kinds: ['image', 'pdf'], maxSizeMb: 5, maxFiles: 1 } }
    case 'consent':
      return { ...base, required: true }
    case 'phone':
      return { ...base, maps_to: 'phone' }
    case 'email':
      return { ...base, maps_to: 'email' }
    case 'hidden':
      return { ...base, label: 'utm_source', param: 'utm_source' }
    case 'description':
      return { ...base, label: '' , help: t('newField.descriptionText') }
    default:
      return base
  }
}
