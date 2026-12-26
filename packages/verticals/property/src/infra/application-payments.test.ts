/** The application fee: paid online when applying or later, booked only when the money arrives. */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import type Stripe from 'stripe';
import { customerSchema } from '@rental/kernel';
import { createCustomer } from '@rental/platform';
import { withTenant } from '@rental/platform-db';
import { schema, setupWorkspace, testDb } from '../testing';
import { P } from '../domain/settings';
import { applicationByToken, applicationDetail, decideApplication, listApplications, publicListing, recordScreeningResult, saveListing, setApplicationFee, setListingStatus, submitApplication } from './applications';
import { applicationFeeStripe, applicationFeeSync, applicationFeeTestPay, applicationFeeView, applyApplicationPaymentEvent, settleTestApplicationPayments } from './application-payments';
import { setPropertySetting } from './config';
import { checkStripePayments, connectStripeGateway, connectTestGateway, receiveProcessorWebhook, setGatewayEnabled } from './online';
import { saveConnection } from './connections';
import { transferEarnedFees } from './payouts';
import { createProperty, setupTrustAccounting } from './setup';
import { setStripeFactory } from './stripe-rent';

process.env.APP_URL = 'http://localhost:3012';
const app = testDb(process.env.DATABASE_URL!, { max: 6 });
const owner = testDb(process.env.DATABASE_URL_OWNER!, { max: 1 });
const db = app.db;
const run = randomUUID().slice(0, 8);
const slug = `appfee-${run}`;
const actor = { type: 'user' as const, userId: slug, role: 'owner' };
const bank = { accountLast4: '6789', agree: true };
let T = '';
let home = '';
let free = '';
let n = 0;

const q = <R extends Record<string, unknown>>(query: ReturnType<typeof sql>) => withTenant(db, T, async (tx) => Array.from(await tx.execute<R>(query)));
async function apply(listing = home) {
  const l = (await publicListing(db, slug, listing))!;
  return submitApplication(db, slug, listing, { firstName: 'Amy', lastName: `Applicant${++n}`, email: `amy-${n}-${run}@example.test`, phone: '210-555-0101', currentAddress: '9 Oak St, San Antonio', acknowledged: l.disclosures.map((d) => d.id), screeningConsent: true }, null);
}
/** Company money waiting in trust. */
const dueToCompany = async () => Number((await q<{ n: string }>(sql`select coalesce(sum(j.credit_minor - j.debit_minor), 0)::text as n from platform.journal_lines j join platform.ledger_accounts a on a.id = j.account_id join platform.books b on b.id = a.book_id and b.kind = 'trust' where a.code = '2400'`))[0]!.n);
const settle = async () => { await owner.client`update property.application_payments set updated_at = now() - interval '5 minutes' where tenant_id = ${T}`; return settleTestApplicationPayments(db, T); };
const payment = async (id: string) => (await q<{ ref: string; status: string }>(sql`select ref, status from property.application_payments where application_id = ${id} order by created_at desc limit 1`))[0]!;
const feeOf = async (token: string) => (await applicationByToken(db, token))!.fee_status;

beforeAll(async () => {
  await owner.db.insert(schema.users).values({ id: actor.userId, name: 'Fee', email: `${slug}@example.test` });
  T = (await setupWorkspace(db, { userId: actor.userId }, { slug, name: 'M and G fee', verticals: ['property'], location: { name: 'San Antonio', code: 'SAT', address: { line1: '1 Main', city: 'San Antonio', country: 'US', lat: 29.42, lng: -98.49 } } } as Parameters<typeof setupWorkspace>[2])).id;
  await owner.db.execute(sql`update public.tenants set verticals = array_append(verticals, 'property') where id = ${T} and not 'property' = any(verticals)`);
  const acct = { institution: 'Test Bank', title: 'M and G', routingNumber: '111000025', accountNumber: '000123456' };
  await setupTrustAccounting(db, T, actor, { trust: acct, operating: acct });
  await setPropertySetting(db, T, actor, P.requireOnboardingApproval.key, false);
  const o = (await createCustomer(db, T, actor, customerSchema.parse({ firstName: 'Olga', lastName: 'Owner', email: `o-${run}@example.test`, address: { country: 'US' } }))).id;
  const list = async (code: string, fee: number) => {
    const p = await createProperty(db, T, actor, { code, name: `Home ${code}`, line1: `${code} Elm`, city: 'San Antonio', region: 'TX', owners: [{ partyId: o, shareBp: 10_000 }], managementBp: 800, startsOn: '2026-01-01' });
    const id = await saveListing(db, T, actor, { unitId: p.unitId, headline: `Home ${code}`, rentMinor: 150_000, applicationFeeMinor: fee });
    await setListingStatus(db, T, actor, id, 'published');
    return (await q<{ slug: string }>(sql`select slug from property.listings where id = ${id}`))[0]!.slug;
  };
  home = await list('A', 6_000);
  free = await list('B', 0);
});
afterAll(async () => { setStripeFactory(null); await app.client.end(); await owner.client.end(); });

