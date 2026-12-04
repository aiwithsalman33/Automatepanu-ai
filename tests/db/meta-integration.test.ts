/**
 * Meta Ads & Leads (0009): what plain RLS isolation doesn't cover.
 *
 *   * Token columns (meta_connections.access_token,
 *     meta_pages.page_access_token) are not granted to wacrm_app, so no
 *     member, not even the account's owner, can read the ciphertext.
 *   * A Page can be *selected* by only one workspace, so a leadgen
 *     webhook's page_id maps to exactly one account.
 *   * The service role (webhooks, cron, server routes) can still do its job.
 */
import type { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  asPrincipal,
  attempt,
  closeTestTransaction,
  describeOutcome,
  isPermitted,
  openTestTransaction,
  PRIVILEGE_ERROR,
  type Principal,
} from './harness';
import { seedFixture, type Fixture, type Member } from './fixture';

let c: Client;
let fx: Fixture;
const user = (m: Member): Principal => ({ kind: 'user', userId: m.userId, label: m.label });
const service: Principal = { kind: 'service' };

beforeAll(async () => {
  c = await openTestTransaction();
  fx = await seedFixture(c);
});

afterAll(async () => {
  await closeTestTransaction(c);
});

describe('Meta token columns', () => {
  const probes = [
    ['meta_connections', 'access_token'],
    ['meta_connections', 'app_secret'],
    ['meta_connections', 'webhook_verify_token'],
    ['meta_pages', 'page_access_token'],
  ] as const;

  it.each(probes)('%s.%s is unreadable by every member of the own account', async (table, column) => {
    for (const m of Object.values(fx.A.members)) {
      const o = await asPrincipal(c, user(m), (cc) =>
        attempt(cc, `SELECT ${column} FROM ${table} WHERE id = $1`, [fx.A.ids[table]])
      );
      expect(o.status === 'error' && o.code === PRIVILEGE_ERROR, `${m.label}: ${describeOutcome(o)}`).toBe(true);
    }
  });

  it.each(probes)('%s: SELECT * is refused too (no way around the column grant)', async (table) => {
    const o = await asPrincipal(c, user(fx.A.members.owner), (cc) =>
      attempt(cc, `SELECT * FROM ${table} WHERE id = $1`, [fx.A.ids[table]])
    );
    expect(o.status === 'error' && o.code === PRIVILEGE_ERROR, describeOutcome(o)).toBe(true);
  });

  it('members still read the non-secret connection state of their own account only', async () => {
    const own = await asPrincipal(c, user(fx.A.members.viewer), (cc) =>
      attempt(cc, 'SELECT id, status, scopes FROM meta_connections')
    );
    expect(isPermitted(own), describeOutcome(own)).toBe(true);
    expect(own.status === 'ok' && own.rows.map((r) => r.id)).toEqual([fx.A.ids.meta_connections]);

    const pages = await asPrincipal(c, user(fx.A.members.agent), (cc) =>
      attempt(cc, 'SELECT id, page_id, is_selected FROM meta_pages')
    );
    expect(pages.status === 'ok' && pages.rows.map((r) => r.id)).toEqual([fx.A.ids.meta_pages]);
  });

  it('the service role reads tokens (webhooks and cron need them)', async () => {
    const o = await asPrincipal(c, service, (cc) =>
      attempt(cc, 'SELECT access_token FROM meta_connections WHERE id = $1 AND account_id = $2', [
        fx.A.ids.meta_connections,
        fx.A.accountId,
      ])
    );
    expect(o.status === 'ok' && o.rows.length).toBe(1);
  });
});

