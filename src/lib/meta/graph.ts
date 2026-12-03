/**
 * The one place this app talks to Meta's Graph API.
 *
 * Every Graph call (WhatsApp Cloud API, Marketing API, Lead Ads, Pages,
 * Facebook Login) goes through `graphFetch` / `graphRequest` so that:
 *
 *   - the API version is set in exactly one place (`META_GRAPH_VERSION`,
 *     overridable with the env var of the same name). Meta removes each
 *     version about two years after release; bumping it is a one-line
 *     change plus a changelog read, not a repo-wide search;
 *   - Meta's error envelope always becomes a typed `MetaApiError`;
 *   - throttled requests are retried with backoff, and non-idempotent
 *     requests are never retried after the server might have acted on
 *     them (a retried `POST /messages` after a 502 can text a customer
 *     twice);
 *   - `appsecret_proof` is added for tokens this app issued.
 *
 * Isomorphic on purpose: `meta-api.ts` re-exports constants that client
 * components import, so this module must not import `node:*`. The
 * appsecret proof uses Web Crypto, which Node 22+ and browsers both have.
 * Tokens never reach a browser in practice — only server code calls
 * these helpers with one.
 */

/** Graph API version used when `META_GRAPH_VERSION` is unset or invalid. */
export const DEFAULT_META_GRAPH_VERSION = 'v27.0'

const VERSION_RE = /^v\d{1,3}\.\d{1,2}$/

/**
 * Validate a Graph API version string ("v27.0"). Anything else falls back
 * to the default — a typo in the env var must not turn every Graph URL
 * into a 404.
 */
export function resolveGraphVersion(raw: string | undefined | null): string {
  const value = raw?.trim()
  if (value && VERSION_RE.test(value)) return value
  return DEFAULT_META_GRAPH_VERSION
}

export const META_GRAPH_VERSION = resolveGraphVersion(
  typeof process !== 'undefined' ? process.env.META_GRAPH_VERSION : undefined,
)

export const META_GRAPH_HOST = 'graph.facebook.com'
export const META_GRAPH_BASE = `https://${META_GRAPH_HOST}/${META_GRAPH_VERSION}`

// ============================================================
// Errors
// ============================================================

interface MetaErrorEnvelope {
  message?: string
  code?: number
  error_subcode?: number
  type?: string
  fbtrace_id?: string
  is_transient?: boolean
  error_user_title?: string
  error_user_msg?: string
  /** WhatsApp-specific envelope — `details` is the human-readable part. */
  error_data?: { messaging_product?: string; details?: string } | string
}

/**
 * A Graph API failure with Meta's structured envelope preserved.
 *
 * `message` is Meta's `error.message`, or the caller's fallback when the
 * body wasn't JSON, so every `err.message` consumer keeps working. The
 * extra fields are what `meta-error-explain.ts` needs to say *why* a call
 * failed and what a user quotes to Meta support (`fbtrace_id`).
 */
export class MetaApiError extends Error {
  readonly code: number | null
  readonly subcode: number | null
  readonly type: string | null
  readonly fbtraceId: string | null
  readonly httpStatus: number
  /** `error.error_data.details` — WhatsApp endpoints put the useful text here. */
  readonly details: string | null
  /** Meta's own hint that retrying later may succeed. */
  readonly isTransient: boolean
  /** `error_user_msg` — Marketing / Lead Ads endpoints put the useful text here. */
  readonly userMessage: string | null

  constructor(
    message: string,
    fields: {
      code?: number | null
      subcode?: number | null
      type?: string | null
      fbtraceId?: string | null
      httpStatus: number
      details?: string | null
      isTransient?: boolean
      userMessage?: string | null
    },
  ) {
    super(message)
    this.name = 'MetaApiError'
    this.code = fields.code ?? null
    this.subcode = fields.subcode ?? null
    this.type = fields.type ?? null
    this.fbtraceId = fields.fbtraceId ?? null
    this.httpStatus = fields.httpStatus
    this.details = fields.details ?? null
    this.isTransient = fields.isTransient ?? false
    this.userMessage = fields.userMessage ?? null
  }

