import { after, NextResponse } from 'next/server'
import { refuseCron } from '@/lib/api/cron-secret'
import { serviceDb } from '@/lib/db/server'
import { retryPendingResponses } from '@/lib/forms/forms-cron'

/** Responses retried per tick. */
const RETRIES_PER_TICK = 25

// One run at a time per server process; the per-response claim guards across processes.
let running = false

/**
 * GET /api/forms/cron — called every minute by the cron container
 * (x-cron-secret). Answers at once and works after the response: form
 * responses whose CRM step failed are retried.
 */
export async function GET(request: Request) {
  const refused = refuseCron(request)
  if (refused) return refused
  if (running) return NextResponse.json({ accepted: false, reason: 'busy' }, { status: 202 })
  running = true
  after(async () => {
    try {
      const r = await retryPendingResponses(serviceDb(), { limit: RETRIES_PER_TICK })
      if (r.checked) console.log(`[forms] retried ${r.checked} responses: ${r.done} done, ${r.failed} failed`)
    } catch (err) {
      console.error('[forms] cron tick failed:', err instanceof Error ? err.message : err)
    } finally {
      running = false
    }
  })
  return NextResponse.json({ accepted: true }, { status: 202 })
}
