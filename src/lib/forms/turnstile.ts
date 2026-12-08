/**
 * Cloudflare Turnstile. The widget alone protects nothing: the submit
 * route must ask Cloudflare whether the token is genuine.
 *
 * Both keys are read at request time on the server (the site key is
 * handed to the page as a prop), so changing them needs no rebuild.
 * Without them the captcha is skipped and the other checks (rate
 * limits, honeypot, fill time) still apply.
 */

export const SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify'

export interface TurnstileKeys {
  siteKey: string
  secret: string
}

export function turnstileKeys(env: Env = process.env): TurnstileKeys | null {
  const siteKey = (env.TURNSTILE_SITE_KEY ?? env.NEXT_PUBLIC_TURNSTILE_SITE_KEY)?.trim()
  const secret = env.TURNSTILE_SECRET_KEY?.trim()
  return siteKey && secret ? { siteKey, secret } : null
}

type Env = Record<string, string | undefined>

/** Does Cloudflare vouch for this token? Fails closed on any error. */
export async function verifyTurnstile(
  token: string,
  ip: string | null,
  secret: string,
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  if (!token || token.length > 2048) return false
  const body = new URLSearchParams({ secret, response: token })
  if (ip && ip !== 'unknown') body.set('remoteip', ip)
  try {
    const res = await fetchImpl(SITEVERIFY_URL, {
      method: 'POST',
      body,
      signal: AbortSignal.timeout(10_000),
      cache: 'no-store',
    })
    if (!res.ok) return false
    const data = (await res.json()) as { success?: unknown }
    return data.success === true
  } catch {
    return false
  }
}
