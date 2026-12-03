import { after, NextResponse } from 'next/server'
import { refuseCron } from '@/lib/api/cron-secret'
import { runInsightsSync } from '@/lib/meta/insights-sync'

/** Ad accounts synced per tick: keeps one tick well inside a minute. */
const PER_TICK = 2

// One tick at a time per server process; the DB claim guards across processes.
let running = false

/**
 * GET /api/meta/cron — called every minute by the cron container
 * (x-cron-secret). Answers at once and does the work after the
 * response, so a long backfill never trips the caller's timeout:
 *
 *   * Ads insights: ad accounts not synced for 2 hours re-read their
 *     last 3 days; new ones backfill 90 days.
 */
export async function GET(request: Request) {
  const refused = refuseCron(request)
  if (refused) return refused
  if (running) return NextResponse.json({ accepted: false, reason: 'busy' }, { status: 202 })

  running = true
  after(async () => {
    try {
      const outcomes = await runInsightsSync({ limit: PER_TICK })
      for (const o of outcomes) {
        if (o.ok) console.log(`[meta] insights ${o.adAccountId}: ${o.rows} rows${o.backfill ? ' (backfill)' : ''}`)
      }
    } catch (err) {
      console.error('[meta] cron tick failed:', err instanceof Error ? err.message : err)
    } finally {
      running = false
    }
  })
  return NextResponse.json({ accepted: true }, { status: 202 })
}
