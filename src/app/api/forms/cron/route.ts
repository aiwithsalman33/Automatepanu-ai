import { after, NextResponse } from 'next/server'
import { refuseCron } from '@/lib/api/cron-secret'
import { serviceDb } from '@/lib/db/server'
import { applyRetention, purgeDeletedFiles, retryPendingResponses } from '@/lib/forms/forms-cron'
import { objectStore } from '@/lib/storage/s3'
import { logText } from '@/lib/forms/log'

/** Responses retried per tick. */
const RETRIES_PER_TICK = 25

// One run at a time per server process; the per-response claim guards across processes.
let running = false

/** Run one job of the tick; a failure is logged (message only) and the others still run. */
async function step(name: string, job: () => Promise<void>) {
  try {
    await job()
  } catch (err) {
    console.error(`[forms] cron ${name} failed:`, logText(err))
  }
}

/**
 * GET /api/forms/cron — called every minute by the cron container
 * (x-cron-secret). Answers at once and works after the response:
 *   1. responses whose CRM step failed are retried;
 *   2. forms with a retention period lose their older responses;
 *   3. stored files of deleted responses are removed from storage.
 * Logs carry ids and counts only, never answers.
 */
export async function GET(request: Request) {
  const refused = refuseCron(request)
  if (refused) return refused
  if (running) return NextResponse.json({ accepted: false, reason: 'busy' }, { status: 202 })
  running = true
  after(async () => {
    try {
      const db = serviceDb()
      await step('retry', async () => {
        const r = await retryPendingResponses(db, { limit: RETRIES_PER_TICK })
        if (r.checked) console.log(`[forms] retried ${r.checked} responses: ${r.done} done, ${r.failed} failed`)
      })
      await step('retention', async () => {
        await applyRetention(db)
      })
      await step('file purge', async () => {
        const r = await purgeDeletedFiles(db, objectStore())
        if (r.purged || r.failed || r.gaveUp) {
          console.log(`[forms] stored files removed: ${r.purged}, to retry: ${r.failed}, given up: ${r.gaveUp}`)
        }
      })
    } finally {
      running = false
    }
  })
  return NextResponse.json({ accepted: true }, { status: 202 })
}
