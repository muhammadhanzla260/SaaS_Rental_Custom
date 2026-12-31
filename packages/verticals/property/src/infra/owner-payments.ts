/**
 * An owner pays what was asked of them (the repair reserve, a repair) from their portal. Same processor,
 * webhook and test mode as rent. The money is recorded the moment the bank reports it, held until it
 * clears, and taken back by itself if it bounces: nobody types anything.
 */
import { randomBytes } from 'node:crypto';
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
import { refundTextTx, sendPayRequestTx } from './owner-pay-link';
import { onlineBlockTx, processorTx, receiveProcessorWebhook, stripeCustomer, stripeOf, testProcessorAllowed } from './online';
import type { ProcessorEvent, testProcessor } from './processor';
import { run, today } from './run';
import { createRentIntent, intentEvent, ownerMoneyMetadata, readIntent } from './stripe-rent';

const system: Actor = { type: 'system' };
const last4 = z.string().trim().regex(/^\d{4}$/, 'Enter the last 4 digits of the account.');
type Contribution = { id: string; property_id: string; owner_party_id: string; amount_minor: string; reason: string; status: string; journal_entry_id: string | null; is_reserve: boolean; property: string };
type Payment = { id: string; contribution_id: string; party_id: string; provider: 'test' | 'stripe'; ref: string; provider_ref: string | null; amount_minor: string; status: string; journal_entry_id: string | null; clear_entry_id: string | null };

async function contributionTx(tx: Tx, id: string) {
  const [c] = await tx.execute<Contribution>(sql`select o.id, o.property_id, o.owner_party_id, o.amount_minor::text, o.reason, o.status, o.journal_entry_id, o.is_reserve, p.name as property
    from property.owner_contributions o join property.properties p on p.id = o.property_id and p.tenant_id = o.tenant_id where o.id = ${id} for update of o`);
  return c;
}

/** An owner's own payment; someone else's is not found. */
async function mineTx(tx: Tx, partyId: string, id: string) {
  const [p] = await tx.execute<Payment>(sql`select id, contribution_id, party_id, provider, ref, provider_ref, amount_minor::text, status, journal_entry_id, clear_entry_id
    from property.owner_payments where id = ${z.uuid().parse(id)} and party_id = ${partyId}`);
  if (!p) throw new OrgError('Payment not found.', 'not_found');
  return p;
}

const blockFor = (tx: Tx, tenantId: string, propertyId: string) => onlineBlockTx(tx, tenantId, { property_id: propertyId, certified_funds_only: false });

/** The owner's requests that can be paid online now. */
export function ownerPayable(db: Db, tenantId: string, partyId: string): Promise<string[]> {
  return run(db, tenantId, async (tx) => {
    const open = Array.from(await tx.execute<{ id: string; property_id: string }>(sql`select id, property_id from property.owner_contributions where owner_party_id = ${partyId} and status = 'requested'`));
    const out: string[] = [];
    for (const c of open) if (!(await blockFor(tx, tenantId, c.property_id))) out.push(c.id);
    return out;
  });
}

/** Open the checkout for one request: always the full amount asked for. */
export function ownerStartPayment(db: Db, tenantId: string, partyId: string, contributionId: string) {
  return run(db, tenantId, async (tx) => {
    const c = await contributionTx(tx, z.uuid().parse(contributionId));
    if (!c || c.owner_party_id !== partyId) throw new OrgError('Request not found.', 'not_found');
    if (c.status !== 'requested') throw new OrgError('This was already paid or cancelled.', 'conflict');
    const block = await blockFor(tx, tenantId, c.property_id);
    if (block) throw new OrgError(block, 'invalid');
    const { provider } = (await processorTx(tx, tenantId))!;
    const [open] = await tx.execute<{ id: string; provider: string }>(sql`select id, provider from property.owner_payments where contribution_id = ${c.id} and status = 'started'`);
    if (open?.provider === provider) return open.id;
    // Stripe: trying again after a refusal uses the same payment, so it can never be taken twice.
    if (!open && provider === 'stripe') {
      const [again] = await tx.execute<{ id: string }>(sql`update property.owner_payments set status = 'started', updated_at = now() where id = (select id from property.owner_payments where contribution_id = ${c.id}
        and provider = 'stripe' and status = 'failed' and provider_ref is not null and created_at > now() - interval '30 days' order by created_at desc limit 1) returning id`);
      if (again) return again.id;
    }
    if (open) await tx.execute(sql`update property.owner_payments set status = 'cancelled', updated_at = now() where id = ${open.id}`);
    const [p] = await tx.execute<{ id: string }>(sql`insert into property.owner_payments (tenant_id, contribution_id, party_id, provider, ref, amount_minor)
      values (${tenantId}, ${c.id}, ${partyId}, ${provider}, ${`op_${randomBytes(12).toString('hex')}`}, ${c.amount_minor}) returning id`);
    await audit(tx, tenantId, { type: 'customer' }, { type: 'owner_contribution', id: c.id }, 'owner_payment.started', { amountMinor: Number(c.amount_minor), by: `owner:${partyId}` });
    return p!.id;
  });
}

