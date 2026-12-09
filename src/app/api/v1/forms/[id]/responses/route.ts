// ============================================================
// GET /api/v1/forms/{id}/responses — a form's responses (scope: forms:read)
//
// Newest first, keyset-paginated (`?limit=` up to 100, `?cursor=` from
// meta.next_cursor). Filters: `?status=new|spam|all` (default new),
// `?from=YYYY-MM-DD&to=YYYY-MM-DD` (UTC days), `?search=` (name, email,
// phone, reference). Answers are labelled with the version the person
// filled in; files are listed (name, type, size) but not served here.
// ============================================================

import { requireApiKey } from '@/lib/auth/api-context';
import { fail, okList, toApiErrorResponse } from '@/lib/api/v1/respond';
import { isUuid } from '@/lib/api/v1/pagination';
import {
  applyResponseFilters,
  encodeResponseCursor,
  parseResponsesQuery,
  RESPONSE_COLUMNS,
  type ResponseRow,
} from '@/lib/forms/responses-query';
import { serializeResponseV1, type V1File } from '@/lib/forms/responses-v1';

type Ctx = { params: Promise<{ id: string }> };

export async function GET(request: Request, { params }: Ctx) {
  try {
    const ctx = await requireApiKey(request, 'forms:read');
    const { id } = await params;
    if (!isUuid(id)) return fail('not_found', 'Form not found', 404);

    const sp = new URL(request.url).searchParams;
    // v1 names the search `search`, like every other list.
    const search = sp.get('search');
    sp.delete('q');
    sp.delete('ids');
    if (search) sp.set('q', search);
    const query = parseResponsesQuery(sp);
    if (!query) return fail('bad_request', 'Invalid filter: check status, from, to, limit and cursor', 400);

    const { data: form, error: formError } = await ctx.db
      .from('forms')
      .select('id')
      .eq('account_id', ctx.accountId)
      .eq('id', id)
      .is('deleted_at', null)
      .maybeSingle();
    if (formError) {
      console.error('[api/v1/forms] form lookup error:', formError.message);
      return fail('internal', 'Failed to list responses', 500);
    }
    if (!form) return fail('not_found', 'Form not found', 404);

    const { data, error } = await applyResponseFilters(
      ctx.db.from('form_responses').select(RESPONSE_COLUMNS),
      ctx.accountId,
      id,
      query,
    ).limit(query.limit + 1);
    if (error) {
      console.error('[api/v1/forms] responses error:', error.message);
      return fail('internal', 'Failed to list responses', 500);
    }
    const rows = (data ?? []) as ResponseRow[];
    const items = rows.slice(0, query.limit);

    const files = new Map<string, V1File[]>();
    if (items.length) {
      const { data: fileRows } = await ctx.db
        .from('form_response_files')
        .select('id, response_id, field_id, file_name, mime, size_bytes')
        .eq('account_id', ctx.accountId)
        .in('response_id', items.map((r) => r.id));
      for (const f of (fileRows ?? []) as (V1File & { response_id: string })[]) {
        const file: V1File = { id: f.id, field_id: f.field_id, file_name: f.file_name, mime: f.mime, size_bytes: f.size_bytes };
        files.set(f.response_id, [...(files.get(f.response_id) ?? []), file]);
      }
    }

    return okList(
      items.map((r) => serializeResponseV1(r, files.get(r.id) ?? [])),
      rows.length > query.limit ? encodeResponseCursor(items[items.length - 1]) : null,
    );
  } catch (err) {
    return toApiErrorResponse(err);
  }
}
