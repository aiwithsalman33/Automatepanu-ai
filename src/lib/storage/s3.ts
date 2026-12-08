import { createHash, createHmac } from 'node:crypto'

type Env = Record<string, string | undefined>

/**
 * A minimal S3 client (PUT / GET / DELETE one object) for the MinIO the
 * production stack runs next to the app (docker-compose.prod.yml:
 * S3_ENDPOINT, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY). Requests are
 * path-style and signed with AWS Signature V4, so it works with MinIO
 * and with real S3.
 *
 * Server-only. MinIO is internal to the stack: nothing here makes a URL
 * a browser could open; files are streamed through the app's own
 * authenticated routes.
 */

export interface S3Config {
  endpoint: string
  accessKeyId: string
  secretAccessKey: string
  region: string
}

/** The object store from the environment, or null when it isn't configured. */
export function s3Config(env: Env = process.env): S3Config | null {
  const endpoint = env.S3_ENDPOINT?.trim().replace(/\/+$/, '')
  const accessKeyId = env.S3_ACCESS_KEY_ID?.trim()
  const secretAccessKey = env.S3_SECRET_ACCESS_KEY?.trim()
  if (!endpoint || !accessKeyId || !secretAccessKey) return null
  try {
    const u = new URL(endpoint)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null
  } catch {
    return null
  }
  return { endpoint, accessKeyId, secretAccessKey, region: env.S3_REGION?.trim() || 'us-east-1' }
}

export const EMPTY_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'

const sha256 = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex')
const hmac = (key: string | Buffer, data: string) => createHmac('sha256', key).update(data).digest()

/** RFC 3986 encoding, as SigV4 wants it ('/' kept in paths). */
function encode(s: string, keepSlash: boolean): string {
  return Array.from(new TextEncoder().encode(s))
    .map((b) => {
      const c = String.fromCharCode(b)
      if (/[A-Za-z0-9\-._~]/.test(c) || (keepSlash && c === '/')) return c
      return `%${b.toString(16).toUpperCase().padStart(2, '0')}`
    })
    .join('')
}

function amzDate(now: Date): string {
  return now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')
}

/**
 * Sign one request (AWS Signature V4, service s3). `path` is the
 * unencoded object path, e.g. `/bucket/key with spaces.pdf`. Returns the
 * headers to send, Authorization included. Pure: exported for tests.
 */
export function signS3Request(input: {
  method: string
  host: string
  path: string
  query?: Record<string, string>
  headers?: Record<string, string>
  payloadHash: string
  cfg: Pick<S3Config, 'accessKeyId' | 'secretAccessKey' | 'region'>
  now: Date
}): Record<string, string> {
  const date = amzDate(input.now)
  const day = date.slice(0, 8)
  const headers: Record<string, string> = {
    ...Object.fromEntries(Object.entries(input.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v.trim()])),
    host: input.host,
    'x-amz-content-sha256': input.payloadHash,
    'x-amz-date': date,
  }
  const names = Object.keys(headers).sort()
  const signedHeaders = names.join(';')
  const query = Object.entries(input.query ?? {})
    .map(([k, v]) => [encode(k, false), encode(v, false)] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join('&')
  const canonical = [
    input.method,
    encode(input.path, true),
    query,
    names.map((n) => `${n}:${headers[n]}\n`).join(''),
    signedHeaders,
    input.payloadHash,
  ].join('\n')
  const scope = `${day}/${input.cfg.region}/s3/aws4_request`
  const toSign = ['AWS4-HMAC-SHA256', date, scope, sha256(canonical)].join('\n')
  const key = ['s3', 'aws4_request'].reduce<Buffer>(
    (k, part) => hmac(k, part),
    hmac(hmac(`AWS4${input.cfg.secretAccessKey}`, day), input.cfg.region),
  )
  const signature = createHmac('sha256', key).update(toSign).digest('hex')
  // fetch sets Host itself (and refuses to be given one).
  const send = { ...headers }
  delete send.host
  return {
    ...send,
    authorization: `AWS4-HMAC-SHA256 Credential=${input.cfg.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  }
}

export class S3Error extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
    this.name = 'S3Error'
  }
}

export interface ObjectStore {
  put(bucket: string, key: string, body: Uint8Array, contentType: string): Promise<void>
  /** The object as a streaming Response, or null when it doesn't exist. */
  get(bucket: string, key: string): Promise<Response | null>
  /** Deleting a missing object is not an error. */
  delete(bucket: string, key: string): Promise<void>
}

const TIMEOUT_MS = 30_000

export function s3Store(cfg: S3Config, fetchImpl: typeof fetch = fetch): ObjectStore {
  const base = new URL(cfg.endpoint)
  const prefix = base.pathname.replace(/\/+$/, '')

  async function send(method: string, bucket: string, key: string, body?: Uint8Array, contentType?: string) {
    const path = `${prefix}/${bucket}/${key}`
    const headers = signS3Request({
      method,
      host: base.host,
      path,
      headers: contentType ? { 'content-type': contentType } : undefined,
      payloadHash: body ? sha256(body) : EMPTY_SHA256,
      cfg,
      now: new Date(),
    })
    return fetchImpl(`${base.protocol}//${base.host}${encode(path, true)}`, {
      method,
      headers,
      body: body ? Buffer.from(body) : undefined,
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: 'no-store',
    })
  }

  return {
    async put(bucket, key, body, contentType) {
      const res = await send('PUT', bucket, key, body, contentType)
      if (!res.ok) throw new S3Error(`put failed (${res.status})`, res.status)
      await res.body?.cancel()
    },
    async get(bucket, key) {
      const res = await send('GET', bucket, key)
      if (res.status === 404) {
        await res.body?.cancel()
        return null
      }
      if (!res.ok) {
        await res.body?.cancel()
        throw new S3Error(`get failed (${res.status})`, res.status)
      }
      return res
    },
    async delete(bucket, key) {
      const res = await send('DELETE', bucket, key)
      await res.body?.cancel()
      if (!res.ok && res.status !== 404) throw new S3Error(`delete failed (${res.status})`, res.status)
    },
  }
}

/** The configured object store, or null (uploads then answer "unavailable"). */
export function objectStore(): ObjectStore | null {
  const cfg = s3Config()
  return cfg ? s3Store(cfg) : null
}
