/**
 * Facebook Login for Business: turn the `code` from FB.login into a
 * stored token, and inspect tokens.
 *
 * The login configuration asks for a Business Integration System User
 * access token (this app is a Tech Provider serving other businesses).
 * Such a token does not expire and carries `client_business_id` on /me.
 * A plain user token (handy while testing) is exchanged for a long-lived
 * one (~60 days) and its expiry recorded.
 *
 * https://developers.facebook.com/docs/facebook-login/facebook-login-for-business
 */

import { graphFetch } from './graph'

export interface ExchangedToken {
  accessToken: string
  tokenType: 'system_user' | 'user'
  /** null = does not expire. */
  expiresAt: Date | null
}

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
  granular_scopes?: { scope: string; target_ids?: string[] }[]
  error?: { code?: number; message?: string; subcode?: number }
  user_id?: string
}

function expiryFrom(expiresIn: unknown, now: Date): Date | null {
  const secs = Number(expiresIn)
  return Number.isFinite(secs) && secs > 0 ? new Date(now.getTime() + secs * 1000) : null
}

/**
 * Exchange the authorization code from `FB.login(…, { response_type: 'code' })`.
 * Codes from the JS SDK are exchanged without a redirect_uri.
 */
export async function exchangeCodeForToken(args: {
  code: string
  appId: string
  appSecret: string
  now?: Date
}): Promise<{ accessToken: string; expiresAt: Date | null }> {
  const now = args.now ?? new Date()
  const data = await graphFetch<{ access_token?: string; expires_in?: number }>('oauth/access_token', {
    query: { client_id: args.appId, client_secret: args.appSecret, code: args.code },
    // A code is single-use: a retried exchange after a 5xx fails anyway.
    attempts: 1,
    errorMessage: 'Meta login code exchange failed',
  })
  if (!data.access_token) throw new Error('Meta returned no access token for this login.')
  return { accessToken: data.access_token, expiresAt: expiryFrom(data.expires_in, now) }
}

/** Swap a short-lived user token for a long-lived (~60 day) one. */
export async function exchangeForLongLivedToken(args: {
  accessToken: string
  appId: string
  appSecret: string
  now?: Date
}): Promise<{ accessToken: string; expiresAt: Date | null }> {
  const now = args.now ?? new Date()
  const data = await graphFetch<{ access_token?: string; expires_in?: number }>('oauth/access_token', {
    query: {
      grant_type: 'fb_exchange_token',
      client_id: args.appId,
      client_secret: args.appSecret,
      fb_exchange_token: args.accessToken,
    },
  })
  if (!data.access_token) throw new Error('Meta returned no long-lived token.')
  return { accessToken: data.access_token, expiresAt: expiryFrom(data.expires_in, now) }
}

export async function getMe(accessToken: string, appSecret?: string): Promise<MetaMe> {
  return graphFetch<MetaMe>('me', {
    accessToken,
    appSecretProof: appSecret ?? true,
    query: { fields: 'id,name,client_business_id' },
  })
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
 * Full login: exchange the code, classify the token, and for a user
 * token upgrade it to long-lived. System-user tokens are identified by
 * `client_business_id` on /me (only BISU tokens carry it).
 */
export async function completeLogin(args: {
  code: string
  appId: string
  appSecret: string
  now?: Date
}): Promise<ExchangedToken & { me: MetaMe }> {
  const exchanged = await exchangeCodeForToken(args)
  const me = await getMe(exchanged.accessToken, args.appSecret)
  if (me.client_business_id) {
    return { accessToken: exchanged.accessToken, tokenType: 'system_user', expiresAt: null, me }
  }
  // A user token: make it long-lived so reports keep working for ~60 days.
  let token = exchanged
  if (!token.expiresAt || token.expiresAt.getTime() - Date.now() < 7 * 24 * 3600 * 1000) {
    token = await exchangeForLongLivedToken({ ...args, accessToken: exchanged.accessToken })
  }
  return { accessToken: token.accessToken, tokenType: 'user', expiresAt: token.expiresAt, me }
}
