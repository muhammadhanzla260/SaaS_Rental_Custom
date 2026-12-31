/**
 * An applicant pays the application fee online: the last step of applying. Until then the application is
 * kept but not finished, and nobody reviews it.
 * Same processor, webhook and test mode as rent. The fee is the company's own income: nothing is booked
 * while a bank transfer is on its way, and once it arrives it goes to "Due to operating", from where the
 * usual fee transfer moves it out of trust.
 */
import { createHash, randomBytes } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { audit, OrgError, type Actor } from '@rental/platform';
import type { Db, Tx } from '../db';
import { postLedgerEntriesTx } from '../books/trust-ledger';
import { P } from '../domain/settings';
import { trustAccounts } from './bills';
import { settingTx } from './config';
import { lockMoneyIn } from './locks';
import { notifyApproversTx, notifyPartyTx, usdText } from './notices';
import { onlineBlockTx, processorTx, receiveProcessorWebhook, stripeCustomer, stripeOf, testProcessorAllowed } from './online';
import type { ProcessorEvent, testProcessor } from './processor';
import { run, today } from './run';
import { openLinkOnly } from './link-open';
import { applicationFeeMetadata, createRentIntent, intentEvent, readIntent } from './stripe-rent';

const system: Actor = { type: 'system' };
const last4 = z.string().trim().regex(/^\d{4}$/, 'Enter the last 4 digits of the account.');
const OPEN = ['submitted', 'screening', 'approved'];
type Application = { id: string; number: string; status: string; property_id: string; party_id: string; fee: string; fee_status: string; headline: string; name: string };
type Payment = { id: string; provider: 'test' | 'stripe'; ref: string; provider_ref: string | null; amount: string; status: string; journal_entry_id: string | null; failure: string | null };

/** Why the fee cannot be paid online for this home, or null when it can. */
export const feeOnlineBlockTx = (tx: Tx, tenantId: string, propertyId: string) => onlineBlockTx(tx, tenantId, { property_id: propertyId, certified_funds_only: false });

async function applicationTx(tx: Tx, id: string) {
  const [a] = await tx.execute<Application>(sql`select a.id, a.number, a.status, a.property_id, a.party_id, a.fee_minor::text as fee, a.fee_status, l.headline, c.display_name as name
    from property.applications a join property.listings l on l.id = a.listing_id and l.tenant_id = a.tenant_id
    join public.customers c on c.id = a.party_id and c.tenant_id = a.tenant_id where a.id = ${id} for update of a`);
  return a;
}
async function latestTx(tx: Tx, applicationId: string) {
  const [p] = await tx.execute<Payment>(sql`select id, provider, ref, provider_ref, amount_minor::text as amount, status, journal_entry_id, failure
    from property.application_payments where application_id = ${applicationId} and status <> 'cancelled' order by created_at desc limit 1`);
  return p;
}

/** The last step is done (paid, on its way from the bank, or settled by a person): the team reviews it, and the deadline to decide starts now. */
export async function completeApplicationTx(tx: Tx, tenantId: string, id: string) {
  const [a] = await tx.execute<{ number: string; name: string; headline: string }>(sql`update property.applications a set completed_at = now(), decision_due_on = current_date + ${await settingTx(tx, P.decisionDays)}::int, updated_at = now()
    from property.listings l, public.customers c where a.id = ${id} and a.completed_at is null and l.id = a.listing_id and l.tenant_id = a.tenant_id and c.id = a.party_id and c.tenant_id = a.tenant_id
    returning a.number, c.display_name as name, l.headline`);
  if (!a) return;
  await audit(tx, tenantId, system, { type: 'application', id }, 'application.completed', { number: a.number });
  await notifyApproversTx(tx, tenantId, { type: 'prop_approval_needed', key: `application:${id}`, what: `New rental application ${a.number} from ${a.name} for ${a.headline}`, path: `/leasing/applications/${id}` });
}

