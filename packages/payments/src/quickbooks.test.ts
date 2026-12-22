/**
 * QuickBooks Online sync against the real database and a stand-in QuickBooks (a fake fetch that keeps records, ids,
 * SyncTokens, duplicate-name rules and invoice balances like Intuit's v3 API, and can be told to fail).
 *
 * Covers the plan's scenarios: setup on connect (company, accounts, items), new customer, customer edit, product rename
 * and archive, an order with discount, tax and fees, payments (tip only, card fee), payment voided, order edited after
 * it synced, cancel with nothing paid, cancel with money kept, refund, gift card sale and use, two syncs at once, token
 * expiry, a record deleted in QuickBooks, stale SyncToken, QuickBooks busy, duplicate names, a failure and its retry,
 * backfill, and the activity log mirror.
 */
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { orderSchema, parsePreferences, productSchema } from '@rental/core';
import { customerSchema } from '@rental/kernel';
import { accountingHealth, accountingTokens, cancelOrder, getOrder, orderInputFrom, createDb, createOrder, createProduct, getLink, issueGiftCard, listLocations, queueAccountingBackfill, recentSyncLog, recordPayment, recordTip, redeemGiftCard, retryAccountingNow, saveAccountingConnection, saveAccountingSettings, schema, setProductStatus, setupOrganization, transitionOrder, updateCustomer, updateOrder, type AccountingOrder } from '@rental/db';
import { createCustomer } from '@rental/platform';
import { exchangeQboCode, QBO_FALLBACK_ENDPOINTS, qboClient, qboEndpoints, readQboState, signQboState } from './quickbooks';
import { balanceDueDate, customerBody, fingerprint, invoiceBody, ITEM_KEYS, type Items } from './quickbooks-map';
import { syncQuickBooks } from './quickbooks-sync';
import { dateInText, previewQuickbooksImport, runQuickbooksImport } from './quickbooks-import';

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
let locationId = '';
let customerId = '';
let productId = '';
let product2Id = '';
let orderId = '';

type R = Record<string, unknown> & { Id: string; SyncToken: string };
const NAMES: Record<string, string> = {
  invoice: 'Invoice', payment: 'Payment', refundreceipt: 'RefundReceipt', item: 'Item', customer: 'Customer', paymentmethod: 'PaymentMethod',
  companyinfo: 'CompanyInfo', account: 'Account', creditmemo: 'CreditMemo', salesreceipt: 'SalesReceipt', estimate: 'Estimate',
};
const UNIQUE: Record<string, string> = { Customer: 'DisplayName', Item: 'Name', Account: 'Name', PaymentMethod: 'Name' };

/** A stand-in QuickBooks that behaves like the v3 API for everything the sync uses. */
function fakeQbo() {
  let next = 1000;
  const store = new Map<string, Map<string, R>>();
  const ops: { op: string; entity: string; body?: R; id?: string }[] = [];
  const calls: string[] = [];
  const seenRequest = new Map<string, R>();
  const fails: { match: RegExp; status: number; code: string; detail: string; times: number }[] = [];
  const table = (e: string) => store.get(e) ?? store.set(e, new Map()).get(e)!;
  table('Account').set('4', { Id: '4', SyncToken: '0', Name: 'Undeposited Funds', AccountType: 'Other Current Asset', AccountSubType: 'UndepositedFunds', Active: true });
  table('Account').set('1', { Id: '1', SyncToken: '0', Name: 'Services', AccountType: 'Income', AccountSubType: 'ServiceFeeIncome', Active: true });
  table('CompanyInfo').set('realm', { Id: '1', SyncToken: '0', CompanyName: '', LegalName: 'Existing Legal LLC' });

  const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } });
  const fault = (status: number, code: string, detail: string) => json({ Fault: { Error: [{ Message: detail, Detail: detail, code }], type: 'ValidationFault' } }, status);
  const amount = (lines: unknown) => Math.round(((lines as { Amount?: number }[] | undefined) ?? []).reduce((s, l) => s + (l.Amount ?? 0), 0) * 100);
  const balance = (inv: R) => {
    let paid = 0;
    for (const p of table('Payment').values()) {
      if (p.voided) continue;
      for (const l of (p.Line as { Amount: number; LinkedTxn: { TxnId: string; TxnType: string }[] }[]) ?? []) if (l.LinkedTxn.some((t) => t.TxnType === 'Invoice' && t.TxnId === inv.Id)) paid += Math.round(l.Amount * 100);
    }
    return inv.voided ? 0 : (amount(inv.Line) - paid) / 100;
  };
  // Like QuickBooks: a payment that links an invoice or credit memo changes that record's SyncToken (its balance).
  const bumpLinked = (pay: R | undefined) => {
    for (const l of ((pay?.Line as { LinkedTxn?: { TxnId: string; TxnType: string }[] }[]) ?? [])) {
      for (const t of l.LinkedTxn ?? []) { const rec = table(t.TxnType).get(t.TxnId); if (rec) rec.SyncToken = String(Number(rec.SyncToken) + 1); }
    }
  };
  const field = (r: R, f: string) => (f === 'PrimaryEmailAddr' ? (r.PrimaryEmailAddr as { Address?: string } | undefined)?.Address : r[f]);

  const f = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    calls.push(`${method} ${url.replace(/^https:\/\/[^/]+/, '')}`);
    if (url.includes('/oauth2/v1/tokens/bearer')) return json({ access_token: `new-access-${run}`, refresh_token: `new-refresh-${run}`, expires_in: 3600, x_refresh_token_expires_in: 8_640_000 });
    const m = url.match(/\/v3\/company\/[^/]+\/([a-z]+)(?:\/([^?]+))?\?(.*)$/);
    if (!m) return fault(400, '0', 'unknown url');
    const [, res, id, qs] = m;
    const params = new URLSearchParams(qs);
    const sig = `${method} /${res}${params.get('operation') ? `?${params.get('operation')}` : ''}`;
    const fi = fails.findIndex((x) => x.match.test(sig));
    if (fi >= 0) {
      const x = fails[fi]!;
      if (--x.times <= 0) fails.splice(fi, 1);
      return fault(x.status, x.code, x.detail);
    }
    if (res === 'query') {
      const q = params.get('query')!;
      const [, entity, rawWhere] = q.match(/from (\w+)(?: where (.*?))? maxresults/)!;
      // Paging: everything is on the first page.
      const start = Number(rawWhere?.match(/ ?startposition (\d+)/)?.[1] ?? 1);
      const where = rawWhere?.replace(/ ?startposition \d+/, '');
      const conds = (where ?? '').split(' and ').filter(Boolean).map((c) => {
        const inList = c.match(/(\w+) in \((.*)\)/);
        if (inList) return { f: inList[1]!, op: 'in', v: inList[2]!.split(',').map((x) => x.trim().replace(/^'|'$/g, '')) as unknown };
        const m = c.match(/(\w+) (=|>=) (?:'((?:[^'\\]|\\.)*)'|(\w+))/)!;
        return { f: m[1]!, op: m[2]!, v: m[3] !== undefined ? m[3].replace(/\\'/g, "'") : m[4] === 'true' } as { f: string; op: string; v: unknown };
      });
      const ok = (r: R, c: { f: string; op: string; v: unknown }) => (c.f === 'Active' ? r.Active !== false
        : c.op === 'in' ? (c.v as string[]).includes(String(field(r, c.f))) : c.op === '>=' ? String(field(r, c.f) ?? '') >= String(c.v) : field(r, c.f) === c.v);
      const rows = start > 1 ? [] : [...table(entity!).values()].filter((r) => conds.every((c) => ok(r, c)));
      ops.push({ op: 'query', entity: entity! });
      return json({ QueryResponse: rows.length ? { [entity!]: rows } : {} });
    }
    const name = NAMES[res!]!;
    if (method === 'GET') {
      const rec = name === 'CompanyInfo' ? table(name).get('realm') : table(name).get(id!);
      if (!rec) return fault(400, '610', 'Object Not Found');
      ops.push({ op: 'get', entity: name, id: rec.Id });
      return json({ [name]: name === 'Invoice' ? { ...rec, Balance: balance(rec) } : rec });
    }
    const body = JSON.parse(String(init!.body)) as R;
    const op = params.get('operation');
    if (name === 'CompanyInfo') {
      const cur = table(name).get('realm')!;
      table(name).set('realm', { ...cur, ...body, SyncToken: String(Number(cur.SyncToken) + 1) });
      ops.push({ op: 'update', entity: name, body });
      return json({ [name]: table(name).get('realm') });
    }
    if (op === 'void' || (op === 'update' && params.get('include') === 'void')) {
      const cur = table(name).get(body.Id);
      if (!cur) return fault(400, '610', 'Object Not Found');
      cur.voided = true;
      cur.SyncToken = String(Number(cur.SyncToken) + 1);
      if (name === 'Payment') bumpLinked(cur);
      ops.push({ op: 'void', entity: name, id: body.Id });
      return json({ [name]: cur });
    }
    if (op === 'delete') {
      const gone = table(name).get(body.Id);
      if (!table(name).delete(body.Id)) return fault(400, '610', 'Object Not Found');
      if (name === 'Payment') bumpLinked(gone);
      ops.push({ op: 'delete', entity: name, id: body.Id });
      return json({ [name]: { Id: body.Id, status: 'Deleted' } });
    }
    const uniq = UNIQUE[name];
    if (body.Id) {
      const cur = table(name).get(body.Id);
      if (!cur) return fault(400, '610', 'Object Not Found');
      if (cur.SyncToken !== body.SyncToken) return fault(400, '5010', 'Stale Object Error: You and someone else edited the same thing');
      const merged = body.sparse ? { ...cur, ...body } : { ...body };
      if (uniq && [...table(name).values()].some((r) => r.Id !== body.Id && r[uniq] === merged[uniq])) return fault(400, '6240', 'Duplicate Name Exists Error');
      const rec = { ...merged, Id: cur.Id, SyncToken: String(Number(cur.SyncToken) + 1) } as R;
      delete rec.sparse;
      table(name).set(rec.Id, rec);
      if (name === 'Payment') bumpLinked(rec);
      ops.push({ op: 'update', entity: name, body, id: rec.Id });
      return json({ [name]: rec });
    }
    const rid = params.get('requestid');
    if (rid && seenRequest.has(rid)) return json({ [name]: seenRequest.get(rid) });
    if (uniq && [...table(name).values()].some((r) => r[uniq] === body[uniq])) return fault(400, '6240', 'Duplicate Name Exists Error');
    const rec = { ...body, Id: String(next++), SyncToken: '0' } as R;
    table(name).set(rec.Id, rec);
    if (name === 'Payment') bumpLinked(rec);
    if (rid) seenRequest.set(rid, rec);
    ops.push({ op: 'create', entity: name, body, id: rec.Id });
    return json({ [name]: rec });
  }) as typeof fetch;

  return {
    f, ops, calls, table,
    failNext: (match: RegExp, code: string, status = 400, detail = 'Something went wrong', times = 1) => fails.push({ match, status, code, detail, times }),
    mark: () => ops.length,
    since: (mark: number) => ops.slice(mark),
    balance: (id: string) => balance(table('Invoice').get(id)!),
  };
}

