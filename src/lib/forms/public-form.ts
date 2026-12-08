import type { DbClient } from '@/lib/db/types'
import { countryCodeOr } from '@/lib/leads/country'
import { formOpenState } from './forms-api'
import {
  emptySchema,
  parseFormSchema,
  parseFormSettings,
  parseFormTheme,
  PUBLIC_ID,
  type FormField,
  type FormSchema,
  type FormSettings,
  type FormTheme,
} from './schema'

/**
 * Loading a form for the public page and the public endpoints, with the
 * service client (no session). Only published or closed, not deleted,
 * forms exist publicly; drafts and unknown ids are the same 404.
 */

const COLUMNS = 'id, account_id, public_id, title, description, status, version, published_schema, settings, theme, response_count'

export type OpenState = 'open' | 'closed' | 'expired' | 'full'

export interface PublicForm {
  /** Internal: never sent to the browser. */
  id: string
  accountId: string
  publicId: string
  title: string
  description: string | null
  version: number
  /** The published schema (never the draft). */
  schema: FormSchema
  settings: FormSettings
  theme: FormTheme
  state: OpenState
}

interface Row {
  id: string
  account_id: string
  public_id: string
  title: string
  description: string | null
  status: 'draft' | 'published' | 'closed'
  version: number
  published_schema: unknown
  settings: unknown
  theme: unknown
  response_count: number
}

export async function loadPublicForm(db: DbClient, publicId: string, now: Date = new Date()): Promise<PublicForm | null> {
  if (!PUBLIC_ID.test(publicId)) return null
  const { data, error } = await db
    .from('forms')
    .select(COLUMNS)
    .eq('public_id', publicId)
    .in('status', ['published', 'closed'])
    .is('deleted_at', null)
    .maybeSingle()
  if (error) throw new Error(error.message)
  const row = data as unknown as Row | null
  if (!row || !row.published_schema) return null
  const settings = parseFormSettings(row.settings)
  const state = formOpenState({ status: row.status, response_count: row.response_count, settings }, now)
  return {
    id: row.id,
    accountId: row.account_id,
    publicId: row.public_id,
    title: row.title,
    description: row.description,
    version: row.version,
    schema: parseFormSchema(row.published_schema) ?? emptySchema(),
    settings,
    theme: parseFormTheme(row.theme),
    state: state === 'draft' ? 'closed' : state,
  }
}

/** The business's name and default phone country, for the page header and phone fields. */
export async function loadPublicAccount(db: DbClient, accountId: string): Promise<{ name: string; countryCode: string }> {
  const { data } = await db
    .from('accounts')
    .select('name, lead_phone_country_code')
    .eq('id', accountId)
    .maybeSingle<{ name: string | null; lead_phone_country_code: string | null }>()
  return { name: data?.name?.trim() ?? '', countryCode: countryCodeOr(data?.lead_phone_country_code) }
}

/**
 * The schema as the browser may see it: contact mappings (which name
 * internal custom-field ids) are removed. Logic and option ids stay,
 * they are local to the form and the page needs them.
 */
export function publicSchema(schema: FormSchema): FormSchema {
  return {
    sections: schema.sections.map((s) => ({
      ...s,
      fields: s.fields.map((f) => {
        const copy: FormField = { ...f }
        delete copy.maps_to
        return copy
      }),
    })),
  }
}

/** Settings the page needs; the rest (tags, assignees, notify lists) stay on the server. */
export function publicSettings(settings: FormSettings) {
  return {
    language: settings.language,
    privacy_url: settings.privacy_url,
    purpose_text: settings.purpose_text,
    require_captcha: settings.require_captcha,
  }
}
export type PublicSettings = ReturnType<typeof publicSettings>
