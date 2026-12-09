import { NextResponse } from 'next/server'
import { serviceDb } from '@/lib/db/server'
import { isSameOrigin } from '@/lib/api/same-origin'
import { checkRateLimit, getClientIp, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { readCappedBytes } from '@/lib/whatsapp/webhook-body'
import { objectStore } from '@/lib/storage/s3'
import { loadPublicForm } from '@/lib/forms/public-form'
import { signUploadToken, UPLOAD_TOKEN_TTL_MS } from '@/lib/forms/public-secrets'
import { findField, LIMITS } from '@/lib/forms/schema'
import {
  acceptedMimes,
  cleanFileName,
  contentMatches,
  FORM_FILES_BUCKET,
  formFilePath,
  maxFileBytes,
  resolveMime,
} from '@/lib/forms/files'
import { logText } from '@/lib/forms/log'

export const runtime = 'nodejs'

type Ctx = { params: Promise<{ id: string }> }

/** Multipart overhead allowed on top of the file itself. */
const ENVELOPE_BYTES = 64 * 1024

const fail = (code: string, status: number) =>
  NextResponse.json({ ok: false, code }, { status, headers: { 'Cache-Control': 'no-store' } })

/**
 * POST /api/forms/:publicId/upload (multipart: field, file) — one file
 * for a file question of an open form. Stored privately under the
 * form's account prefix; the reply is a signed, short-lived token that
 * the submit call exchanges for the file. Files are never served
 * publicly.
 */
export async function POST(request: Request, { params }: Ctx) {
  const { id: publicId } = await params
  if (!isSameOrigin(request)) return fail('forbidden', 403)
  const ip = getClientIp(request)
  const limit = checkRateLimit(`form-upload:${ip}:${publicId}`, RATE_LIMITS.formUpload)
  if (!limit.success) return rateLimitResponse(limit)

  const store = objectStore()
  if (!store) return fail('storage_unavailable', 503)

  const contentType = request.headers.get('content-type') ?? ''
  if (!contentType.startsWith('multipart/form-data')) return fail('invalid_body', 400)
  const raw = await readCappedBytes(request, LIMITS.fileMaxMb * 1024 * 1024 + ENVELOPE_BYTES)
  if (raw === null) return fail('too_large', 413)

  let file: File
  let fieldId: string
  try {
    const data = await new Response(new Uint8Array(raw), { headers: { 'content-type': contentType } }).formData()
    const f = data.get('file')
    const field = data.get('field')
    if (!(f instanceof File) || typeof field !== 'string') return fail('invalid_body', 400)
    file = f
    fieldId = field
  } catch {
    return fail('invalid_body', 400)
  }

  try {
    const form = await loadPublicForm(serviceDb(), publicId)
    if (!form) return fail('not_found', 404)
    if (form.state !== 'open') return fail('closed', 410)
    const field = findField(form.schema, fieldId)
    if (!field || field.type !== 'file_upload') return fail('invalid_field', 400)

    if (file.size === 0) return fail('empty', 400)
    if (file.size > maxFileBytes(field)) return fail('too_large', 413)
    const name = cleanFileName(file.name)
    const mime = resolveMime(file.type, name)
    const bytes = new Uint8Array(await file.arrayBuffer())
    if (!acceptedMimes(field).has(mime) || !contentMatches(mime, bytes)) return fail('file_type', 415)

    const path = formFilePath(form.accountId, form.id, name)
    await store.put(FORM_FILES_BUCKET, path, bytes, mime)
    const token = signUploadToken({
      form: form.id,
      field: field.id,
      path,
      name: name.slice(0, 120),
      mime,
      size: file.size,
      exp: Date.now() + UPLOAD_TOKEN_TTL_MS,
    })
    return NextResponse.json({ ok: true, token, name, size: file.size }, { status: 201 })
  } catch (err) {
    console.error(`[forms] upload to ${publicId} failed:`, logText(err))
    return fail('unexpected', 500)
  }
}
