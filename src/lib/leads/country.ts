/**
 * Country code (digits, no +) for phone numbers typed without one, until
 * a workspace sets its own (Settings → Meta Ads & Leads, stored in
 * accounts.lead_phone_country_code). 91 = India. Pure, so the browser
 * (form builder, public form page) can use it too.
 */
export const DEFAULT_COUNTRY_CODE = '91'

const COUNTRY_CODE = /^[1-9]\d{0,3}$/

/** A stored country code if it is valid, else DEFAULT_COUNTRY_CODE. */
export function countryCodeOr(stored: string | null | undefined): string {
  return stored && COUNTRY_CODE.test(stored) ? stored : DEFAULT_COUNTRY_CODE
}