async function byToken(db: Db, token: string) {
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) return null;
  const [r] = await db.execute<{ tenant_id: string; application_id: string }>(sql`select * from property.application_for_token(${createHash('sha256').update(token).digest('hex')})`);
  const open = await openLinkOnly(db, r);
  return open ? { tenantId: open.tenant_id, id: open.application_id } : null;
}
async function need(db: Db, token: string) {
  const ref = await byToken(db, token);
  if (!ref) throw new OrgError('This link is not valid.', 'not_found');
  return ref;
}

/** What the status page shows about paying: can they pay now, with what, and how the last try went. */
export async function applicationFeeView(db: Db, token: string) {
  const ref = await byToken(db, token);
  if (!ref) return null;
  return run(db, ref.tenantId, async (tx) => {
    const a = (await applicationTx(tx, ref.id))!;
    const p = await latestTx(tx, a.id);
    const due = a.fee_status === 'due' && Number(a.fee) > 0 && OPEN.includes(a.status);
    const pending = p?.status === 'pending';
    const blocked = !due || pending || !!(await feeOnlineBlockTx(tx, ref.tenantId, a.property_id));
    return {
      provider: blocked ? null : (await processorTx(tx, ref.tenantId))!.provider, pending, opened: p?.status === 'started' && p.provider === 'stripe',
      failed: due && !pending && (p?.status === 'returned' || !!p?.failure),
    };
  });
}

/** Open the payment, or the one already open. Always the exact fee: nothing is added on top. */
async function startTx(tx: Tx, tenantId: string, applicationId: string) {
  const a = await applicationTx(tx, applicationId);
  if (!a || a.fee_status !== 'due' || Number(a.fee) <= 0) throw new OrgError('No fee is due on this application.', 'conflict');
  if (!OPEN.includes(a.status)) throw new OrgError('This application is closed.', 'conflict');
  const block = await feeOnlineBlockTx(tx, tenantId, a.property_id);
  if (block) throw new OrgError(block, 'invalid');
  const { provider } = (await processorTx(tx, tenantId))!;
  const last = await latestTx(tx, a.id);
  if (last?.status === 'pending') throw new OrgError('Your payment is already on its way.', 'conflict');
  if (last?.status === 'started' && last.provider === provider) return { a, p: last };
  if (last?.status === 'started') await tx.execute(sql`update property.application_payments set status = 'cancelled', updated_at = now() where id = ${last.id}`);
  await tx.execute(sql`insert into property.application_payments (tenant_id, application_id, party_id, provider, ref, amount_minor)
    values (${tenantId}, ${a.id}, ${a.party_id}, ${provider}, ${`af_${randomBytes(12).toString('hex')}`}, ${a.fee})`);
  await audit(tx, tenantId, { type: 'customer' }, { type: 'application', id: a.id }, 'application.fee_payment_started', { amountMinor: Number(a.fee) });
  return { a, p: (await latestTx(tx, a.id))! };
}

/** The test processor posts its own signed webhook through the real path. */
async function testDeliver(db: Db, tenantId: string, event: ProcessorEvent) {
  const g = await run(db, tenantId, (tx) => processorTx(tx, tenantId, 'test'));
  if (!g) throw new OrgError('The test processor is not connected.', 'invalid');
  const body = JSON.stringify(event);
  return receiveProcessorWebhook(db, tenantId, 'test', body, (g.processor as ReturnType<typeof testProcessor>).sign(body));
}

export async function applicationFeeTestPay(db: Db, token: string, input: { accountLast4: string; agree: boolean }) {
  last4.parse(input.accountLast4);
  if (!input.agree) throw new OrgError('Tick the box to authorize the payment.', 'invalid');
  const { tenantId, id } = await need(db, token);
  const { p } = await run(db, tenantId, (tx) => startTx(tx, tenantId, id));
  if (p.provider !== 'test') throw new OrgError('Finish this payment on the processor page.', 'invalid');
  return testDeliver(db, tenantId, { type: 'payment.pending', ref: p.ref, applicationId: id, amountMinor: Number(p.amount), currency: 'USD' });
}