  /** Meta rejected the call for rate/usage reasons; nothing was done. */
  get isRateLimited(): boolean {
    return isMetaRateLimitCode(this.code)
  }

  /** The access token is invalid, expired or revoked (code 190 / 102). */
  get isAuthError(): boolean {
    return this.code === 190 || this.code === 102
  }
}

/**
 * Graph error codes that mean "throttled — try again later". Meta did not
 * act on the request, so retrying is safe for any method.
 *   4      application request limit
 *   17     user request limit
 *   32     page request limit
 *   613    custom rate limit (calls within a period)
 *   80000–80014  Business Use Case rate limits (Ads, Pages, Leads, …)
 * https://developers.facebook.com/docs/graph-api/overview/rate-limiting
 */
export function isMetaRateLimitCode(code: number | null | undefined): boolean {
  if (typeof code !== 'number') return false
  return code === 4 || code === 17 || code === 32 || code === 613 || (code >= 80000 && code <= 80014)
}

function envelopeDetails(envelope: MetaErrorEnvelope | undefined): string | null {
  const data = envelope?.error_data
  if (!data) return null
  if (typeof data === 'string') {
    // Some endpoints send error_data as a JSON string.
    try {
      const parsed = JSON.parse(data) as { details?: string }
      return parsed.details ?? null
    } catch {
      return null
    }
  }
  return data.details ?? null
}

/** Build a MetaApiError from an already-parsed Graph error body. */
export function metaErrorFromBody(body: unknown, httpStatus: number, fallback: string): MetaApiError {
  const envelope =
    body && typeof body === 'object' && 'error' in body
      ? ((body as { error?: MetaErrorEnvelope }).error ?? undefined)
      : undefined
  return new MetaApiError(envelope?.message || fallback, {
    code: typeof envelope?.code === 'number' ? envelope.code : null,
    subcode: typeof envelope?.error_subcode === 'number' ? envelope.error_subcode : null,
    type: envelope?.type ?? null,
    fbtraceId: envelope?.fbtrace_id ?? null,
    httpStatus,
    details: envelopeDetails(envelope),
    isTransient: envelope?.is_transient === true,
    userMessage: envelope?.error_user_msg ?? null,
  })
}

/**
 * Read a failed Graph response into a MetaApiError without throwing.
 * Consumes the body — call at most once per response.
 */
export async function readMetaError(response: Response, fallback: string): Promise<MetaApiError> {
  let body: unknown = null
  try {
    body = await response.json()
  } catch {
    // body wasn't JSON — keep the fallback
  }
  return metaErrorFromBody(body, response.status, fallback)
}

// ============================================================
// Usage / throttle headers
// ============================================================

export interface GraphUsage {
  /** Highest utilisation percentage reported across all usage headers (0–100+). */
  maxUtilPct: number
  /** Longest `estimated_time_to_regain_access` (minutes) across BUC entries; 0 when not throttled. */
  regainAccessMinutes: number
}

function num(v: unknown): number {
  const n = typeof v === 'number' ? v : Number(v)
  return Number.isFinite(n) ? n : 0
}

function safeJson(raw: string | null): unknown {
  if (!raw) return null
  try {
    return JSON.parse(raw)
  } catch {
    return null
  }
}

/**
 * Summarise Meta's usage headers so callers can slow down before they hit
 * a hard limit:
 *   x-app-usage                  {call_count,total_cputime,total_time}
 *   x-business-use-case-usage    {"<id>":[{type,call_count,…,estimated_time_to_regain_access}]}
 *   x-ad-account-usage           {acc_id_util_pct,reset_time_duration}
 *   x-fb-ads-insights-throttle   {app_id_util_pct,acc_id_util_pct}
 */