export function ownerCheckout(db: Db, tenantId: string, partyId: string, id: string) {
  return run(db, tenantId, async (tx) => {
    const p = await mineTx(tx, partyId, id);
    const c = (await contributionTx(tx, p.contribution_id))!;
    return { id: p.id, amount: Number(p.amount_minor), status: p.status, provider: p.provider, test: p.provider === 'test', property: c.property, reason: c.reason };
  });
}

/** What must still be true before the owner's bank is asked for money. */
async function readyTx(tx: Tx, tenantId: string, partyId: string, id: string) {
  const p = await mineTx(tx, partyId, id);
  const c = (await contributionTx(tx, p.contribution_id))!;
  if (p.status !== 'started') throw new OrgError('This payment was already sent.', 'conflict');
  if (c.status !== 'requested') throw new OrgError('This was already paid or cancelled.', 'conflict');
  const block = await blockFor(tx, tenantId, c.property_id);
  if (block) throw new OrgError(block, 'invalid');
  return { p, c };
}

/** The test processor posts its own signed webhook through the real path. */
async function testDeliver(db: Db, tenantId: string, event: ProcessorEvent) {
  const g = await run(db, tenantId, (tx) => processorTx(tx, tenantId, 'test'));
  if (!g) throw new OrgError('The test processor is not connected.', 'invalid');
  const body = JSON.stringify(event);
  return receiveProcessorWebhook(db, tenantId, 'test', body, (g.processor as ReturnType<typeof testProcessor>).sign(body));
}

export async function ownerSubmitTestCheckout(db: Db, tenantId: string, partyId: string, id: string, input: { accountLast4: string; agree: boolean }) {
  last4.parse(input.accountLast4);
  if (!input.agree) throw new OrgError('Tick the box to authorize the payment.', 'invalid');
  const { p } = await run(db, tenantId, async (tx) => {
    const r = await readyTx(tx, tenantId, partyId, id);
    if (r.p.provider !== 'test') throw new OrgError('Finish this payment on the processor page.', 'invalid');
    return r;
  });
  return testDeliver(db, tenantId, { type: 'payment.pending', ref: p.ref, contributionId: p.contribution_id, amountMinor: Number(p.amount_minor), currency: 'USD' });
}

/** Stripe's own form takes the bank details in the browser; made once per payment. */
export async function ownerStripeCheckout(db: Db, tenantId: string, partyId: string, id: string) {
  const keys = await stripeOf(db, tenantId);
  const { p, c, methods } = await run(db, tenantId, async (tx) => {
    const r = await readyTx(tx, tenantId, partyId, id);
    if (r.p.provider !== 'stripe') throw new OrgError('This payment is not a Stripe payment.', 'invalid');
    const accepted = await settingTx(tx, P.paymentMethods, r.c.property_id);
    return { ...r, methods: [...(accepted.includes('ach') ? ['us_bank_account' as const] : []), ...(accepted.includes('card') ? ['card' as const] : [])] };
  });
  const amount = Number(p.amount_minor);
  const pi = p.provider_ref ? await readIntent(keys, p.provider_ref) : await createRentIntent(keys, {
    methods, customerId: await stripeCustomer(db, tenantId, keys, partyId), totalMinor: amount, meta: ownerMoneyMetadata({ tenantId, ref: p.ref, contributionId: c.id, amountMinor: amount }),
    description: `Owner money: ${c.property}`, idempotencyKey: `ownerpi:${tenantId}:${p.id}`,
  });
  if (!p.provider_ref) await run(db, tenantId, (tx) => tx.execute(sql`update property.owner_payments set provider_ref = ${pi.id}, updated_at = now() where id = ${p.id} and provider_ref is null`));
  if (!pi.client_secret) throw new OrgError('Stripe did not start the payment. Try again.', 'invalid');
  return { clientSecret: pi.client_secret, publishableKey: keys.publishableKey, sandbox: keys.mode === 'sandbox' };
}

