import { NextResponse } from 'next/server'
import { getCurrentAccount, requireRole } from '@/lib/auth/account'
import { hasMinRole } from '@/lib/auth/roles'
import { isSameOrigin } from '@/lib/api/same-origin'
import { serviceDb } from '@/lib/db/server'
import { getT } from '@/lib/i18n/translate'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { crossOriginRefused, metaErrorResponse } from '@/lib/meta/route-helpers'
import {
  AssignmentSettingsError,
  listAssignableMembers,
  parseAssignmentSettings,
  readAssignmentSettings,
  saveAssignmentSettings,
} from '@/lib/assignment/rules'

const t = getT('Api.assignment')

/**
 * GET /api/settings/assignment: the auto-assign settings (leads and
 * contacts) and who can be assigned. Any member can look; only admins and
 * owners can change them (canEdit).
 */
export async function GET() {
  try {
    const { accountId, userId, role } = await getCurrentAccount()
    const limit = checkRateLimit(`assignment-read:${userId}`, RATE_LIMITS.metaRead)
    if (!limit.success) return rateLimitResponse(limit)
    const db = serviceDb()
    const [settings, members] = await Promise.all([
      readAssignmentSettings(db, accountId),
      listAssignableMembers(db, accountId),
    ])
    return NextResponse.json(
      { settings, members, canEdit: hasMinRole(role, 'admin') },
      { headers: { 'Cache-Control': 'private, no-store' } },
    )
  } catch (err) {
    return metaErrorResponse(err, 'assignment GET')
  }
}

/**
 * PUT /api/settings/assignment
 *   { leads?: { enabled, shares: [{ userId, weight 0–10 }] }, contacts?: { … } }
 *
 * Admin or owner, same origin. Shares must name owners, admins or agents
 * of this workspace. Service role, always scoped by the caller's account.
 */
export async function PUT(request: Request) {
  if (!isSameOrigin(request)) return crossOriginRefused()
  try {
    const { accountId, userId } = await requireRole('admin')
    const limit = checkRateLimit(`assignment-write:${userId}`, RATE_LIMITS.leadsWrite)
    if (!limit.success) return rateLimitResponse(limit)

    let body: unknown
    try {
      body = await request.json()
    } catch {
      return NextResponse.json({ error: t('invalidBody') }, { status: 400 })
    }
    const settings = parseAssignmentSettings(body)
    if (!settings) return NextResponse.json({ error: t('invalidBody') }, { status: 400 })

    const db = serviceDb()
    const members = await listAssignableMembers(db, accountId)
    try {
      await saveAssignmentSettings(db, accountId, userId, settings, members)
    } catch (err) {
      if (err instanceof AssignmentSettingsError) return NextResponse.json({ error: t(err.key) }, { status: 400 })
      throw err
    }
    return NextResponse.json({ settings: await readAssignmentSettings(db, accountId) })
  } catch (err) {
    return metaErrorResponse(err, 'assignment PUT')
  }
}
