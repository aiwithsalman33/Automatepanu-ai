/**
 * Per-table isolation spec for every table in `public`.
 *
 * The tiers below are the *current* enforced behaviour, read from
 * pg_policies on a database built from db/migrations 001–059
 * (see tests/db/README.md). They are the baseline the Supabase → own
 * Postgres migration must preserve. If a migration intentionally changes
 * a tier, change it here in the same PR and say why.
 *
 * Tier semantics (minimum account role that may do it, own account only):
 *   member  any member (viewer and up)
 *   agent   agent and up
 *   admin   admin and up
 *   self    only the row's own user (notifications, own profile)
 *   none    no client role may do it (service role / RPCs only)
 */
import { randomUUID } from 'node:crypto';

export type Tier = 'member' | 'agent' | 'admin' | 'self' | 'none';

export interface AccountCtx {
  accountId: string;
  ownerId: string;
  /** Seeded primary-key value per table, for this account. */
  ids: Record<string, string>;
}

export interface TableSpec {
  table: string;
  pk: string;
  read: Tier;
  insert: Tier;
  update: Tier;
  delete: Tier;
  /** Column used for the no-op UPDATE probe (defaults to pk = pk). */
  touch?: string;
  /**
   * Non-unique column for the WHERE-less "blind" UPDATE probe, which
   * assigns a parameter (reading a column in SET would make Postgres
   * apply SELECT policies and mask the leak). Defaults to created_at.
   */
  blindColumn?: string;
  /** Re-parenting probe: column that ties the row to a tenant. */
  tenantColumn?: { column: string; idFrom: (ctx: AccountCtx) => string };
  /** Build a fresh row for `ctx`, written by `actorId`. */
  row: (ctx: AccountCtx, actorId: string) => Record<string, unknown>;
  /** Seed this table? (accounts/profiles come from the signup trigger.) */
  seeded?: false;
  /**
   * Physical table name per adapter when it differs from `table`, e.g.
   * profiles → account_members on the new stack (0005; `profiles` is a
   * security_invoker compat view there, tested separately).
   */
  physical?: Partial<Record<string, string>>;
}

/** The real table the probes must hit for a given adapter. */
export function physicalTable(spec: TableSpec, adapterName: string): string {
  return spec.physical?.[adapterName] ?? spec.table;
}

const r = () => randomUUID().replace(/-/g, '').slice(0, 12);
const acct = (column = 'account_id') => ({
  column,
  idFrom: (ctx: AccountCtx) => ctx.accountId,
});
const parent = (column: string, table: string) => ({
  column,
  idFrom: (ctx: AccountCtx) => ctx.ids[table],
});

