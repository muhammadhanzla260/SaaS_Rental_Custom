/**
 * C0 platform foundations, against the real database as the restricted app role:
 * app-role timeouts, currency on money rows, the shared order header, outbox, one job per workspace,
 * approvals inbox, and settings/rules with draft and publish.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { customerSchema, orderSchema, parsePreferences, productSchema, can } from '@rental/core';
import { defineEvent, evaluateRules, resolveSetting, SettingsRegistry, type Rule } from '@rental/kernel';
import '@rental/platform-db/env';
import { createDb, withTenant } from '../client';
import { tenants, users } from '../schema';
import { appendEvent, cancelApproval, claimDueJobs, clearSubscribers, countPendingApprovals, decideApproval, ensureWorkspaceJob, listApprovals, loadPublishedRules, loadSettingLayers, publishRule, publishSettingDrafts, relayOutbox, requestApproval, runDueJobs, saveRuleDraft, saveSettingDraft, subscribe } from '@rental/platform';
import { createProduct } from './catalog';
import { createCustomer } from './customers';
import { listLocations } from './locations';
import { createOrder } from './orders';
import { setupOrganization } from './organizations';

const app = createDb(process.env.DATABASE_URL!, { max: 6 });
const owner = createDb(process.env.DATABASE_URL_OWNER!, { max: 3 });
const db = app.db;
const run = randomUUID().slice(0, 8);
const ownerUser = { type: 'user' as const, userId: `c0-owner-${run}` };
const managerUser = `c0-mgr-${run}`;
let tenantId = '';
let otherTenantId = '';
let locationId = '';
let orderId = '';

/** Drizzle wraps database errors ("Failed query …"); the database's own message is in `cause`. */
async function rejectsWith(p: Promise<unknown>, re: RegExp) {
  const e = await p.then(() => null, (x: unknown) => x as Error & { cause?: Error });
  expect(e, 'expected a rejection').not.toBeNull();
  expect(`${e!.message} ${e!.cause?.message ?? ''}`).toMatch(re);
}

const Ping = defineEvent('platform.Ping.v1', { schema: z.object({ n: z.number().int() }), description: 'Test event' });

beforeAll(async () => {
  await owner.db.insert(users).values([
    { id: ownerUser.userId, name: 'C0 Owner', email: `c0-owner-${run}@example.test` },
    { id: managerUser, name: 'C0 Manager', email: `c0-mgr-${run}@example.test` },
  ]);
  const t = await setupOrganization(db, { userId: ownerUser.userId }, {
    slug: `c0-${run}`,
    name: 'C0 Cars',
    country: 'AE',
    location: { name: 'Dubai Marina', code: 'DXB', address: { line1: 'Marina Walk', city: 'Dubai', country: 'AE', lat: 25.08, lng: 55.14 } },
  });
  tenantId = t.id;
  const other = await setupOrganization(db, { userId: ownerUser.userId }, {
    slug: `c0b-${run}`,
    name: 'C0 Other',
    location: { name: 'Austin', code: 'AUS', address: { line1: '1 Main', city: 'Austin', country: 'US', lat: 30.27, lng: -97.74 } },
  });
  otherTenantId = other.id;
  locationId = (await listLocations(db, tenantId))[0]!.id;
  // An Omani-rial workspace would be OMR; here we force OMR to prove currency is copied from the workspace.
  await owner.db.execute(sql`update tenants set currency = 'OMR' where id = ${tenantId}`);
  const customerId = (await createCustomer(db, tenantId, ownerUser, customerSchema.parse({ firstName: 'Aisha', lastName: 'Rahman', email: `aisha-${run}@example.test`, address: { country: 'AE' } }))).id;
  const productId = (await createProduct(db, tenantId, ownerUser, productSchema.parse({ name: 'Test item', priceStaffed: 100, inventory: { [locationId]: { owned: 5 } } }))).id;
  const start = new Date(Date.UTC(2027, 0, 10, 8));
  const o = await createOrder(
    db,
    tenantId,
    ownerUser,
    orderSchema.parse({ customerId, locationId, startsAt: start, endsAt: new Date(start.getTime() + 4 * 3600_000), eventAddress: { line1: 'JBR', city: 'Dubai', country: 'AE' }, lines: [{ productId, quantity: 1, serviceMode: 'staffed' }] }),
    parsePreferences({}),
  );
  orderId = o.id;
});