describe('the application fee online', () => {
  it('asks for no payment until online payment is on, or when there is no fee', async () => {
    expect((await publicListing(db, slug, home))!.feeOnline).toBe(false);
    const a = await apply();
    expect(a.payNow).toBe(false);
    expect((await applicationDetail(db, T, a.id)).finished).toBe(true);
    expect((await applicationFeeView(db, a.token))!.provider).toBeNull();
    await connectTestGateway(db, T, actor);
    expect((await publicListing(db, slug, home))!.feeOnline).toBe(true);
    expect((await publicListing(db, slug, free))!.feeOnline).toBe(false);
    expect((await apply(free)).payNow).toBe(false);
    // Applied before it was switched on: they can pay online now.
    expect((await applicationFeeView(db, a.token))!.provider).toBe('test');
  });

  it('is not finished, and nobody is asked to review it, until the fee is paid', async () => {
    const told = async (id: string) => (await q(sql`select 1 from public.messages m where row_to_json(m)::text like ${`%prop:application:${id}:%`}`)).length;
    const a = await apply();
    expect(a.payNow).toBe(true);
    expect(await applicationByToken(db, a.token)).toMatchObject({ finished: false, statusText: expect.stringContaining('One step left') });
    expect((await applicationDetail(db, T, a.id)).decision_due).toBeNull();
    expect(await told(a.id)).toBe(0);
    expect(await q(sql`select 1 from public.messages m where type = 'prop_application_unfinished' and row_to_json(m)::text like ${`%${a.token}%`}`)).toHaveLength(1);
    await expect(recordScreeningResult(db, T, actor, a.id, { company: 'Check Co', address: '1 Check St, Austin', phone: '512-555-0100', recommendation: 'accept' })).rejects.toThrow(/not finished/);
    await expect(decideApplication(db, T, actor, a.id, { decision: 'denied', reason: 'No answer' })).rejects.toThrow(/not finished/);
    await applicationFeeTestPay(db, a.token, bank);
    expect((await applicationByToken(db, a.token))!.finished).toBe(true);
    expect((await applicationDetail(db, T, a.id)).decision_due).not.toBeNull();
    expect(await told(a.id)).toBe(1);
    await settle();
    expect(await told(a.id)).toBe(1);
    // Paid in cash at the office.
    const b = await apply();
    await setApplicationFee(db, T, actor, b.id, 'paid');
    expect((await applicationDetail(db, T, b.id)).finished).toBe(true);
    await setApplicationFee(db, T, actor, b.id, 'due'); // marked by mistake
    expect(await feeOf(b.token)).toBe('due');
  });

  it('replaces an unfinished application when the same person applies again', async () => {
    const a = await apply(); n--;
    const b = await apply();
    expect((await applicationByToken(db, a.token))!.status).toBe('withdrawn');
    await expect(applicationFeeTestPay(db, a.token, bank)).rejects.toThrow(/closed/);
    expect((await applicationByToken(db, b.token))!.status).toBe('submitted');
  });

  it('is paid only when the money arrives, goes to the company, and sweeps to operating', async () => {
    const a = await apply();
    const before = await dueToCompany();
    await expect(applicationFeeTestPay(db, a.token, { ...bank, agree: false })).rejects.toThrow(/Tick/);
    await applicationFeeTestPay(db, a.token, bank);
    expect(await feeOf(a.token)).toBe('due');
    expect(await applicationFeeView(db, a.token)).toMatchObject({ pending: true, provider: null });
    expect(await dueToCompany()).toBe(before);
    await expect(applicationFeeTestPay(db, a.token, bank)).rejects.toThrow(/on its way/);
    await expect(setApplicationFee(db, T, actor, a.id, 'paid')).rejects.toThrow(/already paid online/);
    // The leasing list says it is on its way too, not "Due" (QA AM-R02).
    expect((await listApplications(db, T)).find((x) => x.id === a.id)?.feePayment).toBe('pending');
    expect(await settle()).toBe(1);
    expect(await settle()).toBe(0);
    expect(await feeOf(a.token)).toBe('paid');
    expect((await applicationDetail(db, T, a.id)).fee_payment).toBe('settled');
    expect(await dueToCompany()).toBe(before + 6_000);
    const { ref } = await payment(a.id);
    const again = { ref, applicationId: a.id, amountMinor: 6_000, currency: 'USD' as const };
    await applyApplicationPaymentEvent(db, T, 'test', { ...again, type: 'payment.settled' });
    await applyApplicationPaymentEvent(db, T, 'test', { ...again, type: 'payment.pending' });
    await applyApplicationPaymentEvent(db, T, 'test', { ...again, type: 'payment.failed' });
    expect(await dueToCompany()).toBe(before + 6_000);
    expect(await q(sql`select 1 from public.messages m where type = 'prop_application_fee_paid' and row_to_json(m)::text like ${`%${a.number}%`}`)).toHaveLength(1);
    await expect(applicationFeeTestPay(db, a.token, bank)).rejects.toThrow(/No fee is due/);
    expect(await transferEarnedFees(db, T, actor)).toBe(before + 6_000);
    expect(await dueToCompany()).toBe(0);
  });

  it('asks again after a refused or returned payment', async () => {
    const a = await apply();
    await applicationFeeTestPay(db, a.token, bank);
    const { ref } = await payment(a.id);
    const e = { ref, applicationId: a.id, amountMinor: 6_000, currency: 'USD' as const, returnCode: 'R01' };
    await applyApplicationPaymentEvent(db, T, 'test', { ...e, type: 'payment.returned' });
    expect(await applicationFeeView(db, a.token)).toMatchObject({ failed: true, pending: false, provider: 'test' });
    await applicationFeeTestPay(db, a.token, bank);
    expect((await payment(a.id)).ref).toBe(ref); // the same payment again, never a second one
    await settle();
    const before = await dueToCompany();
    await applyApplicationPaymentEvent(db, T, 'test', { ...e, type: 'payment.returned' });
    await applyApplicationPaymentEvent(db, T, 'test', { ...e, type: 'payment.returned' });
    expect(await dueToCompany()).toBe(before - 6_000);
    expect(await feeOf(a.token)).toBe('due');
    expect((await applicationFeeView(db, a.token))!.failed).toBe(true);
    await applicationFeeTestPay(db, a.token, bank);
    await settle();
    expect(await feeOf(a.token)).toBe('paid');
  });

  it('owes the refund when the applicant was declined while the money was on its way', async () => {
    await setPropertySetting(db, T, actor, P.refundFeeWhenDeclined.key, true);
    await setPropertySetting(db, T, actor, P.feeBeforeScreening.key, false);
    const a = await apply();
    await applicationFeeTestPay(db, a.token, bank);
    await recordScreeningResult(db, T, actor, a.id, { company: 'Check Co', address: '1 Check St, Austin', phone: '512-555-0100', recommendation: 'decline' });
    await decideApplication(db, T, actor, a.id, { decision: 'denied', reason: 'Income below our criteria' });
    expect((await applicationDetail(db, T, a.id)).refund_due).toBeNull();
    await settle();
    expect((await applicationDetail(db, T, a.id)).refund_due).not.toBeNull();
    const b = await apply();
    await owner.client`update property.applications set completed_at = now() where id = ${b.id}`;
    await recordScreeningResult(db, T, actor, b.id, { company: 'Check Co', address: '1 Check St, Austin', phone: '512-555-0100', recommendation: 'decline' });
    await decideApplication(db, T, actor, b.id, { decision: 'denied', reason: 'Income below our criteria' });
    await expect(applicationFeeTestPay(db, b.token, bank)).rejects.toThrow(/closed/);
  });

  it('keeps money that arrives after the fee was waived and tells the team it is extra', async () => {
    const a = await apply();
    await applicationFeeTestPay(db, a.token, bank);
    await owner.client`update property.applications set fee_status = 'waived' where id = ${a.id}`;
    const before = await dueToCompany();
    await settle();
    expect(await dueToCompany()).toBe(before + 6_000);
    expect(await q(sql`select 1 from public.messages m where row_to_json(m)::text like '%this money is extra%'`)).not.toHaveLength(0);
  });

  it('refuses a wrong link, amount, signature or a switched-off processor', async () => {
    const a = await apply();
    await expect(applicationFeeTestPay(db, 'x'.repeat(32), bank)).rejects.toThrow(/not valid/);
    expect(await applicationFeeView(db, 'nope')).toBeNull();
    await applicationFeeTestPay(db, a.token, bank);
    const { ref } = await payment(a.id);
    await expect(applyApplicationPaymentEvent(db, T, 'test', { type: 'payment.settled', ref, applicationId: a.id, amountMinor: 1, currency: 'USD' })).rejects.toThrow(/not found/);
    await expect(receiveProcessorWebhook(db, T, 'test', JSON.stringify({ type: 'payment.settled', ref, applicationId: a.id, amountMinor: 6_000, currency: 'USD' }), 'bad')).rejects.toThrow(/signature/);
    await setGatewayEnabled(db, T, actor, false);
    const b = await apply();
    await expect(applicationFeeTestPay(db, b.token, bank)).rejects.toThrow(/not available/);
    await setGatewayEnabled(db, T, actor, true);
  });

  it('works with Stripe: one charge per application, through a declined card, with no webhook', async () => {
    const intents = new Map<string, Record<string, unknown>>();
    const made: Record<string, unknown>[] = [];
    setStripeFactory(() => ({
      accounts: { retrieveCurrent: async () => ({ id: 'acct_x' }) }, customers: { create: async () => ({ id: `cus_${run}` }) },
      paymentIntents: {
        create: async (p: Record<string, unknown>) => { made.push(p); const id = `pi_${run}${made.length}`; intents.set(id, { id, status: 'requires_payment_method', client_secret: `${id}_secret`, metadata: p.metadata, last_payment_error: null }); return intents.get(id); },
        retrieve: async (id: string) => intents.get(id),
      },
    }) as unknown as Stripe);
    await saveConnection(db, T, actor, { kind: 'payments', provider: 'stripe', mode: 'sandbox', fields: { publishableKey: 'pk_test_fee1', secretKey: 'sk_test_fee1' } });
    await connectStripeGateway(db, T, actor);
    const a = await apply();
    const s = await applicationFeeStripe(db, a.token);
    expect((await applicationFeeStripe(db, a.token)).clientSecret).toBe(s.clientSecret);
    expect(made).toHaveLength(1);
    expect(made[0]).toMatchObject({ amount: 6_000, metadata: { app: 'application_fee', applicationId: a.id } });
    const pi = [...intents.values()][0]!;
    pi.last_payment_error = { type: 'card_error', decline_code: 'insufficient_funds' };
    await applicationFeeSync(db, a.token);
    expect(await applicationFeeView(db, a.token)).toMatchObject({ failed: true, provider: 'stripe' });
    expect((await applicationFeeStripe(db, a.token)).clientSecret).toBe(s.clientSecret);
    Object.assign(pi, { status: 'succeeded', last_payment_error: null, payment_method: { type: 'card' } });
    // Reloading the page asks Stripe at most once every 30 seconds (QA PR 27).
    await applicationFeeSync(db, a.token);
    expect(await feeOf(a.token)).not.toBe('paid');
    expect(await checkStripePayments(db, T)).toEqual({ asked: 1, failed: 0 });
    expect(await feeOf(a.token)).toBe('paid');
    expect(await checkStripePayments(db, T)).toEqual({ asked: 0, failed: 0 });
  });
});
