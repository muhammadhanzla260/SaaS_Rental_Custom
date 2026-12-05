/** PM0-05 to PM0-07: ledger invariants against the real database as the restricted app role. */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql, type SQL } from 'drizzle-orm';
import { customerSchema } from '@rental/core';
import '../../scripts/env';
import { createDb, withTenant } from '../client';
import { users } from '../schema';
import { createCustomer } from './customers';
import { setupOrganization } from './organizations';
import { addPartyRole } from './party-roles';
import {
  closeLedgerPeriod, OPERATING_CHART, postLedgerEntries, releaseLedgerHold, reverseLedgerEntry, seedChartTx, TRUST_CHART, verifyLedger,
  type TrustEntry,
} from './trust-ledger';

const app = createDb(process.env.DATABASE_URL!, { max: 12 });
const owner = createDb(process.env.DATABASE_URL_OWNER!, { max: 2 });
const db = app.db;
const run = randomUUID().slice(0, 8);
const actor = { type: 'user' as const, userId: `led-${run}` };
const today = new Date().toISOString().slice(0, 10);
let tenantId = '';
let otherTenantId = '';
let ownerParty = '';
type Book = { id: string; acc: Record<string, string> };

async function rejectsWith(p: Promise<unknown>, re: RegExp) {
  const e = await p.then(() => null, (x: unknown) => x as Error & { cause?: Error });
  expect(e, 'expected a rejection').not.toBeNull();
  expect(`${e!.message} ${e!.cause?.message ?? ''}`).toMatch(re);
}

const query = async <T extends Record<string, unknown>>(q: SQL, tenant = tenantId) =>
  Array.from(await withTenant(db, tenant, (tx) => tx.execute<T>(q))) as T[];

/** A fresh book with its own bank account, so tests do not share balances. */
async function newBook(kind: 'trust' | 'operating' = 'trust'): Promise<Book> {
  return withTenant(db, tenantId, async (tx) => {
    const bank = await tx.execute<{ id: string }>(sql`
      insert into platform.bank_accounts (tenant_id, purpose, institution, title, routing_number, account_number_enc, account_number_last4, opened_on)
      values (${tenantId}, ${kind}, 'Test Bank', 'Test', '111000025', 'enc', '0001', ${today}) returning id`);
    const id = randomUUID();
    await tx.execute(sql`insert into platform.books (tenant_id, id, kind, name, currency, bank_account_id) values (${tenantId}, ${id}, ${kind}, ${kind}, 'USD', ${bank[0]!.id})`);
    return { id, acc: await seedChartTx(tx, tenantId, id, kind === 'trust' ? TRUST_CHART : OPERATING_CHART) };
  });
}

const entry = (b: Book, lines: TrustEntry['lines'], extra: Partial<TrustEntry> = {}): TrustEntry => ({
  bookId: b.id, effectiveOn: today, kind: 'adjustment', idempotencyKey: randomUUID(), postedBy: actor.userId, lines, ...extra,
});
const ownerDims = (property: string) => ({ partyId: ownerParty, subjectType: 'property', subjectId: property });
const receive = (b: Book, property: string, n: number, extra: Partial<TrustEntry> = {}) =>
  entry(b, [{ accountId: b.acc['1000']!, debit: n }, { accountId: b.acc['2000']!, credit: n, ...ownerDims(property) }], extra);
const pay = (b: Book, property: string, n: number, extra: Partial<TrustEntry> = {}) =>
  entry(b, [{ accountId: b.acc['2000']!, debit: n, ...ownerDims(property) }, { accountId: b.acc['1000']!, credit: n }], extra);
const post = (...e: TrustEntry[]) => postLedgerEntries(db, tenantId, e);

async function balance(b: Book, code: string) {
  const [r] = await query<{ n: string }>(sql`select coalesce(sum(balance_minor), 0)::text as n from platform.ledger_balances where book_id = ${b.id} and account_id = ${b.acc[code]!}`);
  return Number(r!.n);
}

beforeAll(async () => {
  await owner.db.insert(users).values({ id: actor.userId, name: 'Ledger', email: `led-${run}@example.test` });
  const org = (slug: string) =>
    setupOrganization(db, { userId: actor.userId }, {
      slug, name: slug,
      location: { name: 'San Antonio', code: 'SAT', address: { line1: '1 Main', city: 'San Antonio', country: 'US', lat: 29.42, lng: -98.49 } },
    });
  tenantId = (await org(`led-${run}`)).id;
  otherTenantId = (await org(`ledb-${run}`)).id;
  ownerParty = (await createCustomer(db, tenantId, actor, customerSchema.parse({ firstName: 'Olive', lastName: 'Owner', email: `o-${run}@example.test`, address: { country: 'US' } }))).id;
  await addPartyRole(db, tenantId, actor, ownerParty, 'owner');
});

