/**
 * Server-side configuration for the Meta Ads & Leads integration
 * (Facebook Login for Business). All of it comes from the environment at
 * request time, so a Docker image built in CI works for any deployment.
 *
 *   META_APP_ID            the Meta app that runs Facebook Login for Business
 *   META_APP_SECRET        its secret (the FIRST entry when comma-separated)
 *   META_LOGIN_CONFIG_ID   the Login for Business configuration ID
 *   META_LEADS_VERIFY_TOKEN  hub.verify_token for the Page leadgen webhook
 */

import { META_GRAPH_VERSION, primaryAppSecret } from './graph'

export interface MetaLoginConfig {
  appId: string
  configId: string
  /** Graph version for FB.init, so the dialog and the server agree. */
  graphVersion: string
}

/** Public values the browser needs to open the login dialog, or null when not set up. */
export function metaLoginConfig(env: NodeJS.ProcessEnv = process.env): MetaLoginConfig | null {
  const appId = env.META_APP_ID?.trim()
  const configId = env.META_LOGIN_CONFIG_ID?.trim()
  if (!appId || !configId) return null
  if (!/^\d+$/.test(appId) || !/^\d+$/.test(configId)) return null
  return { appId, configId, graphVersion: META_GRAPH_VERSION }
}

/** App credentials for server-to-Meta calls (code exchange, debug_token). */
export function metaAppCredentials(env: NodeJS.ProcessEnv = process.env): { appId: string; appSecret: string } | null {
  const appId = env.META_APP_ID?.trim()
  const appSecret =
    env === process.env
      ? primaryAppSecret()
      : (env.META_APP_SECRET?.split(',').map((s) => s.trim()).find(Boolean) ?? null)
  if (!appId || !appSecret) return null
  return { appId, appSecret }
}

export function metaLeadsVerifyToken(env: NodeJS.ProcessEnv = process.env): string | null {
  return env.META_LEADS_VERIFY_TOKEN?.trim() || null
}

/**
 * Permissions the Login for Business configuration must grant. Lead
 * retrieval with ad-level fields needs ads_management + leads_retrieval +
 * pages_manage_ads (plus pages_show_list / pages_read_engagement to list
 * and read Pages, pages_manage_metadata to subscribe the leadgen webhook).
 */
export const META_REQUIRED_SCOPES = [
  'ads_read',
  'ads_management',
  'business_management',
  'leads_retrieval',
  'pages_show_list',
  'pages_read_engagement',
  'pages_manage_metadata',
  'pages_manage_ads',
] as const

/** Scopes without which the matching feature can't work at all. */
export const META_SCOPES_FOR = {
  ads: ['ads_read'],
  leads: ['leads_retrieval', 'pages_manage_ads', 'pages_manage_metadata', 'pages_show_list'],
} as const

export function missingScopes(granted: readonly string[], wanted: readonly string[]): string[] {
  const have = new Set(granted)
  // ads_management implies ads_read for reporting purposes.
  if (have.has('ads_management')) have.add('ads_read')
  return wanted.filter((s) => !have.has(s))
}
