/** Owners pay what was asked of them online: recorded, held, cleared and bounced without anyone typing. */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import type Stripe from 'stripe';
import { customerSchema } from '@rental/kernel';
import { createCustomer } from '@rental/platform';
import { withTenant } from '@rental/platform-db';
import { schema, setupWorkspace, testDb } from '../testing';
import { addBill, approveVendorPayments, clearOwnerContribution, prepareVendorPayments, listOwnerContributions, recordOwnerContribution, requestOwnerContribution } from './bills';
import { connectTestGateway, receiveProcessorWebhook } from './online';
import { applyOwnerPaymentEvent, ownerCancelPayment, ownerCheckout, ownerPayable, ownerStartPayment, ownerSubmitTestCheckout, settleTestOwnerPayments } from './owner-payments';
import { ownerPayLinks, ownerPayView, payLinkTestPay, remindOwnerPayments, returnOwnerReserve } from './owner-pay-link';
import { approvePayoutBatch, preparePayoutBatch } from './payouts';
import { setPropertySetting } from './config';
import { P } from '../domain/settings';
import { saveVendor } from './vendors';
import { createLease, createProperty, setupTrustAccounting } from './setup';
import { intentEvent, ownerMoneyMetadata } from './stripe-rent';

const app = testDb(process.env.DATABASE_URL!, { max: 6 });
const owner = testDb(process.env.DATABASE_URL_OWNER!, { max: 1 });
const db = app.db;
const run = randomUUID().slice(0, 8);
const actor = { type: 'user' as const, userId: `ownerpay-${run}`, role: 'owner' };
const bank = { accountLast4: '6789', agree: true };
const second = `ownerpay2-${run}`;
let T = '';
let n = 0;

const q = <R extends Record<string, unknown>>(query: ReturnType<typeof sql>) => withTenant(db, T, async (tx) => Array.from(await tx.execute<R>(query)));
async function ask(amountMinor = 50_000, reserve = false, startsOn = '2026-01-01') {
  const party = (await createCustomer(db, T, actor, customerSchema.parse({ firstName: 'Olga', lastName: 'Owner', email: `o-${++n}-${run}@example.test`, address: { country: 'US' } }))).id;
  const { propertyId, unitId } = await createProperty(db, T, actor, { code: `P${n}`, name: `Home ${n}`, line1: '1 Elm', city: 'San Antonio', region: 'TX', owners: [{ partyId: party, shareBp: 10_000 }], managementBp: 800, startsOn, reserveTargetMinor: reserve ? amountMinor : 0 });
  const [id] = await requestOwnerContribution(db, T, actor, { propertyId, amountMinor, reason: 'Repair reserve', isReserve: reserve });
  return { party, propertyId, unitId, id: id! };
}
async function vendorFor() {
  const id = (await createCustomer(db, T, actor, customerSchema.parse({ firstName: 'Vince', lastName: 'Vendor', email: `v-${++n}-${run}@example.test`, address: { country: 'US' } }))).id;
  await saveVendor(db, T, actor, { partyId: id, trade: 'Handyman', insuranceExpiresOn: '2099-01-01', w9Status: 'received' });
  return id;
}
const row = async (id: string) => (await listOwnerContributions(db, T)).find((c) => c.id === id)!;
/** What the books hold for this home: the owner's money, how much is on hold, and the two bank-side accounts. */
async function books(propertyId: string) {
  const [r] = await q<{ owner: string; held: string }>(sql`select
    coalesce((select sum(j.credit_minor - j.debit_minor) from platform.journal_lines j join platform.ledger_accounts a on a.id = j.account_id and a.code = '2000' where j.subject_id = ${propertyId}), 0)::text as owner,
    coalesce((select sum(h.amount_minor) from platform.fund_holds h where h.released_at is null and split_part(h.dim_key, ':', 4) = ${propertyId}), 0)::text as held`);
  return { owner: Number(r!.owner), held: Number(r!.held) };
}
const onTheWay = async () => Number((await q<{ n: string }>(sql`select coalesce(sum(j.debit_minor - j.credit_minor), 0)::text as n from platform.journal_lines j join platform.ledger_accounts a on a.id = j.account_id and a.code = '1020'`))[0]!.n);
const settle = async () => { await owner.client`update property.owner_payments set updated_at = now() - interval '5 minutes' where tenant_id = ${T}`; return settleTestOwnerPayments(db, T); };

