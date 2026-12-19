/** What goes wrong with payments: refunds, chargebacks, the same payment twice, mistakes, money that comes back. */
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import type Stripe from 'stripe';
import { customerSchema } from '@rental/kernel';
import { createCustomer } from '@rental/platform';
import { withTenant } from '@rental/platform-db';
import { verifyWorkspaceBooks } from '../books/trust-ledger';
import { setVerifiedPhone } from '../books/party-roles';
import { schema, setupWorkspace, testDb } from '../testing';
import { P } from '../domain/settings';
import { addBill, approveVendorPayments, clearOwnerContribution, listBills, listOwnerContributions, listVendorBatches, markVendorPaymentsSent, prepareVendorPayments, recordOwnerContribution, requestOwnerContribution } from './bills';
import { setPropertySetting } from './config';
import { saveConnection } from './connections';
import { returnMoneyOut, returnOwnerContribution } from './money-out-returns';
import { approveDisposition, listMoveOuts, markRefundSent, prepareDisposition, recordKeysAndPossession, recordMoveOut } from './moveout';
import { applyEvent, checkStripePayments, connectStripeGateway, connectTestGateway, stripeCheckout, tenantStartPayment, tenantSubmitTestCheckout, testBankEvent } from './online';
import { ownerStartPayment, ownerSubmitTestCheckout, settleTestOwnerPayments } from './owner-payments';
import { applyTakeback, checkStripeTakebacks, finishRefunds, paymentDesk, refundPayment, resolvePaymentIssue, testDispute, watchPayments } from './payment-safety';
import { addPayoutAccount, approvePayoutBatch, availableForPayout, markPayoutBatchSent, preparePayoutBatch, transferEarnedFees, verifyPayoutAccount } from './payouts';
import { clearReceipt, leaseBalance, postCharge, recordManualReceipt, voidReceipt } from './rent';
import { createLease, createProperty, setupTrustAccounting } from './setup';
import { setStripeFactory } from './stripe-rent';
import { saveVendor } from './vendors';
import { attention, listOwners, listPayoutBatches } from './views';

process.env.APP_URL = 'http://localhost:3012';
const app = testDb(process.env.DATABASE_URL!, { max: 6 });
const owner = testDb(process.env.DATABASE_URL_OWNER!, { max: 2 });
const db = app.db;
const run = randomUUID().slice(0, 8);
const me = { type: 'user' as const, userId: `safe-a-${run}`, role: 'owner' };
const second = { type: 'user' as const, userId: `safe-b-${run}`, role: 'admin' };
const today = new Date().toISOString().slice(0, 10);
let T = '';
let n = 0;

const q = <R extends Record<string, unknown>>(query: ReturnType<typeof sql>) => withTenant(db, T, async (tx) => Array.from(await tx.execute<R>(query)));
const person = async (first: string) => (await createCustomer(db, T, me, customerSchema.parse({ firstName: first, lastName: `P${++n}`, email: `${first}-${n}-${run}@example.test`, address: { country: 'US' } }))).id;
const cash = async (code = '1000') => Number((await q<{ n: string }>(sql`select coalesce(sum(b.balance_minor), 0)::text as n from platform.ledger_balances b join platform.ledger_accounts a on a.id = b.account_id join platform.books k on k.id = a.book_id and k.kind = 'trust' where a.code = ${code}`))[0]!.n);
const told = async (like: string) => (await q(sql`select 1 from public.messages m where row_to_json(m)::text ilike ${`%${like}%`}`)).length;
const owes = (leaseId: string) => leaseBalance(db, T, leaseId);

