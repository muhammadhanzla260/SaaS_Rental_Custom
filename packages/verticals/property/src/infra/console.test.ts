/** The property console reads the same platform functions as the events console, in the property database. */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { audit, listConsoleAudit, listConsoleOrgs, listPlatformActivity, logActivity, platformActivityOrgs, platformActivityPeople } from '@rental/platform';
import { withTenant } from '@rental/platform-db';
import { schema, setupWorkspace, testDb } from '../testing';

const app = testDb(process.env.DATABASE_URL!, { max: 2 });
const owner = testDb(process.env.DATABASE_URL_OWNER!, { max: 1 });
const db = app.db;
const run = randomUUID().slice(0, 8);
const staff = `staff-${run}`;
const admin = `padmin-${run}`;
let tenantId = '';

beforeAll(async () => {
  await owner.db.insert(schema.users).values([
    { id: staff, name: 'Staff Person', email: `staff-${run}@example.test` },
    { id: admin, name: 'Platform Owner', email: `padmin-${run}@example.test` },
  ]);
  await owner.db.execute(sql`update public.users set is_platform_admin = true where id = ${admin}`);
  tenantId = (await setupWorkspace(db, { userId: staff }, {
    slug: `console-${run}`, name: 'Console Test Realty', verticals: ['property'],
    location: { name: 'San Antonio', code: 'SAT', address: { line1: '1 Main', city: 'San Antonio', country: 'US', lat: 29.42, lng: -98.49 } },
  } as Parameters<typeof setupWorkspace>[2])).id;
});

afterAll(async () => {
  await app.client.end();
  await owner.client.end();
});

describe('property console', () => {
  it('lists the workspace for a platform admin and refuses anyone else', async () => {
    const orgs = await listConsoleOrgs(db, admin);
    const mine = orgs.find((o) => o.id === tenantId);
    expect(mine?.name).toBe('Console Test Realty');
    expect(mine?.ownerEmail).toBe(`staff-${run}@example.test`);
    await expect(listConsoleOrgs(db, staff)).rejects.toThrow();
  });

  it('shows logged activity and data changes on one timeline', async () => {
    const written = await logActivity(db, [
      { tenantId, userId: staff, kind: 'page', name: 'Opened Leasing', path: '/console-test/leasing' },
      { tenantId, userId: staff, kind: 'action', name: 'Send packet', outcome: 'fail', message: 'Choose a signer' },
    ]);
    expect(written).toBe(2);
    await withTenant(db, tenantId, (tx) => audit(tx, tenantId, { type: 'user', userId: staff }, { type: 'lease', id: tenantId }, 'lease.created', { rent: 1 }));

    const rows = await listPlatformActivity(db, admin, { tenantId, limit: 50 });
    expect(rows.map((r) => r.name)).toEqual(expect.arrayContaining(['Opened Leasing', 'Send packet', 'lease.created']));
    const people = await platformActivityPeople(db, admin, tenantId, new Date(Date.now() - 3_600_000));
    expect(people.find((p) => p.userId === staff)?.actionsFailed).toBe(1);
    const stats = await platformActivityOrgs(db, admin, new Date(Date.now() - 3_600_000));
    expect(stats.find((s) => s.tenantId === tenantId)?.issues).toBeGreaterThanOrEqual(1);

    const auditRows = await listConsoleAudit(db, admin, { tenantId });
    expect(auditRows.some((r) => r.action === 'lease.created' && r.actorName === 'Staff Person')).toBe(true);
    await expect(listPlatformActivity(db, staff, { tenantId })).rejects.toThrow();
  });

  it('never breaks the caller when a write fails', async () => {
    expect(await logActivity(db, [{ tenantId, userId: staff, kind: 'nonsense' as 'page', name: 'x' }])).toBe(0);
  });
});
