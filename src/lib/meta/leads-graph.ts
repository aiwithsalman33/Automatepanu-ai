import { graphFetch, graphPaginate } from './graph'
import type { LeadQuestion, MetaFieldData } from './lead-fields'

/**
 * Lead Ads reads, all with the Page access token (needs `leads_retrieval`
 * and the ADVERTISE task on the Page). `appSecret` is the account's own
 * Meta app secret when it saved one (adds appsecret_proof).
 */

export const LEAD_FIELDS = [
  'id',
  'created_time',
  'field_data',
  'ad_id',
  'ad_name',
  'adset_id',
  'adset_name',
  'campaign_id',
  'campaign_name',
  'form_id',
  'platform',
  'is_organic',
  'custom_disclaimer_responses',
] as const

export const FORM_FIELDS = ['id', 'name', 'status', 'locale', 'questions'] as const

export interface MetaLead {
  id: string
  created_time?: string
  field_data?: MetaFieldData[]
  ad_id?: string
  ad_name?: string
  adset_id?: string
  adset_name?: string
  campaign_id?: string
  campaign_name?: string
  form_id?: string
  platform?: string
  is_organic?: boolean
  /** The form's consent checkboxes: [{checkbox_key, is_checked: "1"}]. */
  custom_disclaimer_responses?: unknown
}

export interface MetaLeadForm {
  id: string
  name?: string
  status?: string
  locale?: string
  questions?: (LeadQuestion & { id?: string })[]
}

const proof = (appSecret?: string | null) => (appSecret ? { appSecretProof: appSecret } : {})

export async function fetchLead(leadgenId: string, pageToken: string, appSecret?: string | null): Promise<MetaLead> {
  return graphFetch<MetaLead>(`/${leadgenId}`, {
    accessToken: pageToken,
    ...proof(appSecret),
    query: { fields: LEAD_FIELDS },
    errorMessage: 'Failed to read lead',
  })
}

export async function fetchForm(formId: string, pageToken: string, appSecret?: string | null): Promise<MetaLeadForm> {
  return graphFetch<MetaLeadForm>(`/${formId}`, {
    accessToken: pageToken,
    ...proof(appSecret),
    query: { fields: FORM_FIELDS },
    errorMessage: 'Failed to read lead form',
  })
}

export async function listPageForms(pageId: string, pageToken: string, appSecret?: string | null): Promise<MetaLeadForm[]> {
  const { items } = await graphPaginate<MetaLeadForm>(`/${pageId}/leadgen_forms`, {
    accessToken: pageToken,
    ...proof(appSecret),
    query: { fields: FORM_FIELDS, limit: 100 },
    maxPages: 10,
    errorMessage: 'Failed to list lead forms',
  })
  return items
}

/** Leads submitted on a form after `sinceUnix` (seconds), newest first. */
export async function listFormLeads(
  formId: string,
  pageToken: string,
  sinceUnix: number,
  maxPages = 20,
  appSecret?: string | null,
): Promise<{ items: MetaLead[]; truncated: boolean }> {
  return graphPaginate<MetaLead>(`/${formId}/leads`, {
    accessToken: pageToken,
    ...proof(appSecret),
    query: {
      fields: LEAD_FIELDS,
      limit: 100,
      filtering: [{ field: 'time_created', operator: 'GREATER_THAN', value: Math.floor(sinceUnix) }],
    },
    maxPages,
    errorMessage: 'Failed to list leads',
  })
}