/** Stripe's own form takes the card or bank details in the browser; made once per payment. */
export async function applicationFeeStripe(db: Db, token: string) {
  const { tenantId, id } = await need(db, token);
  const keys = await stripeOf(db, tenantId);
  const { a, p, methods } = await run(db, tenantId, async (tx) => {
    const r = await startTx(tx, tenantId, id);
    const accepted = await settingTx(tx, P.paymentMethods, r.a.property_id);
    return { ...r, methods: [...(accepted.includes('ach') ? ['us_bank_account' as const] : []), ...(accepted.includes('card') ? ['card' as const] : [])] };
  });
  const amount = Number(p.amount);
  const pi = p.provider_ref ? await readIntent(keys, p.provider_ref) : await createRentIntent(keys, {
    methods, customerId: await stripeCustomer(db, tenantId, keys, a.party_id), totalMinor: amount, meta: applicationFeeMetadata({ tenantId, ref: p.ref, applicationId: id, amountMinor: amount }),
    description: `Application fee: ${a.number}`, idempotencyKey: `appfeepi:${tenantId}:${p.id}`,
  });
  if (!p.provider_ref) await run(db, tenantId, (tx) => tx.execute(sql`update property.application_payments set provider_ref = ${pi.id}, updated_at = now() where id = ${p.id} and provider_ref is null`));
  if (!pi.client_secret) throw new OrgError('Stripe did not start the payment. Try again.', 'invalid');
  return { clientSecret: pi.client_secret, publishableKey: keys.publishableKey, sandbox: keys.mode === 'sandbox' };
}

/** Ask Stripe itself what happened, so the page is right before the webhook arrives. Safe to repeat. */
export async function applicationFeeSync(db: Db, token: string, force = false) {
  const { tenantId, id } = await need(db, token);
  const p = await run(db, tenantId, (tx) => latestTx(tx, id));
  if (p?.provider !== 'stripe' || !p.provider_ref || !['started', 'pending'].includes(p.status)) return;
  // At most one Stripe call per payment every 30 seconds, however often the page is opened (QA QM-27-04).
  // `force`: the check right after Stripe's form says it is paid (its own action is rate limited).
  const claimed = await run(db, tenantId, (tx) => tx.execute(sql`update property.application_payments set synced_at = now() where id = ${p.id}
    and (${force} or synced_at is null or synced_at < now() - interval '30 seconds') returning id`));
  if (!claimed.length) return;
  const event = intentEvent(await readIntent(await stripeOf(db, tenantId), p.provider_ref), tenantId);
  // Through applyEvent like every other Stripe sync (QA JG-03), so a wrong amount goes on the payments desk
  // instead of being booked as paid. Imported on use: online.ts imports this file.
  if (event) await (await import('./online')).applyEvent(db, tenantId, 'stripe', event);
}

/**
 * Apply a verified event. Repeats, late and out-of-order events are harmless: the application and the
 * payment are locked, and the ledger entry has its own key. A refused try leaves the payment open, so the
 * applicant tries again on the same one and can never be charged twice.
 */
