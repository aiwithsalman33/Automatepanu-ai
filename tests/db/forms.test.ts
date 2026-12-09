/**
 * Forms (0020): what plain RLS isolation doesn't cover.
 *
 *   * A response (and its files) always belongs to its form's account:
 *     a row naming account B for a form of account A is refused, even
 *     for the service role the public submit route uses.
 *   * forms.response_count / last_response_at follow the responses with
 *     status 'new', also when an agent marks one as spam.
 *   * Members cannot set the counters, or any response column but status.
 *   * meta_leads accepts source 'website_form' without a leadgen_id, one
 *     lead per response, and counts it as a lead in filter_contacts().
 *   * 0022: a response links only to a conversation of its own account,
 *     and only the service role sets that link.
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
const SNAPSHOT = JSON.stringify({ sections: [] });

beforeAll(async () => {
  c = await openTestTransaction();
  fx = await seedFixture(c);
});

afterAll(async () => {
  await closeTestTransaction(c);
});

async function newForm(accountId: string): Promise<string> {
  const { rows } = await c.query(
    `INSERT INTO forms (account_id, public_id, title) VALUES ($1, $2, 'Counter test') RETURNING id`,
    [accountId, `t${Math.random().toString(36).slice(2, 14).padEnd(12, 'x')}`]
  );
  return rows[0].id;
}

async function counters(formId: string) {
  const { rows } = await c.query('SELECT response_count, last_response_at FROM forms WHERE id = $1', [formId]);
  return rows[0] as { response_count: number; last_response_at: Date | null };
}

describe('response account guard', () => {
  it('refuses a response whose account is not the form account (service role too)', async () => {
    const o = await asPrincipal(c, service, (cc) =>
      attempt(
        cc,
        `INSERT INTO form_responses (account_id, form_id, form_version, schema_snapshot) VALUES ($1, $2, 1, $3)`,
        [fx.B.accountId, fx.A.ids.forms, SNAPSHOT]
      )
    );
    expect(o.status === 'error' && o.code === '23514', describeOutcome(o)).toBe(true);
  });

  it('refuses a file whose account is not the response account', async () => {
    const o = await asPrincipal(c, service, (cc) =>
      attempt(
        cc,
        `INSERT INTO form_response_files (account_id, response_id, field_id, storage_path, file_name, mime, size_bytes)
         VALUES ($1, $2, 'f1', $3, 'a.pdf', 'application/pdf', 1)`,
        [fx.B.accountId, fx.A.ids.form_responses, `account-${fx.B.accountId}/forms/a.pdf`]
      )
    );
    expect(o.status === 'error' && o.code === '23514', describeOutcome(o)).toBe(true);
  });

  it("refuses a file stored outside its account's prefix", async () => {
    const o = await asPrincipal(c, service, (cc) =>
      attempt(
        cc,
        `INSERT INTO form_response_files (account_id, response_id, field_id, storage_path, file_name, mime, size_bytes)
         VALUES ($1, $2, 'f1', $3, 'a.pdf', 'application/pdf', 1)`,
        [fx.A.accountId, fx.A.ids.form_responses, `account-${fx.B.accountId}/forms/a.pdf`]
      )
    );
    expect(o.status === 'error' && o.code === '23514', describeOutcome(o)).toBe(true);
  });
});

describe('conversation link (0022)', () => {
  it('the service role links a response to a chat of its own account', async () => {
    const o = await asPrincipal(c, service, (cc) =>
      attempt(cc, 'UPDATE form_responses SET conversation_id = $2, whatsapp_linked_at = now() WHERE id = $1 RETURNING id', [
        fx.A.ids.form_responses,
        fx.A.ids.conversations,
      ])
    );
    expect(o.status === 'ok' && o.rowCount, describeOutcome(o)).toBe(1);
  });

  it("refuses another account's conversation, even for the service role", async () => {
    const o = await asPrincipal(c, service, (cc) =>
      attempt(cc, 'UPDATE form_responses SET conversation_id = $2 WHERE id = $1', [fx.A.ids.form_responses, fx.B.ids.conversations])
    );
    expect(o.status === 'error' && o.code === '23514', describeOutcome(o)).toBe(true);
  });

  it('members cannot set the link themselves', async () => {
    const o = await asPrincipal(c, user(fx.A.members.owner), (cc) =>
      attempt(cc, 'UPDATE form_responses SET conversation_id = NULL WHERE id = $1', [fx.A.ids.form_responses])
    );
    expect(o.status === 'error' && o.code === PRIVILEGE_ERROR, describeOutcome(o)).toBe(true);
  });
});

describe('response counter', () => {
  it('counts new responses, drops spam, and follows deletes', async () => {
    const formId = await newForm(fx.A.accountId);
    const insert = (status: string, at: string) =>
      c.query(
        `INSERT INTO form_responses (account_id, form_id, form_version, schema_snapshot, status, submitted_at)
         VALUES ($1, $2, 1, $3, $4, $5) RETURNING id`,
        [fx.A.accountId, formId, SNAPSHOT, status, at]
      );
    const first = (await insert('new', '2026-12-01T10:00:00Z')).rows[0].id;
    const second = (await insert('new', '2026-12-02T10:00:00Z')).rows[0].id;
    await insert('spam', '2026-12-03T10:00:00Z');
    const now = await counters(formId);
    expect(now.response_count).toBe(2);
    expect(now.last_response_at?.toISOString()).toBe('2026-12-02T10:00:00.000Z');

    // An agent marks the latest one as spam: count and last response fall back.
    // asPrincipal rolls its writes back, so read the counters inside it.
    const afterSpam = await asPrincipal(c, user(fx.A.members.agent), async (cc) => {
      const o = await attempt(cc, `UPDATE form_responses SET status = 'spam' WHERE id = $1`, [second]);
      expect(isPermitted(o), describeOutcome(o)).toBe(true);
      await cc.query('RESET ROLE');
      return counters(formId);
    });
    expect(afterSpam.response_count).toBe(1);
    expect(afterSpam.last_response_at?.toISOString()).toBe('2026-12-01T10:00:00.000Z');

    await c.query(`UPDATE form_responses SET status = 'spam' WHERE id = $1`, [second]);
    await c.query('DELETE FROM form_responses WHERE id = $1', [first]);
    const end = await counters(formId);
    expect(end.response_count).toBe(0);
    expect(end.last_response_at).toBeNull();
  });
});

describe('column grants', () => {
  it('an admin cannot set the response counter by hand', async () => {
    const o = await asPrincipal(c, user(fx.A.members.admin), (cc) =>
      attempt(cc, 'UPDATE forms SET response_count = 999 WHERE id = $1', [fx.A.ids.forms])
    );
    expect(o.status === 'error' && o.code === PRIVILEGE_ERROR, describeOutcome(o)).toBe(true);
  });

  it('an admin cannot change the public id of a live link', async () => {
    const o = await asPrincipal(c, user(fx.A.members.admin), (cc) =>
      attempt(cc, `UPDATE forms SET public_id = 'abcdefghijklmn' WHERE id = $1`, [fx.A.ids.forms])
    );
    expect(o.status === 'error' && o.code === PRIVILEGE_ERROR, describeOutcome(o)).toBe(true);
  });

  it.each(['answers', 'phone', 'contact_id', 'account_id'])(
    'an owner cannot rewrite form_responses.%s',
    async (column) => {
      const o = await asPrincipal(c, user(fx.A.members.owner), (cc) =>
        attempt(cc, `UPDATE form_responses SET ${column} = ${column} WHERE id = $1`, [fx.A.ids.form_responses])
      );
      expect(o.status === 'error' && o.code === PRIVILEGE_ERROR, describeOutcome(o)).toBe(true);
    }
  );

  it('a viewer cannot mark a response as spam', async () => {
    const o = await asPrincipal(c, user(fx.A.members.viewer), (cc) =>
      attempt(cc, `UPDATE form_responses SET status = 'spam' WHERE id = $1 RETURNING id`, [fx.A.ids.form_responses])
    );
    expect(o.status === 'ok' && o.rowCount, describeOutcome(o)).toBe(0);
  });
});

describe('website form leads', () => {
  // Kept for the tests below (asPrincipal would roll it back).
  beforeAll(async () => {
    await c.query(
      `INSERT INTO meta_leads (account_id, source, created_time, full_name, phone, contact_id,
                               form_response_id, website_form_id)
       VALUES ($1, 'website_form', now(), 'Form lead', '+919811111111', $2, $3, $4)`,
      [fx.A.accountId, fx.A.ids.contacts, fx.A.ids.form_responses, fx.A.ids.forms]
    );
  });

  it('the service role stores a website_form lead without a leadgen_id', async () => {
    const formId = await newForm(fx.A.accountId);
    const { rows } = await c.query(
      `INSERT INTO form_responses (account_id, form_id, form_version, schema_snapshot) VALUES ($1, $2, 1, $3) RETURNING id`,
      [fx.A.accountId, formId, SNAPSHOT]
    );
    const o = await asPrincipal(c, service, (cc) =>
      attempt(
        cc,
        `INSERT INTO meta_leads (account_id, source, created_time, form_response_id, website_form_id)
         VALUES ($1, 'website_form', now(), $2, $3)`,
        [fx.A.accountId, rows[0].id, formId]
      )
    );
    expect(o.status === 'ok' && o.rowCount, describeOutcome(o)).toBe(1);
  });

  it('allows only one lead per response', async () => {
    const o = await asPrincipal(c, service, (cc) =>
      attempt(
        cc,
        `INSERT INTO meta_leads (account_id, source, created_time, form_response_id)
         VALUES ($1, 'website_form', now(), $2)`,
        [fx.A.accountId, fx.A.ids.form_responses]
      )
    );
    expect(o.status === 'error' && o.code === '23505', describeOutcome(o)).toBe(true);
  });

  it('still requires a leadgen_id for Meta sources', async () => {
    const o = await asPrincipal(c, service, (cc) =>
      attempt(cc, `INSERT INTO meta_leads (account_id, source, created_time) VALUES ($1, 'webhook', now())`, [
        fx.A.accountId,
      ])
    );
    expect(o.status === 'error' && o.code === '23514', describeOutcome(o)).toBe(true);
  });

  it('the linked contact counts as a lead in filter_contacts()', async () => {
    const o = await asPrincipal(c, user(fx.A.members.viewer), (cc) =>
      attempt(cc, `SELECT (contact).id AS id FROM filter_contacts('leads', NULL, NULL, 500, 0)`)
    );
    expect(o.status === 'ok' && o.rows.map((r) => r.id)).toContain(fx.A.ids.contacts);
  });
});

describe('deleting responses', () => {
  /** A response with a file and a lead, kept outside asPrincipal so the tests below can delete it. */
  async function responseWithFileAndLead() {
    const formId = await newForm(fx.A.accountId);
    const { rows } = await c.query(
      `INSERT INTO form_responses (account_id, form_id, form_version, schema_snapshot) VALUES ($1, $2, 1, $3) RETURNING id`,
      [fx.A.accountId, formId, SNAPSHOT]
    );
    const responseId: string = rows[0].id;
    await c.query(
      `INSERT INTO form_response_files (account_id, response_id, field_id, storage_path, file_name, mime, size_bytes)
       VALUES ($1, $2, 'cv', $3, 'cv.pdf', 'application/pdf', 1)`,
      [fx.A.accountId, responseId, `account-${fx.A.accountId}/forms/${responseId}/cv.pdf`]
    );
    const lead = await c.query(
      `INSERT INTO meta_leads (account_id, source, created_time, form_response_id, website_form_id)
       VALUES ($1, 'website_form', now(), $2, $3) RETURNING id`,
      [fx.A.accountId, responseId, formId]
    );
    return { responseId, leadId: lead.rows[0].id as string };
  }

  it.each(['agent', 'viewer'])('the %s role cannot delete a response', async (role) => {
    const { responseId } = await responseWithFileAndLead();
    const o = await asPrincipal(c, user(fx.A.members[role]), (cc) =>
      attempt(cc, 'DELETE FROM form_responses WHERE id = $1 RETURNING id', [responseId])
    );
    expect(o.status === 'ok' && o.rowCount, describeOutcome(o)).toBe(0);
  });

  it("the owner of another workspace cannot delete it", async () => {
    const { responseId } = await responseWithFileAndLead();
    const o = await asPrincipal(c, user(fx.B.members.owner), (cc) =>
      attempt(cc, 'DELETE FROM form_responses WHERE id = $1 RETURNING id', [responseId])
    );
    expect(o.status === 'ok' && o.rowCount, describeOutcome(o)).toBe(0);
  });

  it('an admin deletes it for good: its file rows go, the lead stays unlinked', async () => {
    const { responseId, leadId } = await responseWithFileAndLead();
    const after = await asPrincipal(c, user(fx.A.members.admin), async (cc) => {
      const o = await attempt(cc, 'DELETE FROM form_responses WHERE id = $1 RETURNING id', [responseId]);
      expect(o.status === 'ok' && o.rowCount, describeOutcome(o)).toBe(1);
      await cc.query('RESET ROLE');
      const files = await cc.query('SELECT count(*)::int AS n FROM form_response_files WHERE response_id = $1', [responseId]);
      const lead = await cc.query('SELECT form_response_id FROM meta_leads WHERE id = $1', [leadId]);
      const queued = await cc.query('SELECT storage_path FROM form_file_purges WHERE storage_path LIKE $1', [`%/${responseId}/%`]);
      return {
        files: files.rows[0].n as number,
        lead: lead.rows[0] as { form_response_id: string | null } | undefined,
        queued: queued.rows.map((r) => r.storage_path as string),
      };
    });
    expect(after.files).toBe(0);
    expect(after.lead).toEqual({ form_response_id: null });
    // The stored file is queued for the forms cron to remove.
    expect(after.queued).toEqual([`account-${fx.A.accountId}/forms/${responseId}/cv.pdf`]);
  });

  it('members of the workspace can read file rows; others cannot', async () => {
    const { responseId } = await responseWithFileAndLead();
    const mine = await asPrincipal(c, user(fx.A.members.viewer), (cc) =>
      attempt(cc, 'SELECT id FROM form_response_files WHERE response_id = $1', [responseId])
    );
    expect(mine.status === 'ok' && mine.rowCount, describeOutcome(mine)).toBe(1);
    const theirs = await asPrincipal(c, user(fx.B.members.owner), (cc) =>
      attempt(cc, 'SELECT id FROM form_response_files WHERE response_id = $1', [responseId])
    );
    expect(theirs.status === 'ok' && theirs.rowCount, describeOutcome(theirs)).toBe(0);
  });
});