const qb = fakeQbo();
const sync = (o: Parameters<typeof syncQuickBooks>[2] = {}) => syncQuickBooks(db, tenantId, { fetch: qb.f, sleep: async () => {}, ...o });
const lineSum = (lines: unknown) => Math.round(((lines as { Amount: number }[]) ?? []).reduce((s, l) => s + l.Amount, 0) * 100);
const orderRow = async (id: string) => (await owner.db.execute<{ total_cents: string; number: string }>(sql`select total_cents, number from orders where id = ${id}::uuid`))[0]!;
let bookings = 0;
const book = async (p: { lines?: { productId: string; quantity: number }[]; cust?: string; pay?: number; when?: Date }) => {
  const when = p.when ?? new Date(Date.UTC(2027, 4, 1 + bookings++, 18));
  const o = await createOrder(db, tenantId, actor, orderSchema.parse({
    customerId: p.cust ?? customerId, locationId, startsAt: when, endsAt: new Date(when.getTime() + 5 * 3_600_000),
    eventAddress: { line1: '1100 Congress Ave', city: 'Austin', region: 'TX', postalCode: '78701', country: 'US', lat: 30.2747, lng: -97.7404 },
    lines: (p.lines ?? [{ productId, quantity: 1 }]).map((l) => ({ ...l, serviceMode: 'staffed' })),
  }), prefs);
  await transitionOrder(db, tenantId, actor, o.id, 'book', prefs, p.pay
    ? { booking: { method: 'manual', payMethod: 'cash', amount: p.pay } }
    : { booking: { method: 'none', reason: 'Mailed check expected', expectedOn: '2027-04-01' } });
  return o.id;
};

