/**
 * Auto-assign (0018): what the isolation specs don't cover.
 *
 *   * pick_assignee() hands out turns in an interleaved, weighted
 *     rotation, skips viewers and 0-weight members, and falls back to
 *     everyone but viewers when no shares were set.
 *   * The INSERT triggers assign new leads and contacts only when the
 *     workspace turned the rule on; history imports (backfill) and
 *     records that already name someone are left alone.
 *   * A contact can only belong to an owner, admin or agent of its own
 *     workspace.
 *   * Only the service role may run pick_assignee.
 */
import type { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  asPrincipal,
  attempt,
  closeTestTransaction,
  describeOutcome,
  isBlocked,
  openTestTransaction,
  type Principal,
} from './harness';
import { seedFixture, type Fixture, type Member } from './fixture';

let c: Client;
let fx: Fixture;
const user = (m: Member): Principal => ({ kind: 'user', userId: m.userId, label: m.label });

beforeAll(async () => {
  c = await openTestTransaction();
  fx = await seedFixture(c);
});

afterAll(async () => {
  await closeTestTransaction(c);
});

/** Run `fn` and roll back whatever it wrote. */
async function scratch<T>(fn: () => Promise<T>): Promise<T> {
  await c.query('SAVEPOINT scratch');
  try {
    return await fn();
  } finally {
    await c.query('ROLLBACK TO SAVEPOINT scratch');
  }
}

async function setRule(scope: 'leads' | 'contacts', enabled: boolean, shares: [Member, number][] = []) {
  const a = fx.A.accountId;
  await c.query(
    `INSERT INTO assignment_rules (account_id, scope, enabled) VALUES ($1, $2, $3)
     ON CONFLICT (account_id, scope) DO UPDATE SET enabled = EXCLUDED.enabled, turn = 0`,
    [a, scope, enabled]
  );
  await c.query('DELETE FROM assignment_rule_members WHERE account_id = $1 AND scope = $2', [a, scope]);
  for (const [m, weight] of shares) {
    await c.query(
      'INSERT INTO assignment_rule_members (account_id, scope, user_id, weight) VALUES ($1, $2, $3, $4)',
      [a, scope, m.userId, weight]
    );
  }
}

async function picks(scope: 'leads' | 'contacts', n: number): Promise<string[]> {
  const out: string[] = [];
  for (let i = 0; i < n; i++) {
    const { rows } = await c.query('SELECT pick_assignee($1, $2) AS id', [fx.A.accountId, scope]);
    out.push(rows[0].id);
  }
  return out;
}

describe('pick_assignee', () => {
  it('interleaves turns by share and skips viewers and 0 shares', () =>
    scratch(async () => {
      const { owner, admin, agent, viewer } = fx.A.members;
      await setRule('leads', true, [
        [owner, 2],
        [agent, 1],
        [admin, 0],
        [viewer, 5],
      ]);
      const o = owner.userId;
      const g = agent.userId;
      expect(await picks('leads', 6)).toEqual([o, g, o, o, g, o]);
    }));

  it('gives everyone but viewers an equal turn when no shares were set', () =>
    scratch(async () => {
      await setRule('contacts', true);
      const got = await picks('contacts', 6);
      const { owner, admin, agent, viewer } = fx.A.members;
      const expected = [owner, admin, agent].map((m) => m.userId).sort();
      expect(got.slice(0, 3).sort()).toEqual(expected);
      expect(got.slice(3)).toEqual(got.slice(0, 3));
      expect(got).not.toContain(viewer.userId);
    }));

  it('returns nobody when every share is 0, and only ever picks from its own workspace', () =>
    scratch(async () => {
      await setRule('leads', true, [[fx.A.members.agent, 0]]);
      expect(await picks('leads', 1)).toEqual([null]);
      await setRule('leads', true);
      const bMembers = Object.values(fx.B.members).map((m) => m.userId);
      for (const id of await picks('leads', 4)) expect(bMembers).not.toContain(id);
    }));

  it('can only be run by the service role', async () => {
    for (const m of Object.values(fx.A.members)) {
      const o = await asPrincipal(c, user(m), (cc) =>
        attempt(cc, 'SELECT pick_assignee($1, $2)', [fx.A.accountId, 'leads'])
      );
      expect(isBlocked(o), `${m.label}: ${describeOutcome(o)}`).toBe(true);
    }
    const o = await asPrincipal(c, { kind: 'service' }, (cc) =>
      attempt(cc, 'SELECT pick_assignee($1, $2)', [fx.A.accountId, 'leads'])
    );
    expect(o.status, describeOutcome(o)).toBe('ok');
  });
});

