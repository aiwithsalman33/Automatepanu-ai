/**
 * Tags from the Leads page. Tags belong to contacts, so a lead's tags are
 * its linked contact's tags. Shared by Add lead, the bulk bar and the lead
 * drawer so they all follow the same rules:
 * - existing tags must belong to the workspace;
 * - new tags need admin or owner (the same rule as everywhere else), and
 *   an existing name, ignoring case and extra spaces, is reused;
 * - writes use the service role and are always scoped by account_id.
 */

import type { DbClient } from '@/lib/db/server'
import { addContactTagIfAbsent } from '@/lib/contacts/tag-write'

export const MAX_TAG_IDS = 20
export const MAX_NEW_TAGS = 10
export const MAX_TAG_NAME = 50

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Colours for tags created from the Leads page, picked by name. */
const NEW_TAG_COLORS = ['#2563eb', '#0d9488', '#7c3aed', '#db2777', '#ea580c', '#16a34a', '#ca8a04', '#475569']

export function newTagColor(name: string): string {
  let h = 0
  for (const ch of name.toLowerCase()) h = (h * 31 + ch.charCodeAt(0)) >>> 0
  return NEW_TAG_COLORS[h % NEW_TAG_COLORS.length]
}

export function normalizeTagName(raw: string): string {
  return raw.trim().replace(/\s+/g, ' ')
}

/** null = malformed. Trimmed, de-duplicated (ignoring case), 1–50 characters each. */
export function parseTagNames(v: unknown): string[] | null {
  if (v === undefined || v === null) return []
  if (!Array.isArray(v) || v.length > MAX_NEW_TAGS) return null
  const out = new Map<string, string>()
  for (const raw of v) {
    if (typeof raw !== 'string') return null
    const name = normalizeTagName(raw)
    if (!name || name.length > MAX_TAG_NAME) return null
    if (!out.has(name.toLowerCase())) out.set(name.toLowerCase(), name)
  }
  return [...out.values()]
}

/** null = malformed. Unique UUIDs, at most MAX_TAG_IDS. */
export function parseTagIds(v: unknown): string[] | null {
  if (v === undefined || v === null) return []
  if (!Array.isArray(v) || v.length > MAX_TAG_IDS || !v.every((id) => typeof id === 'string' && UUID.test(id))) return null
  return [...new Set(v as string[])]
}

/** True when every id is a tag of this workspace. */
export async function tagsBelongToAccount(db: DbClient, accountId: string, tagIds: string[]): Promise<boolean> {
  if (tagIds.length === 0) return true
  const { data, error } = await db.from('tags').select('id').eq('account_id', accountId).in('id', tagIds)
  if (error) throw new Error(error.message)
  return (data ?? []).length === tagIds.length
}

/**
 * Ids for these tag names: an existing tag with the same name (ignoring
 * case) is reused, the rest are created. The caller checks the role.
 */
export async function ensureTags(db: DbClient, accountId: string, userId: string, names: string[]): Promise<string[]> {
  if (names.length === 0) return []
  const { data, error } = await db.from('tags').select('id, name').eq('account_id', accountId).limit(5000)
  if (error) throw new Error(error.message)
  const byName = new Map(((data ?? []) as { id: string; name: string }[]).map((t) => [normalizeTagName(t.name).toLowerCase(), t.id]))
  const ids: string[] = []
  for (const name of names) {
    const key = normalizeTagName(name).toLowerCase()
    const found = byName.get(key)
    if (found) {
      ids.push(found)
      continue
    }
    const { data: created, error: insertError } = await db
      .from('tags')
      .insert({ account_id: accountId, user_id: userId, name: normalizeTagName(name), color: newTagColor(name) })
      .select('id')
      .maybeSingle<{ id: string }>()
    if (!created) throw new Error(insertError?.message ?? 'tag insert returned no row')
    byName.set(key, created.id)
    ids.push(created.id)
  }
  return ids
}

/** Add tags to one contact; returns how many were new on it. Best effort per tag. */
export async function addTagsToContact(db: DbClient, accountId: string, contactId: string, tagIds: string[]): Promise<number> {
  let added = 0
  for (const tagId of new Set(tagIds)) {
    try {
      if (await addContactTagIfAbsent(db, { accountId, contactId, tagId })) added++
    } catch (err) {
      console.warn('[leads] adding a tag failed:', err instanceof Error ? err.message : err)
    }
  }
  return added
}

export interface LeadTag {
  id: string
  name: string
  color: string | null
}

/** A contact's tags in this workspace, by name. */
export async function listContactTags(db: DbClient, accountId: string, contactId: string): Promise<LeadTag[]> {
  const { data: links, error } = await db.from('contact_tags').select('tag_id').eq('contact_id', contactId)
  if (error) throw new Error(error.message)
  const tagIds = ((links ?? []) as { tag_id: string }[]).map((l) => l.tag_id)
  if (tagIds.length === 0) return []
  const { data: tags, error: tagsError } = await db.from('tags').select('id, name, color').eq('account_id', accountId).in('id', tagIds)
  if (tagsError) throw new Error(tagsError.message)
  return ((tags ?? []) as LeadTag[])
    .map(({ id, name, color }) => ({ id, name, color }))
    .sort((a, b) => a.name.localeCompare(b.name))
}
