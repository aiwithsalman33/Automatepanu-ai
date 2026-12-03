/**
 * Hand-off from another page (Leads → "Send template") to the broadcast
 * wizard: the caller stores the audience in sessionStorage under this key
 * and opens /broadcasts/new?prefill=…; the wizard reads it once and
 * removes it. Kept out of the URL because a list of phone numbers does
 * not belong in history or server logs.
 */
export const BROADCAST_PREFILL_KEY = 'wacrm:broadcast-prefill'

/** A prefill older than this is ignored (a stale tab, a forgotten click). */
export const BROADCAST_PREFILL_MAX_AGE_MS = 10 * 60 * 1000

export interface BroadcastPrefill {
  csvContacts: { phone: string; name?: string }[]
}

/** Parse what was stored; null when missing, stale or malformed. */
export function parseBroadcastPrefill(raw: string | null, now = Date.now()): BroadcastPrefill | null {
  if (!raw) return null
  try {
    const v = JSON.parse(raw) as { csvContacts?: unknown; at?: unknown }
    if (typeof v.at !== 'number' || now - v.at > BROADCAST_PREFILL_MAX_AGE_MS || now < v.at - 60_000) return null
    if (!Array.isArray(v.csvContacts)) return null
    const csvContacts = v.csvContacts
      .filter((r): r is { phone: string; name?: unknown } => !!r && typeof (r as { phone?: unknown }).phone === 'string')
      .slice(0, 5000)
      .map((r) => ({
        phone: r.phone.slice(0, 20),
        ...(typeof r.name === 'string' && r.name ? { name: r.name.slice(0, 200) } : {}),
      }))
    return csvContacts.length ? { csvContacts } : null
  } catch {
    return null
  }
}