afterAll(async () => {
  clearSubscribers();
  for (const id of [tenantId, otherTenantId]) {
    if (!id) continue;
    await owner.db.execute(sql`delete from audit_log where tenant_id = ${id}::uuid`);
    await owner.db.delete(tenants).where(sql`${tenants.id} = ${id}::uuid`);
  }
  await owner.db.delete(users).where(sql`${users.id} in (${ownerUser.userId}, ${managerUser})`);
  await app.client.end();
  await owner.client.end();
});

describe('database limits', () => {
  it('the app role has statement, lock and idle-in-transaction timeouts', async () => {
    const [r] = (await db.execute(sql`select current_setting('statement_timeout') st, current_setting('lock_timeout') lt, current_setting('idle_in_transaction_session_timeout') it`)) as unknown as [{ st: string; lt: string; it: string }];
    expect(r).toEqual({ st: '15s', lt: '5s', it: '30s' });
  });
});

describe('currency on money rows', () => {
  it('copies the workspace currency onto orders and lines when left out', async () => {
    const rows = await withTenant(db, tenantId, (tx) => tx.execute(sql`select o.currency oc, l.currency lc from orders o join order_lines l on l.order_id = o.id and l.tenant_id = o.tenant_id where o.id = ${orderId}`));
    expect((rows as unknown as { oc: string; lc: string }[])[0]).toEqual({ oc: 'OMR', lc: 'OMR' });
  });

  it('refuses a currency that is not an ISO code', async () => {
    await expect(withTenant(db, tenantId, (tx) => tx.execute(sql`update orders set currency = 'omr' where id = ${orderId}`))).rejects.toThrow();
  });
});

describe('shared order header', () => {
  it('new orders are events; the vertical cannot change; payer defaults to customer', async () => {
    const [r] = (await withTenant(db, tenantId, (tx) => tx.execute(sql`select vertical, payer_kind from orders where id = ${orderId}`))) as unknown as [{ vertical: string; payer_kind: string }];
    expect(r).toEqual({ vertical: 'events', payer_kind: 'customer' });
    await rejectsWith(withTenant(db, tenantId, (tx) => tx.execute(sql`update orders set vertical = 'cars' where id = ${orderId}`)), /vertical cannot change/);
    await expect(withTenant(db, tenantId, (tx) => tx.execute(sql`update orders set payer_kind = 'airline' where id = ${orderId}`))).rejects.toThrow();
  });

  it('exposes (tenant_id, id, vertical) for per-vertical detail tables to reference', async () => {
    const [r] = (await owner.db.execute(sql`select count(*)::int n from pg_constraint where conname = 'orders_tenant_id_id_vertical' and contype = 'u'`)) as unknown as [{ n: number }];
    expect(r.n).toBe(1);
  });
});

