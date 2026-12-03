import { describe, expect, it } from 'vitest'
import { META_GRAPH_VERSION } from './graph'
import {
  META_REQUIRED_SCOPES,
  META_SCOPES_FOR,
  metaAppCredentials,
  metaLeadsVerifyToken,
  metaLoginConfig,
  missingScopes,
} from './config'

const env = (vars: Record<string, string>) => vars as unknown as NodeJS.ProcessEnv

describe('metaLoginConfig', () => {
  it('returns the public login values with the server graph version', () => {
    expect(metaLoginConfig(env({ META_APP_ID: ' 123 ', META_LOGIN_CONFIG_ID: '456' }))).toEqual({
      appId: '123',
      configId: '456',
      graphVersion: META_GRAPH_VERSION,
    })
  })

  it('is null when either id is missing or not numeric', () => {
    expect(metaLoginConfig(env({ META_APP_ID: '123' }))).toBeNull()
    expect(metaLoginConfig(env({ META_LOGIN_CONFIG_ID: '456' }))).toBeNull()
    expect(metaLoginConfig(env({ META_APP_ID: 'abc', META_LOGIN_CONFIG_ID: '456' }))).toBeNull()
    expect(metaLoginConfig(env({ META_APP_ID: '123', META_LOGIN_CONFIG_ID: '4"><script>' }))).toBeNull()
  })

  it('never exposes the app secret', () => {
    const cfg = metaLoginConfig(env({ META_APP_ID: '1', META_LOGIN_CONFIG_ID: '2', META_APP_SECRET: 'shh' }))
    expect(JSON.stringify(cfg)).not.toContain('shh')
  })
})

describe('metaAppCredentials', () => {
  it('uses the first comma-separated secret', () => {
    expect(metaAppCredentials(env({ META_APP_ID: '1', META_APP_SECRET: ' first , second' }))).toEqual({
      appId: '1',
      appSecret: 'first',
    })
  })

  it('is null without an app id or secret', () => {
    expect(metaAppCredentials(env({ META_APP_SECRET: 'x' }))).toBeNull()
    expect(metaAppCredentials(env({ META_APP_ID: '1' }))).toBeNull()
  })
})

describe('metaLeadsVerifyToken', () => {
  it('trims and treats blank as unset', () => {
    expect(metaLeadsVerifyToken(env({ META_LEADS_VERIFY_TOKEN: ' tok ' }))).toBe('tok')
    expect(metaLeadsVerifyToken(env({ META_LEADS_VERIFY_TOKEN: '  ' }))).toBeNull()
  })
})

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
