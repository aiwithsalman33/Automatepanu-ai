import type { DbClient } from '@/lib/db/types'
import { findExistingContact, isUniqueViolation } from '@/lib/contacts/dedupe'
import { LeadError } from './errors'

/** `a_b@x.com` must not match `axb@x.com`: escape LIKE wildcards. */
export function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, (c) => `\\${c}`)
}

export interface ContactDetails {
  fullName: string | null
  /** E.164. */
  phone: string | null
  email: string | null
  company: string | null
}

export interface LinkedContact {
  id: string
  created: boolean
}

/**
 * Match by phone (the same helper as the inbox and CSV import), then by
 * email. A new contact is created only when there's a phone number:
 * contacts are WhatsApp-first and phone is required. Blank name / email
 * / company on an existing contact are filled in; nothing is
 * overwritten. Shared by Meta leads, manual leads and form responses.
 */
export async function linkContact(
  db: DbClient,
  accountId: string,
  auditUserId: string,
  details: ContactDetails,
): Promise<LinkedContact | null> {
  type Row = { id: string; name?: string | null; email?: string | null; company?: string | null }
  let existing: Row | null = details.phone ? await findExistingContact(db, accountId, details.phone) : null
  if (!existing && details.email) {
    const { data } = await db
      .from('contacts')
      .select('id, name, email, company')
      .eq('account_id', accountId)
      .ilike('email', escapeLike(details.email))
      .limit(1)
    existing = (data as Row[] | null)?.[0] ?? null
  }
  if (existing) {
    const patch: Record<string, string> = {}
    if (!existing.name && details.fullName) patch.name = details.fullName
    if (!existing.email && details.email) patch.email = details.email
    if (!existing.company && details.company) patch.company = details.company
    if (Object.keys(patch).length) {
      await db.from('contacts').update(patch).eq('id', existing.id).eq('account_id', accountId)
    }
    return { id: existing.id, created: false }
  }
  if (!details.phone) return null

  const { data: created, error } = await db
    .from('contacts')
    .insert({
      account_id: accountId,
      user_id: auditUserId,
      phone: details.phone,
      name: details.fullName ?? details.phone,
      email: details.email,
      company: details.company,
    })
    .select('id')
    .single<{ id: string }>()
  if (error) {
    // Lost a race with the inbox or another lead for the same number.
    if (isUniqueViolation(error)) {
      const raced = await findExistingContact(db, accountId, details.phone)
      if (raced) return { id: raced.id, created: false }
    }
    throw new LeadError('contact_failed', error.message)
  }
  return { id: created.id, created: true }
}