export function parseGraphUsage(headers: Headers | undefined | null): GraphUsage {
  if (!headers || typeof headers.get !== 'function') return { maxUtilPct: 0, regainAccessMinutes: 0 }
  let maxUtilPct = 0
  let regainAccessMinutes = 0
  const bump = (v: unknown) => {
    maxUtilPct = Math.max(maxUtilPct, num(v))
  }

  const app = safeJson(headers.get('x-app-usage')) as Record<string, unknown> | null
  if (app) {
    bump(app.call_count)
    bump(app.total_cputime)
    bump(app.total_time)
  }

  const buc = safeJson(headers.get('x-business-use-case-usage')) as Record<string, unknown> | null
  if (buc && typeof buc === 'object') {
    for (const entries of Object.values(buc)) {
      if (!Array.isArray(entries)) continue
      for (const e of entries as Record<string, unknown>[]) {
        bump(e.call_count)
        bump(e.total_cputime)
        bump(e.total_time)
        regainAccessMinutes = Math.max(regainAccessMinutes, num(e.estimated_time_to_regain_access))
      }
    }
  }

  const adAccount = safeJson(headers.get('x-ad-account-usage')) as Record<string, unknown> | null
  if (adAccount) bump(adAccount.acc_id_util_pct)

  const insights = safeJson(headers.get('x-fb-ads-insights-throttle')) as Record<string, unknown> | null
  if (insights) {
    bump(insights.app_id_util_pct)
    bump(insights.acc_id_util_pct)
  }

  return { maxUtilPct, regainAccessMinutes }
}

// ============================================================
// appsecret_proof
// ============================================================

/**
 * The secret used for `appsecret_proof`: the FIRST entry of
 * `META_APP_SECRET` (which may hold several, comma-separated, for
 * multi-app webhook verification — see docs/multi-waba.md). The first
 * entry must belong to the app named by `META_APP_ID`, the app that runs
 * Facebook Login for Business.
 */
export function primaryAppSecret(): string | null {
  const raw = typeof process !== 'undefined' ? process.env.META_APP_SECRET : undefined
  const first = raw
    ?.split(',')
    .map((s) => s.trim())
    .find((s) => s.length > 0)
  return first ?? null
}

/** HMAC-SHA256(accessToken, appSecret) as lowercase hex — Meta's `appsecret_proof`. */
export async function computeAppSecretProof(accessToken: string, appSecret: string): Promise<string> {
  const enc = new TextEncoder()
  const key = await globalThis.crypto.subtle.importKey(
    'raw',
    enc.encode(appSecret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const sig = await globalThis.crypto.subtle.sign('HMAC', key, enc.encode(accessToken))
  return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, '0')).join('')
}

// ============================================================
// Requests
// ============================================================

export type GraphQueryValue = string | number | boolean | null | undefined | readonly (string | number)[] | object

export type GraphMethod = 'GET' | 'POST' | 'DELETE'

