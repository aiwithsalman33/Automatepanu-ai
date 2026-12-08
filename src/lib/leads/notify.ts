import type { DbClient } from '@/lib/db/types'

/** Members who hear about new leads and responses: everyone but viewers. */
export const NOTIFY_ROLES = ['owner', 'admin', 'agent']

/**
 * The user ids to notify: `only` (when given) narrowed to current
 * non-viewer members, else every owner, admin and agent.
 */
export async function notifyRecipients(db: DbClient, accountId: string, only: string[] = []): Promise<string[]> {
  let q = db.from('account_members').select('user_id').eq('account_id', accountId).in('account_role', NOTIFY_ROLES)
  if (only.length) q = q.in('user_id', only)
  const { data, error } = await q
  if (error) throw new Error(error.message)
  return [...new Set(((data as { user_id: string }[] | null) ?? []).map((m) => m.user_id))]
}

/** One in-app notification per recipient. Best effort. */
export async function insertNotifications(
  db: DbClient,
  userIds: string[],
  row: Record<string, unknown> & { account_id: string; type: string; title: string },
  logPrefix = '[leads]',
): Promise<void> {
  if (!userIds.length) return
  const { error } = await db.from('notifications').insert(userIds.map((user_id) => ({ ...row, user_id })))
  if (error) console.warn(`${logPrefix} notifications failed:`, error.message)
}
