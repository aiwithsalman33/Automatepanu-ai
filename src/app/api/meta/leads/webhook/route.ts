import { after, NextResponse } from 'next/server'
import { metaLeadsVerifyToken } from '@/lib/meta/config'
import { parseLeadgenWebhook } from '@/lib/meta/lead-fields'
import { processLeadgenChanges } from '@/lib/meta/lead-webhook'
import { readCappedBody } from '@/lib/whatsapp/webhook-body'
import { verifyMetaWebhookSignature, verifyTokenMatches } from '@/lib/whatsapp/webhook-signature'

// Each lead is one Graph read plus a few writes; a batch of them runs in after().
export const maxDuration = 60

/** Leadgen payloads are tiny (ids only); anything bigger isn't Meta. */
const MAX_BODY_BYTES = 256 * 1024

/**
 * GET — Meta's subscription check. Answers `hub.challenge` when
 * `hub.verify_token` matches META_LEADS_VERIFY_TOKEN (constant time).
 */
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams
  const mode = params.get('hub.mode')
  const challenge = params.get('hub.challenge')
  const token = params.get('hub.verify_token')
  const expected = metaLeadsVerifyToken()
  if (!expected) {
    console.error('[meta-leads] META_LEADS_VERIFY_TOKEN is not set; refusing webhook verification')
    return NextResponse.json({ error: 'Not configured' }, { status: 503 })
  }
  if (mode !== 'subscribe' || !challenge || !token || !verifyTokenMatches(expected, token)) {
    return NextResponse.json({ error: 'Verification failed' }, { status: 403 })
  }
  return new Response(challenge, { status: 200, headers: { 'Content-Type': 'text/plain' } })
}

/**
 * POST — leadgen events from subscribed Pages. Checks the size cap and
 * the x-hub-signature-256 HMAC over the raw bytes, acks at once, and
 * ingests each lead in after() so Meta never waits on Graph reads.
 */
export async function POST(request: Request) {
  const raw = await readCappedBody(request, MAX_BODY_BYTES)
  if (raw === null) return NextResponse.json({ error: 'Payload too large' }, { status: 413 })
  if (!verifyMetaWebhookSignature(raw, request.headers.get('x-hub-signature-256'))) {
    console.warn('[meta-leads] rejected webhook with an invalid signature')
    return NextResponse.json({ error: 'Invalid signature' }, { status: 401 })
  }
  let body: unknown
  try {
    body = JSON.parse(raw)
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }

  const changes = parseLeadgenWebhook(body)
  if (changes.length > 0) {
    after(async () => {
      try {
        await processLeadgenChanges(changes)
      } catch (err) {
        console.error('[meta-leads] webhook processing failed:', err instanceof Error ? err.message : err)
      }
    })
  }
  return NextResponse.json({ received: true }, { status: 200 })
}