afterAll(async () => {
  await app.client.end();
  await owner.client.end();
});

describe('what cannot be done', () => {
  it('refuses direct writes by the app role, and edits even by the owner role', async () => {
    const b = await newBook();
    const property = randomUUID();
    const [id] = await post(receive(b, property, 100));
    for (const q of [
      sql`update platform.journal_entries set memo = 'x' where id = ${id!}`,
      sql`delete from platform.journal_lines where entry_id = ${id!}`,
      sql`update platform.ledger_balances set balance_minor = 5 where book_id = ${b.id}`,
      sql`update platform.books set next_entry_no = 1 where id = ${b.id}`,
      sql`update platform.ledger_accounts set client_funds = false where book_id = ${b.id}`,
      sql`delete from platform.fund_holds`,
    ]) await rejectsWith(query(q), /permission denied/);
    await rejectsWith(owner.db.execute(sql`update platform.journal_entries set memo = 'x' where id = ${id!}`), /IMMUTABLE/);
    await rejectsWith(owner.db.execute(sql`delete from platform.journal_lines where entry_id = ${id!}`), /IMMUTABLE/);
  });

  it('keeps income out of a trust book', async () => {
    const b = await newBook();
    await rejectsWith(withTenant(db, tenantId, (tx) => seedChartTx(tx, tenantId, b.id, [{ code: '4000', name: 'Fees', type: 'income' }])), /TRUST_CHART/);
  });

  it('refuses unbalanced entries, wrong dimensions and a party without the role', async () => {
    const b = await newBook();
    const property = randomUUID();
    await rejectsWith(post(entry(b, [{ accountId: b.acc['1000']!, debit: 10 }, { accountId: b.acc['2900']!, credit: 9 }])), /UNBALANCED/);
    await rejectsWith(post(entry(b, [{ accountId: b.acc['1000']!, debit: 10 }, { accountId: b.acc['2000']!, credit: 10 }])), /DIMENSIONS/);
    await rejectsWith(post(entry(b, [{ accountId: b.acc['1000']!, debit: 10 }, { accountId: b.acc['2100']!, credit: 10, partyId: ownerParty, subjectType: 'lease', subjectId: property }])), /DIMENSIONS/);
    await rejectsWith(post(receive(b, property, 10, { kind: 'payout', voluntary: false })), /cannot be involuntary/);
    expect(await balance(b, '1000')).toBe(0);
  });

  it('is isolated between workspaces', async () => {
    const b = await newBook();
    await rejectsWith(postLedgerEntries(db, otherTenantId, [receive(b, randomUUID(), 10)]), /BOOK/);
    expect(await query(sql`select 1 from platform.books where id = ${b.id}`, otherTenantId)).toEqual([]);
  });

  it('takes nothing for a month that is not open, and does not close a trust month unreconciled', async () => {
    const trust = await newBook();
    await rejectsWith(post(receive(trust, randomUUID(), 10, { effectiveOn: '2020-01-15' })), /PERIOD_CLOSED/);
    await post(receive(trust, randomUUID(), 10));
    await rejectsWith(closeLedgerPeriod(db, tenantId, trust.id, today.slice(0, 7), actor.userId), /NOT_RECONCILED/);
    const op = await newBook('operating');
    const fee = () => entry(op, [{ accountId: op.acc['1000']!, debit: 10 }, { accountId: op.acc['4000']!, credit: 10 }]);
    await post(fee());
    await closeLedgerPeriod(db, tenantId, op.id, today.slice(0, 7), actor.userId);
    await rejectsWith(post(fee()), /PERIOD_CLOSED/);
  });
});

