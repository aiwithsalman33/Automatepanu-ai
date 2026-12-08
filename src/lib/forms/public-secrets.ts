import { createHmac, timingSafeEqual } from 'node:crypto'

type Env = Record<string, string | undefined>

/**
 * Keys for the public form endpoints, derived from AUTH_SECRET so no new
 * secret has to be configured. Each purpose gets its own key, so an
 * upload token can never pass as anything else.
 */
function key(purpose: string, env: Env): Buffer {
  const secret = env.AUTH_SECRET
  if (!secret || secret.length < 32) throw new Error('AUTH_SECRET is not configured')
  return createHmac('sha256', secret).update(`forms:${purpose}`).digest()
}

const b64url = (b: Buffer) => b.toString('base64url')

/**
 * A pseudonymous, per-deployment hash of the visitor's IP (sha256 hex).
 * Keyed, so the IPv4 space can't simply be hashed to reverse it.
 */
export function hashIp(ip: string, env: Env = process.env): string {
  return createHmac('sha256', key('ip', env)).update(ip).digest('hex')
}

/** What an upload token vouches for. */
export interface UploadClaim {
  /** Form id (not the public id). */
  form: string
  field: string
  path: string
  name: string
  mime: string
  size: number
  /** Expiry, epoch ms. */
  exp: number
}

export const UPLOAD_TOKEN_TTL_MS = 2 * 60 * 60 * 1000

export function signUploadToken(claim: UploadClaim, env: Env = process.env): string {
  const body = b64url(Buffer.from(JSON.stringify(claim)))
  const sig = b64url(createHmac('sha256', key('upload', env)).update(body).digest())
  return `${body}.${sig}`
}

/** The claim, or null for a forged, malformed or expired token. */
export function verifyUploadToken(token: string, now = Date.now(), env: Env = process.env): UploadClaim | null {
  const [body, sig, extra] = token.split('.')
  if (!body || !sig || extra !== undefined) return null
  const want = createHmac('sha256', key('upload', env)).update(body).digest()
  const got = Buffer.from(sig, 'base64url')
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null
  try {
    const c = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as UploadClaim
    const ok =
      typeof c.form === 'string' &&
      typeof c.field === 'string' &&
      typeof c.path === 'string' &&
      typeof c.name === 'string' &&
      typeof c.mime === 'string' &&
      Number.isSafeInteger(c.size) &&
      typeof c.exp === 'number'
    return ok && c.exp > now ? c : null
  } catch {
    return null
  }
}
