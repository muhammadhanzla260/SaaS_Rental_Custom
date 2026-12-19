/** The money flow of docs/property/money-flow.md, by hand and through the test processor. */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { customerSchema } from '@rental/kernel';
import { schema, setupWorkspace, testDb } from '../testing';
import { postLedgerEntries, verifyWorkspaceBooks } from '../books/trust-ledger';
import { withTenant } from '@rental/platform-db';
import { createCustomer } from '@rental/platform';
import { createLease, createProperty, setupTrustAccounting } from './setup';
import { clearReceipt, leaseBalance, postCharge, recordManualReceipt, returnReceipt } from './rent';
import { handleProcessorEvent, testProcessor, type ProcessorEvent } from './processor';

const app = testDb(process.env.DATABASE_URL!, { max: 8 });
const owner = testDb(process.env.DATABASE_URL_OWNER!, { max: 2 });
const db = app.db;
const run = randomUUID().slice(0, 8);
const actor = { type: 'user' as const, userId: `rent-${run}` };
const processor = testProcessor('local-test-secret-123');
const today = new Date().toISOString().slice(0, 10);
let tenantId = '';
let n = 0;

async function person(first: string) {
  n++;
  return (await createCustomer(db, tenantId, actor, customerSchema.parse({ firstName: first, lastName: 'P', email: `${first}-${n}-${run}@example.test`, address: { country: 'US' } }))).id;
}

/** A $1,800 home at 8% with one lease. */
async function home(shares: number[] = [10_000]) {
  const owners: { partyId: string; shareBp: number }[] = [];
  for (const shareBp of shares) owners.push({ partyId: await person('owner'), shareBp });
  const p = await createProperty(db, tenantId, actor, { code: `H${++n}`, name: 'Home', line1: '1 Elm', city: 'San Antonio', region: 'TX', owners, managementBp: 800, startsOn: '2026-01-01' });
  const leaseId = await createLease(db, tenantId, actor, { unitId: p.unitId, tenantPartyId: await person('tenant'), startsOn: '2026-01-01', rentMinor: 180_000, chargePlacementFee: false });
  return { ...p, leaseId, owners };
}

/** Balance and held amount of one trust account for a property or lease (optionally one owner). */
async function sub(code: string, subjectId: string, partyId?: string) {
  const like = partyId ? `p:${partyId}|%:${subjectId}` : `%:${subjectId}`;
  const [r] = await withTenant(db, tenantId, (tx) => tx.execute<{ balance: string; held: string }>(sql`
    with k as (select a.id from platform.ledger_accounts a join platform.books b on b.id = a.book_id where b.kind = 'trust' and a.code = ${code})
    select coalesce((select sum(balance_minor) from platform.ledger_balances where account_id in (select id from k) and dim_key like ${like}), 0)::text as balance,
           coalesce((select sum(amount_minor) from platform.fund_holds where released_at is null and account_id in (select id from k) and dim_key like ${like}), 0)::text as held`));
  return { balance: Number(r!.balance), held: Number(r!.held) };
}

const bill = (leaseId: string, code: 'rent' | 'deposit' = 'rent') => postCharge(db, tenantId, actor, { leaseId, code, amountMinor: 180_000, dueOn: today });

const event = (leaseId: string, type: ProcessorEvent['type'], ref: string) => {
  const body = JSON.stringify({ type, ref, leaseId, amountMinor: 180_000, currency: 'USD', returnCode: type === 'payment.returned' ? 'R01' : undefined });
  return handleProcessorEvent(db, tenantId, processor.id, processor.readWebhook(body, processor.sign(body)) as ProcessorEvent);
};

beforeAll(async () => {
  await owner.db.insert(schema.users).values({ id: actor.userId, name: 'Rent', email: `rent-${run}@example.test` });
  tenantId = (await setupWorkspace(db, { userId: actor.userId }, {
    slug: `rent-${run}`, name: 'M and G test',
    location: { name: 'San Antonio', code: 'SAT', address: { line1: '1 Main', city: 'San Antonio', country: 'US', lat: 29.42, lng: -98.49 } },
  })).id;
  const bank = { institution: 'Test Bank', title: 'M and G', routingNumber: '111000025', accountNumber: '000123456' };
  await setupTrustAccounting(db, tenantId, actor, { trust: bank, operating: bank });
});

afterAll(async () => {
  await app.client.end();
  await owner.client.end();
});