describe('Meta Page ownership', () => {
  it('a Page selected by one workspace cannot be selected by another', async () => {
    const pageId = '987654321012345';
    const o = await asPrincipal(c, service, async (cc) => {
        await cc.query(
          `INSERT INTO meta_pages (account_id, connection_id, page_id, is_selected) VALUES ($1, $2, $3, true)`,
          [fx.A.accountId, fx.A.ids.meta_connections, pageId]
        );
        return attempt(
          cc,
          `INSERT INTO meta_pages (account_id, connection_id, page_id, is_selected) VALUES ($1, $2, $3, true)`,
          [fx.B.accountId, fx.B.ids.meta_connections, pageId]
        );
      });
    expect(o.status === 'error' && o.code === '23505', describeOutcome(o)).toBe(true);
  });

  it('both workspaces may list the same Page while only one selects it', async () => {
    const pageId = '123456789098765';
    const o = await asPrincipal(c, service, async (cc) => {
      await cc.query(
        `INSERT INTO meta_pages (account_id, connection_id, page_id, is_selected) VALUES ($1, $2, $3, true)`,
        [fx.A.accountId, fx.A.ids.meta_connections, pageId]
      );
      return attempt(
        cc,
        `INSERT INTO meta_pages (account_id, connection_id, page_id, is_selected) VALUES ($1, $2, $3, false)`,
        [fx.B.accountId, fx.B.ids.meta_connections, pageId]
      );
    });
    expect(o.status === 'ok' && o.rowCount, describeOutcome(o)).toBe(1);
  });
});

describe('meta_ads_report (SECURITY INVOKER)', () => {
  const today = new Date().toISOString().slice(0, 10);
  const report = (accountId: string) =>
    `SELECT public.meta_ads_report('${accountId}'::uuid, '${today}'::date - 6, '${today}'::date) AS r`;

  beforeAll(async () => {
    // Make each tenant's seeded ad account selected and point it at its
    // seeded insight row, so the report has something to return.
    for (const t of [fx.A, fx.B]) {
      await c.query(
        `UPDATE meta_ad_accounts SET is_selected = true,
           ad_account_id = (SELECT ad_account_id FROM meta_insights_daily WHERE id = $2)
         WHERE id = $1`,
        [t.ids.meta_ad_accounts, t.ids.meta_insights_daily]
      );
    }
  });

  it('is not SECURITY DEFINER', async () => {
    const { rows } = await c.query(
      "SELECT prosecdef FROM pg_proc WHERE proname = 'meta_ads_report' AND pronamespace = 'public'::regnamespace"
    );
    expect(rows).toEqual([{ prosecdef: false }]);
  });

  it('a viewer of A sees A’s figures', async () => {
    const o = await asPrincipal(c, user(fx.A.members.viewer), (cc) => attempt(cc, report(fx.A.accountId)));
    expect(o.status === 'ok' && Number(o.rows[0].r.totals.spend), describeOutcome(o)).toBe(10);
  });

  it('pointing it at B’s account returns nothing of B’s', async () => {
    for (const m of Object.values(fx.A.members)) {
      const o = await asPrincipal(c, user(m), (cc) => attempt(cc, report(fx.B.accountId)));
      expect(o.status, describeOutcome(o)).toBe('ok');
      if (o.status !== 'ok') continue;
      expect(Number(o.rows[0].r.totals.spend), m.label).toBe(0);
      expect(o.rows[0].r.rows, m.label).toEqual([]);
    }
  });

  it('anon cannot run it', async () => {
    const o = await asPrincipal(c, { kind: 'anon' }, (cc) => attempt(cc, report(fx.A.accountId)));
    expect(o.status === 'error' && o.code === PRIVILEGE_ERROR, describeOutcome(o)).toBe(true);
  });
});