describe('outbox', () => {
  it('writes events in the same transaction: a rolled-back change leaves no event', async () => {
    await expect(
      withTenant(db, tenantId, async (tx) => {
        await appendEvent(tx, tenantId, Ping, { key: 'test:rollback', actor: { kind: 'system', id: null }, payload: { n: 1 } });
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    const [r] = (await owner.db.execute(sql`select count(*)::int n from outbox_events where tenant_id = ${tenantId} and key = 'test:rollback'`)) as unknown as [{ n: number }];
    expect(r.n).toBe(0);
  });

  it('validates payloads, hides other workspaces, and is append-only for the app', async () => {
    await expect(withTenant(db, tenantId, (tx) => appendEvent(tx, tenantId, Ping, { key: 'k', actor: { kind: 'system', id: null }, payload: { n: 1.5 } as never }))).rejects.toThrow();
    const id = await withTenant(db, tenantId, (tx) => appendEvent(tx, tenantId, Ping, { key: 'test:seen', actor: { kind: 'user', id: ownerUser.userId }, payload: { n: 2 } }));
    const fromOther = await withTenant(db, otherTenantId, (tx) => tx.execute(sql`select id from outbox_events where id = ${id}`));
    expect((fromOther as unknown as unknown[]).length).toBe(0);
    await rejectsWith(withTenant(db, tenantId, (tx) => tx.execute(sql`update outbox_events set payload = '{}' where id = ${id}`)), /permission denied/);
    await rejectsWith(withTenant(db, tenantId, (tx) => tx.execute(sql`delete from outbox_events where id = ${id}`)), /permission denied/);
  });

  it('relays each event to each subscriber once, and retries a failing subscriber with backoff', async () => {
    clearSubscribers();
    const seen: number[] = [];
    let failOnce = true;
    subscribe({ name: 'test.collector', events: ['platform.Ping.v1'], handle: async (e) => void seen.push((e.payload as { n: number }).n) });
    subscribe({
      name: 'test.flaky',
      events: '*',
      handle: async () => {
        if (failOnce) {
          failOnce = false;
          throw new Error('temporary');
        }
      },
    });
    await withTenant(db, tenantId, (tx) => appendEvent(tx, tenantId, Ping, { key: 'test:relay', actor: { kind: 'system', id: null }, payload: { n: 42 } }));
    // Only this test's events: publish everything older first.
    await owner.db.execute(sql`update outbox_events set published_at = now() where tenant_id = ${tenantId} and key <> 'test:relay'`);
    const first = await relayOutbox(owner.db, db, { tenantId });
    expect(first.failed).toBeGreaterThanOrEqual(1);
    expect(seen).toEqual([42]);
    const [pending] = (await owner.db.execute(sql`select attempts, published_at, next_attempt_at > now() later from outbox_events where tenant_id = ${tenantId} and key = 'test:relay'`)) as unknown as [{ attempts: number; published_at: Date | null; later: boolean }];
    expect(pending).toMatchObject({ attempts: 1, published_at: null, later: true });
    // Retry later: the collector is NOT called again (already delivered), the flaky one succeeds.
    await relayOutbox(owner.db, db, { now: new Date(Date.now() + 3600_000), tenantId });
    expect(seen).toEqual([42]);
    const [done] = (await owner.db.execute(sql`select published_at is not null p from outbox_events where tenant_id = ${tenantId} and key = 'test:relay'`)) as unknown as [{ p: boolean }];
    expect(done.p).toBe(true);
  });
});

describe('one job per workspace', () => {
  it('claims due jobs once, and a failing workspace backs off alone', async () => {
    await ensureWorkspaceJob(owner.db, tenantId, `c0_test_${run}`, 300);
    await ensureWorkspaceJob(owner.db, otherTenantId, `c0_test_${run}`, 300);
    const ran: string[] = [];
    const r = await runDueJobs(owner.db, {
      [`c0_test_${run}`]: async (tid) => {
        ran.push(tid);
        if (tid === tenantId) throw new Error('slow workspace');
      },
    }, { limit: 1000 });
    expect(ran.sort()).toEqual([tenantId, otherTenantId].sort());
    expect(r.failed).toBeGreaterThanOrEqual(1);
    // Claimed rows moved forward: nothing due right now for this job.
    expect((await claimDueJobs(owner.db, { job: `c0_test_${run}` })).length).toBe(0);
    const rows = (await owner.db.execute(sql`select tenant_id, failures, last_error from workspace_jobs where job = ${`c0_test_${run}`} order by failures`)) as unknown as { tenant_id: string; failures: number; last_error: string | null }[];
    expect(rows.find((x) => x.tenant_id === otherTenantId)).toMatchObject({ failures: 0, last_error: null });
    expect(rows.find((x) => x.tenant_id === tenantId)).toMatchObject({ failures: 1, last_error: 'slow workspace' });
    await owner.db.execute(sql`delete from workspace_jobs where job = ${`c0_test_${run}`}`);
  });
});

describe('approvals inbox', () => {
  it('opens one request per subject, and only a manager or above (not the requester) decides', async () => {
    const req = {
      kind: 'rule' as const,
      subject: { type: 'cars.reservation', id: 'r-1' },
      title: 'Driver under 25 in a luxury car',
      reason: 'Rule UNDER25_LUX',
      requestedBy: { kind: 'user' as const, id: managerUser },
      command: { name: 'cars.ConfirmReservation.v1', payload: { id: 'r-1' } },
    };
    const a = await withTenant(db, tenantId, (tx) => requestApproval(tx, tenantId, { type: 'user', userId: managerUser }, req));
    const b = await withTenant(db, tenantId, (tx) => requestApproval(tx, tenantId, { type: 'user', userId: managerUser }, req));
    expect(a.created).toBe(true);
    expect(b.created).toBe(false);
    expect(b.approval.id).toBe(a.approval.id);
    expect(a.approval.number).toMatch(/^APR-\d{5}$/);
    expect(await countPendingApprovals(db, tenantId)).toBe(1);
    // Other workspaces can't see it.
    expect(await listApprovals(db, otherTenantId)).toHaveLength(0);

    await expect(decideApproval(db, tenantId, { userId: 'x', role: 'sales', mayDecide: can('sales', 'approvals.decide') }, a.approval.id, 'approved')).rejects.toThrow(/cannot decide/);
    await expect(decideApproval(db, tenantId, { userId: managerUser, role: 'manager', mayDecide: can('manager', 'approvals.decide') }, a.approval.id, 'approved')).rejects.toThrow(/own request/);
    await expect(decideApproval(db, tenantId, { userId: ownerUser.userId, role: 'owner', mayDecide: can('owner', 'approvals.decide') }, a.approval.id, 'rejected')).rejects.toThrow(/why/);
    const done = await decideApproval(db, tenantId, { userId: ownerUser.userId, role: 'owner', mayDecide: can('owner', 'approvals.decide') }, a.approval.id, 'approved', 'Known customer');
    expect(done.status).toBe('approved');
    await expect(decideApproval(db, tenantId, { userId: ownerUser.userId, role: 'owner', mayDecide: can('owner', 'approvals.decide') }, a.approval.id, 'approved')).rejects.toThrow(/already approved/);
  });

  it('respects the required role, expiry and withdrawal', async () => {
    const { approval } = await withTenant(db, tenantId, (tx) =>
      requestApproval(tx, tenantId, { type: 'system' }, { kind: 'agent_action', subject: { type: 'refund', id: 'p-9' }, title: 'Refund AED 900', reason: 'Agent asked', requestedBy: { kind: 'agent', id: 'agent-1', onBehalfOf: null }, requiredRole: 'owner' }),
    );
    await expect(decideApproval(db, tenantId, { userId: 'mgr2', role: 'manager', mayDecide: can('manager', 'approvals.decide') }, approval.id, 'approved')).rejects.toThrow(/needs an owner or above/);
    await cancelApproval(db, tenantId, { type: 'system' }, approval.id);
    const { approval: exp } = await withTenant(db, tenantId, (tx) =>
      requestApproval(tx, tenantId, { type: 'system' }, { kind: 'override', subject: { type: 'x', id: 'y' }, title: 'old', reason: 'r', requestedBy: { kind: 'system', id: null }, expiresAt: new Date(Date.now() - 1000) }),
    );
    const listed = await listApprovals(db, tenantId, { status: 'expired' });
    expect(listed.map((x) => x.id)).toContain(exp.id);
  });
});

describe('settings and rules as data', () => {
  const registry = new SettingsRegistry();
  const minAge = registry.define({
    key: 'cars.min_driver_age', context: 'cars', label: 'Minimum driver age', description: '', schema: z.number().int().min(16).max(99), default: 21,
    levels: ['workspace', 'branch', 'vehicle_class', 'booking'], editRoles: ['owner', 'admin'], locksAtConfirm: true, legal: 'higher',
  });

  it('draft → publish → resolve, with booking overrides needing a reason and the law only tightened', async () => {
    const actor = { ...ownerUser, role: 'owner' };
    await expect(saveSettingDraft(db, tenantId, actor, registry, { key: 'cars.min_driver_age', level: 'branch', refId: locationId, value: 18 }, 21)).rejects.toThrow(/looser/);
    await expect(saveSettingDraft(db, tenantId, { ...actor, role: 'sales' }, registry, { key: 'cars.min_driver_age', level: 'workspace', value: 23 })).rejects.toThrow(/role/);
    await expect(saveSettingDraft(db, tenantId, actor, registry, { key: 'cars.min_driver_age', level: 'booking', refId: 'b-1', value: 30 })).rejects.toThrow(/reason/);
    const ws = await saveSettingDraft(db, tenantId, actor, registry, { key: 'cars.min_driver_age', level: 'workspace', value: 23 }, 21);
    const br = await saveSettingDraft(db, tenantId, actor, registry, { key: 'cars.min_driver_age', level: 'branch', refId: locationId, value: 25 }, 21);
    // Drafts are invisible until published.
    let layers = await withTenant(db, tenantId, (tx) => loadSettingLayers(tx, ['cars.min_driver_age'], { branch: locationId }));
    expect(layers['cars.min_driver_age']).toBeUndefined();
    await publishSettingDrafts(db, tenantId, ownerUser, [ws.id, br.id]);
    layers = await withTenant(db, tenantId, (tx) => loadSettingLayers(tx, ['cars.min_driver_age'], { branch: locationId }));
    const r = resolveSetting(minAge, [{ level: 'country', value: 21 }, ...layers['cars.min_driver_age']!]);
    expect(r).toMatchObject({ value: 25, level: 'branch' });
    // Another branch only sees the workspace value.
    const other = await withTenant(db, tenantId, (tx) => loadSettingLayers(tx, ['cars.min_driver_age'], { branch: randomUUID() }));
    expect(resolveSetting(minAge, other['cars.min_driver_age']!).value).toBe(23);
  });

  it('a value scheduled for later does not replace today’s value before its date', async () => {
    const actor = { ...ownerUser, role: 'owner' };
    const later = new Date(Date.now() + 30 * 86_400_000);
    const d = await saveSettingDraft(db, tenantId, actor, registry, { key: 'cars.min_driver_age', level: 'workspace', value: 24, effectiveFrom: later }, 21);
    await publishSettingDrafts(db, tenantId, ownerUser, [d.id]);
    const now = await withTenant(db, tenantId, (tx) => loadSettingLayers(tx, ['cars.min_driver_age'], {}));
    expect(resolveSetting(minAge, now['cars.min_driver_age']!).value).toBe(23);
    const then = await withTenant(db, tenantId, (tx) => loadSettingLayers(tx, ['cars.min_driver_age'], {}, new Date(later.getTime() + 1000)));
    expect(resolveSetting(minAge, then['cars.min_driver_age']!).value).toBe(24);
  });

  it('rules are versioned; only published versions are evaluated', async () => {
    const rule: Rule = {
      id: 'under25-lux', code: 'UNDER25_LUX', name: 'Under 25 in luxury needs approval', scope: 'each_driver',
      when: { all: [{ fact: 'driver.age', op: 'lt', value: 25 }, { fact: 'vehicle.class', op: 'eq', value: 'luxury' }] },
      effects: [{ type: 'require_approval', reason: 'Young driver in a luxury car', role: 'manager' }],
    };
    await expect(saveRuleDraft(db, tenantId, ownerUser, { ...rule, effects: [] })).rejects.toThrow();
    const v1 = await saveRuleDraft(db, tenantId, ownerUser, rule);
    expect(v1.version).toBe(1);
    expect(await withTenant(db, tenantId, (tx) => loadPublishedRules(tx))).toHaveLength(0);
    await publishRule(db, tenantId, ownerUser, rule.id);
    const v2 = await saveRuleDraft(db, tenantId, ownerUser, { ...rule, effects: [{ type: 'deny', reason: 'No young drivers in luxury' }] });
    expect(v2.version).toBe(2);
    const live = await withTenant(db, tenantId, (tx) => loadPublishedRules(tx));
    const facts = { vehicle: { class: 'luxury' }, drivers: [{ age: 22 }] };
    expect(evaluateRules(live, facts).decision).toBe('approval'); // v1 still live
    await publishRule(db, tenantId, ownerUser, rule.id);
    expect(evaluateRules(await withTenant(db, tenantId, (tx) => loadPublishedRules(tx)), facts).decision).toBe('deny');
    expect(await withTenant(db, otherTenantId, (tx) => loadPublishedRules(tx))).toHaveLength(0);
  });
});
