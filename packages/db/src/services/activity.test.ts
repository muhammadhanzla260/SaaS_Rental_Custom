/**
 * Platform activity log (0069) against the real local database, as the restricted runtime role.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import '../../scripts/env';
import { createDb, withTenant } from '../client';
import { users } from '../schema';
import { audit } from './audit';
import { listPlatformActivity, logActivity, platformActivityIssues, platformActivityOrgs, platformActivityPeople } from './activity';
import { createWorkspace, type Tenant } from './organizations';

const app = createDb(process.env.DATABASE_URL!, { max: 4 });
const owner = createDb(process.env.DATABASE_URL_OWNER!, { max: 2 });
const db = app.db;
const run = randomUUID().slice(0, 8);

let admin: string;
let alice: string;
let mallory: string;
let tenantA: Tenant;
let tenantB: Tenant;

async function makeUser(label: string, platformAdmin = false) {
  const id = `test-${label}-${run}`;
  await owner.db.insert(users).values({ id, name: `${label} ${run}`, email: `${label}-${run}@example.test`, isPlatformAdmin: platformAdmin });
  return id;
}

beforeAll(async () => {
  admin = await makeUser('act-admin', true);
  alice = await makeUser('act-alice');
  mallory = await makeUser('act-mallory');
  tenantA = await createWorkspace(db, { userId: alice }, { name: 'Act A', slug: `act-a-${run}`, country: 'US' });
  tenantB = await createWorkspace(db, { userId: mallory }, { name: 'Act B', slug: `act-b-${run}`, country: 'US' });
});

afterAll(async () => {
  await app.client.end();
  await owner.client.end();
});

describe('activity log', () => {
  it('writes batches and trims oversized text; bad rows never break the batch', async () => {
    const n = await logActivity(db, [
      { tenantId: tenantA.id, userId: alice, sessionKey: 's1', kind: 'page', name: 'Opened page', path: '/x/orders', durationMs: 1200, ip: '203.0.113.9' },
      { tenantId: tenantA.id, userId: alice, sessionKey: 's1', kind: 'action', name: 'Save product', outcome: 'ok', message: 'Product saved.', durationMs: 85 },
      { tenantId: tenantA.id, userId: alice, sessionKey: 's1', kind: 'action', name: 'Save product', outcome: 'fail', message: 'Some fields need attention.', meta: { fields: ['name'] } },
      { tenantId: tenantA.id, userId: alice, sessionKey: 's1', kind: 'error', name: 'Server error', outcome: 'error', message: 'boom Reference: RH-AAAA', reference: 'RH-AAAA' },
      { tenantId: tenantA.id, userId: alice, kind: 'click', name: 'x'.repeat(500), ip: 'not-an-ip' },
      { userId: alice, kind: 'auth', name: 'Signed in', outcome: 'ok' },
      { tenantId: randomUUID(), userId: alice, kind: 'page', name: 'Unknown workspace is dropped' },
      { tenantId: tenantB.id, userId: mallory, kind: 'page', name: 'Other workspace' },
    ]);
    expect(n).toBe(7);
  });

  it('the app role cannot read or write the table directly', async () => {
    await expect(db.execute(sql`select count(*) from activity_events`)).rejects.toThrow();
    await expect(db.execute(sql`insert into activity_events (kind, name) values ('page', 'sneaky')`)).rejects.toThrow();
  });

  it('only the platform owner can read it', async () => {
    await expect(listPlatformActivity(db, alice, { tenantId: tenantA.id })).rejects.toThrow();
    await expect(platformActivityPeople(db, alice, tenantA.id, new Date(0))).rejects.toThrow();
    await expect(platformActivityIssues(db, alice, tenantA.id, new Date(0))).rejects.toThrow();
    await expect(platformActivityOrgs(db, alice, new Date(0))).rejects.toThrow();
  });

  it('one timeline per workspace: its events, its members sign-ins, data changes; never another workspace', async () => {
    await withTenant(db, tenantA.id, (tx) => audit(tx, tenantA.id, { type: 'user', userId: alice }, { type: 'product', id: randomUUID() }, 'product.created', { name: 'Castle' }));
    const rows = await listPlatformActivity(db, admin, { tenantId: tenantA.id });
    const names = rows.map((r) => r.name);
    expect(names).toContain('Save product');
    expect(names).toContain('Signed in'); // no workspace on the row, but alice is a member
    expect(names).toContain('product.created');
    expect(names).not.toContain('Other workspace');
    expect(rows.find((r) => r.name === 'Save product' && r.outcome === 'ok')?.userName).toBe(`act-alice ${run}`);
    expect(rows.find((r) => r.kind === 'click')!.name.length).toBe(200);
    // No duration stays no duration (not 0: GREATEST ignores NULL).
    expect(rows.find((r) => r.kind === 'click')!.durationMs).toBeNull();
    expect(rows.find((r) => r.kind === 'page' && r.path === '/x/orders')!.durationMs).toBe(1200);
    expect(rows.find((r) => r.kind === 'page' && r.path === '/x/orders')?.ip).toBe('203.0.113.9');
    // Newest first.
    expect(rows.map((r) => r.at.getTime())).toEqual([...rows.map((r) => r.at.getTime())].sort((a, b) => b - a));
  });

  it('filters: problems only, kinds, person, text search', async () => {
    const issues = await listPlatformActivity(db, admin, { tenantId: tenantA.id, issuesOnly: true });
    expect(issues.length).toBe(2);
    expect(issues.every((r) => r.outcome === 'fail' || r.outcome === 'error')).toBe(true);
    const pages = await listPlatformActivity(db, admin, { tenantId: tenantA.id, kinds: ['page'] });
    expect(pages.every((r) => r.kind === 'page')).toBe(true);
    expect((await listPlatformActivity(db, admin, { tenantId: tenantA.id, userId: mallory })).length).toBe(0);
    expect((await listPlatformActivity(db, admin, { tenantId: tenantA.id, q: 'RH-AAAA' })).map((r) => r.kind)).toEqual(['error']);
    const old = await listPlatformActivity(db, admin, { tenantId: tenantA.id, before: new Date(Date.now() - 3_600_000) });
    expect(old.length).toBe(0);
  });

  it('people, grouped issues and per-workspace totals', async () => {
    const people = await platformActivityPeople(db, admin, tenantA.id, new Date(Date.now() - 3_600_000));
    const a = people.find((p) => p.userId === alice)!;
    expect(a).toMatchObject({ member: true, role: 'owner', pages: 1, actionsOk: 1, actionsFailed: 1, errors: 1, sessions: 1 });
    const issues = await platformActivityIssues(db, admin, tenantA.id, new Date(Date.now() - 3_600_000));
    expect(issues.map((i) => i.name).sort()).toEqual(['Save product', 'Server error']);
    expect(issues.find((i) => i.kind === 'error')).toMatchObject({ message: 'boom Reference: ...', lastReference: 'RH-AAAA', hits: 1 });
    const orgs = await platformActivityOrgs(db, admin, new Date(Date.now() - 3_600_000));
    expect(orgs.find((o) => o.tenantId === tenantA.id)).toMatchObject({ issues: 2, errors: 1, people: 1 });
  });

  it('the organization list counts members sign-in problems (no workspace on the row) and data changes too (0071)', async () => {
    const since = new Date(Date.now() - 3_600_000);
    const before = (await platformActivityOrgs(db, admin, since)).find((o) => o.tenantId === tenantA.id)!;
    await logActivity(db, [{ userId: alice, kind: 'auth', name: 'Sign-in failed', outcome: 'fail', message: 'Invalid email or password' }]);
    const after = (await platformActivityOrgs(db, admin, since)).find((o) => o.tenantId === tenantA.id)!;
    expect(after.issues).toBe(before.issues + 1);
    expect(after.events).toBe(before.events + 1);
    // Mallory's workspace does not get Alice's sign-in.
    const b = (await platformActivityOrgs(db, admin, since)).find((o) => o.tenantId === tenantB.id)!;
    expect(b.issues).toBe(0);
  });
});