/** A home with one owner and a tenant who owes $1,800 rent. */
async function home(reserve = 0) {
  const ownerId = await person('olive');
  const tenant = await person('terry');
  const code = `H${++n}`;
  const p = await createProperty(db, T, me, { code, name: `Home ${code}`, line1: `${n} Elm`, city: 'San Antonio', region: 'TX', owners: [{ partyId: ownerId, shareBp: 10_000 }], managementBp: 800, reserveTargetMinor: reserve, startsOn: '2026-01-01' });
  const leaseId = await createLease(db, T, me, { unitId: p.unitId, tenantPartyId: tenant, startsOn: '2026-01-01', rentMinor: 180_000, chargePlacementFee: false });
  await postCharge(db, T, me, { leaseId, code: 'rent', amountMinor: 180_000, dueOn: today });
  return { ownerId, tenant, leaseId, propertyId: p.propertyId, name: `Home ${code}` };
}
type Home = Awaited<ReturnType<typeof home>>;
/** The tenant pays online and the bank confirms it. */
async function paid(h: Home, amountMinor = 180_000) {
  const id = await tenantStartPayment(db, T, h.tenant, { leaseId: h.leaseId, amountMinor });
  await tenantSubmitTestCheckout(db, T, h.tenant, id, { accountLast4: '6789', agree: true });
  await testBankEvent(db, T, me, id, 'settled');
  return id;
}
const refund = (id: string, amountMinor: number, key: string = randomUUID(), source: 'rent' | 'owner' = 'rent') => refundPayment(db, T, me, { key, source, paymentId: id, amountMinor, reason: 'Paid twice' });
const ownerBalance = async (h: Home) => (await availableForPayout(db, T)).find((a) => a.propertyId === h.propertyId)?.amountMinor ?? 0;

beforeAll(async () => {
  await owner.db.insert(schema.users).values([me, second].map((u) => ({ id: u.userId, name: u.userId, email: `${u.userId}@example.test` })));
  T = (await setupWorkspace(db, { userId: me.userId }, { slug: `safe-${run}`, name: 'M and G safe', location: { name: 'San Antonio', code: 'SAT', address: { line1: '1 Main', city: 'San Antonio', country: 'US', lat: 29.42, lng: -98.49 } } })).id;
  const bank = { institution: 'Test Bank', title: 'M and G', routingNumber: '111000025', accountNumber: '000123456' };
  await setupTrustAccounting(db, T, me, { trust: bank, operating: bank });
  await setPropertySetting(db, T, me, P.minimumPayoutMinor.key, 0);
  await connectTestGateway(db, T, me);
});
afterEach(async () => { expect(await verifyWorkspaceBooks(db, T)).toBe(0); });
afterAll(async () => { setStripeFactory(null); await app.client.end(); await owner.client.end(); });

describe('the same payment twice', () => {
  it('warns the tenant and the office, and allows a real second payment', async () => {
    const h = await home();
    await paid(h);
    await expect(tenantStartPayment(db, T, h.tenant, { leaseId: h.leaseId, amountMinor: 180_000 })).rejects.toThrow(/already paid/);
    expect(await tenantStartPayment(db, T, h.tenant, { leaseId: h.leaseId, amountMinor: 180_000, again: true })).toBeTruthy();
    const check = { leaseId: h.leaseId, amountMinor: 180_000, method: 'check' as const, idempotencyKey: `x-${run}`, again: false };
    await expect(recordManualReceipt(db, T, me, check)).rejects.toThrow(/already recorded/);
    const id = await recordManualReceipt(db, T, me, { ...check, again: true });
    expect(await recordManualReceipt(db, T, me, check)).toBe(id); // the same press again
  });

  it('keeps one open try: an older tab can no longer pay', async () => {
    const h = await home();
    const a = await tenantStartPayment(db, T, h.tenant, { leaseId: h.leaseId, amountMinor: 180_000 });
    await tenantStartPayment(db, T, h.tenant, { leaseId: h.leaseId, amountMinor: 180_000 });
    await expect(tenantSubmitTestCheckout(db, T, h.tenant, a, { accountLast4: '6789', agree: true })).rejects.toThrow();
  });
});

