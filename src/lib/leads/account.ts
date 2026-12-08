import type { DbClient } from '@/lib/db/types'
import { countryCodeOr } from './country'
import { LeadError } from './errors'

/** The workspace's own phone country (Settings → Meta Ads & Leads), else DEFAULT_COUNTRY_CODE. */
export async function accountCountryCode(db: DbClient, accountId: string): Promise<string> {
  const { data } = await db
    .from('accounts')
    .select('lead_phone_country_code')
    .eq('id', accountId)
    .maybeSingle<{ lead_phone_country_code: string | null }>()
  return countryCodeOr(data?.lead_phone_country_code)
}

/** The workspace owner: whose name goes on rows that need a user_id when no person did it. */
export async function accountOwner(db: DbClient, accountId: string): Promise<string> {
  const { data } = await db
    .from('accounts')
    .select('owner_user_id')
    .eq('id', accountId)
    .maybeSingle<{ owner_user_id: string }>()
  if (!data?.owner_user_id) throw new LeadError('account_missing')
  return data.owner_user_id
}
