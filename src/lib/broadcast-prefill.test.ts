import { describe, expect, it } from 'vitest'
import { BROADCAST_PREFILL_MAX_AGE_MS, parseBroadcastPrefill } from './broadcast-prefill'

const NOW = 1_800_000_000_000
const raw = (v: unknown) => JSON.stringify(v)

describe('parseBroadcastPrefill', () => {
  it('reads a fresh audience', () => {
    expect(
      parseBroadcastPrefill(raw({ at: NOW - 1000, csvContacts: [{ phone: '+919876543210', name: 'Priya' }, { phone: '+14155550100' }] }), NOW),
    ).toEqual({ csvContacts: [{ phone: '+919876543210', name: 'Priya' }, { phone: '+14155550100' }] })
  })

  it('ignores missing, stale, future and malformed values', () => {
    expect(parseBroadcastPrefill(null, NOW)).toBeNull()
    expect(parseBroadcastPrefill('{not json', NOW)).toBeNull()
    expect(parseBroadcastPrefill(raw({ csvContacts: [{ phone: '1' }] }), NOW)).toBeNull()
    expect(parseBroadcastPrefill(raw({ at: NOW - BROADCAST_PREFILL_MAX_AGE_MS - 1, csvContacts: [{ phone: '1' }] }), NOW)).toBeNull()
    expect(parseBroadcastPrefill(raw({ at: NOW + 120_000, csvContacts: [{ phone: '1' }] }), NOW)).toBeNull()
    expect(parseBroadcastPrefill(raw({ at: NOW, csvContacts: 'x' }), NOW)).toBeNull()
    expect(parseBroadcastPrefill(raw({ at: NOW, csvContacts: [{ name: 'no phone' }, null] }), NOW)).toBeNull()
  })

  it('caps the list and the field lengths', () => {
    const rows = Array.from({ length: 6000 }, (_, i) => ({ phone: String(i).padStart(30, '9'), name: 'x'.repeat(500) }))
    const out = parseBroadcastPrefill(raw({ at: NOW, csvContacts: rows }), NOW)!
    expect(out.csvContacts).toHaveLength(5000)
    expect(out.csvContacts[0].phone).toHaveLength(20)
    expect(out.csvContacts[0].name).toHaveLength(200)
  })
})
