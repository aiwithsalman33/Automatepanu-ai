import { NextResponse } from 'next/server'
import { getCurrentAccount } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { toAutomationFormOption, type AutomationFormRow } from '@/lib/forms/automation-options'
import { formsErrorResponse } from '@/lib/forms/route-helpers'

const MAX_FORMS = 200

/**
 * GET /api/forms/automation-options — the workspace's forms with their
 * questions, for the automation builder's "Form submitted" trigger (form
 * picker, answer filter, `{{answer.<id>}}` tokens). Any member; read as
 * the user (RLS). No answers, only the questions.
 */
export async function GET() {
  try {
    const { db, accountId, userId } = await getCurrentAccount()
    const limit = checkRateLimit(`forms-read:${userId}`, RATE_LIMITS.formsRead)
    if (!limit.success) return rateLimitResponse(limit)
    const { data, error } = await db
      .from('forms')
      .select('id, title, status, settings, schema, published_schema')
      .eq('account_id', accountId)
      .is('deleted_at', null)
      .order('created_at', { ascending: false })
      .limit(MAX_FORMS)
    if (error) throw new Error(error.message)
    const forms = ((data ?? []) as AutomationFormRow[]).map(toAutomationFormOption)
    return NextResponse.json({ forms }, { headers: { 'Cache-Control': 'private, no-store' } })
  } catch (err) {
    return formsErrorResponse(err, 'list')
  }
}