beforeAll(async () => {
  await owner.db.insert(schema.users).values({ id: actor.userId, name: 'Pay', email: `ownerpay-${run}@example.test` });
  await owner.db.insert(schema.users).values({ id: second, name: 'Second', email: `ownerpay2-${run}@example.test` });
  T = (await setupWorkspace(db, { userId: actor.userId }, { slug: `ownerpay-${run}`, name: 'M and G pay', location: { name: 'San Antonio', code: 'SAT', address: { line1: '1 Main', city: 'San Antonio', country: 'US', lat: 29.42, lng: -98.49 } } })).id;
  const acct = { institution: 'Test Bank', title: 'M and G', routingNumber: '111000025', accountNumber: '000123456' };
  await setupTrustAccounting(db, T, actor, { trust: acct, operating: acct });
});
afterAll(async () => { await app.client.end(); await owner.client.end(); });

describe('an owner pays online', () => {
  it('is offered only once a processor is connected', async () => {
    const a = await ask();
    expect(await ownerPayable(db, T, a.party)).toEqual([]);
    await expect(ownerStartPayment(db, T, a.party, a.id)).rejects.toThrow(/not available/);
    await connectTestGateway(db, T, actor);
    expect(await ownerPayable(db, T, a.party)).toEqual([a.id]);
  });

  it('records the money at once, holds it, and clears it when the bank confirms', async () => {
    const a = await ask();
    const before = await onTheWay();
    const pay = await ownerStartPayment(db, T, a.party, a.id);
    expect(await ownerStartPayment(db, T, a.party, a.id)).toBe(pay); // pressing Pay twice opens the same checkout
    await expect(ownerSubmitTestCheckout(db, T, a.party, pay, { ...bank, agree: false })).rejects.toThrow(/Tick/);
    await ownerSubmitTestCheckout(db, T, a.party, pay, bank);
    expect(await row(a.id)).toMatchObject({ status: 'received', cleared: false, online: true, received: '50000', method: 'ach' });
    expect(await books(a.propertyId)).toEqual({ owner: 50_000, held: 50_000 });
    expect(await onTheWay() - before).toBe(50_000);
    await expect(clearOwnerContribution(db, T, actor, a.id)).rejects.toThrow(/by itself/);
    await expect(ownerSubmitTestCheckout(db, T, a.party, pay, bank)).rejects.toThrow(/already/);
    expect(await settle()).toBe(1);
    expect(await settle()).toBe(0);
    expect(await row(a.id)).toMatchObject({ status: 'received', cleared: true });
    expect(await books(a.propertyId)).toEqual({ owner: 50_000, held: 0 });
    expect(await onTheWay() - before).toBe(0);
    await expect(ownerStartPayment(db, T, a.party, a.id)).rejects.toThrow(/already paid/);
  });

  it('takes the money back and asks again when the bank returns it, even after clearing', async () => {
    const a = await ask();
    const pay = await ownerStartPayment(db, T, a.party, a.id);
    await ownerSubmitTestCheckout(db, T, a.party, pay, bank);
    await settle();
    const [p] = await q<{ ref: string }>(sql`select ref from property.owner_payments where id = ${pay}`);
    const bounce = { type: 'payment.returned' as const, ref: p!.ref, contributionId: a.id, amountMinor: 50_000, currency: 'USD' as const, returnCode: 'R01' };
    expect((await applyOwnerPaymentEvent(db, T, 'test', bounce)).status).toBe('returned');
    expect((await applyOwnerPaymentEvent(db, T, 'test', bounce)).status).toBe('returned'); // repeated news
    expect((await applyOwnerPaymentEvent(db, T, 'test', { ...bounce, type: 'payment.settled' })).status).toBe('returned'); // late news
    expect(await row(a.id)).toMatchObject({ status: 'requested', received: null, cleared: false, online: false });
    expect(await books(a.propertyId)).toEqual({ owner: 0, held: 0 });
    const mails = await q(sql`select 1 from public.messages where type = 'prop_owner_contribution' and meta->>'partyId' = ${a.party}`);
    expect(mails).toHaveLength(2);
    expect(await ownerStartPayment(db, T, a.party, a.id)).not.toBe(pay);
  });

  it('ignores a late "failed" once the money settled, but undoes a failure while it was on its way (QA JG-01)', async () => {
    // Settled, then a stale "failed" (Stripe delivers events in any order): nothing is undone, nobody is asked again.
    const a = await ask();
    const pay = await ownerStartPayment(db, T, a.party, a.id);
    await ownerSubmitTestCheckout(db, T, a.party, pay, bank);
    await settle();
    const [p] = await q<{ ref: string }>(sql`select ref from property.owner_payments where id = ${pay}`);
    const failed = { type: 'payment.failed' as const, ref: p!.ref, contributionId: a.id, amountMinor: 50_000, currency: 'USD' as const, returnCode: 'card_declined' };
    expect((await applyOwnerPaymentEvent(db, T, 'test', failed)).status).toBe('settled');
    expect(await row(a.id)).toMatchObject({ status: 'received', cleared: true });
    expect(await books(a.propertyId)).toEqual({ owner: 50_000, held: 0 });
    expect(await q(sql`select 1 from public.messages where type = 'prop_owner_contribution' and meta->>'partyId' = ${a.party}`)).toHaveLength(1);

    // On its way, then "failed": the bank debit did not go through, so the money comes out and the owner is asked again.
    const b = await ask();
    const pay2 = await ownerStartPayment(db, T, b.party, b.id);
    await ownerSubmitTestCheckout(db, T, b.party, pay2, bank);
    const [p2] = await q<{ ref: string }>(sql`select ref from property.owner_payments where id = ${pay2}`);
    expect((await applyOwnerPaymentEvent(db, T, 'test', { ...failed, ref: p2!.ref, contributionId: b.id })).status).toBe('returned');
    expect(await row(b.id)).toMatchObject({ status: 'requested', received: null });
    expect(await books(b.propertyId)).toEqual({ owner: 0, held: 0 });
  });

  it('keeps the request open when the bank refuses before any money moved', async () => {
    const a = await ask();
    const pay = await ownerStartPayment(db, T, a.party, a.id);
    const [p] = await q<{ ref: string }>(sql`select ref from property.owner_payments where id = ${pay}`);
    await applyOwnerPaymentEvent(db, T, 'test', { type: 'payment.failed', ref: p!.ref, contributionId: a.id, amountMinor: 50_000, currency: 'USD' });
    expect((await ownerCheckout(db, T, a.party, pay)).status).toBe('failed');
    expect((await row(a.id)).status).toBe('requested');
    expect(await books(a.propertyId)).toEqual({ owner: 0, held: 0 });
  });

  it('never loses money that arrives after the request was settled by check', async () => {
    const a = await ask();
    const pay = await ownerStartPayment(db, T, a.party, a.id);
    await recordOwnerContribution(db, T, actor, a.id, { amountMinor: 50_000, method: 'transfer_in' });
    await expect(ownerSubmitTestCheckout(db, T, a.party, pay, bank)).rejects.toThrow(/already paid/);
    const [p] = await q<{ ref: string }>(sql`select ref from property.owner_payments where id = ${pay}`);
    await applyOwnerPaymentEvent(db, T, 'test', { type: 'payment.settled', ref: p!.ref, contributionId: a.id, amountMinor: 50_000, currency: 'USD' });
    expect(await books(a.propertyId)).toEqual({ owner: 100_000, held: 0 });
    expect(await row(a.id)).toMatchObject({ method: 'transfer_in', online: false });
  });

  it('shows nobody else the payment, and refuses a wrong amount or a forged webhook', async () => {
    const a = await ask();
    const b = await ask();
    await expect(ownerStartPayment(db, T, b.party, a.id)).rejects.toThrow(/not found/);
    const pay = await ownerStartPayment(db, T, a.party, a.id);
    await expect(ownerCheckout(db, T, b.party, pay)).rejects.toThrow(/not found/);
    await expect(ownerSubmitTestCheckout(db, T, b.party, pay, bank)).rejects.toThrow(/not found/);
    await expect(ownerCancelPayment(db, T, b.party, pay)).rejects.toThrow();
    const [p] = await q<{ ref: string }>(sql`select ref from property.owner_payments where id = ${pay}`);
    const event = { type: 'payment.settled' as const, ref: p!.ref, contributionId: a.id, amountMinor: 1, currency: 'USD' as const };
    await expect(applyOwnerPaymentEvent(db, T, 'test', event)).rejects.toThrow(/not found/);
    await expect(receiveProcessorWebhook(db, T, 'test', JSON.stringify(event), 'nope')).rejects.toThrow(/signature/);
    await ownerCancelPayment(db, T, a.party, pay);
    expect((await row(a.id)).status).toBe('requested');
  });

  it('counts one payment when the same news arrives twice at once', async () => {
    const a = await ask();
    const pay = await ownerStartPayment(db, T, a.party, a.id);
    const [p] = await q<{ ref: string }>(sql`select ref from property.owner_payments where id = ${pay}`);
    const event = { type: 'payment.settled' as const, ref: p!.ref, contributionId: a.id, amountMinor: 50_000, currency: 'USD' as const };
    await Promise.all([1, 2, 3].map(() => applyOwnerPaymentEvent(db, T, 'test', event)));
    expect(await books(a.propertyId)).toEqual({ owner: 50_000, held: 0 });
  });

  it('does not ask the owner twice for the same thing', async () => {
    const a = await ask();
    await expect(requestOwnerContribution(db, T, actor, { propertyId: a.propertyId, amountMinor: 50_000, reason: 'Reserve' })).rejects.toThrow(/already asked/);
    expect(await requestOwnerContribution(db, T, actor, { propertyId: a.propertyId, amountMinor: 12_000, reason: 'New fence' })).toHaveLength(1);
  });

  it('stops working while the workspace is closed, and works again once it is restored (QA JG-01)', async () => {
    const a = await ask(9_000, true);
    const token = (await ownerPayLinks(db, T, a.party))[a.id]!.split('/pay/')[1]!;
    expect(await ownerPayView(db, token)).toMatchObject({ status: 'requested' });
    const was = ((await owner.db.execute(sql`select status from public.tenants where id = ${T}`)) as unknown as { status: string }[])[0]!.status;
    await owner.db.execute(sql`update public.tenants set status = 'closed', closed_at = now() where id = ${T}`);
    try {
      expect(await ownerPayView(db, token)).toBeNull();
      await expect(payLinkTestPay(db, token, bank)).rejects.toThrow();
    } finally {
      await owner.db.execute(sql`update public.tenants set status = ${was}, closed_at = null where id = ${T}`);
    }
    expect(await ownerPayView(db, token)).toMatchObject({ status: 'requested' });
  });

  it('is paid from a private link without signing in, with the refund promise on it', async () => {
    const a = await ask(50_000, true);
    const token = (await ownerPayLinks(db, T, a.party))[a.id]!.split('/pay/')[1]!;
    expect((await ownerPayLinks(db, T, a.party))[a.id]).toContain(token); // the same link every time
    const [mail] = await q<{ fields: Record<string, string> }>(sql`select meta->'fields' as fields from public.messages where type = 'prop_owner_contribution' and meta->>'partyId' = ${a.party}`);
    expect(mail!.fields.pay_link).toContain(token);
    expect(mail!.fields['refund.text']).toMatch(/refundable/);
    expect(await ownerPayView(db, token)).toMatchObject({ status: 'requested', amount: 50_000, provider: 'test', refund: 'Fully refundable if your home is not rented. Only repairs already paid from it are taken off.' });
    expect(await ownerPayView(db, `${token.slice(0, -2)}zz`)).toBeNull();
    await payLinkTestPay(db, token, bank);
    expect(await ownerPayView(db, token)).toMatchObject({ status: 'received', cleared: false });
    await expect(payLinkTestPay(db, token, bank)).rejects.toThrow(/already paid/);
    expect(await q(sql`select 1 from public.messages where type = 'prop_owner_paid' and meta->>'partyId' = ${a.party}`)).toHaveLength(1);
    const plain = await ask(7_000);
    expect((await ownerPayView(db, (await ownerPayLinks(db, T, plain.party))[plain.id]!.split('/pay/')[1]!))!.refund).toBe('');
  });

  it.each(['2026-01-01', new Date().toISOString().slice(0, 10)])('gives the whole reserve back when the home was not rented (terms from %s)', async (from) => {
    const a = await ask(50_000, true, from);
    await setPropertySetting(db, T, actor, P.minimumPayoutMinor.key, 90_000, a.propertyId);
    await setPropertySetting(db, T, actor, P.payoutMethod.key, 'check', a.propertyId);
    const pay = await ownerStartPayment(db, T, a.party, a.id);
    await ownerSubmitTestCheckout(db, T, a.party, pay, bank);
    await expect(returnOwnerReserve(db, T, actor, a.id)).rejects.toThrow(/not confirmed/);
    await settle();
    expect((await row(a.id)).canReturn).toBe(true);
    expect(await returnOwnerReserve(db, T, actor, a.id)).toMatchObject({ amount: '$500.00' });
    await expect(returnOwnerReserve(db, T, actor, a.id)).rejects.toThrow(/already/);
    const batch = await preparePayoutBatch(db, T, actor);
    const [item] = await q<{ amount: string }>(sql`select amount_minor::text as amount from property.payout_items where batch_id = ${batch.batchId} and property_id = ${a.propertyId}`);
    expect(item).toEqual({ amount: '50000' });
    await expect(approvePayoutBatch(db, T, actor, batch.batchId!)).rejects.toThrow(/Someone else/);
    await approvePayoutBatch(db, T, { ...actor, userId: second }, batch.batchId!);
    expect(await books(a.propertyId)).toEqual({ owner: 0, held: 0 });
  });

  it('takes repairs paid from the reserve off what goes back, and waits for unpaid bills', async () => {
    const a = await ask(50_000, true);
    await setPropertySetting(db, T, actor, P.payoutMethod.key, 'check', a.propertyId);
    await ownerSubmitTestCheckout(db, T, a.party, await ownerStartPayment(db, T, a.party, a.id), bank);
    await settle();
    const vendor = await vendorFor();
    await addBill(db, T, actor, { vendorPartyId: vendor, propertyId: a.propertyId, amountMinor: 12_000, description: 'Gate repair' });
    await expect(returnOwnerReserve(db, T, actor, a.id)).rejects.toThrow(/not paid yet/);
    const paid = await prepareVendorPayments(db, T, actor);
    await approveVendorPayments(db, T, { ...actor, userId: second }, paid.batchId!);
    expect((await row(a.id)).left).toBe('38000');
    expect(await returnOwnerReserve(db, T, actor, a.id)).toMatchObject({ amount: '$380.00' });
    const batch = await preparePayoutBatch(db, T, actor);
    expect(await q(sql`select amount_minor::text as amount from property.payout_items where batch_id = ${batch.batchId} and property_id = ${a.propertyId}`)).toEqual([{ amount: '38000' }]);
    await approvePayoutBatch(db, T, { ...actor, userId: second }, batch.batchId!);
    expect(await books(a.propertyId)).toEqual({ owner: 0, held: 0 });
  });

  it('keeps the reserve once the home was rented', async () => {
    const a = await ask(50_000, true);
    const pay = await ownerStartPayment(db, T, a.party, a.id);
    await ownerSubmitTestCheckout(db, T, a.party, pay, bank);
    await settle();
    const renter = (await createCustomer(db, T, actor, customerSchema.parse({ firstName: 'Ren', lastName: 'Ter', email: `r-${++n}-${run}@example.test`, address: { country: 'US' } }))).id;
    await createLease(db, T, actor, { unitId: a.unitId, tenantPartyId: renter, startsOn: '2026-12-01', rentMinor: 150_000, chargePlacementFee: false });
    expect((await row(a.id)).canReturn).toBe(false);
    await expect(returnOwnerReserve(db, T, actor, a.id)).rejects.toThrow(/has been rented/);
  });

  it('reminds after 3 and 10 days, once each, and stops when paid', async () => {
    const a = await ask(50_000, true);
    const age = (d: number) => owner.client`update property.owner_contributions set requested_at = now() - make_interval(days => ${d}) where id = ${a.id}`;
    const mails = async () => (await q(sql`select 1 from public.messages where type = 'prop_owner_contribution' and meta->>'partyId' = ${a.party}`)).length;
    for (const [d, want] of [[1, 1], [4, 2], [5, 2], [11, 3], [20, 3]] as const) { await age(d); await remindOwnerPayments(db, T); expect(await mails()).toBe(want); }
  });

  it('reads a Stripe payment as an owner payment, for its own workspace only', () => {
    const metadata = ownerMoneyMetadata({ tenantId: T, ref: 'op_1', contributionId: randomUUID(), amountMinor: 50_000 });
    const pi = { status: 'processing', metadata, payment_method: null } as unknown as Stripe.PaymentIntent;
    expect(intentEvent(pi, T)).toMatchObject({ type: 'payment.pending', ref: 'op_1', contributionId: metadata.contributionId, amountMinor: 50_000 });
    expect(intentEvent(pi, randomUUID())).toBeNull();
  });
});