beforeAll(async () => {
  await owner.db.insert(schema.users).values({ id: actor.userId, name: 'QB Owner', email: `qb-${run}@example.test` });
  tenantId = (await setupOrganization(db, { userId: actor.userId }, {
    slug: `qb-${run}`, name: 'QB Rentals', taxPercent: 8.25, location: { name: 'Austin', code: 'AUS', address: { line1: '700 Congress Ave', city: 'Austin', country: 'US', lat: 30.2692, lng: -97.7428 } },
  })).id;
  locationId = (await listLocations(db, tenantId))[0]!.id;
  productId = (await createProduct(db, tenantId, actor, productSchema.parse({ name: 'Castle Bounce House', sku: 'CASTLE-1', priceStaffed: 225, baseHours: 4, inventory: { [locationId]: { owned: 3 } } }))).id;
  product2Id = (await createProduct(db, tenantId, actor, productSchema.parse({ name: 'Snow Cone Machine', priceStaffed: 60, baseHours: 4, inventory: { [locationId]: { owned: 5 } } }))).id;
  customerId = (await createCustomer(db, tenantId, actor, customerSchema.parse({
    firstName: 'Maria', lastName: 'Gonzalez', email: `maria-${run}@example.test`, phone: '512-555-0142', address: { line1: '12 Elm St', city: 'Austin', region: 'TX', postalCode: '78702', country: 'US' },
  }))).id;
  await saveAccountingConnection(db, tenantId, actor, {
    environment: 'sandbox', realmId: '9130350000000', companyName: 'Sandbox Co', accessToken: `access-${run}`, accessExpiresAt: new Date(Date.now() + 3_600_000),
    refreshToken: `refresh-${run}`, refreshExpiresAt: null,
  });
  await saveAccountingSettings(db, tenantId, actor, { enabled: true, syncFrom: '2020-01-01' });
  // Booked after connecting: the triggers queue it (its customer and product were made before and come along).
  const o = await createOrder(db, tenantId, actor, orderSchema.parse({
    customerId, locationId, startsAt: new Date(Date.UTC(2027, 3, 10, 18)), endsAt: new Date(Date.UTC(2027, 3, 10, 23)), eventMiles: 18.4,
    eventAddress: { line1: '1100 Congress Ave', city: 'Austin', region: 'TX', postalCode: '78701', country: 'US', lat: 30.2747, lng: -97.7404 },
    lines: [{ productId, quantity: 1, serviceMode: 'staffed' }, { productId: product2Id, quantity: 2, serviceMode: 'staffed' }], discount: { kind: 'amount', value: 10 },
  }), prefs);
  orderId = o.id;
  await transitionOrder(db, tenantId, actor, orderId, 'book', prefs, { booking: { method: 'manual', payMethod: 'cash', amount: 50 } });
});

afterAll(async () => {
  await owner.db.execute(sql`delete from webhook_events where tenant_id = ${tenantId}::uuid`);
  await owner.db.execute(sql`delete from audit_log where tenant_id = ${tenantId}::uuid`);
  await owner.db.execute(sql`delete from activity_events where tenant_id = ${tenantId}::uuid`);
  await owner.db.execute(sql`delete from tenants where id = ${tenantId}::uuid`);
  await owner.db.execute(sql`delete from users where id = ${actor.userId}`);
  await app.client.end();
  await owner.client.end();
});

// ---- pure mapping --------------------------------------------------------------------------------------------------

describe('QuickBooks mapping', () => {
  const items = Object.fromEntries(ITEM_KEYS.map((k) => [k, { value: `i-${k}` }])) as Items;
  const profile = { slug: 'acme', balanceDue: 'event_day', balanceDueDaysBefore: 0 } as never;
  const order = (over: Partial<AccountingOrder['order']>, lines: Partial<AccountingOrder['lines'][number]>[], pays: Partial<AccountingOrder['payments'][number]>[] = []) => ({
    order: { id: 'o1', number: 'Q-AUS-00001', status: 'booked', totalCents: 0, taxCents: 0, travelFeeCents: 0, eventLocationFeeCents: 0, miscFeesCents: 0, discountCents: 0, couponCents: 0, creditCents: 0, discountAfterTax: false, summary: {}, billing: {}, ...over },
    lines: lines.map((l) => ({ productId: 'p1', name: 'Castle', quantity: 1, unitCents: 0, lineTotalCents: 0, setupSurfaceFeeCents: 0, ...l })),
    payments: pays.map((p) => ({ status: 'received', amountCents: 0, tipCents: 0, feeCents: 0, ...p })),
    creditsUsed: [], dates: { booked: '2027-03-01', event: '2027-04-10' },
  }) as unknown as AccountingOrder;

  it('sends quantity 1 with "× N" when quantity × price does not equal the line total (pricing rules)', () => {
    const o = order({ totalCents: 25_001 }, [{ quantity: 3, unitCents: 8_333, lineTotalCents: 25_001 }]);
    const { body } = invoiceBody({ o, items, productItems: new Map([['p1', { value: 'P1' }]]), customer: { value: 'C' }, billEmail: null, billing: null, profile, appUrl: 'https://x' });
    const line = (body.Line as { Amount: number; Description: string; SalesItemLineDetail: { Qty: number; ItemRef: { value: string }; ServiceDate: string } }[])[0]!;
    expect(line).toMatchObject({ Amount: 250.01, Description: 'Castle × 3', SalesItemLineDetail: { Qty: 1, ItemRef: { value: 'P1' }, ServiceDate: '2027-04-10' } });
    expect(lineSum(body.Line)).toBe(25_001);
  });

  it('always totals the order plus tips and card fees, with coupon, credit and fee lines', () => {
    const o = order(
      { totalCents: 30_000 + 2_500 + 1_000 - 1_500 - 500 + 2_100 - 2_000, travelFeeCents: 2_500, eventLocationFeeCents: 1_000, couponCents: 1_500, couponCode: 'SPRING', creditCents: 2_000, taxCents: 2_100, summary: { preTaxDiscountCents: 500, couponCents: 1_500, creditCents: 2_000 } },
      [{ quantity: 2, unitCents: 15_000, lineTotalCents: 30_000 }],
      [{ amountCents: 1_000, tipCents: 700, feeCents: 90 }, { status: 'void', amountCents: 0, tipCents: 999 }],
    );
    const { body, totalCents } = invoiceBody({ o, items, productItems: new Map([['p1', { value: 'P1' }]]), customer: { value: 'C' }, billEmail: 'a@b.test', billing: null, profile, appUrl: 'https://x' });
    expect(totalCents).toBe(o.order.totalCents + 790);
    expect(lineSum(body.Line)).toBe(totalCents);
    const lines = body.Line as { Description: string; Amount: number; SalesItemLineDetail: { ItemRef: { value: string }; TaxCodeRef: { value: string } } }[];
    expect(lines.find((l) => l.Description === 'Coupon SPRING')).toMatchObject({ Amount: -15, SalesItemLineDetail: { ItemRef: { value: 'i-discount' } } });
    expect(lines.find((l) => l.Description.startsWith('Tip'))).toMatchObject({ Amount: 7, SalesItemLineDetail: { ItemRef: { value: 'i-tip' } } });
    expect(lines.find((l) => l.Description === 'Card fee')).toMatchObject({ Amount: 0.9 });
    expect(lines.every((l) => l.SalesItemLineDetail.TaxCodeRef.value === 'NON')).toBe(true);
    expect(body).toMatchObject({ EmailStatus: 'NotSet', BillEmail: { Address: 'a@b.test' }, TxnDate: '2027-03-01', ShipDate: '2027-04-10', DueDate: '2027-04-10' });
  });

  it('balance due N days before the event; fingerprints ignore key order', () => {
    expect(balanceDueDate('2027-03-01', { balanceDue: 'days_before', balanceDueDaysBefore: 3 })).toBe('2027-02-26');
    expect(fingerprint({ a: 1, b: { c: 2, d: undefined } })).toBe(fingerprint({ b: { c: 2 }, a: 1 }));
    expect(customerBody({ id: 'x', kind: 'individual', firstName: 'A', lastName: 'B', companyName: null, displayName: 'A: B', email: null, phone: null, mobile: '1', taxExempt: false, billing: null, shipping: null }))
      .toMatchObject({ DisplayName: 'A- B', Mobile: { FreeFormNumber: '1' }, Notes: 'Rent Hatch customer' });
  });

  it('the sign-in state is signed, single-workspace and short-lived', () => {
    const s = signQboState({ tenantId: 't', slug: 's', userId: 'u' });
    expect(readQboState(s)).toMatchObject({ tenantId: 't', slug: 's', userId: 'u' });
    expect(readQboState(`${s}x`)).toBeNull();
    expect(readQboState(s, Date.now() + 11 * 60_000)).toBeNull();
  });
});

