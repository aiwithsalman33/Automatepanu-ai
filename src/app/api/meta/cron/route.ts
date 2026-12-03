import { after, NextResponse } from 'next/server'
import { refuseCron } from '@/lib/api/cron-secret'
import { runInsightsSync } from '@/lib/meta/insights-sync'
import { runLeadsReconcile } from '@/lib/meta/lead-reconcile'

/** Ad accounts synced per tick: keeps one tick well inside a minute. */
const INSIGHTS_PER_TICK = 2
/** Pages reconciled per tick. */
const PAGES_PER_TICK = 5

// One run of each job at a time per server process (a slow insights
// backfill must not hold up lead reconciliation, or the reverse); the DB
// claims guard across processes.
const running = { insights: false, leads: false }

async function runJob(name: keyof typeof running, job: () => Promise<void>) {
  try {
    await job()
  } catch (err) {
    console.error(`[meta] ${name} tick failed:`, err instanceof Error ? err.message : err)
  } finally {
    running[name] = false
  }
}

/**
 * GET /api/meta/cron — called every minute by the cron container
 * (x-cron-secret). Answers at once and does the work after the
 * response, so a long backfill never trips the caller's timeout:
 *
 *   * Ads insights: ad accounts not synced for 2 hours re-read their
 *     last 3 days; new ones backfill 90 days.
 *   * Lead Ads: each selected Page re-reads its forms' recent leads every
 *     15 minutes (90 days when a backfill was asked for), and failed
 *     webhook events are retried.
 */
export async function GET(request: Request) {
  const refused = refuseCron(request)
  if (refused) return refused

  const started: string[] = []
  if (!running.insights) {
    running.insights = true
    started.push('insights')
    after(() =>
      runJob('insights', async () => {
        for (const o of await runInsightsSync({ limit: INSIGHTS_PER_TICK })) {
          if (o.ok) console.log(`[meta] insights ${o.adAccountId}: ${o.rows} rows${o.backfill ? ' (backfill)' : ''}`)
        }
      }),
    )
  }
  if (!running.leads) {
    running.leads = true
    started.push('leads')
    after(() =>
      runJob('leads', async () => {
        for (const r of await runLeadsReconcile({ limit: PAGES_PER_TICK })) {
          if (r.ok && r.created > 0) console.log(`[meta] leads page ${r.pageId}: ${r.created} new of ${r.checked}`)
        }
      }),
    )
  }
  if (started.length === 0) return NextResponse.json({ accepted: false, reason: 'busy' }, { status: 202 })
  return NextResponse.json({ accepted: true, jobs: started }, { status: 202 })
}