describe('refunds', () => {
  it('sends part, then the rest, never more, and once per press', async () => {
    const h = await home();
    const id = await paid(h);
    const before = await cash();
    const key = randomUUID();
    await Promise.all([refund(id, 50_000, key), refund(id, 50_000, key)].map((p) => p.catch(() => null)));
    expect(await cash()).toBe(before - 50_000);
    await expect(refund(id, 130_001)).rejects.toThrow(/up to \$1,300\.00/);
    const both = await Promise.allSettled([refund(id, 130_000), refund(id, 130_000)]);
    expect(both.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await cash()).toBe(before - 180_000);
    expect(await owes(h.leaseId)).toBe(180_000); // the rent is owed again
    expect(await ownerBalance(h)).toBe(0);
    await expect(refund(id, 1)).rejects.toThrow(/in full/);
    expect(await q(sql`select 1 from public.messages where type = 'prop_refund_sent'`)).toHaveLength(2);
  });

  it('refuses money still on its way, a person without a name, and money already paid to the owner', async () => {
    const h = await home();
    const id = await tenantStartPayment(db, T, h.tenant, { leaseId: h.leaseId, amountMinor: 180_000 });
    await tenantSubmitTestCheckout(db, T, h.tenant, id, { accountLast4: '6789', agree: true });
    await expect(refund(id, 1_000)).rejects.toThrow(/not confirmed/);
    await testBankEvent(db, T, me, id, 'settled');
    await expect(refundPayment(db, T, { type: 'system' }, { key: randomUUID(), source: 'rent', paymentId: id, amountMinor: 1, reason: 'test' })).rejects.toThrow(/team member/);
    await setPropertySetting(db, T, me, P.payoutMethod.key, 'check');
    const b = await preparePayoutBatch(db, T, me);
    await approvePayoutBatch(db, T, second, b.batchId!);
    await markPayoutBatchSent(db, T, me, b.batchId!);
    const before = await cash();
    await expect(refund(id, 180_000)).rejects.toThrow(/no longer in the trust account/);
    expect(await cash()).toBe(before);
    expect((await paymentDesk(db, T)).payments.find((p) => p.id === id)!.back).toBe('0');
  });

  it('an owner gets their own money back the same way', async () => {
    const h = await home();
    const [c] = await requestOwnerContribution(db, T, me, { propertyId: h.propertyId, amountMinor: 40_000, reason: 'Repair reserve' });
    const id = await ownerStartPayment(db, T, h.ownerId, c!);
    await ownerSubmitTestCheckout(db, T, h.ownerId, id, { accountLast4: '6789', agree: true });
    await expect(refund(id, 1_000, undefined, 'owner')).rejects.toThrow(/not confirmed/);
    await owner.client`update property.owner_payments set updated_at = now() - interval '5 minutes' where id = ${id}`;
    await settleTestOwnerPayments(db, T);
    expect(await ownerBalance(h)).toBe(40_000);
    await refund(id, 40_000, undefined, 'owner');
    expect(await ownerBalance(h)).toBe(0);
  });
});

describe('chargebacks', () => {
  it('takes the money out at once, warns, blocks a refund, and puts it back when won', async () => {
    const h = await home();
    const id = await paid(h);
    const before = await cash();
    await testDispute(db, T, me, 'rent', id, 'open');
    await testDispute(db, T, me, 'rent', id, 'open').catch(() => null);
    expect(await cash()).toBe(before - 180_000);
    expect(await owes(h.leaseId)).toBe(180_000);
    expect((await attention(db, T)).disputes).toBe(1);
    expect(await told('CHARGEBACK')).toBeGreaterThan(0);
    await expect(refund(id, 1_000)).rejects.toThrow(/chargeback/);
    await testDispute(db, T, me, 'rent', id, 'won');
    await testDispute(db, T, me, 'rent', id, 'won');
    expect(await cash()).toBe(before);
    expect(await owes(h.leaseId)).toBe(0);
    await testDispute(db, T, me, 'rent', id, 'lost'); // late news changes nothing
    expect(await cash()).toBe(before);
    expect((await attention(db, T)).disputes).toBe(0);
  });

  it('lost after the owner was paid: recorded as it is, and the owner is not paid again until it is made good', async () => {
    const h = await home();
    const id = await paid(h);
    const b = await preparePayoutBatch(db, T, me);
    await approvePayoutBatch(db, T, second, b.batchId!);
    await testDispute(db, T, me, 'rent', id, 'open');
    await testDispute(db, T, me, 'rent', id, 'lost');
    expect(await q(sql`select 1 from platform.ledger_exceptions where status = 'open' and dim_key like ${`p:${h.ownerId}|%`}`)).toHaveLength(1);
    expect(await ownerBalance(h)).toBe(0);
    // The other clients' money is never used to fill the hole: the owner (or the company) makes it good.
    const [c] = await requestOwnerContribution(db, T, me, { propertyId: h.propertyId, amountMinor: 180_000, reason: 'Rent taken back by the bank' });
    await recordOwnerContribution(db, T, me, c!, { amountMinor: 180_000, method: 'transfer_in' });
    expect(await q(sql`select 1 from platform.ledger_exceptions where status = 'open' and dim_key like ${`p:${h.ownerId}|%`}`)).toHaveLength(0);
  });
});

