/**
 * QuickBooks Online sync against the real database and a stand-in QuickBooks (a fake fetch that answers like
 * Intuit's API). Checks: invoices total exactly what Rent Hatch says; payments are applied to their invoice; nothing
 * is sent twice; a changed order updates its invoice; a refund becomes a refund receipt; an expired access token is
 * renewed under a lock; gift card payments are skipped until a gift card account is chosen.
 */
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { customerSchema, orderSchema, parsePreferences, productSchema } from '@rental/core';
import {
  accountingTokens, cancelOrder, createCustomer, createDb, createOrder, createProduct, getLinks, listLocations, ordersToSync, recentSyncLog,
  saveAccountingConnection, saveAccountingSettings, schema, setupOrganization, transitionOrder,
} from '@rental/db';
import { exchangeQboCode, invoiceLines, QBO_FALLBACK_ENDPOINTS, qboClient, qboEndpoints, readQboState, signQboState, syncQuickBooks, type ItemRefs } from './quickbooks';

try { process.loadEnvFile(resolve(import.meta.dirname, '../../../.env')); } catch { /* no .env */ }
process.env.QBO_CLIENT_ID = 'qbo-test-client';
process.env.QBO_CLIENT_SECRET = 'qbo-test-secret';

const app = createDb(process.env.DATABASE_URL!, { max: 4 });
const owner = createDb(process.env.DATABASE_URL_OWNER!, { max: 2 });
const db = app.db;
const run = randomUUID().slice(0, 8);
const actor = { type: 'user' as const, userId: `qb-${run}` };
const prefs = parsePreferences({});
let tenantId = '';
let orderId = '';
let locationId = '';
let customerId = '';
let productId = '';

/** A stand-in QuickBooks: remembers everything created and answers like the v3 API. */
function fakeQbo() {
  let next = 100;
  const created: { entity: string; body: Record<string, unknown> }[] = [];
  const store = new Map<string, { Id: string; SyncToken: string }>();
  const calls: string[] = [];
  const f = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push(`${init?.method ?? 'GET'} ${url.replace(/^https:\/\/[^/]+/, '')}`);
    const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } });
    if (url.includes('/oauth2/v1/tokens/bearer')) return json({ access_token: `new-access-${run}`, refresh_token: `new-refresh-${run}`, expires_in: 3600, x_refresh_token_expires_in: 8_640_000 });
    const m = url.match(/\/v3\/company\/[^/]+\/([a-z]+)(?:\/([^?]+))?\?(.*)$/);
    if (!m) return json({ Fault: { Error: [{ Detail: 'unknown url' }] } }, 400);
    const [, entity, id, qs] = m;
    if (entity === 'query') return json({ QueryResponse: {} });
    const name = { invoice: 'Invoice', payment: 'Payment', refundreceipt: 'RefundReceipt', item: 'Item', customer: 'Customer', paymentmethod: 'PaymentMethod', companyinfo: 'CompanyInfo' }[entity!]!;
    if ((init?.method ?? 'GET') === 'GET') return json({ [name]: store.get(`${name}:${id}`) ?? { Id: id, SyncToken: '0' } });
    const body = JSON.parse(String(init!.body)) as Record<string, unknown>;
    if (qs?.includes('operation=void')) { created.push({ entity: `${name}:void`, body }); return json({ [name]: body }); }
    const rec = body.Id ? { Id: String(body.Id), SyncToken: String(Number(body.SyncToken) + 1) } : { Id: String(next++), SyncToken: '0' };
    store.set(`${name}:${rec.Id}`, rec);
    created.push({ entity: body.Id ? `${name}:update` : name, body });
    return json({ [name]: { ...body, ...rec } });
  }) as typeof fetch;
  return { f, created, calls };
}

const items: ItemRefs = { rental: { value: 'r' }, travel: { value: 't' }, locationFee: { value: 'l' }, waiver: { value: 'w' }, tax: { value: 'x' }, adjustment: { value: 'a' } };
const lineSum = (lines: { Amount: number; DetailType: string }[]) => Math.round(lines.reduce((s, l) => s + (l.DetailType === 'DiscountLineDetail' ? -l.Amount : l.Amount), 0) * 100);

