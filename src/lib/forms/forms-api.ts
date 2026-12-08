/**
 * Forms in the dashboard: request bodies, row shapes and the form-level
 * rules the /api/forms routes share. Pure, no I/O.
 */

import {
  emptySchema,
  formSettingsSchema,
  formThemeSchema,
  LIMITS,
  parseFormSchema,
  parseFormSettings,
  parseFormTheme,
  type FormSchema,
  type FormSettings,
  type FormTheme,
} from './schema'

export const FORM_STATUSES = ['draft', 'published', 'closed'] as const
export type FormStatus = (typeof FORM_STATUSES)[number]

export function isFormStatus(v: unknown): v is FormStatus {
  return typeof v === 'string' && (FORM_STATUSES as readonly string[]).includes(v)
}

/** Columns for the list page (no schemas). */
export const FORM_LIST_COLUMNS =
  'id, public_id, title, status, version, response_count, last_response_at, created_by, created_at, updated_at, published_at, closed_at'

/** Everything the editor needs. */
export const FORM_COLUMNS = `${FORM_LIST_COLUMNS}, description, schema, published_schema, settings, theme`

export interface FormListRow {
  id: string
  public_id: string
  title: string
  status: FormStatus
  version: number
  response_count: number
  last_response_at: string | null
  created_by: string | null
  created_at: string
  updated_at: string
  published_at: string | null
  closed_at: string | null
}

export interface FormRow extends FormListRow {
  description: string | null
  schema: unknown
  published_schema: unknown
  settings: unknown
  theme: unknown
}

export interface FormView extends FormListRow {
  description: string | null
  schema: FormSchema
  published_schema: FormSchema | null
  settings: FormSettings
  theme: FormTheme
  /** The draft differs from what the public page shows. */
  has_unpublished_changes: boolean
}

/** Stored row → what the editor gets: schemas parsed, settings with defaults. */
export function toFormView(row: FormRow): FormView {
  const schema = parseFormSchema(row.schema) ?? emptySchema()
  const published = row.published_schema ? parseFormSchema(row.published_schema) : null
  return {
    id: row.id,
    public_id: row.public_id,
    title: row.title,
    status: row.status,
    version: row.version,
    response_count: row.response_count,
    last_response_at: row.last_response_at,
    created_by: row.created_by,
    created_at: row.created_at,
    updated_at: row.updated_at,
    published_at: row.published_at,
    closed_at: row.closed_at,
    description: row.description,
    schema,
    published_schema: published,
    settings: parseFormSettings(row.settings),
    theme: parseFormTheme(row.theme),
    has_unpublished_changes: hasUnpublishedChanges(schema, published),
  }
}

/** Key-order independent JSON, for comparing two documents. */
export function stableStringify(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(',')}]`
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>
    return `{${Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableStringify(o[k])}`)
      .join(',')}}`
  }
  return JSON.stringify(v)
}

export function hasUnpublishedChanges(draft: FormSchema, published: FormSchema | null): boolean {
  if (!published) return true
  return stableStringify(draft) !== stableStringify(published)
}

export type BodyError = 'invalidBody' | 'invalidTitle' | 'invalidSchema' | 'invalidSettings' | 'invalidTheme'

function cleanTitle(v: unknown): string | null | undefined {
  if (v === undefined) return undefined
  if (typeof v !== 'string') return null
  const s = v.trim().replace(/\s+/g, ' ')
  return s.length >= 1 && s.length <= LIMITS.title ? s : null
}

function cleanDescription(v: unknown): string | null | undefined {
  if (v === undefined) return undefined
  if (v === null) return null
  if (typeof v !== 'string' || v.length > LIMITS.description) return undefined
  return v.trim() || null
}

export interface CreateFormInput {
  title: string
  description: string | null
  schema: FormSchema
  settings: FormSettings
  theme: FormTheme
}

/** POST /api/forms: a title, and optionally a template's schema / settings. */
export function parseCreateBody(body: unknown): CreateFormInput | { error: BodyError } {
  const b = body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : null
  if (!b) return { error: 'invalidBody' }
  const title = cleanTitle(b.title)
  if (!title) return { error: 'invalidTitle' }
  const description = cleanDescription(b.description)
  if (description === undefined && b.description !== undefined) return { error: 'invalidBody' }
  const schema = b.schema === undefined ? emptySchema() : parseFormSchema(b.schema)
  if (!schema) return { error: 'invalidSchema' }
  const settings = b.settings === undefined ? formSettingsSchema.safeParse({}) : formSettingsSchema.safeParse(b.settings)
  if (!settings.success) return { error: 'invalidSettings' }
  const theme = b.theme === undefined ? formThemeSchema.safeParse({}) : formThemeSchema.safeParse(b.theme)
  if (!theme.success) return { error: 'invalidTheme' }
  return { title, description: description ?? null, schema, settings: settings.data, theme: theme.data }
}

export interface PatchFormInput {
  title?: string
  description?: string | null
  schema?: FormSchema
  settings?: FormSettings
  theme?: FormTheme
}

/** PATCH /api/forms/:id (the editor's autosave): any of the editable parts. */
export function parsePatchBody(body: unknown): PatchFormInput | { error: BodyError } {
  const b = body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : null
  if (!b) return { error: 'invalidBody' }
  const out: PatchFormInput = {}
  if (b.title !== undefined) {
    const title = cleanTitle(b.title)
    if (!title) return { error: 'invalidTitle' }
    out.title = title
  }
  if (b.description !== undefined) {
    const d = cleanDescription(b.description)
    if (d === undefined) return { error: 'invalidBody' }
    out.description = d
  }
  if (b.schema !== undefined) {
    const s = parseFormSchema(b.schema)
    if (!s) return { error: 'invalidSchema' }
    out.schema = s
  }
  if (b.settings !== undefined) {
    const s = formSettingsSchema.safeParse(b.settings)
    if (!s.success) return { error: 'invalidSettings' }
    out.settings = s.data
  }
  if (b.theme !== undefined) {
    const s = formThemeSchema.safeParse(b.theme)
    if (!s.success) return { error: 'invalidTheme' }
    out.theme = s.data
  }
  if (Object.keys(out).length === 0) return { error: 'invalidBody' }
  return out
}

/** Copy name for Duplicate: "Contact us (copy)", kept within the title limit. */
export function copyTitle(title: string, suffix: string): string {
  const tail = ` (${suffix})`
  return `${title.slice(0, LIMITS.title - tail.length)}${tail}`
}

/** The form's public URL on the app host. */
export function publicFormUrl(origin: string, publicId: string, params?: Record<string, string>): string {
  const url = new URL(`/f/${encodeURIComponent(publicId)}`, origin)
  for (const [k, v] of Object.entries(params ?? {})) if (v) url.searchParams.set(k, v)
  return url.toString()
}

/** Is the form taking responses now? (status, close date, response cap) */
export function formOpenState(
  form: Pick<FormListRow, 'status' | 'response_count'> & { settings: Pick<FormSettings, 'close_at' | 'max_responses'> },
  now: Date = new Date(),
): 'open' | 'draft' | 'closed' | 'expired' | 'full' {
  if (form.status === 'draft') return 'draft'
  if (form.status === 'closed') return 'closed'
  if (form.settings.close_at && Date.parse(form.settings.close_at) <= now.getTime()) return 'expired'
  if (form.settings.max_responses !== null && form.response_count >= form.settings.max_responses) return 'full'
  return 'open'
}