describe('manual payments', () => {
  it('takes a deposit and rent by check, holds them, then releases on clearing', async () => {
    const h = await home();
    await bill(h.leaseId, 'deposit');
    await bill(h.leaseId);
    const input = { leaseId: h.leaseId, amountMinor: 360_000, method: 'check' as const, idempotencyKey: `chk-${run}` };
    const id = await recordManualReceipt(db, tenantId, actor, input);
    expect(await recordManualReceipt(db, tenantId, actor, input)).toBe(id);
    expect(await leaseBalance(db, tenantId, h.leaseId)).toBe(0);
    expect(await sub('2000', h.propertyId)).toEqual({ balance: 165_600, held: 165_600 });
    expect(await sub('2100', h.leaseId)).toEqual({ balance: 180_000, held: 180_000 });
    expect(await clearReceipt(db, tenantId, actor, id)).toBe(true);
    expect(await clearReceipt(db, tenantId, actor, id)).toBe(false);
    expect(await sub('2000', h.propertyId)).toEqual({ balance: 165_600, held: 0 });
    await expect(recordManualReceipt(db, tenantId, actor, { ...input, amountMinor: 1 })).rejects.toThrow(/already used/);
  });

  it('keeps early money as prepaid rent, applies it when rent is billed, and splits two owners', async () => {
    const h = await home([5000, 5000]);
    await recordManualReceipt(db, tenantId, actor, { leaseId: h.leaseId, amountMinor: 200_000, method: 'transfer_in', idempotencyKey: `tr-${run}` });
    expect((await sub('2110', h.leaseId)).balance).toBe(200_000);
    await bill(h.leaseId);
    expect((await sub('2110', h.leaseId)).balance).toBe(20_000);
    for (const o of h.owners) expect(await sub('2000', h.propertyId, o.partyId)).toEqual({ balance: 82_800, held: 0 });
  });
});

describe('processor payments', () => {
  it('detects a payment by itself, and repeated or late events change nothing', async () => {
    const h = await home();
    await bill(h.leaseId);
    const ref = `pay-${run}-1`;
    const both = await Promise.all([event(h.leaseId, 'payment.pending', ref), event(h.leaseId, 'payment.pending', ref)]);
    expect(both[0]!.receiptId).toBe(both[1]!.receiptId);
    expect(await sub('2000', h.propertyId)).toEqual({ balance: 165_600, held: 165_600 });
    expect((await event(h.leaseId, 'payment.settled', ref)).status).toBe('cleared');
    expect((await event(h.leaseId, 'payment.pending', ref)).status).toBe('cleared');
    expect(await sub('2000', h.propertyId)).toEqual({ balance: 165_600, held: 0 });
  });

  it('ignores a late "failed" once rent settled, and bounces a failure while it was on its way (QA JG-01)', async () => {
    const h = await home();
    await bill(h.leaseId);
    const ref = `pay-${run}-late`;
    await event(h.leaseId, 'payment.settled', ref);
    expect((await event(h.leaseId, 'payment.failed', ref)).status).toBe('cleared');
    expect(await sub('2000', h.propertyId)).toEqual({ balance: 165_600, held: 0 });
    expect(await leaseBalance(db, tenantId, h.leaseId)).toBe(0);

    const g = await home();
    await bill(g.leaseId);
    const ref2 = `pay-${run}-onway`;
    await event(g.leaseId, 'payment.pending', ref2);
    expect((await event(g.leaseId, 'payment.failed', ref2)).status).toBe('returned');
    expect(await sub('2000', g.propertyId)).toEqual({ balance: 0, held: 0 });
  });

  it('reverses everything on a return before payout', async () => {
    const h = await home();
    await bill(h.leaseId);
    const ref = `pay-${run}-2`;
    await event(h.leaseId, 'payment.settled', ref);
    expect((await event(h.leaseId, 'payment.returned', ref)).status).toBe('returned');
    expect((await event(h.leaseId, 'payment.settled', ref)).status).toBe('returned');
    expect(await sub('2000', h.propertyId)).toEqual({ balance: 0, held: 0 });
    expect((await sub('2110', h.leaseId)).balance).toBe(0);
    expect(await leaseBalance(db, tenantId, h.leaseId)).toBe(183_000);
  });

  it('records a shortage when the owner was already paid', async () => {
    const h = await home();
    await bill(h.leaseId);
    const { receiptId } = await event(h.leaseId, 'payment.settled', `pay-${run}-3`);
    const [a] = await withTenant(db, tenantId, (tx) => tx.execute<{ book: string; funds: string; cash: string }>(sql`
      select b.id as book,
             (select id from platform.ledger_accounts where book_id = b.id and code = '2000') as funds,
             (select id from platform.ledger_accounts where book_id = b.id and code = '1000') as cash
      from platform.books b where b.kind = 'trust'`));
    // Stand-in for a payout until payout batches exist (PM4-04).
    await postLedgerEntries(db, tenantId, [{
      bookId: a!.book, effectiveOn: today, kind: 'payout', idempotencyKey: randomUUID(), postedBy: actor.userId,
      lines: [
        { accountId: a!.funds, debit: 165_600, partyId: h.owners[0]!.partyId, subjectType: 'property', subjectId: h.propertyId },
        { accountId: a!.cash, credit: 165_600 },
      ],
    }]);
    await returnReceipt(db, tenantId, actor, receiptId!, 'R01');
    expect((await sub('2000', h.propertyId)).balance).toBe(-165_600);
    const rows = await withTenant(db, tenantId, (tx) => tx.execute(
      sql`select 1 from platform.ledger_exceptions where kind = 'negative_client_balance' and dim_key like ${'%' + h.propertyId}`));
    expect(rows.length).toBeGreaterThan(0);
    expect(await verifyWorkspaceBooks(db, tenantId)).toBe(0);
  });

  it('refuses an altered event', () => {
    const body = JSON.stringify({ type: 'payment.settled' });
    expect(() => processor.readWebhook(body, processor.sign(body + ' '))).toThrow(/signature/);
  });
});
