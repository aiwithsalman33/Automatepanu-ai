import type { SharedDb } from '@/lib/db/types'
import { logText } from './log'

/**
 * "Continue on WhatsApp": the thank-you screen's prefilled message carries
 * the response's reference (8 characters from forms' REFERENCE_ALPHABET).
 * When an inbound WhatsApp message contains one, link that conversation to
 * the response, fill in its contact when the form gave none, and mark its
 * lead as replied.
 *
 * Called from the WhatsApp inbound webhook after the message is stored
 * (once per message). Best-effort: never throws, never logs the text.
 */

/** References as newReference() makes them: no I, O, 0 or 1. */
const REFERENCE = /(?<![A-Z0-9])[A-HJ-NP-Z2-9]{8}(?![A-Z0-9])/g
/** A link only for recent responses: the button is used right after submitting. */
export const LINK_WINDOW_DAYS = 30
const MAX_CANDIDATES = 5

export function referenceCandidates(text: string | null | undefined): string[] {
  if (!text) return []
  return [...new Set(text.slice(0, 4096).match(REFERENCE) ?? [])].slice(0, MAX_CANDIDATES)
}

interface ResponseRow {
  id: string
  contact_id: string | null
  lead_id: string | null
}

export async function linkFormReference(
  db: SharedDb,
  input: { accountId: string; contactId: string; conversationId: string; text: string | null | undefined; at: string },
): Promise<string | null> {
  const refs = referenceCandidates(input.text)
  if (!refs.length) return null
  try {
    const since = new Date(new Date(input.at).getTime() - LINK_WINDOW_DAYS * 86_400_000).toISOString()
    const { data, error } = await db
      .from('form_responses')
      .select('id, contact_id, lead_id')
      .eq('account_id', input.accountId)
      .in('reference', refs)
      .eq('status', 'new')
      .is('conversation_id', null)
      .gte('submitted_at', since)
      .order('submitted_at', { ascending: false })
      .limit(1)
      .maybeSingle()
    if (error) throw new Error(error.message)
    const response = data as ResponseRow | null
    if (!response) return null

    const patch: Record<string, unknown> = { conversation_id: input.conversationId, whatsapp_linked_at: input.at }
    if (!response.contact_id) patch.contact_id = input.contactId
    const { error: updateError } = await db
      .from('form_responses')
      .update(patch)
      .eq('account_id', input.accountId)
      .eq('id', response.id)
      .is('conversation_id', null)
    if (updateError) throw new Error(updateError.message)

    if (response.lead_id) {
      const { error: leadError } = await db
        .from('meta_leads')
        .update({ replied_at: input.at })
        .eq('account_id', input.accountId)
        .eq('id', response.lead_id)
        .is('replied_at', null)
      if (leadError) console.warn('[forms] lead replied_at update failed:', logText(leadError))
    }
    return response.id
  } catch (err) {
    console.warn('[forms] WhatsApp reference link failed:', logText(err))
    return null
  }
}
