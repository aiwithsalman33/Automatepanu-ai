import { describe, expect, it, vi } from 'vitest'
import { EMPTY_SHA256, s3Config, s3Store, signS3Request } from './s3'

// The worked examples from the AWS docs ("Signature Calculations for the
// Authorization Header: Transferring Payload in a Single Chunk").
const AWS = {
  accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
  secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
  region: 'us-east-1',
}
const NOW = new Date('2013-05-24T00:00:00Z')
const signatureOf = (h: Record<string, string>) => /Signature=([0-9a-f]{64})$/.exec(h.authorization)?.[1]

describe('signS3Request', () => {
  it('matches the AWS GET Object example', () => {
    const h = signS3Request({
      method: 'GET',
      host: 'examplebucket.s3.amazonaws.com',
      path: '/test.txt',
      headers: { range: 'bytes=0-9' },
      payloadHash: EMPTY_SHA256,
      cfg: AWS,
      now: NOW,
    })
    expect(h.authorization).toContain('Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request')
    expect(h.authorization).toContain('SignedHeaders=host;range;x-amz-content-sha256;x-amz-date')
    expect(signatureOf(h)).toBe('f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41')
    expect(h['x-amz-date']).toBe('20130524T000000Z')
    expect(h).not.toHaveProperty('host')
  })

  it('matches the AWS PUT Object example (encoded key)', () => {
    const h = signS3Request({
      method: 'PUT',
      host: 'examplebucket.s3.amazonaws.com',
      path: '/test$file.text',
      headers: { date: 'Fri, 24 May 2013 00:00:00 GMT', 'x-amz-storage-class': 'REDUCED_REDUNDANCY' },
      payloadHash: '44ce7dd67c959e0d3524ffac1771dfbba87d2b6b4b4e99e42034a8b803f8b072',
      cfg: AWS,
      now: NOW,
    })
    expect(signatureOf(h)).toBe('98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd')
  })

  it('matches the AWS GET Bucket Lifecycle example (query string)', () => {
    const h = signS3Request({
      method: 'GET',
      host: 'examplebucket.s3.amazonaws.com',
      path: '/',
      query: { lifecycle: '' },
      payloadHash: EMPTY_SHA256,
      cfg: AWS,
      now: NOW,
    })
    expect(signatureOf(h)).toBe('fea454ca298b7da1c68078a5d1bdbfbbe0d65c699e0f91ac7a200a0136783543')
  })
})

describe('s3Config', () => {
  it('needs an http(s) endpoint and both keys', () => {
    expect(s3Config({})).toBeNull()
    expect(s3Config({ S3_ENDPOINT: 'http://minio:9000', S3_ACCESS_KEY_ID: 'a' })).toBeNull()
    expect(s3Config({ S3_ENDPOINT: 'ftp://x', S3_ACCESS_KEY_ID: 'a', S3_SECRET_ACCESS_KEY: 'b' })).toBeNull()
    expect(s3Config({ S3_ENDPOINT: 'http://minio:9000/', S3_ACCESS_KEY_ID: 'a', S3_SECRET_ACCESS_KEY: 'b' })).toEqual({
      endpoint: 'http://minio:9000',
      accessKeyId: 'a',
      secretAccessKey: 'b',
      region: 'us-east-1',
    })
  })
})

describe('s3Store', () => {
  const cfg = { endpoint: 'http://minio:9000', accessKeyId: 'a', secretAccessKey: 'b', region: 'us-east-1' }

  it('PUTs path-style with a signed payload hash', async () => {
    const fetchImpl = vi.fn(async () => new Response(null, { status: 200 }))
    await s3Store(cfg, fetchImpl as unknown as typeof fetch).put('form-files', 'account-1/a b.pdf', new Uint8Array([1, 2]), 'application/pdf')
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit & { headers: Record<string, string> }]
    expect(url).toBe('http://minio:9000/form-files/account-1/a%20b.pdf')
    expect(init.method).toBe('PUT')
    expect(init.headers['content-type']).toBe('application/pdf')
    expect(init.headers['x-amz-content-sha256']).not.toBe(EMPTY_SHA256)
    expect(init.headers.authorization).toMatch(/^AWS4-HMAC-SHA256 /)
  })

  it('maps a missing object to null and other failures to errors', async () => {
    const store = (status: number) => s3Store(cfg, (async () => new Response('x', { status })) as unknown as typeof fetch)
    expect(await store(404).get('b', 'k')).toBeNull()
    await expect(store(500).get('b', 'k')).rejects.toThrow('get failed (500)')
    await expect(store(403).put('b', 'k', new Uint8Array(), 'text/plain')).rejects.toThrow('put failed (403)')
    await expect(store(404).delete('b', 'k')).resolves.toBeUndefined()
  })
})
