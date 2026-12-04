/**
 * Meta Ads & Leads: the permissions a connected token needs. Nothing here
 * comes from the server environment: each workspace pastes its own token
 * (and optionally its app secret) in Settings → Meta Ads & Leads.
 */

/**
 * Permissions the pasted token must carry. Lead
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
