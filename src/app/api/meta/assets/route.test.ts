import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  requireRole: vi.fn(),
  applySelection: vi.fn(),
  getConnectionView: vi.fn(),
}))

vi.mock('@/lib/auth/account', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/auth/account')>()),
  requireRole: h.requireRole,
}))
vi.mock('@/lib/meta/connection', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/meta/connection')>()),
  applySelection: h.applySelection,
  getConnectionView: h.getConnectionView,
}))

import en from '../../../../../messages/en.json'
import { ForbiddenError } from '@/lib/auth/account'
import { MetaConnectionMissingError } from '@/lib/meta/connection'
import { PUT } from './route'

function put(body: unknown, origin = 'http://app.test') {
  return new Request('http://app.test/api/meta/assets', {
    method: 'PUT',
    headers: { host: 'app.test', origin, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

beforeEach(() => {
  h.requireRole.mockImplementation(async () => ({ accountId: 'acc-1', userId: `u-${Math.random()}`, role: 'admin' }))
  h.applySelection.mockResolvedValue({ pages: [] })
  h.getConnectionView.mockResolvedValue({ status: 'connected', adAccounts: [], pages: [] })
})

describe('PUT /api/meta/assets', () => {
  it('refuses cross-origin and non-admins', async () => {
    expect((await PUT(put({ adAccountIds: [], pageIds: [] }, 'https://evil.test'))).status).toBe(403)
    h.requireRole.mockRejectedValueOnce(new ForbiddenError())
    expect((await PUT(put({ adAccountIds: [], pageIds: [] }))).status).toBe(403)
    expect(h.applySelection).not.toHaveBeenCalled()
  })

  it('validates ids', async () => {
    for (const body of [
      { adAccountIds: ['123'], pageIds: [] },
      { adAccountIds: [], pageIds: ['act_1'] },
      { adAccountIds: 'act_1', pageIds: [] },
      { adAccountIds: [], pageIds: Array.from({ length: 201 }, (_, i) => String(i)) },
    ]) {
      expect((await PUT(put(body))).status).toBe(400)
    }
    expect(h.applySelection).not.toHaveBeenCalled()
  })

  it('applies the de-duplicated selection to the caller’s account and explains per-Page failures', async () => {
    h.applySelection.mockResolvedValueOnce({
      pages: [
        { pageId: '10', name: 'Shop', ok: true },
        { pageId: '11', name: 'Other', ok: false, errorKey: 'lead_access', detail: 'meta text' },
      ],
    })
    const res = await PUT(put({ adAccountIds: ['act_1', 'act_1'], pageIds: ['10', '11'] }))
    expect(res.status).toBe(200)
    expect(h.applySelection).toHaveBeenCalledWith({ accountId: 'acc-1', adAccountIds: ['act_1'], pageIds: ['10', '11'] })
    const body = await res.json()
    expect(body.selection[0]).toMatchObject({ pageId: '10', ok: true, message: null })
    expect(body.selection[1].message).toBe(en.Api.meta.errors.lead_access)
    expect(body.selection[1].message).toContain('Business Settings → Integrations → Leads Access')
  })

  it('409s when Meta is not connected', async () => {
    h.applySelection.mockRejectedValueOnce(new MetaConnectionMissingError())
    expect((await PUT(put({ adAccountIds: [], pageIds: [] }))).status).toBe(409)
  })
})
