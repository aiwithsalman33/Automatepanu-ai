/**
 * Shared pieces of the dashboard's responses routes: the form (checked
 * against the caller's account), the leads and files next to each
 * response, and permanent deletion (rows and stored files).
 *
 * Every query runs with the caller's RLS client and filters by account_id
 * too. Logs carry ids only, never answers.
 */

import type { DbClient } from '@/lib/db/types'
import { objectStore, type ObjectStore } from '@/lib/storage/s3'
import { FORM_FILES_BUCKET } from './files'
import { emptySchema, parseFormSchema, parseFormSettings, type FormSchema, type FormSettings } from './schema'

export interface ResponsesForm {
  id: string
  title: string
  status: string
  /** What the public page shows (else the draft, for a form never published). */
  schema: FormSchema
  settings: FormSettings
}

export async function loadResponsesForm(db: DbClient, accountId: string, formId: string): Promise<ResponsesForm | null> {
  const { data, error } = await db
    .from('forms')
    .select('id, title, status, schema, published_schema, settings')
    .eq('account_id', accountId)
    .eq('id', formId)
    .is('deleted_at', null)
    .maybeSingle()
  if (error) throw new Error(error.message)
  if (!data) return null
  const row = data as { id: string; title: string; status: string; schema: unknown; published_schema: unknown; settings: unknown }
  return {
    id: row.id,
    title: row.title,
    status: row.status,
    schema: parseFormSchema(row.published_schema ?? row.schema) ?? emptySchema(),
    settings: parseFormSettings(row.settings),
  }
}

export interface ResponseLead {
  id: string
  status: string
  assigned_to: string | null
  auto_message_status: string | null
  auto_message_error: string | null
}

/** The leads the responses made, by lead id. */
export async function leadsFor(db: DbClient, accountId: string, leadIds: string[]): Promise<Map<string, ResponseLead>> {
  const ids = [...new Set(leadIds)]
  if (!ids.length) return new Map()
  const { data, error } = await db
    .from('meta_leads')
    .select('id, status, assigned_to, auto_message_status, auto_message_error')
    .eq('account_id', accountId)
    .in('id', ids)
  if (error) throw new Error(error.message)
  return new Map(((data ?? []) as ResponseLead[]).map((l) => [l.id, l]))
}

export interface ResponseFile {
  id: string
  response_id: string
  field_id: string
  file_name: string
  mime: string
  size_bytes: number
  storage_path: string
}

export async function filesFor(db: DbClient, accountId: string, responseIds: string[]): Promise<ResponseFile[]> {
  if (!responseIds.length) return []
  const { data, error } = await db
    .from('form_response_files')
    .select('id, response_id, field_id, file_name, mime, size_bytes, storage_path')
    .eq('account_id', accountId)
    .in('response_id', responseIds)
  if (error) throw new Error(error.message)
  return (data ?? []) as ResponseFile[]
}

/** Teammates' names, for "Assigned to". */
export async function memberNames(db: DbClient, accountId: string): Promise<Map<string, string | null>> {
  const { data } = await db.from('account_members').select('user_id, full_name').eq('account_id', accountId)
  return new Map(((data ?? []) as { user_id: string; full_name: string | null }[]).map((m) => [m.user_id, m.full_name]))
}

/**
 * Delete responses for good: their stored files first (best effort: a
 * file the store can't delete is logged by path id and left), then the
 * rows (file rows and notifications go with them; a lead stays in the
 * CRM, unlinked). Returns how many responses were deleted.
 */
export async function deleteResponses(
  db: DbClient,
  accountId: string,
  formId: string,
  ids: string[],
  store: ObjectStore | null = objectStore(),
): Promise<number> {
  if (!ids.length) return 0
  const files = await filesFor(db, accountId, ids)
  if (files.length && store) {
    for (const f of files) {
      try {
        await store.delete(FORM_FILES_BUCKET, f.storage_path)
      } catch (err) {
        console.warn(`[forms] file ${f.id} of response ${f.response_id} not deleted:`, err instanceof Error ? err.message : err)
      }
    }
  } else if (files.length) {
    console.warn(`[forms] storage not configured: ${files.length} file(s) of deleted responses left in place`)
  }
  const { count, error } = await db
    .from('form_responses')
    .delete({ count: 'exact' })
    .eq('account_id', accountId)
    .eq('form_id', formId)
    .in('id', ids)
  if (error) throw new Error(error.message)
  return count ?? 0
}

/** The browser's time zone for dates, validated (UTC when missing or unknown). */
export function validTz(tz: string | null): string {
  if (!tz || tz.length > 64) return 'UTC'
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz })
    return tz
  } catch {
    return 'UTC'
  }
}

/** Website forms' titles by id (forms.id), for leads that came from one. Deleted forms keep their title. */
export async function websiteFormTitles(
  db: DbClient,
  accountId: string,
  ids: (string | null | undefined)[],
): Promise<Map<string, string>> {
  const unique = [...new Set(ids.filter((x): x is string => Boolean(x)))]
  if (!unique.length) return new Map()
  const { data } = await db.from('forms').select('id, title').eq('account_id', accountId).in('id', unique)
  return new Map(((data ?? []) as { id: string; title: string }[]).map((f) => [f.id, f.title]))
}