const insertLead = async (extra: Record<string, unknown> = {}) => {
  const row = {
    account_id: fx.A.accountId,
    leadgen_id: `${Math.floor(Math.random() * 1e15)}`,
    created_time: new Date().toISOString(),
    full_name: 'Rotation lead',
    ...extra,
  };
  const cols = Object.keys(row);
  const { rows } = await c.query(
    `INSERT INTO meta_leads (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')})
     RETURNING id, assigned_to`,
    Object.values(row)
  );
  return rows[0] as { id: string; assigned_to: string | null };
};

describe('assigning new leads', () => {
  it('assigns nobody while the rule is off', () =>
    scratch(async () => {
      await setRule('leads', false, [[fx.A.members.agent, 1]]);
      expect((await insertLead()).assigned_to).toBeNull();
    }));

  it('assigns Meta and manual leads, tells the assignee, and keeps an explicit choice', () =>
    scratch(async () => {
      const { owner, agent } = fx.A.members;
      await setRule('leads', true, [[agent, 1]]);

      const meta = await insertLead({ source: 'webhook' });
      expect(meta.assigned_to).toBe(agent.userId);
      const { rows: notes } = await c.query(
        "SELECT user_id, type, title, actor_user_id FROM notifications WHERE lead_id = $1",
        [meta.id]
      );
      expect(notes).toEqual([{ user_id: agent.userId, type: 'lead_assigned', title: 'Rotation lead', actor_user_id: null }]);

      const manual = await insertLead({ source: 'manual', leadgen_id: null, created_by: owner.userId });
      expect(manual.assigned_to).toBe(agent.userId);

      const chosen = await insertLead({ assigned_to: owner.userId });
      expect(chosen.assigned_to).toBe(owner.userId);
    }));

  it('leaves leads imported from history alone', () =>
    scratch(async () => {
      await setRule('leads', true, [[fx.A.members.agent, 1]]);
      expect((await insertLead({ source: 'backfill' })).assigned_to).toBeNull();
    }));

  it("doesn't notify someone about a lead they made themselves", () =>
    scratch(async () => {
      const { agent } = fx.A.members;
      await setRule('leads', true, [[agent, 1]]);
      const lead = await insertLead({ source: 'manual', leadgen_id: null, created_by: agent.userId });
      expect(lead.assigned_to).toBe(agent.userId);
      const { rows } = await c.query('SELECT 1 FROM notifications WHERE lead_id = $1', [lead.id]);
      expect(rows).toEqual([]);
    }));

  it("gives a contact the lead created the lead's owner", () =>
    scratch(async () => {
      const { admin, agent } = fx.A.members;
      await setRule('contacts', true, [[admin, 1]]);
      await setRule('leads', true, [[agent, 1]]);
      const { rows } = await c.query(
        `INSERT INTO contacts (account_id, user_id, phone, name) VALUES ($1, $2, '+919811100001', 'From a lead')
         RETURNING id, assigned_to`,
        [fx.A.accountId, fx.A.ownerId]
      );
      expect(rows[0].assigned_to).toBe(admin.userId);
      await insertLead({ contact_id: rows[0].id, contact_created: true });
      const after = await c.query('SELECT assigned_to FROM contacts WHERE id = $1', [rows[0].id]);
      expect(after.rows[0].assigned_to).toBe(agent.userId);
    }));
});

