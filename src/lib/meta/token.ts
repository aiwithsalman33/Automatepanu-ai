/**
 * Inspect an access token an owner/admin pasted in Settings → Meta Ads &
 * Leads: who it belongs to, which app issued it, what it was granted and
 * when it expires.
 *
 * Recommended token: a System User token from the customer's own Meta app
 * (Business Settings → Users → System users → Generate token). It doesn't
 * expire. A user token from Graph API Explorer works too, but expires.
 *
 * Every call is made with the pasted token itself. `appSecret` is the
 * customer's own app secret when they gave one; it adds appsecret_proof
 * (required when the app has "Require App Secret" on) and unlocks
 * /debug_token for the exact expiry.
 */

import { graphFetch, graphPaginate } from './graph'

export interface MetaMe {
  id: string
  name?: string
  client_business_id?: string
}

export interface DebugTokenData {
  is_valid: boolean
  app_id?: string
  type?: string
  expires_at?: number
  data_access_expires_at?: number
  scopes?: string[]
  error?: { code?: number; message?: string; subcode?: number }
  user_id?: string
}

export interface TokenInfo {
  me: MetaMe
  appId: string | null
  tokenType: 'system_user' | 'user'
  /** null = does not expire (or Meta wouldn't say). */
  expiresAt: Date | null
  scopes: string[]
}

/** Options for a Graph call made with the account's own token. */
export function tokenAuth(accessToken: string, appSecret?: string | null) {
  return { accessToken, ...(appSecret ? { appSecretProof: appSecret } : {}) }
}

/**
 * GET /me: who the token belongs to. Only `id,name`: asking for
 * `client_business_id` in the same call makes Meta reject every token
 * that isn't a Business Integration System User token (#190).
 */
export async function getMe(accessToken: string, appSecret?: string | null): Promise<MetaMe> {
  return graphFetch<MetaMe>('me', {
    ...tokenAuth(accessToken, appSecret),
    query: { fields: 'id,name' },
  })
}

/**
 * The business a Business Integration System User belongs to, or null.
 * Meta refuses this field for every other token type, so a refusal just
 * means "not that kind of token".
 */
export async function getClientBusinessId(accessToken: string, appSecret?: string | null): Promise<string | null> {
  try {
    const data = await graphFetch<{ client_business_id?: string }>('me', {
      ...tokenAuth(accessToken, appSecret),
      query: { fields: 'client_business_id' },
    })
    return typeof data.client_business_id === 'string' && data.client_business_id ? data.client_business_id : null
  } catch {
    return null
  }
}

/** GET /app: the app that issued the token (works with any valid token). */
export async function getTokenApp(accessToken: string, appSecret?: string | null): Promise<string | null> {
  const data = await graphFetch<{ id?: string }>('app', { ...tokenAuth(accessToken, appSecret), query: { fields: 'id' } })
  return typeof data.id === 'string' && /^\d+$/.test(data.id) ? data.id : null
}

/** GET /me/permissions → the permissions this token was granted. */
export async function getGrantedScopes(accessToken: string, appSecret?: string | null): Promise<string[]> {
  const { items } = await graphPaginate<{ permission?: string; status?: string }>('me/permissions', {
    ...tokenAuth(accessToken, appSecret),
    maxPages: 3,
  })
  return items.filter((p) => p.status === 'granted' && typeof p.permission === 'string').map((p) => p.permission!)
}

/**
 * GET /debug_token with the app access token (`app_id|app_secret`).
 * Never sent with appsecret_proof: the app token *is* the secret.
 */
export async function debugToken(args: { inputToken: string; appId: string; appSecret: string }): Promise<DebugTokenData> {
  const data = await graphFetch<{ data?: DebugTokenData }>('debug_token', {
    query: { input_token: args.inputToken },
    accessToken: `${args.appId}|${args.appSecret}`,
  })
  return data.data ?? { is_valid: false }
}

/**
 * Check a pasted token and describe it. Throws MetaApiError when Meta
 * rejects the token (or the app secret doesn't match its app).
 */
export async function inspectToken(accessToken: string, appSecret?: string | null): Promise<TokenInfo> {
  const me = await getMe(accessToken, appSecret)
  const clientBusinessId = await getClientBusinessId(accessToken, appSecret)
  if (clientBusinessId) me.client_business_id = clientBusinessId
  const appId = await getTokenApp(accessToken, appSecret).catch(() => null)
  let scopes = await getGrantedScopes(accessToken, appSecret).catch(() => [] as string[])
  let expiresAt: Date | null = null
  let tokenType: TokenInfo['tokenType'] = me.client_business_id ? 'system_user' : 'user'

  if (appId && appSecret) {
    const info = await debugToken({ inputToken: accessToken, appId, appSecret }).catch(() => null)
    if (info?.is_valid) {
      if (info.scopes?.length) scopes = info.scopes
      if (info.expires_at && info.expires_at > 0) expiresAt = new Date(info.expires_at * 1000)
      if (info.type === 'SYSTEM_USER') tokenType = 'system_user'
    }
  }
  // Without an app secret Meta won't tell us the expiry: a token whose
  // owner isn't a system user is assumed to be a (60-day) user token.
  return { me, appId, tokenType, expiresAt, scopes }
}