describe('mistakes', () => {
  it('undoes a payment typed in by mistake with no fee for the tenant', async () => {
    const h = await home();
    const r = await recordManualReceipt(db, T, me, { leaseId: h.leaseId, amountMinor: 180_000, method: 'check', idempotencyKey: `m-${n}-${run}` });
    await expect(voidReceipt(db, T, me, r as string, '')).rejects.toThrow();
    await clearReceipt(db, T, me, r as string);
    await voidReceipt(db, T, me, r as string, 'Wrong tenant');
    expect(await owes(h.leaseId)).toBe(180_000);
    expect(await q(sql`select 1 from property.charges where lease_id = ${h.leaseId} and code = 'returned_fee'`)).toHaveLength(0);
    await expect(voidReceipt(db, T, me, r as string, 'Wrong tenant')).rejects.toThrow(/already/);
    const online = await paid(await home());
    const [x] = await q<{ receipt_id: string }>(sql`select receipt_id from property.payment_requests where id = ${online}`);
    await expect(voidReceipt(db, T, me, x!.receipt_id, 'Not real')).rejects.toThrow(/Refund it/);
  });

  it('takes back an owner check that bounced, asks again, and keeps the rest of a short payment owed', async () => {
    const h = await home();
    const [c] = await requestOwnerContribution(db, T, me, { propertyId: h.propertyId, amountMinor: 50_000, reason: 'New roof' });
    await recordOwnerContribution(db, T, me, c!, { amountMinor: 50_000, method: 'check' });
    await clearOwnerContribution(db, T, me, c!);
    await returnOwnerContribution(db, T, me, c!, { why: 'bounced', note: 'Bank notice' });
    expect(await ownerBalance(h)).toBe(0);
    expect(await recordOwnerContribution(db, T, me, c!, { amountMinor: 20_000, method: 'transfer_in' })).toEqual({ rest: 30_000 });
    expect(await ownerBalance(h)).toBe(20_000);
    const mine = (await listOwnerContributions(db, T)).filter((x) => x.reason.includes('New roof'));
    expect(mine.map((x) => [x.status, x.amount]).sort()).toEqual([['received', '50000'], ['requested', '30000']]);
  });
});

