/** Bank feeds with a fake Plaid: connect, sync, the deposit check from the bank's side, month end, reconnect. */
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { config } from 'dotenv';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { customerSchema } from '@rental/core';
import { createCustomer, createDb, schema, setupOrganization, withTenant } from '@rental/db';
import { createLease, createProperty, setupTrustAccounting } from './setup';
import { recordManualReceipt } from './rent';
import { assignFeedAccount, connectBankFeed, disconnectBankFeed, feedAmountMinor, feedStatementLines, feedTargets, listBankFeeds, markBankFeedReconnected, syncBankFeed } from './bank-feed';
import { PlaidError, setPlaidTransport, type PlaidTxn } from './plaid';

config({ path: resolve(import.meta.dirname, '../../../../../.env'), quiet: true });
const app = createDb(process.env.DATABASE_URL!, { max: 4 });
const owner = createDb(process.env.DATABASE_URL_OWNER!, { max: 1 });
const db = app.db;
const run = randomUUID().slice(0, 8);
const actor = { type: 'user' as const, userId: `feed-${run}`, role: 'owner' };
let tenantId = '';
let leaseId = '';
let today = '';

// The fake bank: what Plaid would return.
const fake = { lines: [] as PlaidTxn[], removed: [] as string[], failWith: null as string | null, removedItems: 0, calls: [] as string[] };
const txn = (id: string, date: string, amount: number, name: string, pending = false): PlaidTxn =>
  ({ transaction_id: `${id}-${run}`, account_id: 'acc-checking', amount, date, name, merchant_name: null, pending, iso_currency_code: 'USD' });

beforeAll(async () => {
  process.env.PLAID_CLIENT_ID ||= 'test';
  process.env.PLAID_SECRET ||= 'test';
  setPlaidTransport(async (path, body) => {
    fake.calls.push(path);
    if (fake.failWith && path === '/transactions/sync') throw new PlaidError(fake.failWith, 'ITEM_ERROR', 'fake', null);
    switch (path) {
      case '/link/token/create': return { link_token: `link-sandbox-${body.access_token ? 'update' : 'new'}`, expiration: '2030-01-01T00:00:00Z' };
      case '/item/public_token/exchange': return { access_token: `access-sandbox-${run}`, item_id: `item-${run}` };
      case '/accounts/get': return { accounts: [
        { account_id: 'acc-checking', name: 'Checking', official_name: 'Trust Checking', mask: '1000', type: 'depository', subtype: 'checking' },
        { account_id: 'acc-savings', name: 'Savings', official_name: null, mask: '2000', type: 'depository', subtype: 'savings' },
      ], item: { item_id: `item-${run}`, institution_id: 'ins_1', institution_name: 'First Test Bank' } };
      case '/transactions/sync': {
        const added = fake.lines.splice(0);
        const removed = fake.removed.splice(0).map((transaction_id) => ({ transaction_id }));
        return { added, modified: [], removed, next_cursor: `c-${fake.calls.length}`, has_more: false };
      }
      case '/item/remove': fake.removedItems++; return { request_id: 'r' };
      default: throw new Error(`unexpected ${path}`);
    }
  });
  await owner.db.insert(schema.users).values([{ id: actor.userId, name: 'Feed', email: `feed-${run}@example.test` }]);
  tenantId = (await setupOrganization(db, { userId: actor.userId }, {
    slug: `feed-${run}`, name: 'Feed test', verticals: ['property'],
    location: { name: 'San Antonio', code: 'SAT', address: { line1: '1 Main', city: 'San Antonio', country: 'US', lat: 29.42, lng: -98.49 } },
  } as Parameters<typeof setupOrganization>[2])).id;
  await owner.db.execute(sql`update public.tenants set verticals = array_append(verticals, 'property') where id = ${tenantId} and not 'property' = any(verticals)`);
  const bank = { institution: 'First Test Bank', title: 'Feed', routingNumber: '111000025', accountNumber: '000123456' };
  await setupTrustAccounting(db, tenantId, actor, { trust: bank, operating: bank });
  const o = (await createCustomer(db, tenantId, actor, customerSchema.parse({ firstName: 'Olive', lastName: 'Owner', email: `o-${run}@example.test`, address: { country: 'US' } }))).id;
  const t = (await createCustomer(db, tenantId, actor, customerSchema.parse({ firstName: 'Terry', lastName: 'Tenant', email: `t-${run}@example.test`, address: { country: 'US' } }))).id;
  const p = await createProperty(db, tenantId, actor, { code: `F${run.slice(0, 4)}`, name: 'Elm', line1: '1 Elm', city: 'San Antonio', region: 'TX', owners: [{ partyId: o, shareBp: 10_000 }], managementBp: 800, startsOn: '2026-01-01' });
  leaseId = await createLease(db, tenantId, actor, { unitId: p.unitId, tenantPartyId: t, startsOn: '2026-01-01', rentMinor: 150_000, chargePlacementFee: false });
  today = (await withTenant(db, tenantId, async (tx) => Array.from(await tx.execute<{ d: string }>(sql`select current_date::text as d`))))[0]!.d;
}, 120_000);

afterAll(async () => {
  setPlaidTransport();
  await app.client.end();
  await owner.client.end();
});