// ---- the sync, scenario by scenario --------------------------------------------------------------------------------

describe('QuickBooks sync', () => {
  let invoiceId = '';

  it('sets QuickBooks up on the first sync: empty company fields, accounts, fixed items', async () => {
    const r = await sync({ userId: actor.userId });
    expect(r.failed).toBe(0);
    const company = qb.table('CompanyInfo').get('realm')!;
    expect(company).toMatchObject({ CompanyName: 'QB Rentals', LegalName: 'Existing Legal LLC' }); // filled the empty one only
    const accounts = [...qb.table('Account').values()].map((a) => a.Name);
    for (const n of ['Rental Income (Rent Hatch)', 'Fee Income (Rent Hatch)', 'Damage Waiver Income (Rent Hatch)', 'Discounts Given (Rent Hatch)', 'Sales Tax Collected (Rent Hatch)', 'Gift Card Liability (Rent Hatch)', 'Tips Payable (Rent Hatch)', 'Card Fee Income (Rent Hatch)']) expect(accounts).toContain(n);
    expect(accounts.filter((n) => n === 'Undeposited Funds')).toHaveLength(1); // found, not created
    const conn = (await accountingTokens(db, tenantId))!;
    expect(conn.settings.depositAccountId).toBe('4');
    expect(conn.settings.setup?.version).toBe(1);
    const taxItem = qb.table('Item').get(conn.settings.setup!.items!.tax!)!;
    expect(taxItem).toMatchObject({ Name: 'Sales tax (Rent Hatch)', IncomeAccountRef: { value: conn.settings.taxAccountId } });
    expect((await recentSyncLog(db, tenantId)).some((l) => l.entity === 'setup' && l.ok)).toBe(true);
  });

  it('the same pass sent the customer, both products as items, an exact invoice and the payment applied', async () => {
    const conn = (await accountingTokens(db, tenantId))!;
    const cust = [...qb.table('Customer').values()][0]!;
    expect(cust).toMatchObject({ DisplayName: 'Maria Gonzalez', PrimaryEmailAddr: { Address: `maria-${run}@example.test` }, BillAddr: { Line1: '12 Elm St', City: 'Austin', PostalCode: '78702' }, Notes: 'Rent Hatch customer' });
    const castle = qb.table('Item').get((await getLink(db, tenantId, 'product', productId))!.remoteId)!;
    expect(castle).toMatchObject({ Name: 'Castle Bounce House', Sku: 'CASTLE-1', UnitPrice: 225, Type: 'Service', Taxable: true, IncomeAccountRef: { value: conn.settings.incomeAccountId } });
    invoiceId = (await getLink(db, tenantId, 'invoice', orderId))!.remoteId;
    const inv = qb.table('Invoice').get(invoiceId)!;
    const o = await orderRow(orderId);
    expect(inv).toMatchObject({ DocNumber: o.number, ShipDate: '2027-04-10', DueDate: '2027-04-10', EmailStatus: 'NotSet', BillEmail: { Address: `maria-${run}@example.test` }, ShipAddr: { Line1: '1100 Congress Ave' } });
    expect(String(inv.PrivateNote)).toContain(`/qb-${run}/orders/${orderId}`);
    expect(lineSum(inv.Line)).toBe(Number(o.total_cents));
    const lines = inv.Line as { Amount: number; Description: string; SalesItemLineDetail: { ItemRef: { value: string }; Qty: number } }[];
    expect(lines.find((l) => l.Description === 'Snow Cone Machine')).toMatchObject({ SalesItemLineDetail: { Qty: 2, ItemRef: { value: (await getLink(db, tenantId, 'product', product2Id))!.remoteId } } });
    expect(lines.find((l) => l.Description === 'Discount')!.Amount).toBe(-10);
    expect(lines.find((l) => l.Description.startsWith('Sales tax'))!.SalesItemLineDetail.ItemRef.value).toBe(conn.settings.setup!.items!.tax);
    const pay = [...qb.table('Payment').values()][0]!;
    expect(pay).toMatchObject({ TotalAmt: 50, DepositToAccountRef: { value: '4' }, Line: [{ Amount: 50, LinkedTxn: [{ TxnId: invoiceId, TxnType: 'Invoice' }] }] });
  });

  it('nothing changed: the next pass sends nothing and makes no setup calls; the outbox is empty', async () => {
    const m = qb.mark();
    const r = await sync();
    expect(r.sent).toBe(0);
    expect((await owner.db.execute(sql`select count(*)::int as n from accounting_outbox where tenant_id = ${tenantId}::uuid`))[0]).toEqual({ n: 0 });
    expect(qb.since(m).filter((o) => o.op !== 'get')).toHaveLength(0);
  });

  it('a customer edit updates the customer and the email on their invoice', async () => {
    await updateCustomer(db, tenantId, actor, customerId, customerSchema.parse({ firstName: 'Maria', lastName: 'Gonzalez', email: `maria.g-${run}@example.test`, phone: '512-555-0142', phoneSecondary: '512-555-0199', address: { line1: '14 Oak St', city: 'Austin', region: 'TX', postalCode: '78702', country: 'US' } }));
    const m = qb.mark();
    await sync();
    const ops = qb.since(m);
    expect(ops.find((o) => o.op === 'update' && o.entity === 'Customer')!.body).toMatchObject({ sparse: true, PrimaryEmailAddr: { Address: `maria.g-${run}@example.test` }, BillAddr: { Line1: '14 Oak St' } });
    expect(qb.table('Invoice').get(invoiceId)!.BillEmail).toEqual({ Address: `maria.g-${run}@example.test` });
    expect(ops.some((o) => o.op === 'create' && o.entity === 'Invoice')).toBe(false);
  });

  it('a product rename updates its item; archiving makes it inactive', async () => {
    await owner.db.execute(sql`update products set name = 'Royal Castle Bounce House' where id = ${productId}::uuid`);
    await sync();
    const item = qb.table('Item').get((await getLink(db, tenantId, 'product', productId))!.remoteId)!;
    expect(item.Name).toBe('Royal Castle Bounce House');
    await setProductStatus(db, tenantId, actor, product2Id, 'archived');
    await sync();
    expect(qb.table('Item').get((await getLink(db, tenantId, 'product', product2Id))!.remoteId)!.Active).toBe(false);
  });

  it('an order edited after it synced updates the same invoice, to the cent', async () => {
    await setProductStatus(db, tenantId, actor, product2Id, 'active');
    await updateOrder(db, tenantId, actor, orderId, orderSchema.parse({
      customerId, locationId, startsAt: new Date(Date.UTC(2027, 3, 10, 18)), endsAt: new Date(Date.UTC(2027, 3, 10, 23)), eventMiles: 18.4,
      eventAddress: { line1: '1100 Congress Ave', city: 'Austin', region: 'TX', postalCode: '78701', country: 'US', lat: 30.2747, lng: -97.7404 },
      lines: [{ productId, quantity: 2, serviceMode: 'staffed' }, { productId: product2Id, quantity: 2, serviceMode: 'staffed' }], discount: { kind: 'amount', value: 10 },
    }), prefs);
    const m = qb.mark();
    await sync();
    expect(qb.since(m).filter((o) => o.entity === 'Invoice' && o.op === 'create')).toHaveLength(0);
    expect(lineSum(qb.table('Invoice').get(invoiceId)!.Line)).toBe(Number((await orderRow(orderId)).total_cents));
  });

  it('a tip-only payment and a card fee: the invoice gets Tip and Card fee lines; payments are amount + tip + fee', async () => {
    const tip = await recordTip(db, tenantId, actor, orderId, prefs, { method: 'cash', tip: 15 });
    const paid = await recordPayment(db, tenantId, actor, orderId, prefs, { method: 'check', amount: 20 });
    await owner.db.execute(sql`update payments set fee_cents = 300 where id = ${paid.payment.id}::uuid`);
    await sync();
    const inv = qb.table('Invoice').get(invoiceId)!;
    const lines = inv.Line as { Description: string; Amount: number }[];
    expect(lines.find((l) => l.Description.startsWith('Tip'))!.Amount).toBe(15);
    expect(lines.find((l) => l.Description === 'Card fee')!.Amount).toBe(3);
    expect(qb.table('Payment').get((await getLink(db, tenantId, 'payment', tip.payment.id))!.remoteId)).toMatchObject({ TotalAmt: 15 });
    expect(qb.table('Payment').get((await getLink(db, tenantId, 'payment', paid.payment.id))!.remoteId)).toMatchObject({ TotalAmt: 23 });
    expect(lineSum(inv.Line)).toBe(Number((await orderRow(orderId)).total_cents) + 1500 + 300);
  });

  it('a voided payment is voided in QuickBooks and its tip comes off the invoice', async () => {
    const [tipPay] = await owner.db.execute<{ id: string }>(sql`select id from payments where order_id = ${orderId}::uuid and amount_cents = 0`);
    await owner.db.execute(sql`update payments set status = 'void' where id = ${tipPay!.id}::uuid`);
    const m = qb.mark();
    await sync();
    const remote = (await getLink(db, tenantId, 'payment', tipPay!.id))!.remoteId;
    expect(qb.since(m).some((o) => o.op === 'void' && o.entity === 'Payment' && o.id === remote)).toBe(true);
    expect((qb.table('Invoice').get(invoiceId)!.Line as { Description: string }[]).some((l) => l.Description.startsWith('Tip'))).toBe(false);
  });

  it('our own payments and credits are never reported as "changed in QuickBooks"', async () => {
    expect((await recentSyncLog(db, tenantId, 200)).filter((l) => l.message?.includes("Rent Hatch's version was kept"))).toHaveLength(0);
  });

  it('a record deleted in QuickBooks is created again; stale SyncToken and "busy" are retried', async () => {
    qb.table('Invoice').delete(invoiceId);
    await owner.db.execute(sql`update orders set discount_note = 'Returning customer' where id = ${orderId}::uuid`);
    await sync();
    const relinked = (await getLink(db, tenantId, 'invoice', orderId))!.remoteId;
    expect(relinked).not.toBe(invoiceId);
    invoiceId = relinked;
    expect((await recentSyncLog(db, tenantId)).some((l) => l.message?.includes('deleted in QuickBooks'))).toBe(true);
    // Someone edits the invoice in QuickBooks; then a busy answer and a stale token on the way.
    qb.table('Invoice').get(invoiceId)!.SyncToken = '7';
    qb.failNext(/^POST \/invoice$/, '3001', 429, 'Too many requests');
    qb.failNext(/^POST \/invoice$/, '5010', 400, 'Stale Object Error');
    await owner.db.execute(sql`update orders set discount_note = 'Loyal customer' where id = ${orderId}::uuid`);
    const r = await sync();
    expect(r.failed).toBe(0);
    expect((await recentSyncLog(db, tenantId)).some((l) => l.message?.includes("Rent Hatch's version was kept"))).toBe(true);
    expect((qb.table('Invoice').get(invoiceId)!.Line as { Description: string }[]).some((l) => l.Description === 'Discount: Loyal customer')).toBe(true);
  });

  it('two customers with the same name: the second gets its email added (QuickBooks 6240)', async () => {
    qb.table('Customer').set('77', { Id: '77', SyncToken: '0', DisplayName: 'Sam Lee', PrimaryEmailAddr: { Address: 'other@example.test' } });
    const sam = (await createCustomer(db, tenantId, actor, customerSchema.parse({ firstName: 'Sam', lastName: 'Lee', email: `sam-${run}@example.test`, address: { country: 'US' } }))).id;
    await book({ cust: sam, pay: 25 });
    const r = await sync();
    expect(r.failed).toBe(0);
    const remote = qb.table('Customer').get((await getLink(db, tenantId, 'customer', sam))!.remoteId)!;
    expect(remote.DisplayName).toBe(`Sam Lee (sam-${run}@example.test)`);
    expect(qb.table('Customer').get('77')!.PrimaryEmailAddr).toEqual({ Address: 'other@example.test' }); // the other Sam untouched
  });

  it('cancel with nothing paid voids the invoice', async () => {
    const id = await book({});
    await sync();
    const inv = (await getLink(db, tenantId, 'invoice', id))!.remoteId;
    await cancelOrder(db, tenantId, actor, id, prefs, { reason: 'Customer changed plans', outcome: 'none', notifyCustomer: false });
    await sync();
    expect(qb.table('Invoice').get(inv)!.voided).toBe(true);
    expect((await getLink(db, tenantId, 'invoice', id))!.fingerprint).toBe('void');
  });

  it('cancel with money kept: a credit memo clears the unpaid part (applied with a $0 payment); the refund is a refund receipt', async () => {
    await cancelOrder(db, tenantId, actor, orderId, prefs, { reason: 'Customer changed plans', outcome: 'refund', amount: 30, notifyCustomer: false });
    await sync();
    const memo = qb.table('CreditMemo').get((await getLink(db, tenantId, 'credit_memo', `cancel:${orderId}`))!.remoteId)!;
    const apply = qb.table('Payment').get((await getLink(db, tenantId, 'apply_payment', `cancel:${orderId}`))!.remoteId)!;
    expect(apply).toMatchObject({ TotalAmt: 0, Line: [{ LinkedTxn: [{ TxnId: invoiceId, TxnType: 'Invoice' }] }, { LinkedTxn: [{ TxnId: memo.Id, TxnType: 'CreditMemo' }] }] });
    expect(qb.balance(invoiceId)).toBe(0); // nothing left open in QuickBooks
    const conn = (await accountingTokens(db, tenantId))!;
    expect((memo.Line as { SalesItemLineDetail: { ItemRef: { value: string } } }[])[0]!.SalesItemLineDetail.ItemRef.value).toBe(conn.settings.setup!.items!.cancellation);
    // Rent Hatch gave the $30 back across the payments (newest first): one refund receipt each, reversing the main item.
    const rrs = [...qb.table('RefundReceipt').values()];
    expect(lineSum(rrs.flatMap((r) => r.Line as unknown[]))).toBe(3000);
    const castle = (await getLink(db, tenantId, 'product', productId))!.remoteId;
    for (const rr of rrs) expect(rr).toMatchObject({ DepositToAccountRef: { value: '4' }, Line: [{ SalesItemLineDetail: { ItemRef: { value: castle } } }] });
  });

  it('gift cards: a sale is a sales receipt to the liability; using one is an applied credit memo', async () => {
    const card = await issueGiftCard(db, tenantId, actor, { amount: 100, paidBy: 'card' });
    const id = await book({ pay: 10 });
    await redeemGiftCard(db, tenantId, actor, id, prefs, { code: card.code, maxCents: 4000 });
    const r = await sync();
    expect(r.failed).toBe(0);
    const conn = (await accountingTokens(db, tenantId))!;
    const sale = qb.table('SalesReceipt').get((await getLink(db, tenantId, 'sales_receipt', card.id))!.remoteId)!;
    expect(sale).toMatchObject({ DocNumber: `GC-${card.code.slice(-4)}`, Line: [{ Amount: 100, SalesItemLineDetail: { ItemRef: { value: conn.settings.setup!.items!.gift_card } } }] });
    const [gp] = await owner.db.execute<{ id: string }>(sql`select id from payments where order_id = ${id}::uuid and method = 'gift_card'`);
    const memo = qb.table('CreditMemo').get((await getLink(db, tenantId, 'credit_memo', `pay:${gp!.id}`))!.remoteId)!;
    expect(memo).toMatchObject({ Line: [{ Amount: 40, SalesItemLineDetail: { ItemRef: { value: conn.settings.setup!.items!.gift_card } } }] });
    expect(qb.table('Payment').get((await getLink(db, tenantId, 'apply_payment', `pay:${gp!.id}`))!.remoteId)).toMatchObject({ TotalAmt: 0 });
  });

  it('two syncs at once never send twice (one waits its turn)', async () => {
    const id = await book({ pay: 15 });
    const before = qb.table('Invoice').size;
    const [a, b] = await Promise.all([sync(), sync()]);
    // When they overlap, one reports busy; when the first finishes before the second starts, neither does and
    // the second finds nothing left. Either way the invoice goes once.
    expect([a.busy, b.busy].filter(Boolean).length).toBeLessThanOrEqual(1);
    expect(qb.table('Invoice').size).toBe(before + 1);
    expect(await getLink(db, tenantId, 'invoice', id)).not.toBeNull();
  });

  it('a QuickBooks failure waits with its reason (health, owner activity log), then "Retry" sends it', async () => {
    const id = await book({ pay: 12 });
    qb.failNext(/^POST \/invoice$/, '6000', 400, 'A business validation error has occurred: Invalid account');
    const r = await sync();
    expect(r.failed).toBe(1);
    const h = await accountingHealth(db, tenantId);
    expect(h.attention[0]).toMatchObject({ entity: 'order', localId: id, attempts: 1, label: expect.stringMatching(/^Order Q-/) });
    expect(h.attention[0]!.error).toContain('Invalid account');
    const acts = await owner.db.execute<{ name: string; outcome: string; message: string }>(sql`select name, outcome, message from activity_events where tenant_id = ${tenantId}::uuid and name like 'QuickBooks:%' order by at desc`);
    expect(acts.some((a) => a.outcome === 'fail' && a.message.includes('Invalid account'))).toBe(true);
    expect(acts.some((a) => a.outcome === 'ok' && a.name === 'QuickBooks: Invoice create')).toBe(true);
    await retryAccountingNow(db, tenantId);
    const r2 = await sync();
    expect(r2.failed).toBe(0);
    expect(await getLink(db, tenantId, 'invoice', id)).not.toBeNull();
    expect((await accountingHealth(db, tenantId)).attention).toHaveLength(0);
  });

  it('"Send past records" queues everything from a date; already-sent records are not sent again', async () => {
    const n = await queueAccountingBackfill(db, tenantId, '2020-01-01');
    expect(n).toBeGreaterThan(5);
    const m = qb.mark();
    const r = await sync();
    expect(r.failed).toBe(0);
    expect(qb.since(m).filter((o) => o.op === 'create')).toHaveLength(0);
  });

  it('an expired access token is renewed (and the new refresh token kept) before sending', async () => {
    await owner.db.execute(sql`update accounting_connections set access_expires_at = now() - interval '1 minute' where tenant_id = ${tenantId}::uuid`);
    await book({ pay: 20 });
    await sync();
    expect(qb.calls.some((c) => c.includes('/oauth2/v1/tokens/bearer'))).toBe(true);
    expect((await accountingTokens(db, tenantId))!).toMatchObject({ accessToken: `new-access-${run}`, refreshToken: `new-refresh-${run}` });
  });

  it('only the real outside edit was reported as "changed in QuickBooks"', async () => {
    expect((await recentSyncLog(db, tenantId, 500)).filter((l) => l.message?.includes("Rent Hatch's version was kept"))).toHaveLength(1);
  });

  it('paused: nothing is sent', async () => {
    await saveAccountingSettings(db, tenantId, actor, { enabled: false, syncFrom: '2020-01-01' });
    await book({ pay: 20 });
    const m = qb.mark();
    const r = await sync();
    expect(r.message).toMatch(/paused/);
    expect(qb.since(m)).toHaveLength(0);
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

// ---- import from QuickBooks ----------------------------------------------------------------------------------------

describe('QuickBooks: import 2026 orders into Rent Hatch', () => {
  const line = (id: string, name: string, amount: number, extra: Record<string, unknown> = {}) => ({
    DetailType: 'SalesItemLineDetail', Amount: amount, Description: extra.Description ?? name.split(':').pop(),
    SalesItemLineDetail: { ItemRef: { value: id, name }, Qty: extra.Qty ?? 1, TaxCodeRef: { value: 'NON' }, ...(extra.detail as object ?? {}) },
  });
  const sub = (amount: number) => ({ DetailType: 'SubTotalLineDetail', Amount: amount, SubTotalLineDetail: {} });
  const put = (entity: string, r: Record<string, unknown>) => qb.table(entity).set(String(r.Id), { SyncToken: '0', ...r } as R);
  const count = async (q: ReturnType<typeof sql>) => Number((await owner.db.execute<{ n: string }>(q))[0]!.n);
  const byNumber = async (n: string) => (await owner.db.execute<{ id: string; status: string; paid_cents: string; total_cents: string; internal_notes: string; customer_id: string; location_id: string }>(
    sql`select id, status, paid_cents, total_cents, internal_notes, customer_id, location_id from orders where tenant_id = ${tenantId}::uuid and number = ${n}`))[0]!;
  const importNow = () => runQuickbooksImport(db, tenantId, { from: '2026-01-01', userId: actor.userId, fetch: qb.f });

  beforeAll(async () => {
    await saveAccountingSettings(db, tenantId, actor, { enabled: true, syncFrom: '2020-01-01' });
    put('Customer', { Id: 'c1', DisplayName: 'Lopez Party Co', CompanyName: 'Lopez Party Co', PrimaryEmailAddr: { Address: `lopez-${run}@example.test` }, PrimaryPhone: { FreeFormNumber: '(210) 555-0101' } });
    put('Customer', { Id: 'c2', DisplayName: 'Maria G.', GivenName: 'Maria', PrimaryEmailAddr: { Address: `MARIA.G-${run}@example.test` } });
    put('Customer', { Id: 'c3', DisplayName: 'St. Mary School' });
    const c = (id: string, name: string) => ({ value: id, name });
    put('Invoice', { Id: 'i1', DocNumber: '1001', TxnDate: '2026-03-17', DueDate: '2026-04-01', CustomerRef: c('c1', 'Lopez Party Co'), CustomerMemo: { value: 'For party #5612 on 3/24/26' }, BillEmail: { Address: `lopez-${run}@example.test` },
      Line: [line('qi-castle', 'Bounce:Royal Castle Bounce House (AUS)', 300, { Qty: 2 }), line('qi-disc', 'Discount:Franchisee Discount', -60, { Qty: 300 }), line('qi-waiver', 'Damage Waiver', 30), line('qi-travel', 'Travel:Travel', 45), sub(315)],
      TotalAmt: 315, Balance: 0, LinkedTxn: [{ TxnId: 'p1', TxnType: 'Payment' }] });
    put('Invoice', { Id: 'i2', DocNumber: '1002', TxnDate: '2026-12-01', CustomerRef: c('c2', 'Maria G.'), CustomerMemo: { value: 'Birthday on October 17, 2027' }, Line: [line('qi-castle', 'Bounce:Royal Castle Bounce House (AUS)', 225), line('qi-hol', 'Holidays', 50)], TotalAmt: 275, Balance: 275 });
    put('Invoice', { Id: 'i3', DocNumber: '1003', TxnDate: '2026-10-06', CustomerRef: c('c3', 'St. Mary School'), PrivateNote: 'Called off', Line: [line('qi-castle', 'Bounce:Royal Castle Bounce House (AUS)', 0, { Qty: 0 })], TotalAmt: 0, Balance: 0 });
    put('Invoice', { Id: 'i4', DocNumber: '1004', TxnDate: '2026-05-05', CustomerRef: c('c1', 'Lopez Party Co'), Line: [line('qi-castle', 'Bounce:Royal Castle Bounce House (AUS)', 100)], TotalAmt: 999, Balance: 999 });
    put('Invoice', { Id: 'i5', DocNumber: '1005', TxnDate: '2026-06-06', CustomerRef: c('c1', 'Lopez Party Co'), CustomerMemo: { value: 'Thank you!' }, Line: [line('qi-snow', 'Snow Cone Machine', 2200), line('qi-waiver', 'Damage Waiver', 245)], TotalAmt: 2445, Balance: 1445 });
    put('Payment', { Id: 'p1', TxnDate: '2026-04-17', TotalAmt: 315, PaymentRefNum: '4411', Line: [{ Amount: 315, LinkedTxn: [{ TxnId: 'i1', TxnType: 'Invoice' }] }] });
    put('Payment', { Id: 'p2', TxnDate: '2026-07-01', TotalAmt: 1000, Line: [{ Amount: 1000, LinkedTxn: [{ TxnId: 'i5', TxnType: 'Invoice' }] }] });
    put('Payment', { Id: 'p0', TxnDate: '2026-04-17', TotalAmt: 0, Line: [] });
    put('SalesReceipt', { Id: 's1', DocNumber: '2001', TxnDate: '2026-06-20', CustomerRef: c('c3', 'St. Mary School'), Line: [line('qi-pop', 'Popcorn', 100)], TotalAmt: 100 });
    put('Estimate', { Id: 'e1', DocNumber: '3001', TxnDate: '2026-12-10', ExpirationDate: '2027-01-10', TxnStatus: 'Pending', CustomerRef: c('c1', 'Lopez Party Co'), CustomerMemo: { value: 'Fair on Nov 3rd, 2027' }, Line: [line('qi-castle', 'Bounce:Royal Castle Bounce House (AUS)', 225)], TotalAmt: 225 });
    put('Estimate', { Id: 'e2', DocNumber: '3002', TxnDate: '2026-02-10', TxnStatus: 'Accepted', CustomerRef: c('c1', 'Lopez Party Co'), Line: [line('qi-castle', 'Castle', 225)], TotalAmt: 225 });
    put('RefundReceipt', { Id: 'r1', DocNumber: '4001', TxnDate: '2026-08-01', CustomerRef: c('c1', 'Lopez Party Co'), Line: [], TotalAmt: 50 });
  });

  it('reads event dates written in the message, in the ways people write them', () => {
    expect(dateInText('For x #5612 on 3/24/26 \n Mary', '2026-03-17')).toBe('2026-03-24');
    expect(dateInText('x #5525 on October 17, 2026', '2026-03-24')).toBe('2026-10-17');
    expect(dateInText('x #6067 on October 10th.', '2026-10-10')).toBe('2026-10-10');
    expect(dateInText('x / x #2589 Oct 23 2026', '2026-01-01')).toBe('2026-10-23');
    expect(dateInText('order #327', '2026-06-06')).toBeNull();
    expect(dateInText('on 2/30/26', '2026-01-01')).toBeNull();
  });

  it('previews: items matched, event dates, warehouse, totals checked; a total that does not match is held back', async () => {
    const p = await previewQuickbooksImport(db, tenantId, '2026-01-01', {}, { fetch: qb.f });
    expect(p.counts).toMatchObject({ salesReceipts: 1, estimates: 2, refundReceipts: 1 });
    // Invoices Rent Hatch itself sent earlier are already linked: shown as already in Rent Hatch, never imported.
    expect(p.docs.filter((x) => x.already).every((x) => !['1001', '1002', '1003', '1004', '1005'].includes(x.number))).toBe(true);
    const t = Object.fromEntries(p.items.map((i) => [i.name, i.target]));
    expect(t['Bounce:Royal Castle Bounce House (AUS)']).toEqual({ kind: 'product', productId });
    expect(t['Snow Cone Machine']).toEqual({ kind: 'product', productId: product2Id });
    expect(t).toMatchObject({ 'Damage Waiver': { kind: 'waiver' }, 'Travel:Travel': { kind: 'travel' }, 'Discount:Franchisee Discount': { kind: 'discount' }, Holidays: { kind: 'misc' }, Popcorn: { kind: 'custom' } });
    const d = Object.fromEntries(p.docs.map((x) => [x.number, x]));
    expect(d['1001']).toMatchObject({ eventDate: '2026-03-24', eventDateFrom: 'message', status: 'completed', totalCents: 31_500, paidCents: 31_500, rentHatchTotalCents: 31_500, problems: [], location: 'Austin' });
    expect(d['1002']).toMatchObject({ eventDate: '2027-10-17', status: 'booked', paidCents: 0, customerNew: false });
    expect(d['1003']).toMatchObject({ status: 'cancelled', totalCents: 0 });
    expect(d['1004']!.problems.join(' ')).toMatch(/\$100\.00.*\$999\.00/);
    expect(d['1005']).toMatchObject({ eventDateFrom: 'document date', rentHatchTotalCents: 244_500, paidCents: 100_000 });
    expect(d['2001']).toMatchObject({ kind: 'sales_receipt', paidCents: 10_000, status: 'completed' });
    expect(d['3001']).toMatchObject({ kind: 'estimate', status: 'quote_sent', eventDate: '2027-11-03' });
    expect(p.byHand.map((x) => x.number).sort()).toEqual(['3002', '4001']);
    expect(p.ready).toBe(6);
    expect(await count(sql`select count(*) n from orders where tenant_id = ${tenantId}::uuid and number in ('1001','1002','1003','1005','2001','3001')`)).toBe(0);
  });

  it('imports in the final state, sends no message, and sends nothing back to QuickBooks', async () => {
    const msgs = await count(sql`select count(*) n from messages where tenant_id = ${tenantId}::uuid`);
    const customersBefore = await count(sql`select count(*) n from customers where tenant_id = ${tenantId}::uuid`);
    const m = qb.mark();
    const r = await importNow();
    expect(r).toMatchObject({ imported: 6, customersCreated: 2 });
    expect(r.failed.map((f) => f.number)).toEqual(['1004']);
    // Reading only: no create, update, void or delete in QuickBooks.
    expect(qb.since(m).filter((o) => o.op !== 'query' && o.op !== 'get')).toEqual([]);

    const o1 = await byNumber('1001');
    expect(o1).toMatchObject({ status: 'completed', paid_cents: '31500', total_cents: '31500', location_id: locationId });
    expect(o1.internal_notes).toMatch(/QuickBooks invoice 1001.*\n.*message/s);
    const o2 = await byNumber('1002');
    expect(o2).toMatchObject({ status: 'booked', paid_cents: '0', customer_id: customerId }); // matched Maria by email
    expect(await count(sql`select count(*) n from reservations where tenant_id = ${tenantId}::uuid and order_id = ${o2.id}::uuid`)).toBe(1);
    expect(await count(sql`select count(*) n from reservations where tenant_id = ${tenantId}::uuid and order_id = ${o1.id}::uuid`)).toBe(0);
    expect((await byNumber('1003')).status).toBe('cancelled');
    expect((await byNumber('1005')).internal_notes).toMatch(/invoice date/);
    expect(await byNumber('2001')).toMatchObject({ status: 'completed', paid_cents: '10000' });
    expect((await byNumber('3001')).status).toBe('quote_sent');
    expect(await count(sql`select count(*) n from customers where tenant_id = ${tenantId}::uuid`)).toBe(customersBefore + 2);
    expect(await count(sql`select count(*) n from customers where tenant_id = ${tenantId}::uuid and company_name = 'St. Mary School' and email is null and phone is null`)).toBe(1);
    expect(await count(sql`select count(*) n from messages where tenant_id = ${tenantId}::uuid`)).toBe(msgs);
    // Linked to their QuickBooks records with what Rent Hatch would send (the baseline), nothing left to send.
    const links = await owner.db.execute<{ entity: string; remote_id: string; fingerprint: string }>(sql`select entity, remote_id, fingerprint from accounting_links where tenant_id = ${tenantId}::uuid and remote_id in ('i1','i2','i3','i5','sr:s1','e1','p1','p2','c1','c3')`);
    expect(links.map((l) => `${l.entity}:${l.remote_id}`).sort()).toEqual(['customer:c1', 'customer:c3', 'estimate:e1', 'invoice:i1', 'invoice:i2', 'invoice:i3', 'invoice:i5', 'invoice:sr:s1', 'payment:p1', 'payment:p2', 'payment:sr:s1'].sort());
    expect(links.find((l) => l.remote_id === 'i3')!.fingerprint).toBe('void');
    expect(links.filter((l) => ['i1', 'i2', 'i5', 'p1', 'p2', 'c1', 'c3'].includes(l.remote_id)).every((l) => l.fingerprint !== 'imported')).toBe(true);
    expect(await count(sql`select count(*) n from accounting_outbox where tenant_id = ${tenantId}::uuid and local_id in (${o1.id}, ${o2.id})`)).toBe(0);
    // A sync afterwards (the earlier paused test's order goes out now) touches none of the imported records.
    const s = qb.mark();
    await sync();
    const writes = qb.since(s).filter((o) => o.op !== 'query' && o.op !== 'get');
    expect(writes.filter((w) => ['i1', 'i2', 'i3', 'i5', 'p1', 'p2', 's1', 'c1', 'c2', 'c3'].includes(String(w.id)))).toEqual([]);
    expect(writes.filter((w) => w.op === 'create' && ['1001', '1002', '1003', '1005', '2001', '3001'].includes(String(w.body?.DocNumber)))).toEqual([]);
    expect(writes.filter((w) => w.entity === 'Customer')).toEqual([]);
  });

  it('running it again brings in nothing twice', async () => {
    const r = await importNow();
    expect(r).toMatchObject({ imported: 0, customersCreated: 0 });
    expect(r.already).toBeGreaterThanOrEqual(6);
    expect(await count(sql`select count(*) n from orders where tenant_id = ${tenantId}::uuid and number = '1001'`)).toBe(1);
  });

  it('a later change in Rent Hatch updates the same QuickBooks invoice (no new one)', async () => {
    const o2 = await byNumber('1002');
    const full = (await getOrder(db, tenantId, o2.id))!;
    await updateOrder(db, tenantId, actor, o2.id, orderInputFrom(full, full.lines, [], { travelFee: 40, travelFeeOverridden: true }), prefs, full.version);
    const m = qb.mark();
    await sync();
    const writes = qb.since(m).filter((o) => o.op !== 'query' && o.op !== 'get');
    expect(writes.map((w) => `${w.op} ${w.entity} ${w.id}`)).toContain('update Invoice i2');
    // Nothing else imported is touched, and no second invoice is made for any of them.
    expect(writes.filter((w) => ['i1', 'i3', 'i5', 'p1', 'p2', 's1', 'c1', 'c3'].includes(String(w.id)))).toEqual([]);
    expect(writes.filter((w) => w.op === 'create' && ['1001', '1002', '1003', '1005', '2001', '3001'].includes(String(w.body?.DocNumber)))).toEqual([]);
    expect(lineSum(qb.table('Invoice').get('i2')!.Line)).toBe(31_500);
  });
});