describe('contact owners', () => {
  const insertContact = async (phone: string, extra: Record<string, unknown> = {}) => {
    const row = { account_id: fx.A.accountId, user_id: fx.A.ownerId, phone, ...extra };
    const cols = Object.keys(row);
    return attempt(
      c,
      `INSERT INTO contacts (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')})
       RETURNING id, assigned_to`,
      Object.values(row)
    );
  };

  it('assigns new contacts in turn when the rule is on', () =>
    scratch(async () => {
      const { owner, agent } = fx.A.members;
      await setRule('contacts', true, [
        [owner, 1],
        [agent, 1],
      ]);
      const got: string[] = [];
      for (const phone of ['+919811100011', '+919811100012', '+919811100013', '+919811100014']) {
        const o = await insertContact(phone);
        if (o.status !== 'ok') throw new Error(describeOutcome(o));
        got.push(o.rows[0].assigned_to);
      }
      expect(new Set(got.slice(0, 2))).toEqual(new Set([owner.userId, agent.userId]));
      expect(got.slice(2)).toEqual(got.slice(0, 2));
    }));

  it('accepts only an owner, admin or agent of the same workspace', () =>
    scratch(async () => {
      for (const [m, ok] of [
        [fx.A.members.agent, true],
        [fx.A.members.viewer, false],
        [fx.B.members.owner, false],
      ] as const) {
        const o = await attempt(c, 'UPDATE contacts SET assigned_to = $1 WHERE id = $2', [
          m.userId,
          fx.A.ids.contacts,
        ]);
        expect(o.status === 'ok', `${m.label}: ${describeOutcome(o)}`).toBe(ok);
      }
    }));

  it('lets agents set an owner but not viewers', async () => {
    const set = (m: Member) =>
      asPrincipal(c, user(m), (cc) =>
        attempt(cc, 'UPDATE contacts SET assigned_to = $1 WHERE id = $2', [fx.A.members.agent.userId, fx.A.ids.contacts])
      );
    const asAgent = await set(fx.A.members.agent);
    expect(asAgent.status === 'ok' && asAgent.rowCount === 1, describeOutcome(asAgent)).toBe(true);
    const asViewer = await set(fx.A.members.viewer);
    expect(asViewer.status === 'error' || asViewer.rowCount === 0, describeOutcome(asViewer)).toBe(true);
  });

  it('filters the contacts page by owner', () =>
    scratch(async () => {
      const { agent } = fx.A.members;
      await c.query('UPDATE contacts SET assigned_to = $1 WHERE id = $2', [agent.userId, fx.A.ids.contacts]);
      const count = (assigned: string | null) =>
        asPrincipal(c, user(agent), async (cc) => {
          const { rows } = await cc.query(
            'SELECT (contact).id AS id FROM filter_contacts($1, NULL, NULL, 100, 0, $2)',
            ['all', assigned]
          );
          return rows.map((r) => r.id as string);
        });
      expect(await count('me')).toEqual([fx.A.ids.contacts]);
      expect(await count(agent.userId)).toEqual([fx.A.ids.contacts]);
      expect(await count('none')).not.toContain(fx.A.ids.contacts);
      expect(await count('bogus')).toEqual([]);
    }));
});

describe('website-form leads (0021)', () => {
  async function form(assignTo: string | null): Promise<string> {
    const settings = assignTo === null ? {} : { assign_to: assignTo };
    const { rows } = await c.query(
      `INSERT INTO forms (account_id, public_id, title, settings) VALUES ($1, $2, 'Enquiry', $3) RETURNING id`,
      [fx.A.accountId, `AssignTest${Math.random().toString(36).slice(2, 10)}`, JSON.stringify(settings)]
    );
    return rows[0].id as string;
  }
  const formLead = (formId: string) => insertLead({ source: 'website_form', leadgen_id: null, website_form_id: formId });

  it('go through the rotation unless their form says nobody', () =>
    scratch(async () => {
      const { agent } = fx.A.members;
      await setRule('leads', true, [[agent, 1]]);
      expect((await formLead(await form(null))).assigned_to).toBe(agent.userId);
      expect((await formLead(await form('auto'))).assigned_to).toBe(agent.userId);
      expect((await formLead(await form('none'))).assigned_to).toBeNull();
    }));

  it("only read the setting from the lead's own workspace's form", () =>
    scratch(async () => {
      const { agent } = fx.A.members;
      await setRule('leads', true, [[agent, 1]]);
      const { rows } = await c.query(
        `INSERT INTO forms (account_id, public_id, title, settings) VALUES ($1, 'AssignTestOtherWs01', 'Theirs', '{"assign_to":"none"}') RETURNING id`,
        [fx.B.accountId]
      );
      // A form id from workspace B can't switch off A's rotation.
      const lead = await c.query(
        `INSERT INTO meta_leads (account_id, source, website_form_id, created_time, full_name)
         VALUES ($1, 'website_form', $2, now(), 'Cross') RETURNING assigned_to`,
        [fx.A.accountId, rows[0].id]
      );
      expect(lead.rows[0].assigned_to).toBe(agent.userId);
    }));
});