describe("deleting a person's data", () => {
  it('deleting a contact deletes the responses it sent and queues their files', async () => {
    const formId = await newForm(fx.A.accountId);
    const contact = await c.query(
      `INSERT INTO contacts (account_id, user_id, phone, name) VALUES ($1, $2, '+919822222222', 'Erase me') RETURNING id`,
      [fx.A.accountId, fx.A.members.owner.userId]
    );
    const contactId: string = contact.rows[0].id;
    const response = await c.query(
      `INSERT INTO form_responses (account_id, form_id, form_version, schema_snapshot, contact_id, name, phone)
       VALUES ($1, $2, 1, $3, $4, 'Erase me', '+919822222222') RETURNING id`,
      [fx.A.accountId, formId, SNAPSHOT, contactId]
    );
    const responseId: string = response.rows[0].id;
    const path = `account-${fx.A.accountId}/forms/${responseId}/id.pdf`;
    await c.query(
      `INSERT INTO form_response_files (account_id, response_id, field_id, storage_path, file_name, mime, size_bytes)
       VALUES ($1, $2, 'id', $3, 'id.pdf', 'application/pdf', 1)`,
      [fx.A.accountId, responseId, path]
    );

    const after = await asPrincipal(c, user(fx.A.members.admin), async (cc) => {
      const o = await attempt(cc, 'DELETE FROM contacts WHERE id = $1 RETURNING id', [contactId]);
      expect(o.status === 'ok' && o.rowCount, describeOutcome(o)).toBe(1);
      await cc.query('RESET ROLE');
      const responses = await cc.query('SELECT count(*)::int AS n FROM form_responses WHERE id = $1', [responseId]);
      const queued = await cc.query('SELECT account_id FROM form_file_purges WHERE storage_path = $1', [path]);
      return { responses: responses.rows[0].n as number, queued: queued.rows };
    });
    expect(after.responses).toBe(0);
    expect(after.queued).toEqual([{ account_id: fx.A.accountId }]);
  });

  it('members cannot read or empty the purge queue', async () => {
    await c.query(`INSERT INTO form_file_purges (account_id, storage_path) VALUES ($1, $2)`, [
      fx.A.accountId,
      `account-${fx.A.accountId}/forms/x/q.pdf`,
    ]);
    for (const role of ['owner', 'admin'] as const) {
      const read = await asPrincipal(c, user(fx.A.members[role]), (cc) => attempt(cc, 'SELECT id FROM form_file_purges'));
      expect(read.status === 'error' && read.code === PRIVILEGE_ERROR, describeOutcome(read)).toBe(true);
      const del = await asPrincipal(c, user(fx.A.members[role]), (cc) => attempt(cc, 'DELETE FROM form_file_purges'));
      expect(del.status === 'error' && del.code === PRIVILEGE_ERROR, describeOutcome(del)).toBe(true);
    }
  });
});