export interface GraphRequestOptions {
  method?: GraphMethod
  /** Sent as `Authorization: <authScheme> <token>` unless `tokenInQuery`. */
  accessToken?: string
  /** `Bearer` (default) or `OAuth` — the resumable-upload endpoint wants `OAuth`. */
  authScheme?: 'Bearer' | 'OAuth'
  /** Send the token as `?access_token=` instead of a header (resumable-upload start). */
  tokenInQuery?: boolean
  /** Query string. Arrays are comma-joined (fields), objects JSON-encoded (filtering, time_range). */
  query?: Record<string, GraphQueryValue>
  /** JSON body; sets `Content-Type: application/json`. */
  json?: unknown
  /** Raw body (bytes, form data). Mutually exclusive with `json`. */
  body?: BodyInit
  headers?: Record<string, string>
  /**
   * Add `appsecret_proof`. `true` uses `primaryAppSecret()`; a string is
   * used as the secret. Only for tokens THIS app issued (Facebook Login
   * for Business). Off for WhatsApp tokens, which tenants may paste from
   * a different Meta app — a proof signed with the wrong secret is
   * rejected outright.
   */
  appSecretProof?: boolean | string
  /** Total attempts including the first (default 3; 1 disables retries). */
  attempts?: number
  /**
   * Retry 5xx / network failures. Defaults to true for GET and DELETE
   * only: a POST that timed out may already have been processed.
   * Throttle errors (rate-limit codes) are retried for every method.
   */
  retryServerErrors?: boolean
  /** Throttle errors asking us to wait longer than this (ms) are not retried. Default 60 s. */
  maxRetryWaitMs?: number
  signal?: AbortSignal
  /** Injected for tests. */
  sleep?: (ms: number) => Promise<void>
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

function queryValue(value: GraphQueryValue): string | null {
  if (value === undefined || value === null) return null
  if (Array.isArray(value)) return value.join(',')
  if (typeof value === 'object') return JSON.stringify(value)
  return String(value)
}

/**
 * Percent-encode a query component but keep commas literal. Commas are
 * legal in a query (RFC 3986 sub-delims), Meta accepts both forms, and
 * `fields=id,name` stays readable in logs and test assertions.
 */
function encodeQueryPart(part: string): string {
  return encodeURIComponent(part).replace(/%2C/gi, ',')
}

/** Set (replace) query parameters on a URL without re-encoding commas. */
export function setQueryParams(url: URL, params: Record<string, GraphQueryValue>): void {
  const pairs: [string, string][] = []
  for (const [k, v] of new URLSearchParams(url.search)) pairs.push([k, v])
  for (const [key, raw] of Object.entries(params)) {
    const value = queryValue(raw)
    if (value === null) continue
    const existing = pairs.findIndex(([k]) => k === key)
    if (existing >= 0) pairs[existing] = [key, value]
    else pairs.push([key, value])
  }
  url.search = pairs.length
    ? '?' + pairs.map(([k, v]) => `${encodeQueryPart(k)}=${encodeQueryPart(v)}`).join('&')
    : ''
}

/**
 * Resolve a Graph path ("/me/accounts", "act_1/insights") or an absolute
 * Graph URL (a `paging.next` link) to a URL object. Absolute URLs must be
 * on graph.facebook.com so an access token is never sent anywhere else.
 */
export function graphUrl(pathOrUrl: string, query?: Record<string, GraphQueryValue>): URL {
  let url: URL
  if (/^https?:\/\//i.test(pathOrUrl)) {
    url = new URL(pathOrUrl)
    if (url.protocol !== 'https:' || url.hostname !== META_GRAPH_HOST) {
      throw new Error(`Refusing to call a non-Graph URL: ${url.hostname}`)
    }
  } else {
    const path = pathOrUrl.replace(/^\/+/, '')
    url = new URL(`${META_GRAPH_BASE}/${path}`)
  }
  if (query) setQueryParams(url, query)
  return url
}

/** Exponential backoff with full jitter: ~1 s, ~2 s, ~4 s … capped at 30 s. */
export function backoffMs(attempt: number, random: () => number = Math.random): number {
  const ceiling = Math.min(30_000, 1000 * 2 ** attempt)
  return Math.round(ceiling / 2 + random() * (ceiling / 2))
}

async function peekErrorCode(response: Response): Promise<number | null> {
  try {
    const body = (await response.clone().json()) as { error?: { code?: unknown } }
    return typeof body?.error?.code === 'number' ? body.error.code : null
  } catch {
    return null
  }
}

/**
 * Perform a Graph request with retries and return the final Response
 * (ok or not) — for callers that treat some failures as success
 * (e.g. "already registered", 404 on delete). Most callers want
 * `graphFetch`, which throws a `MetaApiError` on failure.
 */
export async function graphRequest(pathOrUrl: string, options: GraphRequestOptions = {}): Promise<Response> {
  const method = options.method ?? 'GET'
  const url = graphUrl(pathOrUrl, options.query)
  const headers: Record<string, string> = { ...(options.headers ?? {}) }

  if (options.accessToken) {
    if (options.tokenInQuery) setQueryParams(url, { access_token: options.accessToken })
    else headers.Authorization = `${options.authScheme ?? 'Bearer'} ${options.accessToken}`

    if (options.appSecretProof) {
      const secret = typeof options.appSecretProof === 'string' ? options.appSecretProof : primaryAppSecret()
      if (!secret) throw new Error('META_APP_SECRET is not set — cannot sign the Graph request.')
      setQueryParams(url, { appsecret_proof: await computeAppSecretProof(options.accessToken, secret) })
    }
  }

  let body: BodyInit | undefined
  if (options.json !== undefined) {
    headers['Content-Type'] = 'application/json'
    body = JSON.stringify(options.json)
  } else if (options.body !== undefined) {
    body = options.body
  }

  const attempts = Math.max(1, options.attempts ?? 3)
  const retryServerErrors = options.retryServerErrors ?? (method === 'GET' || method === 'DELETE')
  const maxRetryWaitMs = options.maxRetryWaitMs ?? 60_000
  const sleep = options.sleep ?? defaultSleep
  const init: RequestInit = { method, headers, body, signal: options.signal }

  for (let attempt = 0; ; attempt++) {
    const last = attempt >= attempts - 1
    let response: Response
    try {
      response = await fetch(url.toString(), init)
    } catch (err) {
      if (last || !retryServerErrors || options.signal?.aborted) throw err
      await sleep(backoffMs(attempt))
      continue
    }

    if (response.ok || last) return response

    if (response.status >= 500 && retryServerErrors) {
      await sleep(backoffMs(attempt))
      continue
    }

    const code = await peekErrorCode(response)
    if (isMetaRateLimitCode(code)) {
      const usage = parseGraphUsage(response.headers)
      const wait = Math.max(backoffMs(attempt), usage.regainAccessMinutes * 60_000)
      if (wait > maxRetryWaitMs) return response
      await sleep(wait)
      continue
    }

    return response
  }
}

export interface GraphFetchOptions extends GraphRequestOptions {
  /**
   * Prefix of the error message used when Meta's body has no message of
   * its own: "<errorMessage>: <status>". Default "Meta API error".
   */
  errorMessage?: string
}

export interface GraphResult<T> {
  data: T
  status: number
  headers: Headers
  usage: GraphUsage
}

/**
 * Like `graphFetch` but also returns status, headers and parsed usage —
 * for the Marketing API, where the throttle headers drive pacing.
 */
export async function graphFetchResult<T = unknown>(
  pathOrUrl: string,
  options: GraphFetchOptions = {},
): Promise<GraphResult<T>> {
  const response = await graphRequest(pathOrUrl, options)
  if (!response.ok) {
    // Fallback when the body carries no Meta message: "<prefix>: <status>".
    throw await readMetaError(response, `${options.errorMessage ?? 'Meta API error'}: ${response.status}`)
  }
  // An empty 2xx body (some DELETE/POST edges) reads as {}.
  const data: unknown = await response.json().catch(() => ({}))
  return { data: data as T, status: response.status, headers: response.headers, usage: parseGraphUsage(response.headers) }
}

/**
 * Call the Graph API and return the parsed JSON body. Throws a
 * `MetaApiError` (Meta's envelope preserved) on any non-2xx response.
 */
export async function graphFetch<T = unknown>(
  pathOrUrl: string,
  options: GraphFetchOptions = {},
): Promise<T> {
  return (await graphFetchResult<T>(pathOrUrl, options)).data
}

export interface GraphPage<T> {
  data?: T[]
  paging?: { next?: string; cursors?: { after?: string; before?: string } }
}

/**
 * Follow `paging.next` and collect every row, up to `maxPages`. Returns
 * `truncated: true` when it stopped with pages left, so callers that
 * prune local rows against the result can skip pruning.
 */
export async function graphPaginate<T>(
  pathOrUrl: string,
  options: GraphFetchOptions & { maxPages?: number } = {},
): Promise<{ items: T[]; truncated: boolean }> {
  const { maxPages = 20, query, ...rest } = options
  const items: T[] = []
  let next: string | undefined = pathOrUrl
  let firstQuery: Record<string, GraphQueryValue> | undefined = query
  let pages = 0
  while (next && pages < maxPages) {
    const page: GraphPage<T> = await graphFetch<GraphPage<T>>(next, { ...rest, query: firstQuery })
    // paging.next already carries the query string.
    firstQuery = undefined
    pages++
    if (page.data) items.push(...page.data)
    next = page.paging?.next
  }
  return { items, truncated: Boolean(next) }
}
