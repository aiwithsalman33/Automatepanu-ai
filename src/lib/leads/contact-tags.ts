import type { DbClient } from '@/lib/db/types'
import { addContactTagIfAbsent } from '@/lib/contacts/tag-write'
import { MAX_TAG_NAME } from '@/lib/meta/lead-tags'

const TAG_COLOR = '#6366f1'

/** A tag of this workspace by exact name, created when missing. */
export async function findOrCreateTag(db: DbClient, accountId: string, auditUserId: string, name: string): Promise<string | null> {
  const { data } = await db.from('tags').select('id').eq('account_id', accountId).eq('name', name).limit(1)
  const found = (data as { id: string }[] | null)?.[0]
  if (found) return found.id
  const { data: created } = await db
    .from('tags')
    .insert({ account_id: accountId, user_id: auditUserId, name, color: TAG_COLOR })
    .select('id')
    .maybeSingle<{ id: string }>()
  return created?.id ?? null
}

/**
 * Tag a contact by name (found or created; names cut to MAX_TAG_NAME,
 * blanks and repeats dropped). Best effort per tag: the record that
 * caused it is already stored.
 */
export async function tagContactByName(
  db: DbClient,
  accountId: string,
  auditUserId: string,
  contactId: string,
  names: (string | null | undefined)[],
  logPrefix = '[leads]',
): Promise<void> {
  const clean = [...new Set(names.map((n) => n?.trim().slice(0, MAX_TAG_NAME)))].filter((n): n is string => Boolean(n))
  for (const name of clean) {
    try {
      const tagId = await findOrCreateTag(db, accountId, auditUserId, name)
      if (tagId) await addContactTagIfAbsent(db, { accountId, contactId, tagId })
    } catch (err) {
      console.warn(`${logPrefix} tagging failed:`, err instanceof Error ? err.message : err)
    }
  }
}