describe('money we sent that came back', () => {
  it('an owner payout: back in the books, the wrong account blocked, paid again by two people', async () => {
    const h = await home();
    await setPropertySetting(db, T, me, P.payoutMethod.key, 'bank_transfer', h.propertyId);
    const account = async () => {
      const a = await addPayoutAccount(db, T, me, { partyId: h.ownerId, holderName: 'Olive', routingNumber: '111000025', accountNumber: `5551${1000 + ++n}`, accountType: 'checking' });
      await verifyPayoutAccount(db, T, second, a.id, { method: 'callback_known_number', note: 'Spoke to Olive' });
      await owner.db.execute(sql`update platform.party_bank_accounts set verified_at = now() - interval '4 days', usable_from = now() - interval '1 minute' where id = ${a.id}`);
    };
    await setVerifiedPhone(db, T, second, h.ownerId, '+1 210 555 0100');
    await account();
    await paid(h);
    const b = await preparePayoutBatch(db, T, me);
    await approvePayoutBatch(db, T, second, b.batchId!);
    await markPayoutBatchSent(db, T, me, b.batchId!);
    const line = (await listPayoutBatches(db, T)).find((x) => x.id === b.batchId)!.lines.find((l) => l.property === h.name)!;
    const back = { kind: 'payout' as const, id: line.id, reason: 'bad_account' as const, note: 'R03 no account' };
    const two = await Promise.allSettled([returnMoneyOut(db, T, me, back), returnMoneyOut(db, T, second, back)]);
    expect(two.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await ownerBalance(h)).toBe(165_600);
    expect((await listOwners(db, T)).find((o) => o.partyId === h.ownerId)!.accountId).toBeNull();
    expect((await preparePayoutBatch(db, T, me)).skipped.some((s) => s.propertyId === h.propertyId && /bank account/.test(s.reason))).toBe(true);
    await account();
    const again = await preparePayoutBatch(db, T, me);
    await approvePayoutBatch(db, T, second, again.batchId!);
    expect(await ownerBalance(h)).toBe(0);
  });

  it('a vendor check: the bill is open again and is paid once more', async () => {
    const h = await home();
    await paid(h);
    const vendor = await person('vince');
    await saveVendor(db, T, me, { partyId: vendor, trade: 'Plumbing', insuranceExpiresOn: '2027-12-31', w9Status: 'received' });
    await addBill(db, T, me, { vendorPartyId: vendor, propertyId: h.propertyId, amountMinor: 12_000, invoiceNumber: `V-${n}` });
    await expect(addBill(db, T, me, { vendorPartyId: vendor, propertyId: h.propertyId, amountMinor: 12_000, invoiceNumber: `V-${n}` })).rejects.toThrow(/already entered/);
    const go = async () => { const b = await prepareVendorPayments(db, T, me); expect(b.count).toBe(1); await approveVendorPayments(db, T, second, b.batchId!); await markVendorPaymentsSent(db, T, me, b.batchId!); return b.batchId!; };
    const before = await cash();
    const first = await go();
    const line = (await listVendorBatches(db, T)).find((b) => b.id === first)!.lines[0]!;
    await returnMoneyOut(db, T, me, { kind: 'vendor', id: line.itemId, reason: 'lost_check', note: 'Never arrived' });
    expect(await cash()).toBe(before);
    expect((await listBills(db, T, { unpaid: true })).filter((b) => b.vendorPartyId === vendor)).toHaveLength(1);
    await go();
    expect(await cash()).toBe(before - 12_000);
    expect((await listBills(db, T, { unpaid: true })).filter((b) => b.vendorPartyId === vendor)).toHaveLength(0);
    await expect(returnMoneyOut(db, T, me, { kind: 'vendor', id: line.itemId, reason: 'other', note: 'Again' })).rejects.toThrow(/already/);
  });

  it('a deposit refund: the tenant money is in trust again until someone else sends it', async () => {
    const h = await home();
    await postCharge(db, T, me, { leaseId: h.leaseId, code: 'deposit', amountMinor: 90_000, dueOn: today });
    await paid(h, 270_000);
    await recordMoveOut(db, T, me, { leaseId: h.leaseId, surrenderedOn: today });
    const row = async () => (await listMoveOuts(db, T)).find((m) => m.leaseId === h.leaseId)!;
    const { id } = await row();
    await recordKeysAndPossession(db, T, me, id, { keys: 2, returnedOn: today });
    await prepareDisposition(db, T, me, id, []);
    await approveDisposition(db, T, second, id);
    await markRefundSent(db, T, me, id);
    const sent = await cash();
    await returnMoneyOut(db, T, me, { kind: 'deposit', id, reason: 'lost_check', note: 'Returned by post' });
    expect(await cash()).toBe(sent + 90_000);
    expect(await row()).toMatchObject({ sent: false, cameBack: 'Returned by post', heldNow: '90000' });
    await expect(markRefundSent(db, T, me, id)).rejects.toThrow(/someone else/);
    await markRefundSent(db, T, second, id);
    expect(await cash()).toBe(sent);
    expect(await row()).toMatchObject({ sent: true, cameBack: null, heldNow: '0' });
  });

  it('flags an approved payout nobody sent, and clears the flag once it is sent', async () => {
    const [b] = await q<{ id: string }>(sql`select id from property.payout_batches where status = 'approved' limit 1`);
    await owner.client`alter table property.payout_batches disable trigger user`;
    await owner.client`update property.payout_batches set approved_at = now() - interval '5 days' where id = ${b!.id}`;
    await owner.client`alter table property.payout_batches enable trigger user`;
    await watchPayments(db, T); await watchPayments(db, T);
    const unsent = async () => (await paymentDesk(db, T)).issues.filter((i) => i.kind === 'unsent').length;
    expect(await unsent()).toBe(1);
    await markPayoutBatchSent(db, T, me, b!.id);
    await watchPayments(db, T);
    expect(await unsent()).toBe(0);
  });
});