/** Ask Stripe itself what happened, so the page is right before the webhook arrives. Safe to repeat. */
export async function syncOwnerPayment(db: Db, tenantId: string, partyId: string, id: string, force = false) {
  const p = await run(db, tenantId, (tx) => mineTx(tx, partyId, id));
  if (p.provider !== 'stripe' || !p.provider_ref) return;
  // At most one Stripe call per payment every 30 seconds, however often the page is opened (QA QM-27-04).
  // `force`: the check right after Stripe's form says it is paid (its own action is rate limited).
  const claimed = await run(db, tenantId, (tx) => tx.execute(sql`update property.owner_payments set synced_at = now() where id = ${p.id}
    and (${force} or synced_at is null or synced_at < now() - interval '30 seconds') returning id`));
  if (!claimed.length) return;
  const event = intentEvent(await readIntent(await stripeOf(db, tenantId), p.provider_ref), tenantId);
  // Through applyEvent like every other Stripe sync (QA JG-03), so a wrong amount goes on the payments desk
  // instead of being booked as paid. Imported on use: online.ts imports this file.
  if (event) await (await import('./online')).applyEvent(db, tenantId, 'stripe', event);
}

export function ownerCancelPayment(db: Db, tenantId: string, partyId: string, id: string) {
  return run(db, tenantId, async (tx) => {
    const r = await tx.execute(sql`update property.owner_payments set status = 'cancelled', updated_at = now() where id = ${z.uuid().parse(id)} and party_id = ${partyId} and status = 'started' returning id`);
    if (!r.length) throw new OrgError('That payment can no longer be cancelled.', 'invalid');
  });
}

/**
 * Apply a verified event. Repeats, late and out-of-order events are harmless: the payment row is locked,
 * and each ledger entry has its own key. Money that arrives is always recorded for the owner, even when
 * the request was settled another way meanwhile.
 */
