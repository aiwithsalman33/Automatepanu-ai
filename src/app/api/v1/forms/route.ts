// ============================================================
// GET /api/v1/forms — list website forms (scope: forms:read)
//
// Newest first, keyset-paginated like every v1 list (`?limit=` up to
// 100, `?cursor=` from meta.next_cursor). `?status=draft|published|closed`
// filters. Deleted forms are never listed.
// ============================================================

import { requireApiKey } from '@/lib/auth/api-context';
import { fail, okList, toApiErrorResponse } from '@/lib/api/v1/respond';
import { buildPage, keysetFilter, parseListParams } from '@/lib/api/v1/pagination';
import { isFormStatus } from '@/lib/forms/forms-api';
import { serializeFormV1, V1_FORM_COLUMNS, type V1FormRow } from '@/lib/forms/responses-v1';

export async function GET(request: Request) {
  try {
    const ctx = await requireApiKey(request, 'forms:read');
    const { limit, cursor } = parseListParams(request);
    const status = new URL(request.url).searchParams.get('status');
    if (status && !isFormStatus(status)) {
      return fail('bad_request', 'Invalid status: use draft, published or closed', 400);
    }

    let query = ctx.db
      .from('forms')
      .select(V1_FORM_COLUMNS)
      .eq('account_id', ctx.accountId)
      .is('deleted_at', null);
    if (status) query = query.eq('status', status);
    const keyset = keysetFilter(cursor);
    if (keyset) query = query.or(keyset);
    const { data, error } = await query
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .limit(limit + 1);
    if (error) {
      console.error('[api/v1/forms] list error:', error.message);
      return fail('internal', 'Failed to list forms', 500);
    }

    const { items, nextCursor } = buildPage((data ?? []) as unknown as V1FormRow[], limit);
    return okList(items.map(serializeFormV1), nextCursor);
  } catch (err) {
    return toApiErrorResponse(err);
  }
}
