// ============================================================
// GET /api/v1/leads — list Meta Lead Ads leads (scope: leads:read)
//
// Newest first, keyset-paginated like every v1 list
// (`?limit=` up to 100, `?cursor=` from meta.next_cursor). Filters:
// `?status=new,contacted`, `?form_id=`, `?campaign_id=`,
// `?from=YYYY-MM-DD&to=YYYY-MM-DD` (UTC days), `?search=` (name, email,
// phone).
// ============================================================

import { requireApiKey } from '@/lib/auth/api-context';
import { fail, okList, toApiErrorResponse } from '@/lib/api/v1/respond';
import { websiteFormTitles } from '@/lib/forms/responses-api';
import {
  applyLeadFilters,
  encodeLeadCursor,
  LEAD_COLUMNS,
  parseLeadsQuery,
  serializeLead,
  type LeadRow,
} from '@/lib/meta/leads-query';

export async function GET(request: Request) {
  try {
    const ctx = await requireApiKey(request, 'leads:read');
    const query = parseLeadsQuery(new URL(request.url).searchParams);
    if (!query) {
      return fail('bad_request', 'Invalid filter: check status, form_id, campaign_id, from and to', 400);
    }

    const { data, error } = await applyLeadFilters(
      ctx.db.from('meta_leads').select(LEAD_COLUMNS),
      ctx.accountId,
      query,
    ).limit(query.limit + 1);
    if (error) {
      console.error('[api/v1/leads] list error:', error);
      return fail('internal', 'Failed to list leads', 500);
    }

    const rows = (data ?? []) as LeadRow[];
    const items = rows.slice(0, query.limit);
    const formIds = [...new Set(items.map((r) => r.form_id).filter((f): f is string => Boolean(f)))];
    const names = new Map<string, string | null>();
    if (formIds.length) {
      const { data: forms } = await ctx.db
        .from('meta_lead_forms')
        .select('form_id, name')
        .eq('account_id', ctx.accountId)
        .in('form_id', formIds);
      for (const f of (forms ?? []) as { form_id: string; name: string | null }[]) names.set(f.form_id, f.name);
    }

    const websiteForms = await websiteFormTitles(ctx.db, ctx.accountId, items.map((r) => r.website_form_id));

    return okList(
      items.map((r) =>
        serializeLead(r, r.form_id ? names.get(r.form_id) : r.website_form_id ? websiteForms.get(r.website_form_id) : null),
      ),
      rows.length > query.limit ? encodeLeadCursor(items[items.length - 1]) : null,
    );
  } catch (err) {
    return toApiErrorResponse(err);
  }
}
