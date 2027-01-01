/** The property console reads the same platform functions as the events console, in the property database. */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import {
  acceptInvitation, activeImpersonation, audit, claimDueJobs, consoleCloseOrg, consoleCreateOrg, consoleEndSupport, consoleResendOwnerInvite, consoleRestoreOrg, consoleSetStatus, consoleStartSupport, consoleUpdateOrg,
  ensureWorkspaceJob, listConsoleAudit, listConsoleOrgs, listPlatformActivity, logActivity, platformActivityOrgs, platformActivityPeople,
} from '@rental/platform';
import { withTenant } from '@rental/platform-db';
import { publicOwnerPage } from './owner-leads';
import { publicListings } from './applications';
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
    { id: admin, name: 'Platform Owner', email: `padmin-${run}@example.test`, emailVerified: true },
    { id: `newowner-${run}`, name: 'New Owner', email: `newowner-${run}@example.test`, emailVerified: true },
    { id: `unverified-${run}`, name: 'Not Yet', email: `unverified-${run}@example.test` },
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

  it('manages a workspace: create for an existing account, edit, suspend, close and restore, all audited as platform', async () => {
    const base = { country: 'US', timezone: 'America/Chicago', currency: 'USD', locale: 'en-US', plan: 'growth' as const, status: 'trial' as const, verticals: ['property'] };
    await expect(consoleCreateOrg(db, staff, { ...base, name: 'Nope', slug: `nope-${run}`, ownerEmail: `newowner-${run}@example.test` })).rejects.toThrow(/platform owner/);
    await expect(consoleCreateOrg(db, admin, { ...base, name: 'Reserved', slug: 'console', ownerEmail: `newowner-${run}@example.test` })).rejects.toThrow(/reserved/);
    const { tenant: t, ownerId } = await consoleCreateOrg(db, admin, { ...base, name: 'Made By Console', slug: `made-${run}`, ownerEmail: `NewOwner-${run}@example.test` });
    expect(ownerId).toBe(`newowner-${run}`);
    const listed = (await listConsoleOrgs(db, admin)).find((o) => o.id === t.id);
    expect(listed?.ownerEmail).toBe(`newowner-${run}@example.test`);
    expect(listed?.users).toBe(1);

    await consoleUpdateOrg(db, admin, t.id, { name: 'Made By Console LLC', slug: `made2-${run}`, timezone: 'America/New_York', plan: 'scale', status: 'active' });
    await expect(consoleUpdateOrg(db, admin, t.id, { name: 'x', slug: `console-${run}`, timezone: 'UTC', plan: 'scale', status: 'active' })).rejects.toThrow(/taken/);
    expect((await consoleSetStatus(db, admin, t.id, 'suspended')).status).toBe('suspended');
    expect((await consoleSetStatus(db, admin, t.id, 'active')).status).toBe('active');
    await expect(consoleCloseOrg(db, admin, t.id, 'wrong')).rejects.toThrow(/exactly/);
    const closed = await consoleCloseOrg(db, admin, t.id, `made2-${run}`);
    expect(closed.status).toBe('closed');
    expect(closed.purgeAfter).toBeNull();
    await expect(consoleSetStatus(db, admin, t.id, 'active')).rejects.toThrow(/not found/);
    expect((await consoleRestoreOrg(db, admin, t.id)).status).toBe('active'); // back to what it was when closed (QA JG-03)
    const before = (await listConsoleAudit(db, admin, { tenantId: t.id })).length;
    await consoleUpdateOrg(db, admin, t.id, { name: 'Made By Console LLC', slug: `made2-${run}`, timezone: 'America/New_York', plan: 'scale', status: 'active' });
    expect((await listConsoleAudit(db, admin, { tenantId: t.id })).length).toBe(before); // nothing changed, no row (QA JG-04)

    const actions = (await listConsoleAudit(db, admin, { tenantId: t.id, platformOnly: true })).map((r) => r.action);
    expect(actions).toEqual(expect.arrayContaining(['tenant.created', 'platform.org_updated', 'platform.org_suspended', 'platform.org_reactivated', 'platform.org_closed', 'platform.org_restored']));
  });

  it('creates a workspace with an owner invitation when the owner has no confirmed login, and the invitation makes them owner', async () => {
    const base = { country: 'US', timezone: 'America/Chicago', currency: 'USD', locale: 'en-US', plan: 'growth' as const, status: 'trial' as const, verticals: ['property'] };
    const r = await consoleCreateOrg(db, admin, { ...base, name: 'Invited Realty', slug: `invited-${run}`, ownerEmail: `Brand-New-${run}@example.test`, ownerName: 'Brand New' });
    expect(r.ownerId).toBeNull();
    expect(r.inviteToken).toMatch(/^[A-Za-z0-9_-]{20,}$/);
    let listed = (await listConsoleOrgs(db, admin)).find((o) => o.id === r.tenant.id);
    expect(listed?.users).toBe(0);
    expect(listed?.ownerPending).toBe(true);
    expect(listed?.ownerEmail).toBe(`brand-new-${run}@example.test`);
    // Only the hash is stored.
    const [inv] = await owner.db.execute<{ role: string; token_sha256: string }>(sql`select role, token_sha256 from invitations where tenant_id = ${r.tenant.id}`);
    expect(inv?.role).toBe('owner');
    expect(inv?.token_sha256).not.toBe(r.inviteToken);
    // An unconfirmed login also gets the invitation instead of being added.
    const u = await consoleCreateOrg(db, admin, { ...base, name: 'Unconfirmed Realty', slug: `unconf-${run}`, ownerEmail: `unverified-${run}@example.test` });
    expect(u.ownerId).toBeNull();
    expect(u.inviteToken).toBeTruthy();
    // A lost link: a new one replaces it, and only the new one works (QA DR-PC-01).
    await expect(consoleResendOwnerInvite(db, staff, r.tenant.id)).rejects.toThrow(/platform owner/);
    const again = await consoleResendOwnerInvite(db, admin, r.tenant.id);
    expect(again.email).toBe(`brand-new-${run}@example.test`);
    expect(again.token).not.toBe(r.inviteToken);
    // The new owner signs up and accepts.
    const newId = `brandnew-${run}`;
    await owner.db.insert(schema.users).values({ id: newId, name: 'Brand New', email: `brand-new-${run}@example.test`, emailVerified: true });
    await expect(acceptInvitation(db, r.inviteToken!, { id: newId, email: `brand-new-${run}@example.test` })).rejects.toThrow(/not valid/);
    await acceptInvitation(db, again.token, { id: newId, email: `brand-new-${run}@example.test` });
    await expect(consoleResendOwnerInvite(db, admin, r.tenant.id)).rejects.toThrow(/already has an owner/);
    listed = (await listConsoleOrgs(db, admin)).find((o) => o.id === r.tenant.id);
    expect(listed?.users).toBe(1);
    expect(listed?.ownerPending).toBe(false);
    const [m] = await owner.db.execute<{ role: string }>(sql`select role from memberships where tenant_id = ${r.tenant.id} and user_id = ${newId}`);
    expect(m?.role).toBe('owner');
    await expect(acceptInvitation(db, again.token, { id: newId, email: `brand-new-${run}@example.test` })).rejects.toThrow(/already been used/);
  });

  it('opens and ends a support session for this sign-in only', async () => {
    await expect(consoleStartSupport(db, staff, tenantId, 'tok-staff', 'look', 'view')).rejects.toThrow(/platform owner/);
    await expect(consoleStartSupport(db, admin, tenantId, 'tok-a', 'x', 'view')).rejects.toThrow(/at least 3/);
    const mine = (await consoleCreateOrg(db, admin, { country: 'US', timezone: 'UTC', currency: 'USD', locale: 'en-US', plan: 'growth', status: 'trial', verticals: ['property'], name: 'Admin Own', slug: `adminown-${run}`, ownerEmail: `padmin-${run}@example.test` }));
    await expect(consoleStartSupport(db, admin, mine.tenant.id, 'tok-a', 'Checking', 'view')).rejects.toThrow(/on this workspace/);
    await consoleStartSupport(db, admin, tenantId, 'tok-a', 'Checking a lease', 'fix');
    expect((await activeImpersonation(db, admin, 'tok-a', tenantId))?.mode).toBe('fix');
    expect(await activeImpersonation(db, admin, 'tok-other', tenantId)).toBeNull();
    await consoleEndSupport(db, admin, 'tok-a');
    expect(await activeImpersonation(db, admin, 'tok-a', tenantId)).toBeNull();
    const actions = (await listConsoleAudit(db, admin, { tenantId, platformOnly: true })).map((r) => r.action);
    expect(actions).toEqual(expect.arrayContaining(['platform.fix_session_started', 'platform.impersonation_ended']));
  });

  it('runs no background jobs for a suspended or closed workspace, and runs them again once it reopens (QA QM-PC2-01)', async () => {
    const job = `console_test_${run}`;
    const past = new Date(Date.now() + 60_000);
    await ensureWorkspaceJob(owner.db, tenantId, job, 3600);
    await consoleSetStatus(db, admin, tenantId, 'suspended');
    expect(await claimDueJobs(owner.db, { job, now: past })).toHaveLength(0);
    await consoleSetStatus(db, admin, tenantId, 'active');
    expect(await publicListings(db, `console-${run}`)).not.toBeNull();
    await consoleCloseOrg(db, admin, tenantId, `console-${run}`);
    expect(await claimDueJobs(owner.db, { job, now: past })).toHaveLength(0);
    // A closed business shows no public pages and takes no inquiries (QA AM-01).
    expect(await publicListings(db, `console-${run}`)).toBeNull();
    expect(await publicOwnerPage(db, `console-${run}`)).toBeNull();
    await consoleRestoreOrg(db, admin, tenantId);
    expect(await publicListings(db, `console-${run}`)).not.toBeNull();
    const due = await claimDueJobs(owner.db, { job, now: past });
    expect(due.map((d) => d.tenantId)).toEqual([tenantId]);
    expect(await claimDueJobs(owner.db, { job, now: past })).toHaveLength(0);
  });
});