describe('client money', () => {
  it('posts once for one idempotency key', async () => {
    const b = await newBook();
    const e = receive(b, randomUUID(), 500);
    const [first] = await post(e);
    const [again] = await post(e);
    expect(again).toBe(first);
    expect(await balance(b, '2000')).toBe(500);
  });

  it('never overdraws a client, and a failed batch leaves nothing behind', async () => {
    const b = await newBook();
    const [mine, theirs] = [randomUUID(), randomUUID()];
    await post(receive(b, mine, 100), receive(b, theirs, 1000));
    await rejectsWith(post(pay(b, mine, 101)), /INSUFFICIENT_CLIENT_FUNDS/);
    await rejectsWith(post(pay(b, theirs, 10), pay(b, mine, 101)), /INSUFFICIENT_CLIENT_FUNDS/);
    expect(await balance(b, '2000')).toBe(1100);
  });

  it('keeps held money from being paid until the hold is released', async () => {
    const b = await newBook();
    const property = randomUUID();
    await post(receive(b, property, 1800, { holds: [{ accountId: b.acc['2000']!, amountMinor: 1800, reason: 'uncleared_receipt', releaseAt: new Date().toISOString(), ...ownerDims(property) }] }));
    await rejectsWith(post(pay(b, property, 1)), /INSUFFICIENT_CLIENT_FUNDS/);
    const [h] = await query<{ id: string }>(sql`select id from platform.fund_holds where book_id = ${b.id}`);
    await releaseLedgerHold(db, tenantId, h!.id, 'cleared');
    await post(pay(b, property, 1800));
    expect(await balance(b, '2000')).toBe(0);
  });

  it('records a shortage when a return arrives after payout, and still accepts the repayment', async () => {
    const b = await newBook();
    const property = randomUUID();
    const [rent] = await post(receive(b, property, 1000));
    await post(receive(b, randomUUID(), 5000));
    await post(pay(b, property, 1000));
    await rejectsWith(reverseLedgerEntry(db, tenantId, { entryId: rent!, reason: 'chosen', idempotencyKey: randomUUID(), postedBy: actor.userId }), /INSUFFICIENT_CLIENT_FUNDS/);
    await reverseLedgerEntry(db, tenantId, { entryId: rent!, reason: 'ACH return', idempotencyKey: randomUUID(), postedBy: actor.userId, voluntary: false });
    const [x] = await query<{ kind: string; amount_minor: string }>(sql`select kind, amount_minor from platform.ledger_exceptions where book_id = ${b.id}`);
    expect(x).toEqual({ kind: 'negative_client_balance', amount_minor: '1000' });
    await post(receive(b, property, 400));
    await rejectsWith(post(pay(b, property, 1)), /INSUFFICIENT_CLIENT_FUNDS/);
    await rejectsWith(reverseLedgerEntry(db, tenantId, { entryId: rent!, reason: 'twice', idempotencyKey: randomUUID(), postedBy: actor.userId, voluntary: false }), /reverses_entry_id|duplicate key/);
  });
});

describe('under load', () => {
  it('lets exactly the affordable number of 50 parallel payouts through', async () => {
    const b = await newBook();
    const property = randomUUID();
    await post(receive(b, property, 1000));
    const results = await Promise.allSettled(Array.from({ length: 50 }, () => post(pay(b, property, 100))));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(10);
    expect(await balance(b, '2000')).toBe(0);
    expect(await balance(b, '1000')).toBe(0);
  });

  it('numbers 100 parallel posts without gaps', async () => {
    const b = await newBook();
    await Promise.all(Array.from({ length: 100 }, () => post(receive(b, randomUUID(), 1))));
    const rows = await query<{ entry_no: string }>(sql`select entry_no from platform.journal_entries where book_id = ${b.id} order by entry_no`);
    expect(rows.map((r) => Number(r.entry_no))).toEqual(Array.from({ length: 100 }, (_, i) => i + 1));
  });

  it('keeps balances equal to the lines through a random run of postings and reversals', async () => {
    const b = await newBook();
    const properties = [randomUUID(), randomUUID(), randomUUID()];
    let seed = 20261205;
    const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const posted: string[] = [];
    for (let i = 0; i < 120; i++) {
      const p = properties[rnd(3)]!;
      const kind = rnd(3);
      try {
        if (kind === 0) posted.push((await post(receive(b, p, 1 + rnd(500))))[0]!);
        else if (kind === 1) posted.push((await post(pay(b, p, 1 + rnd(500))))[0]!);
        else if (posted.length) await reverseLedgerEntry(db, tenantId, { entryId: posted[rnd(posted.length)]!, reason: 'r', idempotencyKey: randomUUID(), postedBy: actor.userId });
      } catch (e) {
        const x = e as Error & { cause?: Error };
        expect(`${x.message} ${x.cause?.message}`).toMatch(/INSUFFICIENT_CLIENT_FUNDS|reverses_entry_id|duplicate key/);
      }
    }
    expect(await verifyLedger(db, tenantId, b.id)).toBe(0);
    const [low] = await query<{ n: number }>(sql`select count(*)::int as n from platform.ledger_balances where book_id = ${b.id} and balance_minor < 0`);
    expect(low!.n).toBe(0);
    expect(await balance(b, '1000')).toBe(await balance(b, '2000'));
  });

  it('finds a corrupted balance and records it once', async () => {
    const b = await newBook();
    await post(receive(b, randomUUID(), 100));
    await owner.db.execute(sql`update platform.ledger_balances set balance_minor = 99 where book_id = ${b.id} and account_id = ${b.acc['1000']!}`);
    expect(await verifyLedger(db, tenantId, b.id)).toBe(2);
    await verifyLedger(db, tenantId, b.id);
    const [n] = await query<{ n: number }>(sql`select count(*)::int as n from platform.ledger_exceptions where book_id = ${b.id}`);
    expect(n!.n).toBe(2);
  });
});
