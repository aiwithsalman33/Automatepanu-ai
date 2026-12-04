import { after, NextResponse } from 'next/server'
import { parseLeadgenWebhook } from '@/lib/meta/lead-fields'
import { authorizeLeadgenChanges, leadgenVerifyTokenKnown, processLeadgenChanges } from '@/lib/meta/lead-webhook'
import { readCappedBody } from '@/lib/whatsapp/webhook-body'

// Each lead is one Graph read plus a few writes; a batch of them runs in after().
export const maxDuration = 60

/** Leadgen payloads are tiny (ids only); anything bigger isn't Meta. */
const MAX_BODY_BYTES = 256 * 1024

/**
 * GET — Meta's subscription check. Answers `hub.challenge` when
 * `hub.verify_token` is the verify token Settings → Meta Ads & Leads
 * shows to one of the workspaces.
 */
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams
  const mode = params.get('hub.mode')
  const challenge = params.get('hub.challenge')
  const token = params.get('hub.verify_token')
  if (mode !== 'subscribe' || !challenge || !token || !(await leadgenVerifyTokenKnown(token))) {
    return NextResponse.json({ error: 'Verification failed' }, { status: 403 })
  }
  return new Response(challenge, { status: 200, headers: { 'Content-Type': 'text/plain' } })
}

/**
 * POST — leadgen events from subscribed Pages. Each event must be signed
 * (x-hub-signature-256 over the raw bytes) with the app secret of the
 * workspace that owns its Page. Acks at once and ingests in after() so
 * Meta never waits on Graph reads.
 */
export async function POST(request: Request) {
  const raw = await readCappedBody(request, MAX_BODY_BYTES)
  if (raw === null) return NextResponse.json({ error: 'Payload too large' }, { status: 413 })
  const signature = request.headers.get('x-hub-signature-256')
  if (!signature?.startsWith('sha256=')) {
    return NextResponse.json({ error: 'Invalid signature' }, { status: 401 })
  }
  let body: unknown
  try {
    body = JSON.parse(raw)
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }

  const all = parseLeadgenWebhook(body)
  if (all.length === 0) return NextResponse.json({ received: true }, { status: 200 })
  const changes = await authorizeLeadgenChanges(raw, signature, all)
  if (changes.length === 0) {
    console.warn('[meta-leads] rejected webhook: no event signed by its workspace’s app secret')
    return NextResponse.json({ error: 'Invalid signature' }, { status: 401 })
  }

  after(async () => {
    try {
      await processLeadgenChanges(changes)
    } catch (err) {
      console.error('[meta-leads] webhook processing failed:', err instanceof Error ? err.message : err)
    }
  })
  return NextResponse.json({ received: true }, { status: 200 })
}