export async function applyOwnerPaymentEvent(db: Db, tenantId: string, provider: string, event: ProcessorEvent) {
  return run(db, tenantId, async (tx) => {
    await lockMoneyIn(tx);
    // The request first, then the payment: the same order as everywhere else in this file.
    const [ref] = await tx.execute<{ contribution_id: string }>(sql`select contribution_id from property.owner_payments where provider = ${provider} and ref = ${event.ref}`);
    const c = ref && (await contributionTx(tx, ref.contribution_id));
    const [p] = await tx.execute<Payment>(sql`select id, contribution_id, party_id, provider, ref, provider_ref, amount_minor::text, status, journal_entry_id, clear_entry_id
      from property.owner_payments where provider = ${provider} and ref = ${event.ref} for update`);
    if (!c || !p || p.contribution_id !== event.contributionId || Number(p.amount_minor) !== event.amountMinor) throw new OrgError('Payment not found.', 'not_found');
    const result = (status: string) => ({ receiptId: null as string | null, status });
    if (p.status === 'returned') return result('returned');
    const amount = Number(p.amount_minor);
    const who = `owner:${p.party_id}`;
    const [person] = await tx.execute<{ name: string }>(sql`select display_name as name from public.customers where id = ${p.party_id}`);

    if (event.type === 'payment.failed' || event.type === 'payment.returned') {
      const why = event.returnCode ?? 'declined';
      const set = (status: string, failure: string) => tx.execute(sql`update property.owner_payments set status = ${status}, failure = ${failure.slice(0, 300)}, updated_at = now() where id = ${p.id}`);
      // Refused before any money moved: the request stays open and the owner can try again.
      if (!p.journal_entry_id) {
        await set('failed', `Declined: ${why}`);
        return result('failed');
      }
      // QA JG-01: a "failed" after the money settled is late or out-of-order news of an earlier refused try
      // (Stripe can deliver events in any order), so nothing is undone. A failure while the money was still on
      // its way is real and is reversed below; once settled, only a bank return takes money back.
      if (event.type === 'payment.failed' && (p.status === 'settled' || p.clear_entry_id)) return result(p.status);
      for (const entry of [p.clear_entry_id, p.journal_entry_id]) {
        // Nobody chose this, so it may leave the owner short; the ledger records that as an exception.
        if (entry) await tx.execute(sql`select platform.reverse_entry(${entry}, ${`Returned ${why}`}, ${`return:${entry}`}, 'system', false)`);
      }
      await set('returned', `Returned: ${why}`);
      if (c.journal_entry_id === p.journal_entry_id) {
        await tx.execute(sql`update property.owner_contributions set status = 'requested', received_minor = null, received_method = null, received_by = null, received_at = null, journal_entry_id = null, cleared = false where id = ${c.id}`);
        await sendPayRequestTx(tx, tenantId, c.id, `contribution:${c.id}:returned:${p.id}`, ' (your bank returned the last payment)');
      }
      await audit(tx, tenantId, system, { type: 'owner_contribution', id: c.id }, 'owner_payment.returned', { amountMinor: amount, returnCode: why });
      await notifyApproversTx(tx, tenantId, { type: 'prop_deadline', key: `owner-payment-returned:${p.id}`, path: '/bills', what: `The bank returned the payment of ${usdText(amount)} from ${person!.name} for ${c.property}` });
      return result('returned');
    }

    const trust = await trustAccounts(tx);
    const dims = { partyId: p.party_id, subjectType: 'property', subjectId: c.property_id };
    let entry = p.journal_entry_id;
    if (!entry) {
      const days = await settingTx(tx, P.clearingDays, c.property_id);
      const [posted] = await postLedgerEntriesTx(tx, [{
        bookId: trust.bookId, effectiveOn: await today(tx), kind: 'owner_contribution', idempotencyKey: `owner-payment:${p.id}`, postedBy: who,
        lines: [{ accountId: trust.acc['1020']!, debit: amount }, { accountId: trust.acc['2000']!, credit: amount, memo: 'Owner contribution', ...dims }],
        holds: [{ accountId: trust.acc['2000']!, amountMinor: amount, reason: 'uncleared_receipt', releaseAt: new Date(Date.now() + days * 86_400_000).toISOString(), ...dims }],
      }]);
      entry = posted!;
      await tx.execute(sql`update property.owner_payments set journal_entry_id = ${entry}, status = 'pending', updated_at = now() where id = ${p.id}`);
      const first = c.status === 'requested';
      const method = event.method ?? 'ach';
      if (first) {
        await tx.execute(sql`update property.owner_contributions set status = 'received', received_minor = ${amount}, received_method = ${method}, received_by = ${who}, received_at = now(), journal_entry_id = ${entry}, cleared = false where id = ${c.id}`);
      }
      await notifyPartyTx(tx, tenantId, {
        type: 'prop_owner_paid', partyId: p.party_id, key: `owner-paid:${p.id}`, propertyId: c.property_id, portal: 'owner',
        fields: { 'payment.amount': usdText(amount), 'property.name': c.property, reason: c.reason, 'refund.text': await refundTextTx(tx, c.is_reserve, c.property_id) },
      });
      await audit(tx, tenantId, system, { type: 'owner_contribution', id: c.id }, 'contribution.received', { amountMinor: amount, method, online: true });
      await notifyApproversTx(tx, tenantId, {
        type: 'prop_deadline', key: `owner-payment:${p.id}`, path: '/bills',
        what: `${person!.name} paid ${usdText(amount)} online for ${c.property}${first ? '' : '. The request was already settled, so this money is extra: please check it'}`,
      });
    }
    if (event.type === 'payment.settled' && !p.clear_entry_id) {
      const [clear] = await postLedgerEntriesTx(tx, [{
        bookId: trust.bookId, effectiveOn: await today(tx), kind: 'clearing', idempotencyKey: `owner-payment-clear:${p.id}`, postedBy: 'system',
        lines: [{ accountId: trust.acc['1000']!, debit: amount }, { accountId: trust.acc['1020']!, credit: amount }],
      }]);
      await tx.execute(sql`select platform.release_hold(h.id, 'cleared') from platform.fund_holds h where h.source_entry_id = ${entry} and h.released_at is null`);
      await tx.execute(sql`update property.owner_payments set clear_entry_id = ${clear!}, status = 'settled', updated_at = now() where id = ${p.id}`);
      await tx.execute(sql`update property.owner_contributions set cleared = true where id = ${c.id} and journal_entry_id = ${entry}`);
      await audit(tx, tenantId, system, { type: 'owner_contribution', id: c.id }, 'contribution.cleared', { online: true });
      return result('cleared');
    }
    return result(p.clear_entry_id ? 'cleared' : 'pending');
  });
}

/** Test processor only (worker): the pretend bank confirms owners' payments after a minute. */
export async function settleTestOwnerPayments(db: Db, tenantId: string) {
  if (!testProcessorAllowed()) return 0;
  const due = await run(db, tenantId, async (tx) => Array.from(await tx.execute<{ contribution_id: string; ref: string; amount_minor: string }>(sql`
    select contribution_id, ref, amount_minor::text from property.owner_payments where provider = 'test' and status = 'pending' and updated_at < now() - interval '1 minute' limit 50`)));
  for (const p of due) await testDeliver(db, tenantId, { type: 'payment.settled', ref: p.ref, contributionId: p.contribution_id, amountMinor: Number(p.amount_minor), currency: 'USD' });
  return due.length;
}