export function applyApplicationPaymentEvent(db: Db, tenantId: string, provider: string, event: ProcessorEvent) {
  return run(db, tenantId, async (tx) => {
    await lockMoneyIn(tx);
    const a = event.applicationId ? await applicationTx(tx, event.applicationId) : undefined;
    const [p] = await tx.execute<Payment>(sql`select id, provider, ref, provider_ref, amount_minor::text as amount, status, journal_entry_id, failure from property.application_payments
      where provider = ${provider} and ref = ${event.ref} and application_id = ${event.applicationId ?? null} for update`);
    if (!a || !p || Number(p.amount) !== event.amountMinor) throw new OrgError('Payment not found.', 'not_found');
    const result = (status: string) => ({ receiptId: null as string | null, status });
    if (p.status === 'returned') return result('returned');
    const amount = Number(p.amount);
    const path = `/leasing/applications/${a.id}`;

    if (event.type === 'payment.failed' || event.type === 'payment.returned') {
      const why = event.returnCode ?? 'declined';
      if (!p.journal_entry_id) {
        if (p.status !== 'cancelled') await tx.execute(sql`update property.application_payments set status = 'started', failure = ${`Declined: ${why}`.slice(0, 300)}, updated_at = now() where id = ${p.id}`);
        return result('failed');
      }
      // Late news of an earlier refused try: the money did arrive after it.
      if (event.type === 'payment.failed') return result('cleared');
      await tx.execute(sql`select platform.reverse_entry(${p.journal_entry_id}, ${`Returned ${why}`}, ${`return:${p.journal_entry_id}`}, 'system', false)`);
      await tx.execute(sql`update property.application_payments set status = 'returned', failure = ${`Returned: ${why}`.slice(0, 300)}, updated_at = now() where id = ${p.id}`);
      await tx.execute(sql`update property.applications set fee_status = 'due', fee_refund_due_on = null, updated_at = now() where id = ${a.id} and fee_status = 'paid' and fee_refunded_at is null`);
      await audit(tx, tenantId, system, { type: 'application', id: a.id }, 'application.fee_returned', { amountMinor: amount, returnCode: why });
      await notifyApproversTx(tx, tenantId, { type: 'prop_deadline', key: `application-fee-returned:${p.id}`, path, what: `The bank took back the ${usdText(amount)} application fee from ${a.name} (${a.number})` });
      return result('returned');
    }

    if (p.journal_entry_id) return result('cleared');
    if (event.type === 'payment.pending') {
      await tx.execute(sql`update property.application_payments set status = 'pending', failure = null, updated_at = now() where id = ${p.id} and status = 'started'`);
      await completeApplicationTx(tx, tenantId, a.id);
      return result('pending');
    }
    const trust = await trustAccounts(tx);
    const [entry] = await postLedgerEntriesTx(tx, [{
      bookId: trust.bookId, effectiveOn: await today(tx), kind: 'application_fee', idempotencyKey: `application-fee:${p.id}`, postedBy: 'system',
      lines: [{ accountId: trust.acc['1000']!, debit: amount }, { accountId: trust.acc['2400']!, credit: amount, memo: `Application fee ${a.number}` }],
    }]);
    await tx.execute(sql`update property.application_payments set status = 'settled', journal_entry_id = ${entry!}, failure = null, updated_at = now() where id = ${p.id}`);
    const first = a.fee_status === 'due';
    await completeApplicationTx(tx, tenantId, a.id);
    if (first) {
      // Declined while the bank transfer was on its way: the refund is owed from now, as for any paid fee.
      const refund = a.status === 'denied' && (await settingTx(tx, P.refundFeeWhenDeclined));
      await tx.execute(sql`update property.applications set fee_status = 'paid', updated_at = now(),
        fee_refund_due_on = case when ${refund} then current_date + ${await settingTx(tx, P.feeRefundDays)}::int else fee_refund_due_on end where id = ${a.id}`);
    }
    await audit(tx, tenantId, system, { type: 'application', id: a.id }, 'application.fee_paid', { amountMinor: amount, online: true, method: event.method ?? 'ach' });
    await notifyPartyTx(tx, tenantId, { type: 'prop_application_fee_paid', partyId: a.party_id, key: `application-fee:${p.id}`, propertyId: a.property_id, portal: null,
      fields: { 'payment.amount': usdText(amount), 'application.number': a.number, 'listing.headline': a.headline } });
    await notifyApproversTx(tx, tenantId, { type: 'prop_deadline', key: `application-fee-paid:${p.id}`, path,
      what: `${a.name} paid the ${usdText(amount)} application fee online (${a.number})${first ? '' : '. The fee was already settled, so this money is extra: please give it back'}` });
    return result('cleared');
  });
}

/** Test processor only (worker): the pretend bank confirms application fees after a minute. */
export async function settleTestApplicationPayments(db: Db, tenantId: string) {
  if (!testProcessorAllowed()) return 0;
  const due = await run(db, tenantId, async (tx) => Array.from(await tx.execute<{ application_id: string; ref: string; amount_minor: string }>(sql`
    select application_id, ref, amount_minor::text from property.application_payments where provider = 'test' and status = 'pending' and updated_at < now() - interval '1 minute' limit 50`)));
  for (const p of due) await testDeliver(db, tenantId, { type: 'payment.settled', ref: p.ref, applicationId: p.application_id, amountMinor: Number(p.amount_minor), currency: 'USD' });
  return due.length;
}
