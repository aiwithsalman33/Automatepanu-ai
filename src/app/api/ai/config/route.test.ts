import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  stored: null as Record<string, unknown> | null,
  validateCalls: [] as { provider: string; apiKey: string; baseUrl: string | null }[],
  updates: [] as Record<string, unknown>[],
}))

vi.mock('next/server', () => ({
  NextResponse: {
    json: (body: unknown, init?: { status?: number }) => ({
      body,
      status: init?.status ?? 200,
    }),
  },
}))

vi.mock('@/lib/auth/account', () => ({
  getCurrentAccount: async () => {
    throw new Error('not used')
  },
  requireRole: async () => ({
    accountId: 'acc-1',
    userId: 'user-1',
    role: 'admin',
    db: {
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({ data: h.stored, error: null }),
          }),
        }),
        update: (patch: Record<string, unknown>) => ({
          eq: async () => {
            h.updates.push(patch)
            return { error: null }
          },
        }),
      }),
    },
  }),
  toErrorResponse: (err: unknown) => ({
    body: { error: err instanceof Error ? err.message : 'error' },
    status: 403,
  }),
}))

vi.mock('@/lib/whatsapp/encryption', () => ({
  decrypt: (value: string) => `plain:${value}`,
  encrypt: (value: string) => `enc:${value}`,
}))

vi.mock('@/lib/ai/validate', () => ({
  validateAiCredentials: async (cfg: { provider: string; apiKey: string; baseUrl: string | null }) => {
    h.validateCalls.push({ provider: cfg.provider, apiKey: cfg.apiKey, baseUrl: cfg.baseUrl })
  },
}))

vi.mock('@/lib/ai/embeddings', () => ({
  embedTexts: async () => [],
}))

import { PATCH, POST } from './route'
import { __resetRateLimitForTests } from '@/lib/rate-limit'

function post(body: Record<string, unknown>) {
  return POST(
    new Request('http://t/api/ai/config', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  ) as unknown as Promise<{ status: number; body: Record<string, unknown> }>
}

beforeEach(() => {
  __resetRateLimitForTests()
  h.validateCalls = []
  h.updates = []
  h.stored = {
    id: 'cfg-1',
    provider: 'openai_compatible',
    model: 'm',
    base_url: 'https://8.8.8.8/v1',
    api_key: 'enc-key',
  }
})

describe('POST /api/ai/config stored key reuse', () => {
  it('keeps the stored key when only non-credential fields change', async () => {
    const res = await post({
      provider: 'openai_compatible',
      model: 'm',
      base_url: 'https://8.8.8.8/v1',
      system_prompt: 'Be brief',
    })
    expect(res.status).toBe(200)
    expect(h.validateCalls).toHaveLength(0)
    expect(h.updates).toHaveLength(1)
    expect(h.updates[0]).not.toHaveProperty('api_key')
  })

  it('reuses the stored key when the model changes on the same endpoint', async () => {
    const res = await post({ provider: 'openai_compatible', model: 'm2', base_url: 'https://8.8.8.8/v1/' })
    expect(res.status).toBe(200)
    expect(h.validateCalls).toEqual([
      { provider: 'openai_compatible', apiKey: 'plain:enc-key', baseUrl: 'https://8.8.8.8/v1/' },
    ])
  })

  it('refuses to move the stored key to a new base URL', async () => {
    const res = await post({ provider: 'openai_compatible', model: 'm', base_url: 'https://1.1.1.1/v1' })
    expect(res.status).toBe(400)
    expect(h.validateCalls).toHaveLength(0)
    expect(h.updates).toHaveLength(0)
  })

  it('refuses to move the stored key to a new provider', async () => {
    const res = await post({ provider: 'anthropic', model: 'claude' })
    expect(res.status).toBe(400)
    expect(h.validateCalls).toHaveLength(0)
    expect(h.updates).toHaveLength(0)
  })

  it('saves a new base URL together with a freshly entered key', async () => {
    const res = await post({
      provider: 'openai_compatible',
      model: 'm',
      base_url: 'https://1.1.1.1/v1',
      api_key: 'new-key',
    })
    expect(res.status).toBe(200)
    expect(h.validateCalls).toEqual([
      { provider: 'openai_compatible', apiKey: 'new-key', baseUrl: 'https://1.1.1.1/v1' },
    ])
    expect(h.updates[0]).toMatchObject({ base_url: 'https://1.1.1.1/v1', api_key: 'enc:new-key' })
  })
})

function patch(body: Record<string, unknown>) {
  return PATCH(
    new Request('http://t/api/ai/config', {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  ) as unknown as Promise<{ status: number; body: Record<string, unknown> }>
}

describe('POST /api/ai/config leaves the agent alone', () => {
  it('does not reset behaviour fields the form did not send', async () => {
    const res = await post({ provider: 'openai_compatible', model: 'm', base_url: 'https://8.8.8.8/v1' })
    expect(res.status).toBe(200)
    expect(h.updates[0]).not.toHaveProperty('system_prompt')
    expect(h.updates[0]).not.toHaveProperty('is_active')
    expect(h.updates[0]).not.toHaveProperty('auto_reply_enabled')
    expect(h.updates[0]).not.toHaveProperty('auto_reply_max_per_conversation')
  })
})

describe('PATCH /api/ai/config (agent profile)', () => {
  it('needs a connected model first', async () => {
    h.stored = null
    const res = await patch({ agent_name: 'Riya' })
    expect(res.status).toBe(409)
    expect(res.body.code).toBe('ai_not_configured')
    expect(h.updates).toHaveLength(0)
  })

  it('changes only the fields sent and never touches the key', async () => {
    h.stored = { id: 'cfg-1', trigger_mode: 'any', trigger_keywords: [] }
    const res = await patch({
      agent_name: '  Riya ',
      trigger_mode: 'keyword',
      trigger_keywords: ['Price', 'price', ' demo '],
    })
    expect(res.status).toBe(200)
    expect(h.validateCalls).toHaveLength(0)
    expect(h.updates).toEqual([
      { agent_name: 'Riya', trigger_mode: 'keyword', trigger_keywords: ['price', 'demo'] },
    ])
  })

  it('clamps the reply cap and clears an empty name', async () => {
    h.stored = { id: 'cfg-1', trigger_mode: 'any', trigger_keywords: [] }
    const res = await patch({ agent_name: '', auto_reply_max_per_conversation: 99 })
    expect(res.status).toBe(200)
    expect(h.updates[0]).toEqual({ agent_name: null, auto_reply_max_per_conversation: 20 })
  })

  it('refuses keyword mode without keywords', async () => {
    h.stored = { id: 'cfg-1', trigger_mode: 'any', trigger_keywords: [] }
    const res = await patch({ trigger_mode: 'keyword' })
    expect(res.status).toBe(400)
    expect(h.updates).toHaveLength(0)
  })

  it('refuses an unknown trigger and an over-long name', async () => {
    h.stored = { id: 'cfg-1', trigger_mode: 'any', trigger_keywords: [] }
    expect((await patch({ trigger_mode: 'always' })).status).toBe(400)
    expect((await patch({ agent_name: 'x'.repeat(61) })).status).toBe(400)
    expect(h.updates).toHaveLength(0)
  })
})