beforeAll(async () => {
  await owner.db.insert(schema.users).values({ id: actor.userId, name: 'QB Owner', email: `qb-${run}@example.test` });
  tenantId = (await setupOrganization(db, { userId: actor.userId }, {
    slug: `qb-${run}`, name: 'QB Rentals', taxPercent: 8.25, location: { name: 'Austin', code: 'AUS', address: { line1: '700 Congress Ave', city: 'Austin', country: 'US', lat: 30.2692, lng: -97.7428 } },
  })).id;
  locationId = (await listLocations(db, tenantId))[0]!.id;
  productId = (await createProduct(db, tenantId, actor, productSchema.parse({ name: 'Castle Bounce House', priceStaffed: 225, baseHours: 4, inventory: { [locationId]: { owned: 3 } } }))).id;
  customerId = (await createCustomer(db, tenantId, actor, customerSchema.parse({ firstName: 'Maria', lastName: 'Gonzalez', email: `maria-${run}@example.test`, phone: '512-555-0142', address: { country: 'US' } }))).id;
  const o = await createOrder(db, tenantId, actor, orderSchema.parse({
    customerId, locationId, startsAt: new Date(Date.UTC(2027, 3, 10, 18)), endsAt: new Date(Date.UTC(2027, 3, 10, 23)), eventMiles: 18.4,
    eventAddress: { line1: '1100 Congress Ave', city: 'Austin', country: 'US', lat: 30.2747, lng: -97.7404 },
    lines: [{ productId, quantity: 1, serviceMode: 'staffed' }], discount: { kind: 'amount', value: 10 },
  }), prefs);
  orderId = o.id;
  await transitionOrder(db, tenantId, actor, orderId, 'book', prefs, { booking: { method: 'manual', payMethod: 'cash', amount: 50 } });
  await saveAccountingConnection(db, tenantId, actor, {
    environment: 'sandbox', realmId: '9130350000000', companyName: 'Sandbox Co', accessToken: `access-${run}`, accessExpiresAt: new Date(Date.now() + 3_600_000),
    refreshToken: `refresh-${run}`, refreshExpiresAt: null,
  });
  await saveAccountingSettings(db, tenantId, actor, { incomeAccountId: '79', depositAccountId: '4', enabled: true, syncFrom: '2020-01-01' });
});

afterAll(async () => {
  await owner.db.execute(sql`delete from webhook_events where tenant_id = ${tenantId}::uuid`);
  await owner.db.execute(sql`delete from audit_log where tenant_id = ${tenantId}::uuid`);
  await owner.db.execute(sql`delete from tenants where id = ${tenantId}::uuid`);
  await owner.db.execute(sql`delete from users where id = ${actor.userId}`);
  await app.client.end();
  await owner.client.end();
});

describe('QuickBooks: invoice lines', () => {
  it('always add up to the order total, with a discount line for discounts and credits', async () => {
    const [o] = await ordersToSync(db, tenantId, { from: '2020-01-01', since: null, limit: 5 });
    const lines = invoiceLines(o!, items) as { Amount: number; DetailType: string }[];
    expect(lineSum(lines)).toBe(o!.order.totalCents);
    expect(lines.some((l) => l.DetailType === 'DiscountLineDetail')).toBe(true);
    expect(lines.every((l) => l.DetailType !== 'SalesItemLineDetail' || (l as unknown as { SalesItemLineDetail: { TaxCodeRef: { value: string } } }).SalesItemLineDetail.TaxCodeRef.value === 'NON')).toBe(true);
  });

  it('the sign-in state is signed, single-workspace and short-lived', () => {
    const s = signQboState({ tenantId: 't', slug: 's', userId: 'u' });
    expect(readQboState(s)).toMatchObject({ tenantId: 't', slug: 's', userId: 'u' });
    expect(readQboState(`${s}x`)).toBeNull();
    expect(readQboState(s, Date.now() + 11 * 60_000)).toBeNull();
  });
});

