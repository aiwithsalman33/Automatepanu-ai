import { describe, expect, it } from 'vitest'
import { META_REQUIRED_SCOPES, META_SCOPES_FOR, missingScopes } from './config'

describe('scopes', () => {
  it('requires every permission from the brief', () => {
    expect([...META_REQUIRED_SCOPES].sort()).toEqual(
      [
        'ads_management',
        'ads_read',
        'business_management',
        'leads_retrieval',
        'pages_manage_ads',
        'pages_manage_metadata',
        'pages_read_engagement',
        'pages_show_list',
      ].sort(),
    )
  })

  it('lists what is missing per feature', () => {
    expect(missingScopes(['leads_retrieval'], META_SCOPES_FOR.leads)).toEqual([
      'pages_manage_ads',
      'pages_manage_metadata',
      'pages_show_list',
    ])
    expect(missingScopes([...META_REQUIRED_SCOPES], META_SCOPES_FOR.leads)).toEqual([])
  })

  it('treats ads_management as covering ads_read', () => {
    expect(missingScopes(['ads_management'], META_SCOPES_FOR.ads)).toEqual([])
    expect(missingScopes([], META_SCOPES_FOR.ads)).toEqual(['ads_read'])
  })
})