const deposited = async (id: string) => (await withTenant(db, tenantId, async (tx) => Array.from(await tx.execute<{ d: string | null; n: string | null }>(sql`
  select deposited_on::text as d, deposit_note as n from property.receipts where id = ${id}`))))[0]!;

describe('bank feed', () => {
  it('turns Plaid amounts into money in (+) and money out (-)', () => {
    expect(feedAmountMinor(-1800)).toBe(180_000);
    expect(feedAmountMinor(12.65)).toBe(-1265);
    expect(feedAmountMinor(-0.1 - 0.2)).toBe(30);
  });

  it('connects, ties the checking account to trust, syncs, and marks matching checks deposited', async () => {
    const check = await recordManualReceipt(db, tenantId, actor, { leaseId, amountMinor: 150_000, method: 'check', idempotencyKey: `c1-${run}` });
    const a = await recordManualReceipt(db, tenantId, actor, { leaseId, amountMinor: 40_000, method: 'money_order', idempotencyKey: `c2-${run}` });
    const b = await recordManualReceipt(db, tenantId, actor, { leaseId, amountMinor: 25_000, method: 'check', idempotencyKey: `c3-${run}` });
    fake.lines.push(txn('d1', today, -1500, 'MOBILE DEPOSIT'), txn('d2', today, -650, 'BRANCH DEPOSIT'), txn('o1', today, 99.5, 'Office supplies'), txn('p1', today, -10, 'Pending', true));
    const feedId = await connectBankFeed(db, tenantId, actor, { publicToken: 'public-sandbox-abc123', institution: 'First Test Bank' });
    let [feed] = await listBankFeeds(db, tenantId);
    expect(feed).toMatchObject({ id: feedId, institution: 'First Test Bank', status: 'active' });
    expect(feed!.accounts.map((x) => x.name).sort()).toEqual(['Savings', 'Trust Checking']);
    // Lines came in on connect, but nothing is matched until the account is tied to the trust account.
    expect(feed!.accounts.find((x) => x.name === 'Trust Checking')!.lines).toBe(4);
    expect((await deposited(check)).d).toBeNull();
    const trust = (await feedTargets(db, tenantId)).find((x) => x.kind === 'trust')!;
    const checking = feed!.accounts.find((x) => x.name === 'Trust Checking')!.id;
    const savings = feed!.accounts.find((x) => x.name === 'Savings')!.id;
    // A single exact amount, and two payments received the same day adding up to one deposit.
    expect(await assignFeedAccount(db, tenantId, actor, checking, trust.id)).toBe(3);
    await expect(assignFeedAccount(db, tenantId, actor, savings, trust.id)).rejects.toThrow(/already that one/);
    const d = await deposited(check);
    expect(d).toEqual({ d: today, n: 'Matched to the bank feed: MOBILE DEPOSIT' });
    expect((await deposited(a)).d).toBe(today);
    expect((await deposited(b)).d).toBe(today);
    // Month end gets posted lines only; the pending one waits.
    const month = await feedStatementLines(db, tenantId, today.slice(0, 7));
    expect(month).toMatchObject({ lines: 3, pending: 1, total: 150_000 + 65_000 - 9_950 });
    expect(month!.csv).toContain(`${today},-99.50,Office supplies`);
    // A removed bank line is dropped from the month.
    fake.removed.push(`o1-${run}`);
    await syncBankFeed(db, tenantId, feedId);
    expect((await feedStatementLines(db, tenantId, today.slice(0, 7)))!.lines).toBe(2);
    [feed] = await listBankFeeds(db, tenantId);
    expect(feed!.lastSyncedAt).toBeTruthy();
  });

  it('leaves a deposit for a person when more than one set of payments could explain it', async () => {
    const [feed] = await listBankFeeds(db, tenantId);
    const ids = [];
    for (const [i, amt] of [10_000, 20_000, 15_000, 15_000, 7_000].entries()) {
      ids.push(await recordManualReceipt(db, tenantId, actor, { leaseId, amountMinor: amt, method: 'check', idempotencyKey: `amb${i}-${run}` }));
    }
    // $300 could be 100+200 or 150+150: left alone. $70 has exactly one payment: matched.
    fake.lines.push(txn('amb', today, -300, 'DEPOSIT'), txn('one', today, -70, 'DEPOSIT'));
    expect((await syncBankFeed(db, tenantId, feed!.id)).matched).toBe(1);
    expect((await Promise.all(ids.map(deposited))).map((d) => d.d)).toEqual([null, null, null, null, today]);
  });

  it('asks to reconnect when the bank login changed, and disconnects at Plaid too', async () => {
    const [feed] = await listBankFeeds(db, tenantId);
    fake.failWith = 'ITEM_LOGIN_REQUIRED';
    await expect(syncBankFeed(db, tenantId, feed!.id)).rejects.toThrow(/sign in again/);
    expect((await listBankFeeds(db, tenantId))[0]!.status).toBe('login_required');
    fake.failWith = null;
    await markBankFeedReconnected(db, tenantId, actor, feed!.id);
    expect((await listBankFeeds(db, tenantId))[0]!.status).toBe('active');
    await disconnectBankFeed(db, tenantId, actor, feed!.id);
    expect(fake.removedItems).toBe(1);
    expect(await listBankFeeds(db, tenantId)).toEqual([]);
  });
});