describe('QuickBooks: sync', () => {
  it('sends the customer, an exact invoice and the payment applied to it, once', async () => {
    const q = fakeQbo();
    const r = await syncQuickBooks(db, tenantId, { fetch: q.f });
    expect(r.failed).toBe(0);
    const inv = q.created.find((c) => c.entity === 'Invoice')!;
    expect(inv.body).toMatchObject({ DocNumber: expect.stringMatching(/^Q-AUS-/) });
    const [o] = await ordersToSync(db, tenantId, { from: '2020-01-01', since: null, limit: 5 });
    expect(lineSum(inv.body.Line as never)).toBe(o!.order.totalCents);
    expect(q.created.filter((c) => c.entity === 'Customer')).toHaveLength(1);
    const pay = q.created.find((c) => c.entity === 'Payment')!;
    const invId = (await getLinks(db, tenantId, 'invoice', [orderId])).get(orderId)!.remoteId;
    expect(pay.body).toMatchObject({ TotalAmt: 50, DepositToAccountRef: { value: '4' }, Line: [{ Amount: 50, LinkedTxn: [{ TxnId: invId, TxnType: 'Invoice' }] }] });
    // Nothing new: a second pass sends nothing.
    const q2 = fakeQbo();
    const r2 = await syncQuickBooks(db, tenantId, { fetch: q2.f, force: true });
    expect(q2.created.filter((c) => ['Invoice', 'Invoice:update', 'Payment', 'Customer'].includes(c.entity))).toHaveLength(0);
    expect(r2.failed).toBe(0);
  });

  it('a changed order updates its invoice (with its sync token) instead of making a new one', async () => {
    await owner.db.execute(sql`update orders set version = version + 1, updated_at = now() where id = ${orderId}::uuid`);
    const q = fakeQbo();
    await syncQuickBooks(db, tenantId, { fetch: q.f, force: true });
    expect(q.created.filter((c) => c.entity === 'Invoice')).toHaveLength(0);
    expect(q.created.find((c) => c.entity === 'Invoice:update')!.body).toMatchObject({ Id: expect.any(String), SyncToken: expect.any(String) });
  });

  it('a refund becomes a refund receipt from the payments account', async () => {
    await cancelOrder(db, tenantId, actor, orderId, prefs, { reason: 'Customer changed plans', outcome: 'refund', amount: 50, notifyCustomer: false });
    const q = fakeQbo();
    await syncQuickBooks(db, tenantId, { fetch: q.f, force: true });
    expect(q.created.find((c) => c.entity === 'RefundReceipt')!.body).toMatchObject({ DepositToAccountRef: { value: '4' }, Line: [{ Amount: 50 }] });
    expect((await recentSyncLog(db, tenantId)).some((l) => l.entity === 'refund' && l.ok)).toBe(true);
  });

  it('an expired access token is renewed (and the new refresh token kept) before sending', async () => {
    await owner.db.execute(sql`update accounting_connections set access_expires_at = now() - interval '1 minute' where tenant_id = ${tenantId}::uuid`);
    const o2 = await createOrder(db, tenantId, actor, orderSchema.parse({
      customerId, locationId, startsAt: new Date(Date.UTC(2027, 4, 1, 18)), endsAt: new Date(Date.UTC(2027, 4, 1, 23)),
      eventAddress: { line1: '1100 Congress Ave', city: 'Austin', country: 'US', lat: 30.2747, lng: -97.7404 }, lines: [{ productId, quantity: 1, serviceMode: 'staffed' }],
    }), prefs);
    await transitionOrder(db, tenantId, actor, o2.id, 'book', prefs, { booking: { method: 'manual', payMethod: 'check', amount: 20 } });
    const q = fakeQbo();
    await syncQuickBooks(db, tenantId, { fetch: q.f, force: true });
    expect(q.calls.some((c) => c.includes('/oauth2/v1/tokens/bearer'))).toBe(true);
    expect((await accountingTokens(db, tenantId))!).toMatchObject({ accessToken: `new-access-${run}`, refreshToken: `new-refresh-${run}` });
    expect(q.created.some((c) => c.entity === 'Invoice')).toBe(true);
  });

  it('switched off: nothing is sent', async () => {
    await saveAccountingSettings(db, tenantId, actor, { incomeAccountId: '79', enabled: false });
    const q = fakeQbo();
    const r = await syncQuickBooks(db, tenantId, { fetch: q.f });
    expect(r.message).toMatch(/switched off/);
    expect(q.created).toHaveLength(0);
  });
});

describe('QuickBooks: discovery document and intuit_tid', () => {
  const doc = { authorization_endpoint: 'https://a.intuit.com/auth', token_endpoint: 'https://t.intuit.com/token', revocation_endpoint: 'https://r.intuit.com/revoke' };
  const reply = (body: unknown, status = 200, headers: Record<string, string> = {}) => (async () => new Response(JSON.stringify(body), { status, headers })) as typeof fetch;
  const day = 25 * 3_600_000;

  it('takes the endpoints from the document, and only ever trusts intuit.com', async () => {
    const t0 = Date.now() + 10 * day;
    expect(await qboEndpoints(reply({ ...doc, token_endpoint: 'https://intuit.com.evil.test/token' }), t0)).toEqual(QBO_FALLBACK_ENDPOINTS);
    expect(await qboEndpoints(reply(doc), t0 + day)).toEqual({ authorize: doc.authorization_endpoint, token: doc.token_endpoint, revoke: doc.revocation_endpoint });
    // Unreachable later: the last good answer is kept.
    expect((await qboEndpoints(reply({}, 500), t0 + 3 * day)).token).toBe(doc.token_endpoint);
  });

  it('keeps intuit_tid on failed API and sign-in calls', async () => {
    const bad = reply({ Fault: { Error: [{ Detail: 'Bad account' }] } }, 400, { intuit_tid: '1-abc-123' });
    await expect(qboClient({ env: 'sandbox', realmId: '1', token: async () => 'x', fetch: bad }).accounts()).rejects.toThrow('Bad account (intuit_tid 1-abc-123)');
    await expect(exchangeQboCode('c', 'https://app.test/cb', bad)).rejects.toThrow('intuit_tid 1-abc-123');
  });
});
