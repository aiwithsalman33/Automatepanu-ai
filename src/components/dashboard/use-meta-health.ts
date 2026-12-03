'use client'

import { useEffect, useState } from 'react'

export type MetaHealthState = 'not_connected' | 'healthy' | 'needs_attention' | 'broken' | 'unavailable'

export interface MetaHealthSummary {
  state: MetaHealthState
  problems: string[]
}

// One request per page load, shared by the header chip and the setup
// checklist (both mount on the first-run dashboard).
let inflight: Promise<MetaHealthSummary | null> | null = null

function fetchMetaHealth(): Promise<MetaHealthSummary | null> {
  inflight ??= fetch('/api/meta/health')
    .then((res) => (res.ok ? (res.json() as Promise<MetaHealthSummary>) : null))
    .catch(() => null)
    .finally(() => {
      // Let a later navigation back to the dashboard re-check.
      setTimeout(() => {
        inflight = null
      }, 30_000)
    })
  return inflight
}

/** Meta Ads & Leads connection health, or null while loading / on error. */
export function useMetaHealth(): MetaHealthSummary | null {
  const [health, setHealth] = useState<MetaHealthSummary | null>(null)
  useEffect(() => {
    let cancelled = false
    void fetchMetaHealth().then((h) => {
      if (!cancelled) setHealth(h)
    })
    return () => {
      cancelled = true
    }
  }, [])
  return health
}
