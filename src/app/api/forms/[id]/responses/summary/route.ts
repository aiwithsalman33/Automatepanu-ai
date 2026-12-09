import { NextResponse } from 'next/server'
import { getCurrentAccount } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { dayStartIso } from '@/lib/meta/leads-query'
import { formatExportTime } from '@/lib/meta/leads-export'
import { formsError, formsErrorResponse, UUID } from '@/lib/forms/route-helpers'
import { loadResponsesForm, validTz } from '@/lib/forms/responses-api'
import { SUMMARY_MAX_ROWS, summarizeResponses } from '@/lib/forms/responses-summary'
import type { AnswerValue } from '@/lib/forms/schema'

type Ctx = { params: Promise<{ id: string }> }

/**
 * GET /api/forms/:id/responses/summary?tz — counts (all, spam, today, last
 * 7 days) and a per-question summary of the newest SUMMARY_MAX_ROWS
 * responses (spam left out). Any member.
 */
export async function GET(request: Request, { params }: Ctx) {
  try {
    const { id } = await params
    const { db, accountId, userId } = await getCurrentAccount()
    const limit = checkRateLimit(`forms-read:${userId}`, RATE_LIMITS.formsRead)
    if (!limit.success) return rateLimitResponse(limit)
    if (!UUID.test(id)) return formsError('notFound', 404)
    const tz = validTz(new URL(request.url).searchParams.get('tz'))

    const form = await loadResponsesForm(db, accountId, id)
    if (!form) return formsError('notFound', 404)

    const today = formatExportTime(new Date().toISOString(), tz).slice(0, 10)
    const weekAgo = new Date(Date.parse(`${today}T00:00:00Z`) - 6 * 86_400_000).toISOString().slice(0, 10)
    const count = (from?: string) => {
      let q = db.from('form_responses').select('id', { count: 'exact', head: true }).eq('account_id', accountId).eq('form_id', id).eq('status', 'new')
      if (from) q = q.gte('submitted_at', dayStartIso(from, tz))
      return q
    }
    const [rowsRes, total, todayCount, weekCount, spam] = await Promise.all([
      db
        .from('form_responses')
        .select('answers')
        .eq('account_id', accountId)
        .eq('form_id', id)
        .eq('status', 'new')
        .order('submitted_at', { ascending: false })
        .limit(SUMMARY_MAX_ROWS),
      count(),
      count(today),
      count(weekAgo),
      db.from('form_responses').select('id', { count: 'exact', head: true }).eq('account_id', accountId).eq('form_id', id).eq('status', 'spam'),
    ])
    if (rowsRes.error) throw new Error(rowsRes.error.message)
    const rows = (rowsRes.data ?? []) as { answers: Record<string, AnswerValue> | null }[]
    return NextResponse.json(
      {
        counts: { total: total.count ?? 0, today: todayCount.count ?? 0, week: weekCount.count ?? 0, spam: spam.count ?? 0 },
        sampled: rows.length,
        questions: summarizeResponses(form.schema, rows),
      },
      { headers: { 'Cache-Control': 'private, no-store' } },
    )
  } catch (err) {
    return formsErrorResponse(err, 'responses summary')
  }
}