describe('with Stripe', () => {
  it('never loses or doubles a refund, follows disputes it was never told about, and flags what it cannot match', async () => {
    const intents = new Map<string, Record<string, unknown>>();
    const refunds: Record<string, unknown>[] = [];
    const disputes: Record<string, unknown>[] = [];
    let mode: 'ok' | 'timeout' | 'refuse' = 'ok';
    const page = (data: unknown[]) => ({ data, has_more: false });
    setStripeFactory(() => ({
      accounts: { retrieveCurrent: async () => ({ id: 'acct_x' }) }, customers: { create: async () => ({ id: `cus_${run}${++n}` }) },
      paymentIntents: {
        create: async (p: Record<string, unknown>) => { const id = `pi_s${run}${intents.size}`; intents.set(id, { id, currency: 'usd', status: 'requires_payment_method', client_secret: `${id}_secret`, metadata: p.metadata, last_payment_error: null }); return intents.get(id); },
        retrieve: async (id: string) => intents.get(id),
        cancel: async (id: string) => { const pi = intents.get(id)!; if (pi.status === 'succeeded') throw Object.assign(new Error('too late'), { statusCode: 400 }); pi.status = 'canceled'; return pi; },
      },
      refunds: {
        create: async (p: Record<string, unknown>, o: { idempotencyKey: string }) => {
          if (mode === 'refuse') throw Object.assign(new Error('Insufficient funds in Stripe balance'), { statusCode: 400 });
          let r = refunds.find((x) => x.key === o.idempotencyKey);
          if (!r) { r = { id: `re_${run}${refunds.length}`, key: o.idempotencyKey, amount: p.amount, status: 'succeeded', metadata: p.metadata, payment_intent: intents.get(p.payment_intent as string) }; refunds.push(r); }
          if (mode === 'timeout') throw new Error('socket hang up');
          return r;
        },
        list: async (p: { payment_intent?: string }) => page(refunds.filter((r) => !p.payment_intent || (r.payment_intent as { id: string }).id === p.payment_intent)),
      },
      disputes: { list: async () => page(disputes) },
    }) as unknown as Stripe);
    await saveConnection(db, T, me, { kind: 'payments', provider: 'stripe', mode: 'sandbox', fields: { publishableKey: 'pk_test_s1', secretKey: 'sk_test_s1' } });
    await connectStripeGateway(db, T, me);

    const h = await home();
    const start = () => tenantStartPayment(db, T, h.tenant, { leaseId: h.leaseId, amountMinor: 180_000 });
    const old = await start();
    await stripeCheckout(db, T, h.tenant, old);
    const pi0 = [...intents.values()].at(-1)!;
    const id = await start(); // a second tab: the first payment is closed at Stripe too
    expect(pi0.status).toBe('canceled');
    await stripeCheckout(db, T, h.tenant, id);
    const pi = [...intents.values()].at(-1)!;
    Object.assign(pi, { status: 'succeeded', amount_received: 180_000, payment_method: { type: 'card' } });
    // Paid, but the page never heard: starting again finds it instead of charging twice.
    await expect(start()).rejects.toThrow(/already went through/);
    await checkStripePayments(db, T);
    const before = await cash();

    mode = 'timeout';
    const r = await refund(id, 30_000);
    expect(r.status).toBe('sending');
    expect(await cash()).toBe(before - 30_000);
    mode = 'ok';
    await owner.client`update property.payment_takebacks set created_at = now() - interval '5 minutes' where tenant_id = ${T} and status = 'sending'`;
    expect(await finishRefunds(db, T)).toBe(1);
    expect(refunds).toHaveLength(1);
    expect(await cash()).toBe(before - 30_000);
    mode = 'refuse';
    await expect(refund(id, 10_000)).rejects.toThrow(/Insufficient funds in Stripe/);
    expect(await cash()).toBe(before - 30_000);
    mode = 'ok';

    // Staff refund made on Stripe's own site.
    refunds.push({ id: `re_out_${run}`, amount: 20_000, status: 'succeeded', metadata: {}, payment_intent: pi });
    expect(await checkStripeTakebacks(db, T)).toMatchObject({ failed: 0 });
    expect(await cash()).toBe(before - 50_000);
    // A bank question, then the real chargeback for what is left, then won.
    const d: Record<string, unknown> = { id: `dp_${run}`, amount: 130_000, status: 'warning_needs_response', reason: 'fraudulent', payment_intent: pi, evidence_details: { due_by: Math.floor(Date.now() / 1000) + 2 * 86_400 } };
    disputes.push(d);
    await checkStripeTakebacks(db, T);
    expect(await cash()).toBe(before - 50_000);
    await watchPayments(db, T);
    expect(await told('or it is lost')).toBeGreaterThan(0);
    d.status = 'needs_response';
    await checkStripeTakebacks(db, T); await checkStripeTakebacks(db, T);
    expect(await cash()).toBe(before - 180_000);
    d.status = 'won';
    await checkStripeTakebacks(db, T);
    expect(await cash()).toBe(before - 50_000);

    // Money that matches nothing, or is another amount, is shown to a person and never guessed at.
    expect(await applyEvent(db, T, 'stripe', { type: 'payment.settled', ref: `zz-${run}`, leaseId: randomUUID(), amountMinor: 777, currency: 'USD' })).toMatchObject({ status: 'unmatched' });
    expect(await applyTakeback(db, T, 'stripe', { takeback: 'refund', ref: `re_x_${run}`, intent: 'pi_none', amountMinor: 5, status: 'done' })).toMatchObject({ status: 'unmatched' });
    const h2 = await home();
    const odd = await tenantStartPayment(db, T, h2.tenant, { leaseId: h2.leaseId, amountMinor: 180_000 });
    await stripeCheckout(db, T, h2.tenant, odd);
    Object.assign([...intents.values()].at(-1)!, { status: 'succeeded', amount_received: 18_000, payment_method: { type: 'card' } });
    await checkStripePayments(db, T);
    expect(await owes(h2.leaseId)).toBe(180_000);
    const issues = (await paymentDesk(db, T)).issues;
    expect(issues.map((i) => i.kind).sort()).toEqual(['mismatch', 'unmatched', 'unmatched']);
    await resolvePaymentIssue(db, T, me, issues[0]!.id, 'Refunded in Stripe');
    await expect(resolvePaymentIssue(db, T, me, issues[0]!.id, 'Again')).rejects.toThrow(/already/);

    // A refund that timed out, then is refused when the worker tries again, is put in front of a person (QA JG-02).
    mode = 'timeout';
    expect((await refund(id, 5_000)).status).toBe('sending');
    refunds.pop(); // the lost answer was a "no": Stripe made nothing
    mode = 'refuse';
    await owner.client`update property.payment_takebacks set created_at = now() - interval '5 minutes' where tenant_id = ${T} and status = 'sending'`;
    await finishRefunds(db, T);
    mode = 'ok';
    expect((await paymentDesk(db, T)).issues.map((i) => i.kind)).toContain('refund_failed');
  });
});

it('moves the fee back when an application or rent refund needs money already taken to operating', async () => {
  const h = await home();
  await connectTestGateway(db, T, me);
  const id = await paid(h);
  await transferEarnedFees(db, T, me);
  await refund(id, 180_000);
  expect(await cash('2400')).toBe(-14_400);
  expect(await q(sql`select 1 from platform.ledger_exceptions where status = 'open' and kind = 'fee_owed_to_trust'`)).toHaveLength(1);
});