/** Dependency order: parents before children. */
export const TABLES: TableSpec[] = [
  {
    table: 'accounts',
    pk: 'id',
    read: 'member',
    insert: 'none',
    update: 'admin',
    delete: 'none',
    // created_at is guarded by enforce_account_identity_columns
    touch: 'name',
    blindColumn: 'name',
    row: (ctx, actor) => ({
      id: randomUUID(),
      name: `x-${r()}`,
      owner_user_id: actor,
    }),
    seeded: false,
  },
  {
    table: 'profiles',
    pk: 'id',
    read: 'member',
    insert: 'none',
    update: 'self',
    delete: 'none',
    touch: 'full_name',
    tenantColumn: acct(),
    row: (ctx, actor) => ({
      user_id: actor,
      full_name: 'x',
      email: `${r()}@t.test`,
      account_id: ctx.accountId,
      account_role: 'viewer',
    }),
    seeded: false,
    physical: { app: 'account_members' },
  },
  {
    table: 'account_invitations',
    pk: 'id',
    read: 'admin',
    insert: 'admin',
    update: 'admin',
    delete: 'admin',
    tenantColumn: acct(),
    row: (ctx, actor) => ({
      account_id: ctx.accountId,
      token_hash: r() + r(),
      role: 'agent',
      expires_at: new Date(Date.now() + 86_400_000).toISOString(),
      created_by_user_id: actor,
    }),
  },
  {
    table: 'member_presence',
    pk: 'user_id',
    read: 'member',
    insert: 'none',
    update: 'none',
    delete: 'none',
    blindColumn: 'last_seen_at',
    tenantColumn: acct(),
    row: (ctx, actor) => ({
      user_id: actor,
      account_id: ctx.accountId,
      status: 'online',
    }),
  },
  {
    table: 'tags',
    pk: 'id',
    read: 'member',
    insert: 'admin',
    update: 'admin',
    delete: 'admin',
    tenantColumn: acct(),
    row: (ctx, actor) => ({
      user_id: actor,
      account_id: ctx.accountId,
      name: `tag-${r()}`,
    }),
  },
  {
    table: 'contacts',
    pk: 'id',
    read: 'member',
    insert: 'agent',
    update: 'agent',
    delete: 'agent',
    tenantColumn: acct(),
    row: (ctx, actor) => ({
      user_id: actor,
      account_id: ctx.accountId,
      name: 'c',
      phone: `+1555${Math.floor(Math.random() * 1e7)
        .toString()
        .padStart(7, '0')}`,
    }),
  },
  {
    table: 'contact_tags',
    pk: 'id',
    read: 'member',
    insert: 'agent',
    update: 'agent',
    delete: 'agent',
    tenantColumn: parent('contact_id', 'contacts'),
    row: (ctx) => ({ contact_id: ctx.ids.contacts, tag_id: ctx.ids.tags }),
  },
  {
    table: 'custom_fields',
    pk: 'id',
    read: 'member',
    insert: 'admin',
    update: 'admin',
    delete: 'admin',
    tenantColumn: acct(),
    row: (ctx, actor) => ({
      user_id: actor,
      account_id: ctx.accountId,
      field_name: `f-${r()}`,
      field_type: 'text',
    }),
  },
  {
    table: 'contact_custom_values',
    pk: 'id',
    read: 'member',
    insert: 'agent',
    update: 'agent',
    delete: 'agent',
    tenantColumn: parent('contact_id', 'contacts'),
    row: (ctx) => ({
      contact_id: ctx.ids.contacts,
      custom_field_id: ctx.ids.custom_fields,
      value: 'v',
    }),
  },
  {
    table: 'contact_notes',
    pk: 'id',
    read: 'member',
    insert: 'agent',
    update: 'agent',
    delete: 'agent',
    tenantColumn: acct(),
    row: (ctx, actor) => ({
      contact_id: ctx.ids.contacts,
      user_id: actor,
      account_id: ctx.accountId,
      note_text: 'n',
    }),
  },
  {
    table: 'conversations',
    pk: 'id',
    read: 'member',
    insert: 'agent',
    update: 'agent',
    delete: 'agent',
    tenantColumn: acct(),
    row: (ctx, actor) => ({
      user_id: actor,
      account_id: ctx.accountId,
      contact_id: ctx.ids.contacts,
    }),
  },
  {
    table: 'messages',
    pk: 'id',
    read: 'member',
    insert: 'agent',
    update: 'agent',
    delete: 'agent',
    tenantColumn: parent('conversation_id', 'conversations'),
    row: (ctx) => ({
      conversation_id: ctx.ids.conversations,
      sender_type: 'customer',
      content_type: 'text',
      content_text: 'hello',
      message_id: `wamid.${r()}`,
    }),
  },
  {
    table: 'message_reactions',
    pk: 'id',
    read: 'member',
    insert: 'agent',
    update: 'agent',
    delete: 'agent',
    tenantColumn: parent('message_id', 'messages'),
    row: (ctx) => ({
      message_id: ctx.ids.messages,
      conversation_id: ctx.ids.conversations,
      actor_type: 'customer',
      actor_id: randomUUID(),
      emoji: '👍',
    }),
  },
  {
    table: 'quick_replies',
    pk: 'id',
    read: 'member',
    insert: 'agent',
    update: 'agent',
    delete: 'agent',
    tenantColumn: acct(),
    row: (ctx, actor) => ({
      account_id: ctx.accountId,
      user_id: actor,
      title: `qr-${r()}`,
      kind: 'text',
      content_text: 'hi',
    }),
  },
  {
    table: 'pending_message_statuses',
    pk: 'id',
    read: 'none',
    insert: 'none',
    update: 'none',
    delete: 'none',
    tenantColumn: acct(),
    row: (ctx) => ({
      account_id: ctx.accountId,
      wamid: `wamid.${r()}`,
      status: 'delivered',
    }),
  },
  {
    table: 'whatsapp_config',
    pk: 'id',
    read: 'member',
    insert: 'admin',
    update: 'admin',
    delete: 'admin',
    tenantColumn: acct(),
    row: (ctx, actor) => ({
      user_id: actor,
      account_id: ctx.accountId,
      phone_number_id: `${Math.floor(Math.random() * 1e15)}`,
      access_token: 'ciphertext',
    }),
  },
  {
    table: 'message_templates',
    pk: 'id',
    read: 'member',
    insert: 'admin',
    update: 'admin',
    delete: 'admin',
    tenantColumn: acct(),
    row: (ctx, actor) => ({
      user_id: actor,
      account_id: ctx.accountId,
      name: `tpl_${r()}`,
      language: 'en_US',
      category: 'Utility',
      body_text: 'Hi {{1}}',
      status: 'APPROVED',
    }),
  },
  {
    table: 'pipelines',
    pk: 'id',
    read: 'member',
    insert: 'admin',
    update: 'admin',
    delete: 'admin',
    tenantColumn: acct(),
    row: (ctx, actor) => ({
      user_id: actor,
      account_id: ctx.accountId,
      name: `p-${r()}`,
    }),
  },
  {
    table: 'pipeline_stages',
    pk: 'id',
    read: 'member',
    insert: 'admin',
    update: 'admin',
    delete: 'admin',
    tenantColumn: parent('pipeline_id', 'pipelines'),
    row: (ctx) => ({
      pipeline_id: ctx.ids.pipelines,
      name: `s-${r()}`,
      position: 0,
    }),
  },
  {
    table: 'deals',
    pk: 'id',
    read: 'member',
    insert: 'agent',
    update: 'agent',
    delete: 'agent',
    tenantColumn: acct(),
    row: (ctx, actor) => ({
      user_id: actor,
      account_id: ctx.accountId,
      pipeline_id: ctx.ids.pipelines,
      stage_id: ctx.ids.pipeline_stages,
      contact_id: ctx.ids.contacts,
      title: `d-${r()}`,
    }),
  },
  {
    table: 'broadcasts',
    pk: 'id',
    read: 'member',
    insert: 'agent',
    update: 'agent',
    delete: 'agent',
    tenantColumn: acct(),
    row: (ctx, actor) => ({
      user_id: actor,
      account_id: ctx.accountId,
      name: `b-${r()}`,
      template_name: 'tpl',
    }),
  },
  {
    table: 'broadcast_recipients',
    pk: 'id',
    read: 'member',
    insert: 'agent',
    update: 'agent',
    delete: 'agent',
    tenantColumn: parent('broadcast_id', 'broadcasts'),
    row: (ctx) => ({
      broadcast_id: ctx.ids.broadcasts,
      contact_id: ctx.ids.contacts,
    }),
  },
  {
    table: 'automations',
    pk: 'id',
    read: 'member',
    insert: 'agent',
    update: 'agent',
    delete: 'agent',
    tenantColumn: acct(),
    row: (ctx, actor) => ({
      user_id: actor,
      account_id: ctx.accountId,
      name: `a-${r()}`,
      trigger_type: 'new_message_received',
    }),
  },
  {
    table: 'automation_steps',
    pk: 'id',
    read: 'member',
    insert: 'agent',
    update: 'agent',
    delete: 'agent',
    tenantColumn: parent('automation_id', 'automations'),
    row: (ctx) => ({
      automation_id: ctx.ids.automations,
      step_type: 'send_message',
      position: 0,
    }),
  },
  {
    table: 'automation_logs',
    pk: 'id',
    read: 'member',
    insert: 'none',
    update: 'none',
    delete: 'none',
    tenantColumn: acct(),
    row: (ctx, actor) => ({
      automation_id: ctx.ids.automations,
      user_id: actor,
      account_id: ctx.accountId,
      trigger_event: 't',
      status: 'success',
    }),
  },
  {
    table: 'automation_pending_executions',
    pk: 'id',
    read: 'none',
    insert: 'none',
    update: 'none',
    delete: 'none',
    tenantColumn: acct(),
    row: (ctx, actor) => ({
      automation_id: ctx.ids.automations,
      user_id: actor,
      account_id: ctx.accountId,
      next_step_position: 0,
      run_at: new Date().toISOString(),
    }),
  },
  {
    table: 'flows',
    pk: 'id',
    read: 'member',
    insert: 'agent',
    update: 'agent',
    delete: 'agent',
    tenantColumn: acct(),
    row: (ctx, actor) => ({
      user_id: actor,
      account_id: ctx.accountId,
      name: `f-${r()}`,
      trigger_type: 'manual',
    }),
  },
  {
    table: 'flow_nodes',
    pk: 'id',
    read: 'member',
    insert: 'agent',
    update: 'agent',
    delete: 'agent',
    tenantColumn: parent('flow_id', 'flows'),
    row: (ctx) => ({
      flow_id: ctx.ids.flows,
      node_key: `n_${r()}`,
      node_type: 'end',
    }),
  },
  {
    table: 'flow_runs',
    pk: 'id',
    read: 'member',
    insert: 'none',
    update: 'none',
    delete: 'none',
    blindColumn: 'started_at',
    tenantColumn: acct(),
    row: (ctx, actor) => ({
      flow_id: ctx.ids.flows,
      user_id: actor,
      account_id: ctx.accountId,
      contact_id: ctx.ids.contacts,
      status: 'completed',
    }),
  },
  {
    table: 'flow_run_events',
    pk: 'id',
    read: 'member',
    insert: 'none',
    update: 'none',
    delete: 'none',
    tenantColumn: parent('flow_run_id', 'flow_runs'),
    row: (ctx) => ({ flow_run_id: ctx.ids.flow_runs, event_type: 'started' }),
  },
  {
    table: 'ai_configs',
    pk: 'id',
    read: 'member',
    insert: 'admin',
    update: 'admin',
    delete: 'admin',
    tenantColumn: acct(),
    row: (ctx) => ({
      account_id: ctx.accountId,
      provider: 'openai',
      model: 'm',
      api_key: 'ciphertext',
    }),
  },
  {
    table: 'ai_knowledge_documents',
    pk: 'id',
    read: 'member',
    insert: 'admin',
    update: 'admin',
    delete: 'admin',
    tenantColumn: acct(),
    row: (ctx) => ({
      account_id: ctx.accountId,
      title: 'Refunds',
      content: 'isolationmarker refund policy',
    }),
  },
  {
    table: 'ai_knowledge_chunks',
    pk: 'id',
    read: 'member',
    insert: 'admin',
    update: 'admin',
    delete: 'admin',
    tenantColumn: acct(),
    row: (ctx) => ({
      document_id: ctx.ids.ai_knowledge_documents,
      account_id: ctx.accountId,
      chunk_index: 0,
      content: 'isolationmarker refund policy',
    }),
  },
  {
    table: 'ai_usage_log',
    pk: 'id',
    read: 'admin',
    insert: 'none',
    update: 'none',
    delete: 'none',
    tenantColumn: acct(),
    row: (ctx) => ({
      account_id: ctx.accountId,
      mode: 'draft',
      provider: 'openai',
      model: 'm',
    }),
  },
  {
    table: 'api_keys',
    pk: 'id',
    read: 'member',
    insert: 'admin',
    update: 'admin',
    delete: 'admin',
    tenantColumn: acct(),
    row: (ctx, actor) => ({
      account_id: ctx.accountId,
      created_by: actor,
      name: 'k',
      key_prefix: 'wacrm_live_x',
      key_hash: r() + r() + r(),
    }),
  },
  {
    table: 'webhook_endpoints',
    pk: 'id',
    read: 'member',
    insert: 'admin',
    update: 'admin',
    delete: 'admin',
    tenantColumn: acct(),
    row: (ctx) => ({
      account_id: ctx.accountId,
      url: 'https://example.com/hook',
      secret: 'ciphertext',
    }),
  },
  // Meta Ads & Leads (0009). Members read; every write is service-role
  // only (server routes check owner/admin, then write scoped by
  // account_id). Token columns aren't granted at all: see
  // meta-integration.test.ts.
  {
    table: 'meta_connections',
    pk: 'id',
    read: 'member',
    insert: 'none',
    update: 'none',
    delete: 'none',
    tenantColumn: acct(),
    row: (ctx, actor) => ({
      account_id: ctx.accountId,
      connected_by: actor,
      access_token: 'ciphertext',
      status: 'connected',
    }),
  },
  {
    table: 'meta_ad_accounts',
    pk: 'id',
    read: 'member',
    insert: 'none',
    update: 'none',
    delete: 'none',
    tenantColumn: acct(),
    row: (ctx) => ({
      account_id: ctx.accountId,
      connection_id: ctx.ids.meta_connections,
      ad_account_id: `act_${Math.floor(Math.random() * 1e12)}`,
    }),
  },
  {
    table: 'meta_pages',
    pk: 'id',
    read: 'member',
    insert: 'none',
    update: 'none',
    delete: 'none',
    tenantColumn: acct(),
    row: (ctx) => ({
      account_id: ctx.accountId,
      connection_id: ctx.ids.meta_connections,
      page_id: `${Math.floor(Math.random() * 1e15)}`,
      page_access_token: 'ciphertext',
    }),
  },
  {
    table: 'meta_insights_daily',
    pk: 'id',
    read: 'member',
    insert: 'none',
    update: 'none',
    delete: 'none',
    blindColumn: 'synced_at',
    tenantColumn: acct(),
    row: (ctx) => ({
      account_id: ctx.accountId,
      ad_account_id: `act_${Math.floor(Math.random() * 1e12)}`,
      ad_id: `${Math.floor(Math.random() * 1e15)}`,
      date: new Date().toISOString().slice(0, 10),
      spend: 10,
      impressions: 100,
      leads: 1,
    }),
  },
  // Campaign list per ad account (0015): members read, the insights sync
  // writes with the service role.
  {
    table: 'meta_campaigns',
    pk: 'id',
    read: 'member',
    insert: 'none',
    update: 'none',
    delete: 'none',
    blindColumn: 'synced_at',
    tenantColumn: acct(),
    row: (ctx) => ({
      account_id: ctx.accountId,
      ad_account_id: `act_${Math.floor(Math.random() * 1e12)}`,
      campaign_id: `${Math.floor(Math.random() * 1e15)}`,
      name: 'Diwali offer',
      effective_status: 'PAUSED',
    }),
  },
  // Lead capture (0011). Same shape: members read, writes service-only
  // (agents change status/assignee through /api/leads, scoped by
  // account_id). Raw webhook events are admin-only.
  {
    table: 'meta_lead_forms',
    pk: 'id',
    read: 'member',
    insert: 'none',
    update: 'none',
    delete: 'none',
    tenantColumn: acct(),
    row: (ctx) => ({
      account_id: ctx.accountId,
      page_id: `${Math.floor(Math.random() * 1e15)}`,
      form_id: `${Math.floor(Math.random() * 1e15)}`,
      name: 'Kitchen enquiry',
    }),
  },
  {
    table: 'meta_leads',
    pk: 'id',
    read: 'member',
    insert: 'none',
    update: 'none',
    delete: 'none',
    tenantColumn: acct(),
    row: (ctx) => ({
      account_id: ctx.accountId,
      leadgen_id: `${Math.floor(Math.random() * 1e15)}`,
      created_time: new Date().toISOString(),
      full_name: 'isolationmarker lead',
      phone: '+919800000000',
    }),
  },
  {
    table: 'meta_lead_events',
    pk: 'id',
    read: 'admin',
    insert: 'none',
    update: 'none',
    delete: 'none',
    blindColumn: 'received_at',
    tenantColumn: acct(),
    row: (ctx) => ({
      account_id: ctx.accountId,
      leadgen_id: `${Math.floor(Math.random() * 1e15)}`,
      status: 'received',
    }),
  },
  {
    // Phase 6 ledger: one row per (lead, rule). Members read it (status on
    // the lead drawer); only the service role writes.
    table: 'meta_lead_auto_messages',
    pk: 'id',
    read: 'member',
    insert: 'none',
    update: 'none',
    delete: 'none',
    tenantColumn: acct(),
    row: (ctx) => ({
      account_id: ctx.accountId,
      lead_id: ctx.ids.meta_leads,
      automation_id: ctx.ids.automations,
      phone: '+919800000000',
      template_name: 'lead_welcome',
      status: 'sent',
    }),
  },
  // Auto-assign (0018). Members read the rotation; only the service role
  // writes it (admins save it through /api/settings/assignment, scoped by
  // account_id). The rule row is seeded first: member rows reference it.
  {
    table: 'assignment_rules',
    pk: 'id',
    read: 'member',
    insert: 'none',
    update: 'none',
    delete: 'none',
    tenantColumn: acct(),
    row: (ctx) => ({ account_id: ctx.accountId, scope: 'leads' }),
  },
  {
    table: 'assignment_rule_members',
    pk: 'id',
    read: 'member',
    insert: 'none',
    update: 'none',
    delete: 'none',
    tenantColumn: acct(),
    row: (ctx) => ({ account_id: ctx.accountId, scope: 'leads', user_id: ctx.ownerId, weight: 1 }),
  },
  {
    table: 'notifications',
    pk: 'id',
    read: 'self',
    insert: 'none',
    update: 'self',
    delete: 'none',
    // authenticated holds UPDATE on read_at only (migration 027)
    touch: 'read_at',
    blindColumn: 'read_at',
    row: (ctx) => ({
      account_id: ctx.accountId,
      user_id: ctx.ownerId,
      title: 'Assigned',
      type: 'conversation_assigned',
    }),
  },
  // Forms (0020). Admins build forms with their own client (column grants
  // leave the counters to the trigger). Responses are inserted by the
  // public submit route with the service role; agents may only change a
  // response's status (mark spam), admins delete. Files are service-only.
  {
    table: 'forms',
    pk: 'id',
    read: 'member',
    insert: 'admin',
    update: 'admin',
    delete: 'admin',
    touch: 'title',
    blindColumn: 'title',
    tenantColumn: acct(),
    row: (ctx, actor) => ({
      account_id: ctx.accountId,
      public_id: `iso${r()}`,
      title: 'isolationmarker form',
      created_by: actor,
    }),
  },
  {
    table: 'form_responses',
    pk: 'id',
    read: 'member',
    insert: 'none',
    update: 'agent',
    delete: 'admin',
    touch: 'status',
    blindColumn: 'status',
    tenantColumn: acct(),
    row: (ctx) => ({
      account_id: ctx.accountId,
      form_id: ctx.ids.forms,
      form_version: 1,
      schema_snapshot: JSON.stringify({ sections: [] }),
      answers: JSON.stringify({}),
      name: 'isolationmarker response',
      phone: '+919800000000',
    }),
  },
  {
    table: 'form_response_files',
    pk: 'id',
    read: 'member',
    insert: 'none',
    update: 'none',
    delete: 'none',
    tenantColumn: acct(),
    row: (ctx) => ({
      account_id: ctx.accountId,
      response_id: ctx.ids.form_responses,
      field_id: 'upload1',
      storage_path: `account-${ctx.accountId}/forms/${r()}.pdf`,
      file_name: 'cv.pdf',
      mime: 'application/pdf',
      size_bytes: 1024,
    }),
  },
  {
    table: 'form_file_purges',
    pk: 'id',
    read: 'none',
    insert: 'none',
    update: 'none',
    delete: 'none',
    tenantColumn: acct(),
    row: (ctx) => ({
      account_id: ctx.accountId,
      storage_path: `account-${ctx.accountId}/forms/${r()}.pdf`,
    }),
  },
];

export const SPEC_BY_TABLE = new Map(TABLES.map((t) => [t.table, t]));
