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
