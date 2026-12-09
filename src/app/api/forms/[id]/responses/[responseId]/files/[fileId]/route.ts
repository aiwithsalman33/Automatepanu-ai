import { getCurrentAccount } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { formsError, formsErrorResponse, UUID } from '@/lib/forms/route-helpers'
import { attachmentHeader, FORM_FILES_BUCKET } from '@/lib/forms/files'
import { objectStore } from '@/lib/storage/s3'

type Ctx = { params: Promise<{ id: string; responseId: string; fileId: string }> }

/**
 * GET /api/forms/:id/responses/:responseId/files/:fileId — download a file
 * someone uploaded with a response. Files are never public: the row is
 * read with the caller's RLS client (members of the form's workspace
 * only), then the object is streamed from private storage as a download
 * that the browser can't run (sandboxed, nosniff).
 */
export async function GET(_request: Request, { params }: Ctx) {
  try {
    const { id, responseId, fileId } = await params
    const { db, accountId, userId } = await getCurrentAccount()
    const limit = checkRateLimit(`forms-read:${userId}`, RATE_LIMITS.formsRead)
    if (!limit.success) return rateLimitResponse(limit)
    if (![id, responseId, fileId].every((x) => UUID.test(x))) return formsError('notFound', 404)

    const { data: response } = await db
      .from('form_responses')
      .select('id')
      .eq('account_id', accountId)
      .eq('form_id', id)
      .eq('id', responseId)
      .maybeSingle()
    if (!response) return formsError('fileNotFound', 404)
    const { data, error } = await db
      .from('form_response_files')
      .select('storage_path, file_name, mime, size_bytes')
      .eq('account_id', accountId)
      .eq('response_id', responseId)
      .eq('id', fileId)
      .maybeSingle()
    if (error) throw new Error(error.message)
    const file = data as { storage_path: string; file_name: string; mime: string; size_bytes: number } | null
    if (!file) return formsError('fileNotFound', 404)

    const store = objectStore()
    if (!store) return formsError('storageUnavailable', 503)
    const object = await store.get(FORM_FILES_BUCKET, file.storage_path)
    if (!object?.body) return formsError('fileNotFound', 404)

    const headers: Record<string, string> = {
      'Content-Type': file.mime || 'application/octet-stream',
      'Content-Disposition': attachmentHeader(file.file_name),
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
    }
    const length = object.headers.get('content-length')
    if (length) headers['Content-Length'] = length
    return new Response(object.body, { headers })
  } catch (err) {
    return formsErrorResponse(err, 'file download')
  }
}
