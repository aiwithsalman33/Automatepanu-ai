/**
 * Auto-assign settings: per workspace and scope, whether new records are
 * assigned automatically and each teammate's share of the rotation.
 *
 *   leads     Meta and manual leads
 *   contacts  every new contact (WhatsApp, import, API, forms, leads)
 *
 * The rotation itself runs in Postgres (pick_assignee, migration 0018),
 * so every way a record is created follows the same rules. These helpers
 * read and save the settings with the service role, always filtered by
 * the caller's account_id.
 */

import type { DbClient } from '@/lib/db/server'

export const ASSIGNMENT_SCOPES = ['leads', 'contacts'] as const
export type AssignmentScope = (typeof ASSIGNMENT_SCOPES)[number]

export const MAX_WEIGHT = 10
const MAX_MEMBERS = 200
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export interface ScopeRule {
  enabled: boolean
  /**
   * Each teammate's share, 0–10. No shares at all: everyone but viewers
   * takes an equal turn. Otherwise a teammate with no share is left out.
   */
  shares: { userId: string; weight: number }[]
}

export type AssignmentSettings = Record<AssignmentScope, ScopeRule>

export interface AssignableMember {
  userId: string
  name: string | null
  role: string
}

export function isAssignmentScope(v: unknown): v is AssignmentScope {
  return typeof v === 'string' && (ASSIGNMENT_SCOPES as readonly string[]).includes(v)
}

/** null = malformed. Only the scopes sent are changed. */
export function parseAssignmentSettings(body: unknown): Partial<AssignmentSettings> | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null
  const out: Partial<AssignmentSettings> = {}
  for (const [key, raw] of Object.entries(body as Record<string, unknown>)) {
    if (!isAssignmentScope(key)) return null
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
    const { enabled, shares } = raw as { enabled?: unknown; shares?: unknown }
    if (typeof enabled !== 'boolean' || !Array.isArray(shares) || shares.length > MAX_MEMBERS) return null
    const seen = new Set<string>()
    const parsed: ScopeRule['shares'] = []
    for (const s of shares) {
      if (!s || typeof s !== 'object') return null
      const { userId, weight } = s as { userId?: unknown; weight?: unknown }
      if (typeof userId !== 'string' || !UUID.test(userId) || seen.has(userId)) return null
      if (typeof weight !== 'number' || !Number.isInteger(weight) || weight < 0 || weight > MAX_WEIGHT) return null
      seen.add(userId)
      parsed.push({ userId, weight })
    }
    out[key] = { enabled, shares: parsed }
  }
  return Object.keys(out).length > 0 ? out : null
}

/** Owners, admins and agents of the workspace: who can be assigned. */
export async function listAssignableMembers(db: DbClient, accountId: string): Promise<AssignableMember[]> {
  const { data, error } = await db
    .from('account_members')
    .select('user_id, full_name, account_role')
    .eq('account_id', accountId)
    .neq('account_role', 'viewer')
  if (error) throw new Error(error.message)
  return ((data ?? []) as { user_id: string; full_name: string | null; account_role: string }[])
    .map((m) => ({ userId: m.user_id, name: m.full_name, role: m.account_role }))
    .sort((a, b) => (a.name ?? '').localeCompare(b.name ?? ''))
}

/** The saved settings. Scopes never saved are off, with no shares. */
export async function readAssignmentSettings(db: DbClient, accountId: string): Promise<AssignmentSettings> {
  const [rules, shares] = await Promise.all([
    db.from('assignment_rules').select('scope, enabled').eq('account_id', accountId),
    db.from('assignment_rule_members').select('scope, user_id, weight').eq('account_id', accountId),
  ])
  if (rules.error) throw new Error(rules.error.message)
  if (shares.error) throw new Error(shares.error.message)
  const out: AssignmentSettings = { leads: { enabled: false, shares: [] }, contacts: { enabled: false, shares: [] } }
  for (const r of (rules.data ?? []) as { scope: string; enabled: boolean }[]) {
    if (isAssignmentScope(r.scope)) out[r.scope].enabled = r.enabled
  }
  for (const s of (shares.data ?? []) as { scope: string; user_id: string; weight: number }[]) {
    if (isAssignmentScope(s.scope)) out[s.scope].shares.push({ userId: s.user_id, weight: s.weight })
  }
  return out
}

export class AssignmentSettingsError extends Error {
  constructor(readonly key: 'notAMember' | 'noOneInRotation') {
    super(key)
  }
}

/**
 * Save the sent scopes. Shares must name owners, admins or agents of this
 * workspace; turning a scope on needs at least one share above 0. The
 * rotation's turn counter is kept, so saving doesn't restart it.
 */
export async function saveAssignmentSettings(
  db: DbClient,
  accountId: string,
  userId: string,
  settings: Partial<AssignmentSettings>,
  members: AssignableMember[],
): Promise<void> {
  const allowed = new Set(members.map((m) => m.userId))
  for (const rule of Object.values(settings)) {
    if (!rule) continue
    if (rule.shares.some((s) => !allowed.has(s.userId))) throw new AssignmentSettingsError('notAMember')
    // No shares at all means "everyone takes a turn"; shares that are all 0 mean nobody does.
    if (rule.enabled && rule.shares.length > 0 && !rule.shares.some((s) => s.weight > 0)) {
      throw new AssignmentSettingsError('noOneInRotation')
    }
  }

  for (const [scope, rule] of Object.entries(settings) as [AssignmentScope, ScopeRule][]) {
    const { error } = await db
      .from('assignment_rules')
      .upsert(
        { account_id: accountId, scope, enabled: rule.enabled, updated_by: userId, updated_at: new Date().toISOString() },
        { onConflict: 'account_id,scope' },
      )
    if (error) throw new Error(error.message)
    const cleared = await db.from('assignment_rule_members').delete().eq('account_id', accountId).eq('scope', scope)
    if (cleared.error) throw new Error(cleared.error.message)
    if (rule.shares.length > 0) {
      const { error: insertError } = await db
        .from('assignment_rule_members')
        .insert(rule.shares.map((s) => ({ account_id: accountId, scope, user_id: s.userId, weight: s.weight })))
      if (insertError) throw new Error(insertError.message)
    }
  }
}

/** The next teammate in a scope's rotation (service role only). Null when nobody can take it. */
export async function pickAssignee(db: DbClient, accountId: string, scope: AssignmentScope): Promise<string | null> {
  const { data, error } = await db.rpc('pick_assignee', { p_account_id: accountId, p_scope: scope })
  if (error) throw new Error(error.message)
  return typeof data === 'string' ? data : null
}