describe('meta_lead_quality (SECURITY INVOKER, 0011)', () => {
  const today = new Date().toISOString().slice(0, 10);
  const quality = (accountId: string) =>
    `SELECT public.meta_lead_quality('${accountId}'::uuid, '${today}'::date - 6, '${today}'::date, 'UTC', 'campaign') AS r`;

  beforeAll(async () => {
    for (const t of [fx.A, fx.B]) {
      // Linked to the fixture contact, who replied and has a deal opened after the lead arrived.
      await c.query(
        `UPDATE meta_leads SET campaign_id = '42', status = 'qualified', contact_id = $2,
           created_time = now() - interval '1 hour', replied_at = now() WHERE id = $1`,
        [t.ids.meta_leads, t.ids.contacts],
      );
      await c.query(`UPDATE deals SET created_at = now() WHERE id = $1`, [t.ids.deals]);
    }
  });

  it('is not SECURITY DEFINER', async () => {
    const { rows } = await c.query(
      "SELECT prosecdef FROM pg_proc WHERE proname = 'meta_lead_quality' AND pronamespace = 'public'::regnamespace"
    );
    expect(rows).toEqual([{ prosecdef: false }]);
  });

  it('a viewer of A sees A’s lead counts', async () => {
    const o = await asPrincipal(c, user(fx.A.members.viewer), (cc) => attempt(cc, quality(fx.A.accountId)));
    expect(o.status === 'ok' && o.rows[0].r, describeOutcome(o)).toEqual({ '42': { crm: 1, replied: 1, deals: 1 } });
  });

  it('pointing it at B’s account returns nothing of B’s', async () => {
    for (const m of Object.values(fx.A.members)) {
      const o = await asPrincipal(c, user(m), (cc) => attempt(cc, quality(fx.B.accountId)));
      expect(o.status === 'ok' && o.rows[0].r, `${m.label}: ${describeOutcome(o)}`).toEqual({});
    }
  });

  it('anon cannot run it', async () => {
    const o = await asPrincipal(c, { kind: 'anon' }, (cc) => attempt(cc, quality(fx.A.accountId)));
    expect(o.status === 'error' && o.code === PRIVILEGE_ERROR, describeOutcome(o)).toBe(true);
  });
});

describe('lead notifications (0011)', () => {
  it('the service role files a lead_received notification', async () => {
    const o = await asPrincipal(c, service, (cc) =>
      attempt(
        cc,
        `INSERT INTO notifications (account_id, user_id, type, title, lead_id)
         VALUES ($1, $2, 'lead_received', 'Priya', $3) RETURNING id`,
        [fx.A.accountId, fx.A.members.agent.userId, fx.A.ids.meta_leads]
      )
    );
    expect(o.status === 'ok' && o.rows.length, describeOutcome(o)).toBe(1);
  });

  it('only its recipient reads it', async () => {
    // Seeded outside a principal block (those roll back their writes).
    const { rows } = await c.query(
      `INSERT INTO notifications (account_id, user_id, type, title, lead_id)
       VALUES ($1, $2, 'lead_received', 'Priya', $3) RETURNING id`,
      [fx.A.accountId, fx.A.members.agent.userId, fx.A.ids.meta_leads]
    );
    const id = rows[0].id;
    const mine = await asPrincipal(c, user(fx.A.members.agent), (cc) =>
      attempt(cc, 'SELECT id FROM notifications WHERE id = $1', [id])
    );
    expect(mine.status === 'ok' && mine.rows.length, describeOutcome(mine)).toBe(1);
    for (const m of [fx.A.members.owner, fx.B.members.owner]) {
      const other = await asPrincipal(c, user(m), (cc) => attempt(cc, 'SELECT id FROM notifications WHERE id = $1', [id]));
      expect(other.status === 'ok' && other.rows.length, `${m.label}: ${describeOutcome(other)}`).toBe(0);
    }
  });

  it('an unknown notification type is rejected', async () => {
    const o = await asPrincipal(c, service, (cc) =>
      attempt(cc, `INSERT INTO notifications (account_id, user_id, type, title) VALUES ($1, $2, 'spam', 'x')`, [
        fx.A.accountId,
        fx.A.ownerId,
      ])
    );
    expect(o.status === 'error' && o.code === '23514', describeOutcome(o)).toBe(true);
  });
});
