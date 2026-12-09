import { NextResponse } from 'next/server'
import { ForbiddenError, UnauthorizedError, toErrorResponse } from '@/lib/auth/account'
import { getT } from '@/lib/i18n/translate'
import { logText } from './log'

const t = getT('Api.forms')

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Errors inside a /api/forms route → JSON. Never leaks internals; logs ids only. */
export function formsErrorResponse(err: unknown, logLabel: string): NextResponse {
  if (err instanceof UnauthorizedError || err instanceof ForbiddenError) return toErrorResponse(err)
  console.error(`[forms] ${logLabel}:`, logText(err))
  return NextResponse.json({ error: t('unexpected') }, { status: 500 })
}

export function formsError(key: string, status: number, extra: Record<string, unknown> = {}): NextResponse {
  return NextResponse.json({ error: t(key), code: key, ...extra }, { status })
}

export async function readJson(request: Request): Promise<unknown> {
  try {
    return await request.json()
  } catch {
    return undefined
  }
}

/** Postgres unique violation (also through PostgREST). */
export function isUniqueViolation(error: { code?: string } | null | undefined): boolean {
  return error?.code === '23505'
}
