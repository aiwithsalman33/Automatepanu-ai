import { describe, expect, it } from 'vitest'
import { hashIp, signUploadToken, verifyUploadToken, type UploadClaim } from './public-secrets'

const ENV = { AUTH_SECRET: 'x'.repeat(40) }
const OTHER = { AUTH_SECRET: 'y'.repeat(40) }
const claim: UploadClaim = {
  form: 'f1',
  field: 'q1',
  path: 'account-a/forms/f1/x.pdf',
  name: 'résumé.pdf',
  mime: 'application/pdf',
  size: 1234,
  exp: 2_000,
}

describe('upload tokens', () => {
  it('round-trips a claim until it expires', () => {
    const t = signUploadToken(claim, ENV)
    expect(verifyUploadToken(t, 1_000, ENV)).toEqual(claim)
    expect(verifyUploadToken(t, 2_000, ENV)).toBeNull()
  })

  it('rejects tampered, foreign and malformed tokens', () => {
    const t = signUploadToken(claim, ENV)
    const [body, sig] = t.split('.')
    const forged = Buffer.from(JSON.stringify({ ...claim, path: 'account-b/x.pdf' })).toString('base64url')
    expect(verifyUploadToken(`${forged}.${sig}`, 1_000, ENV)).toBeNull()
    expect(verifyUploadToken(t, 1_000, OTHER)).toBeNull()
    expect(verifyUploadToken(`${body}.${sig}.x`, 1_000, ENV)).toBeNull()
    expect(verifyUploadToken('nope', 1_000, ENV)).toBeNull()
    expect(verifyUploadToken(`${body}.`, 1_000, ENV)).toBeNull()
  })

  it('needs AUTH_SECRET', () => {
    expect(() => signUploadToken(claim, {})).toThrow('AUTH_SECRET')
  })
})

describe('hashIp', () => {
  it('is a keyed sha256 hex digest', () => {
    const h = hashIp('203.0.113.7', ENV)
    expect(h).toMatch(/^[a-f0-9]{64}$/)
    expect(hashIp('203.0.113.7', ENV)).toBe(h)
    expect(hashIp('203.0.113.7', OTHER)).not.toBe(h)
  })
})
