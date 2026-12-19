/**
 * What can go wrong after a payment (or go back): refunds, chargebacks, money that matches nothing, a
 * wrong amount, a transfer that never confirms. One place for rent, owners' money and application fees.
 *
 *  - A refund goes back to the card or bank that paid, never more than is left of that payment. The books
 *    are changed first, so the same money cannot be promised twice; if the processor refuses, they are put
 *    back. When the answer is lost (a timeout) it is asked again with the same key: never two refunds.
 *  - A chargeback takes the money out of the books when the processor takes it. Won: put back by itself.
 *  - News may come twice, late, out of order, by webhook or because the worker asked: the result is the same.
 */
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { audit, OrgError, type Actor } from '@rental/platform';
import type { Db, Tx } from '../db';
import { postLedgerEntriesTx } from '../books/trust-ledger';
import { trustAccounts } from './bills';
import { lockMoneyOut } from './locks';
import { notifyApproversTx, notifyPartyTx, usdText } from './notices';
import { applyEvent, processorTx, receiveProcessorWebhook, testProcessorAllowed } from './online';
import type { TakebackEvent, testProcessor } from './processor';
import { putBackReceiptTx, takeFromReceiptTx } from './rent';
import { run, today } from './run';
import { createRefund, findRefund, isFinalRefusal, recentTakebacks } from './stripe-rent';

const system: Actor = { type: 'system' };
const PAGE = '/rent/online#problems';
export const PAYMENT_SOURCES = ['rent', 'owner', 'application_fee'] as const;
export type PaymentSource = (typeof PAYMENT_SOURCES)[number];
type Payment = { source: PaymentSource; id: string; provider: 'test' | 'stripe'; ref: string; provider_ref: string | null; amount: string; status: string; party_id: string; name: string; property_id: string; what: string; receipt_id: string | null; about_id: string };
type Takeback = { id: string; kind: 'refund' | 'dispute'; source: PaymentSource; payment_id: string; provider: 'test' | 'stripe'; provider_ref: string | null; amount: string; taken: string; status: string; reason: string | null; journal_entry_id: string | null; put_back_at: string | null };

/** Every online payment, whichever of the three it is. */
const PAYMENTS = sql`(
  select 'rent' as source, r.id, r.provider, r.ref, r.provider_ref, r.amount_minor, r.status, r.party_id, l.property_id, 'Rent: ' || p.name as what, r.receipt_id, r.lease_id as about_id, r.created_at, r.updated_at, r.fee_minor, r.autopay_id is not null as autopay
    from property.payment_requests r join property.leases l on l.id = r.lease_id and l.tenant_id = r.tenant_id join property.properties p on p.id = l.property_id and p.tenant_id = l.tenant_id
  union all
  select 'owner', x.id, x.provider, x.ref, x.provider_ref, x.amount_minor, x.status, x.party_id, o.property_id, o.reason || ': ' || p.name, null::uuid, o.id, x.created_at, x.updated_at, 0, false
    from property.owner_payments x join property.owner_contributions o on o.id = x.contribution_id and o.tenant_id = x.tenant_id join property.properties p on p.id = o.property_id and p.tenant_id = o.tenant_id
  union all
  select 'application_fee', x.id, x.provider, x.ref, x.provider_ref, x.amount_minor, x.status, x.party_id, a.property_id, 'Application fee ' || a.number, null::uuid, a.id, x.created_at, x.updated_at, 0, false
    from property.application_payments x join property.applications a on a.id = x.application_id and a.tenant_id = x.tenant_id)`;

async function paymentTx(tx: Tx, where: ReturnType<typeof sql>) {
  const [p] = await tx.execute<Payment>(sql`select y.source, y.id, y.provider, y.ref, y.provider_ref, y.amount_minor::text as amount, y.status, y.party_id, c.display_name as name, y.property_id, y.what, y.receipt_id, y.about_id
    from ${PAYMENTS} y join public.customers c on c.id = y.party_id where ${where}`);
  return p;
}
const COLS = sql`id, kind, source, payment_id, provider, provider_ref, amount_minor::text as amount, taken_minor::text as taken, status, reason, journal_entry_id, put_back_at::text`;

/** What is left of a payment: paid, less everything that went back. */
async function leftTx(tx: Tx, p: Payment) {
  const [r] = await tx.execute<{ n: string }>(sql`select coalesce(sum(taken_minor), 0)::text as n from property.payment_takebacks
    where source = ${p.source} and payment_id = ${p.id} and put_back_at is null`);
  return Number(p.amount) - Number(r!.n);
}

// ---------------------------------------------------------------- the books

/** Take `amount` of this payment out of the books. `chosen`: a person decided it, so client money must really be there. */
async function takeTx(tx: Tx, tenantId: string, actor: Actor, p: Payment, amount: number, key: string, memo: string, chosen: boolean): Promise<string> {
  const by = actor.userId ?? 'system';
  if (p.source === 'rent') {
    if (!p.receipt_id) throw new OrgError('This payment has not been recorded yet.', 'conflict');
    return takeFromReceiptTx(tx, tenantId, actor, p.receipt_id, amount, { key, memo, chosen });
  }
  const trust = await trustAccounts(tx);
  const on = await today(tx);
  const kind = chosen ? 'refund' : 'return';
  const entry = { bookId: trust.bookId, effectiveOn: on, kind, memo, idempotencyKey: key, postedBy: by, voluntary: chosen };
  if (p.source === 'owner') {
    const [id] = await postLedgerEntriesTx(tx, [{ ...entry, lines: [
      { accountId: trust.acc['2000']!, debit: amount, partyId: p.party_id, subjectType: 'property', subjectId: p.property_id, memo }, { accountId: trust.acc['1000']!, credit: amount }] }]);
    return id!;
  }
  // The fee is the company's own money. If it was already moved to operating, the company puts it back first: client money never pays a refund.
  const [due] = await tx.execute<{ n: string }>(sql`select coalesce(sum(balance_minor), 0)::text as n from platform.ledger_balances where account_id = ${trust.acc['2400']!}`);
  const short = chosen ? Math.min(amount, amount - Number(due!.n)) : 0;
  if (short > 0) {
    const op = await trustAccounts(tx, 'operating');
    const top = { effectiveOn: on, kind: 'fee_transfer', memo: 'Back to trust for an application fee refund', postedBy: by, idempotencyKey: `${key}:top-up` };
    await postLedgerEntriesTx(tx, [
      { ...top, bookId: trust.bookId, lines: [{ accountId: trust.acc['1000']!, debit: short }, { accountId: trust.acc['2400']!, credit: short }] },
      { ...top, bookId: op.bookId, lines: [{ accountId: op.acc['4000']!, debit: short }, { accountId: op.acc['1000']!, credit: short }] },
    ]);
  }
  const [id] = await postLedgerEntriesTx(tx, [{ ...entry, lines: [{ accountId: trust.acc['2400']!, debit: amount, memo }, { accountId: trust.acc['1000']!, credit: amount }] }]);
  return id!;
}

/** The money stayed after all (a chargeback won, a refund that failed). */
async function putBackTx(tx: Tx, tenantId: string, t: Takeback, p: Payment, why: string) {
  if (!t.journal_entry_id || t.put_back_at) return;
  if (p.source === 'rent') await putBackReceiptTx(tx, tenantId, system, p.receipt_id!, Number(t.taken), t.journal_entry_id, why);
  else await tx.execute(sql`select platform.reverse_entry(${t.journal_entry_id}, ${why}, ${`put-back:${t.journal_entry_id}`}, 'system', false)`);
  await tx.execute(sql`update property.payment_takebacks set put_back_at = now(), updated_at = now() where id = ${t.id}`);
  if (p.source === 'application_fee') await tx.execute(sql`update property.applications set fee_refunded_at = null, fee_refund_note = null, updated_at = now() where id = ${p.about_id} and fee_refund_note = 'Refunded online'`);
}

/** An application fee that went back in full shows as refunded on the application. */
async function markFeeRefundedTx(tx: Tx, p: Payment) {
  if (p.source === 'application_fee' && (await leftTx(tx, p)) <= 0) {
    await tx.execute(sql`update property.applications set fee_refunded_at = now(), fee_refund_note = 'Refunded online', updated_at = now() where id = ${p.about_id} and fee_status = 'paid' and fee_refunded_at is null`);
  }
}

// ---------------------------------------------------------------- things a person must look at

export type IssueKind = 'unmatched' | 'mismatch' | 'stuck' | 'refund_failed' | 'unsent';
export async function raiseIssueTx(tx: Tx, tenantId: string, i: { kind: IssueKind; ref: string; what: string; amountMinor?: number | null }) {
  const [row] = await tx.execute<{ id: string }>(sql`insert into property.payment_issues (tenant_id, kind, ref, what, amount_minor) values (${tenantId}, ${i.kind}, ${i.ref.slice(0, 120)}, ${i.what.slice(0, 500)}, ${i.amountMinor ?? null})
    on conflict (tenant_id, kind, ref) do nothing returning id`);
  if (row) await notifyApproversTx(tx, tenantId, { type: 'prop_deadline', key: `payment-issue:${row.id}`, path: PAGE, what: i.what });
}

export function resolvePaymentIssue(db: Db, tenantId: string, actor: Actor, id: string, note: string) {
  return run(db, tenantId, async (tx) => {
    if (actor.type !== 'user' || !actor.userId) throw new OrgError('A team member must do this.', 'forbidden');
    const n = z.string().trim().min(3, 'Write what you did about it.').max(500).parse(note);
    const r = await tx.execute(sql`update property.payment_issues set status = 'resolved', note = ${n}, resolved_by = ${actor.userId}, resolved_at = now() where id = ${z.uuid().parse(id)} and status = 'open' returning id`);
    if (!r.length) throw new OrgError('This was already dealt with.', 'conflict');
    await audit(tx, tenantId, actor, { type: 'payment_issue', id }, 'payment_issue.resolved', { note: n });
  });
}

// ---------------------------------------------------------------- refunds a person starts

const refundSchema = z.object({
  /** Made when the form was shown: pressing twice sends one refund. */
  key: z.uuid(), source: z.enum(PAYMENT_SOURCES), paymentId: z.uuid(),
  amountMinor: z.number().int().positive('Enter an amount.'), reason: z.string().trim().min(3, 'Write why you are refunding it.').max(300),
});

export async function refundPayment(db: Db, tenantId: string, actor: Actor, input: z.input<typeof refundSchema>): Promise<{ status: string; amount: string; topUp: boolean }> {
  if (actor.type !== 'user' || !actor.userId) throw new OrgError('A team member must do this.', 'forbidden');
  const i = refundSchema.parse(input);
  let fresh = true;
  try {
    await run(db, tenantId, async (tx) => {
      await lockMoneyOut(tx);
      const again = await tx.execute(sql`select 1 from property.payment_takebacks where id = ${i.key}`);
      if (again.length) { fresh = false; return; }
      const p = await paymentTx(tx, sql`y.source = ${i.source} and y.id = ${i.paymentId}`);
      if (!p) throw new OrgError('Payment not found.', 'not_found');
      if (p.status === 'pending' || p.status === 'started') throw new OrgError('The bank has not confirmed this payment yet. Refund it once it has.', 'conflict');
      if (p.status !== 'settled') throw new OrgError('There is no money from this payment to give back.', 'invalid');
      const [fight] = await tx.execute(sql`select 1 from property.payment_takebacks where source = ${p.source} and payment_id = ${p.id} and kind = 'dispute' and status in ('warning', 'open')`);
      if (fight) throw new OrgError('This payment is in a chargeback. A refund now would pay them twice: answer the chargeback instead.', 'conflict');
      if (!(await processorTx(tx, tenantId, p.provider))) throw new OrgError(`This was paid through ${p.provider === 'stripe' ? 'Stripe' : 'the test processor'}, which is not connected now. Connect it again, then refund.`, 'invalid');
      const left = await leftTx(tx, p);
      if (i.amountMinor > left) throw new OrgError(left > 0 ? `You can refund up to ${usdText(left)} of this payment.` : 'This payment was already refunded in full.', 'invalid');
      const entry = await takeTx(tx, tenantId, actor, p, i.amountMinor, `refund:${i.key}`, 'Refund', true);
      await tx.execute(sql`insert into property.payment_takebacks (tenant_id, id, kind, source, payment_id, provider, amount_minor, taken_minor, status, reason, made_by, journal_entry_id)
        values (${tenantId}, ${i.key}, 'refund', ${p.source}, ${p.id}, ${p.provider}, ${i.amountMinor}, ${i.amountMinor}, 'sending', ${i.reason}, ${actor.userId!}, ${entry})`);
      await audit(tx, tenantId, actor, { type: 'online_payment', id: p.id }, 'payment.refund_started', { source: p.source, amountMinor: i.amountMinor, reason: i.reason });
    });
  } catch (e) {
    if (/INSUFFICIENT_CLIENT_FUNDS/.test(`${(e as Error).message} ${(e as { cause?: Error }).cause?.message ?? ''}`)) {
      throw new OrgError('This money is no longer in the trust account: it was already paid out or spent (an owner payout, a repair). Get it back first, then refund.', 'invalid');
    }
    throw e;
  }
  if (fresh) await sendRefund(db, tenantId, i.key);
  const [t] = await run(db, tenantId, async (tx) => Array.from(await tx.execute<{ status: string; note: string | null; top: boolean }>(sql`select status, note,
    exists (select 1 from platform.journal_entries where idempotency_key = ${`refund:${i.key}:top-up`}) as top from property.payment_takebacks where id = ${i.key}`)));
  if (t!.status === 'failed') throw new OrgError(`The refund was not made: ${t!.note ?? 'the processor refused it'}. The money is still recorded as received.`, 'invalid');
  return { status: t!.status, amount: usdText(i.amountMinor), topUp: t!.top };
}

/** Ask the processor for one refund. Safe to call again: the same refund is found, or asked for with the same key. */
async function sendRefund(db: Db, tenantId: string, id: string, retry = false) {
  const { t, p, g } = await run(db, tenantId, async (tx) => {
    const [row] = await tx.execute<Takeback>(sql`select ${COLS} from property.payment_takebacks where id = ${id}`);
    const pay = (await paymentTx(tx, sql`y.source = ${row!.source} and y.id = ${row!.payment_id}`))!;
    return { t: row!, p: pay, g: await processorTx(tx, tenantId, row!.provider) };
  });
  if (t.status !== 'sending' || !g) return;
  const base = { takeback: 'refund' as const, intent: p.provider_ref ?? p.ref, amountMinor: Number(t.amount), refundId: id };
  if (t.provider === 'test') { await testTakeback(db, tenantId, { ...base, ref: `tr_${id}`, status: 'done' }); return; }
  try {
    const r = (retry ? await findRefund(g.keys!, p.provider_ref!, id) : null) ?? await createRefund(g.keys!, { intent: p.provider_ref!, amountMinor: Number(t.amount), refundId: id, tenantId });
    await applyTakeback(db, tenantId, 'stripe', { ...base, ref: r.id, status: r.status, ...(r.reason ? { reason: r.reason } : {}) }, { onScreen: !retry });
  } catch (e) {
    // A clear "no" puts the money back in the books. No answer at all: it may have worked, so the worker asks again.
    if (!isFinalRefusal(e)) return;
    await applyTakeback(db, tenantId, 'stripe', { ...base, ref: `refused_${id}`, status: 'failed', reason: e instanceof Error ? e.message : 'refused' }, { onScreen: !retry });
  }
}

/** Refunds whose answer was lost (worker). */
export async function finishRefunds(db: Db, tenantId: string) {
  const ids = await run(db, tenantId, async (tx) => Array.from(await tx.execute<{ id: string }>(sql`select id from property.payment_takebacks where kind = 'refund' and status = 'sending' and created_at < now() - interval '1 minute' limit 50`), (r) => r.id));
  for (const id of ids) await sendRefund(db, tenantId, id, true);
  return ids.length;
}

// ---------------------------------------------------------------- what the processor says went back

const STEP: Record<string, number> = { sending: 0, warning: 0, pending: 1, open: 1, done: 2, won: 3, lost: 3, failed: 3 };

/**
 * A refund or a chargeback, as the processor reports it (ours, or made on the processor's own site).
 * `onScreen`: the answer to a refund someone is waiting for on the screen, which tells them itself. Not part of
 * the event, so a webhook can never claim it.
 */
export function applyTakeback(db: Db, tenantId: string, provider: string, e: TakebackEvent, opts: { onScreen?: boolean } = {}): Promise<{ receiptId: null; status: string }> {
  return run(db, tenantId, async (tx) => {
    await lockMoneyOut(tx);
    const out = (status: string) => ({ receiptId: null, status });
    const p = await paymentTx(tx, sql`y.provider = ${provider} and (y.provider_ref = ${e.intent} or y.ref = ${e.intent})`);
    const money = usdText(e.amountMinor);
    if (!p) {
      await raiseIssueTx(tx, tenantId, { kind: 'unmatched', ref: e.ref, amountMinor: e.amountMinor, what: `A ${e.takeback === 'refund' ? 'refund' : 'chargeback'} of ${money} arrived for a payment that is not in Rent Hatch (${e.intent})` });
      return out('unmatched');
    }
    const [was] = await tx.execute<Takeback>(sql`select ${COLS} from property.payment_takebacks
      where (provider = ${provider} and provider_ref = ${e.ref}) or (id = ${e.refundId ?? null}::uuid and payment_id = ${p.id}) for update`);
    // Late or repeated news never undoes what came after it.
    if (was && (STEP[was.status] === 3 || STEP[e.status]! < STEP[was.status]!)) return out(was.status);
    let t = was;
    if (!t) {
      // The payment itself is not recorded as arrived yet: the same news is applied on the next try.
      if (p.status !== 'settled') throw new OrgError('The payment this belongs to is not recorded yet.', 'conflict');
      [t] = await tx.execute<Takeback>(sql`insert into property.payment_takebacks (tenant_id, kind, source, payment_id, provider, provider_ref, amount_minor, status, reason, due_by, made_by)
        values (${tenantId}, ${e.takeback}, ${p.source}, ${p.id}, ${provider}, ${e.ref}, ${e.amountMinor}, ${e.status}, ${e.reason?.slice(0, 300) ?? null}, ${e.dueBy ?? null}::timestamptz, 'processor') returning ${COLS}`);
    } else {
      await tx.execute(sql`update property.payment_takebacks set provider_ref = ${e.ref}, status = ${e.status}, due_by = coalesce(${e.dueBy ?? null}::timestamptz, due_by), updated_at = now(),
        note = case when ${e.status} = 'failed' then ${e.reason?.slice(0, 500) ?? null} else note end where id = ${t.id}`);
    }
    // Money out: a refund on its way or made, a chargeback the processor has taken. An early question ("warning") takes nothing.
    const gone = ['pending', 'done', 'open', 'lost'].includes(e.status);
    if (gone && !t!.journal_entry_id) {
      const amount = Math.min(e.amountMinor, await leftTx(tx, p));
      if (amount > 0) {
        const entry = await takeTx(tx, tenantId, system, p, amount, `takeback:${t!.id}`, e.takeback === 'refund' ? 'Refund made at the processor' : 'Chargeback', false);
        await tx.execute(sql`update property.payment_takebacks set journal_entry_id = ${entry}, taken_minor = ${amount} where id = ${t!.id}`);
      }
    }
    if (e.status === 'won' || e.status === 'failed') await putBackTx(tx, tenantId, t!, p, e.status === 'won' ? 'Chargeback won' : 'Refund not made');
    if (was?.status === e.status) return out(e.status);
    const tell = (what: string) => notifyApproversTx(tx, tenantId, { type: 'prop_deadline', key: `takeback:${t!.id}:${e.status}`, path: PAGE, what });
    const by = e.dueBy ? `. Answer in ${provider === 'stripe' ? 'Stripe' : 'the processor'} by ${e.dueBy.slice(0, 10)}` : '';
    if (e.takeback === 'dispute') {
      if (e.status === 'warning') await tell(`${p.name}'s bank is asking about their payment of ${money} (${p.what}). No money was taken yet${by}`);
      if (e.status === 'open') await tell(`CHARGEBACK: ${p.name} asked their bank to take back ${money} (${p.what}). The money has left the account${by}`);
      if (e.status === 'won' && was) await tell(was.journal_entry_id ? `Chargeback won: ${money} from ${p.name} is back in the books` : `${p.name}'s bank closed its question about ${money}. Nothing was taken`);
      if (e.status === 'lost') await tell(`Chargeback lost: ${money} from ${p.name} (${p.what}) will not come back`);
    } else if (e.status === 'failed') {
      // The person still has to be paid back, another way. Refused at once: the screen says so. Any other time
      // (QA JG-02: the worker retrying a refund whose first answer was lost) nobody is watching, so it goes on the desk.
      if (was && !(was.status === 'sending' && opts.onScreen)) await raiseIssueTx(tx, tenantId, { kind: 'refund_failed', ref: t!.id, amountMinor: e.amountMinor, what: `The refund of ${money} to ${p.name} did not go through (${e.reason ?? 'their bank refused it'}). Send it another way, such as a check` });
    } else {
      await markFeeRefundedTx(tx, p);
      if (!was) await tell(`A refund of ${money} to ${p.name} (${p.what}) was made outside Rent Hatch. It is now in the books`);
      await notifyPartyTx(tx, tenantId, { type: 'prop_refund_sent', partyId: p.party_id, key: `refund:${t!.id}`, propertyId: p.property_id, portal: null, fields: { 'payment.amount': money, reason: p.what } });
    }
    await audit(tx, tenantId, system, { type: 'online_payment', id: p.id }, `payment.${e.takeback}_${e.status}`, { source: p.source, amountMinor: e.amountMinor, ref: e.ref });
    return out(e.status);
  });
}

/** Ask Stripe about refunds and chargebacks (worker): the news arrives even when a webhook was missed. */
export async function checkStripeTakebacks(db: Db, tenantId: string) {
  const s = await run(db, tenantId, async (tx) => {
    const g = await processorTx(tx, tenantId, 'stripe');
    if (!g?.keys) return null;
    const any = await tx.execute(sql`select 1 from ${PAYMENTS} y where y.provider = 'stripe' and y.status = 'settled' limit 1`);
    if (!any.length) return null;
    const known = new Map(Array.from(await tx.execute<{ ref: string; status: string }>(sql`select provider_ref as ref, status from property.payment_takebacks where provider = 'stripe' and provider_ref is not null`), (r): [string, string] => [r.ref, r.status]));
    return { keys: g.keys, known };
  });
  const tally = { asked: 0, failed: 0 };
  if (!s) return tally;
  for (const e of await recentTakebacks(s.keys, tenantId, s.known)) {
    tally.asked++;
    try {
      if ('takeback' in e) await applyTakeback(db, tenantId, 'stripe', e);
      else await applyEvent(db, tenantId, 'stripe', e);
    } catch { tally.failed++; } // one that cannot be applied never holds up the others; the job reports it
  }
  return tally;
}

/** Once a day: transfers that never confirmed, and chargebacks whose answer is nearly due. */
export function watchPayments(db: Db, tenantId: string) {
  return run(db, tenantId, async (tx) => {
    await tx.execute(sql`update property.payment_issues i set status = 'resolved', resolved_by = 'system', resolved_at = now(), note = 'The bank answered.'
      where i.kind = 'stuck' and i.status = 'open' and not exists (select 1 from ${PAYMENTS} y where y.id::text = i.ref and y.status = 'pending')`);
    const stuck = Array.from(await tx.execute<{ id: string; amount: string; name: string; what: string }>(sql`select y.id, y.amount_minor::text as amount, c.display_name as name, y.what from ${PAYMENTS} y join public.customers c on c.id = y.party_id
      where y.status = 'pending' and y.updated_at < now() - interval '10 days' limit 200`));
    for (const p of stuck) await raiseIssueTx(tx, tenantId, { kind: 'stuck', ref: p.id, amountMinor: Number(p.amount), what: `${usdText(p.amount)} from ${p.name} (${p.what}) has been on its way for over 10 days. Check it at the processor` });
    // Approved money out that nobody sent: the books say it left.
    await tx.execute(sql`update property.payment_issues i set status = 'resolved', resolved_by = 'system', resolved_at = now(), note = 'It was sent.' where i.kind = 'unsent' and i.status = 'open'
      and not exists (select 1 from property.payout_batches b where b.id::text = i.ref and b.status = 'approved') and not exists (select 1 from property.vendor_payment_batches b where b.id::text = i.ref and b.status = 'approved')`);
    const unsent = Array.from(await tx.execute<{ id: string; amount: string; what: string }>(sql`
      select b.id, b.total_minor::text as amount, 'Owner payout' as what from property.payout_batches b where b.status = 'approved' and b.approved_at < now() - interval '3 days'
      union all select b.id, b.total_minor::text, 'Vendor payment' from property.vendor_payment_batches b where b.status = 'approved' and b.approved_at < now() - interval '3 days'`));
    for (const b of unsent) await raiseIssueTx(tx, tenantId, { kind: 'unsent', ref: b.id, amountMinor: Number(b.amount), what: `${b.what} of ${usdText(b.amount)} was approved over 3 days ago but is not marked sent. Send it at the bank and mark it sent` });
    const due = Array.from(await tx.execute<{ id: string; amount: string; due: string }>(sql`select id, amount_minor::text as amount, due_by::date::text as due from property.payment_takebacks
      where kind = 'dispute' and status in ('warning', 'open') and due_by between now() and now() + interval '3 days'`));
    for (const d of due) await notifyApproversTx(tx, tenantId, { type: 'prop_deadline', key: `dispute-due:${d.id}`, path: PAGE, what: `Answer the chargeback of ${usdText(d.amount)} by ${d.due}, or it is lost` });
  });
}

// ---------------------------------------------------------------- the test processor and the staff screen

async function testTakeback(db: Db, tenantId: string, e: TakebackEvent) {
  const g = await run(db, tenantId, (tx) => processorTx(tx, tenantId, 'test'));
  if (!g) throw new OrgError('The test processor is not connected.', 'invalid');
  const body = JSON.stringify(e);
  return receiveProcessorWebhook(db, tenantId, 'test', body, (g.processor as ReturnType<typeof testProcessor>).sign(body));
}

/** Staff, test processor only: pretend the payer's bank opened, or decided, a chargeback. */
export async function testDispute(db: Db, tenantId: string, actor: Actor, source: PaymentSource, paymentId: string, outcome: 'open' | 'won' | 'lost') {
  if (actor.type !== 'user' || !actor.userId) throw new OrgError('A team member must do this.', 'forbidden');
  if (!testProcessorAllowed()) throw new OrgError('The test processor is turned off on this server.', 'forbidden');
  const status = z.enum(['open', 'won', 'lost']).parse(outcome);
  const { p, left } = await run(db, tenantId, async (tx) => {
    const x = await paymentTx(tx, sql`y.source = ${z.enum(PAYMENT_SOURCES).parse(source)} and y.id = ${z.uuid().parse(paymentId)}`);
    return { p: x, left: x ? await leftTx(tx, x) : 0 };
  });
  if (!p || p.provider !== 'test') throw new OrgError('Not a test payment.', 'not_found');
  if (status === 'open' && left <= 0) throw new OrgError('Nothing is left of this payment.', 'invalid');
  return testTakeback(db, tenantId, {
    takeback: 'dispute', ref: `td_${p.id}`, intent: p.ref, amountMinor: status === 'open' ? left : Number(p.amount), status, reason: 'fraudulent',
    ...(status === 'open' ? { dueBy: new Date(Date.now() + 7 * 86_400_000).toISOString() } : {}),
  });
}

export type OnlinePaymentRow = { source: PaymentSource; id: string; who: string; what: string; amount: string; fee: string; status: string; at: string; autopay: boolean; provider: string; back: string; dispute: string | null };

/** The staff screen: every online payment, the chargebacks, and what needs a person. */
export function paymentDesk(db: Db, tenantId: string) {
  return run(db, tenantId, async (tx) => ({
    payments: Array.from(await tx.execute<OnlinePaymentRow>(sql`
      select y.source, y.id, c.display_name as who, y.what, y.amount_minor::text as amount, y.fee_minor::text as fee, y.status, to_char(y.created_at, 'YYYY-MM-DD HH24:MI') as at, y.autopay, y.provider,
        coalesce((select sum(t.taken_minor) from property.payment_takebacks t where t.source = y.source and t.payment_id = y.id and t.put_back_at is null), 0)::text as back,
        (select t.status from property.payment_takebacks t where t.source = y.source and t.payment_id = y.id and t.kind = 'dispute' order by t.created_at desc limit 1) as dispute
      from ${PAYMENTS} y join public.customers c on c.id = y.party_id
      where y.status <> 'started' or y.created_at > now() - interval '1 day' order by y.created_at desc limit 100`)),
    disputes: Array.from(await tx.execute<{ id: string; source: PaymentSource; payment_id: string; provider: string; provider_ref: string; who: string; what: string; amount: string; status: string; reason: string | null; due: string | null; late: boolean }>(sql`
      select t.id, t.source, t.payment_id, t.provider, t.provider_ref, c.display_name as who, y.what, t.amount_minor::text as amount, t.status, t.reason, t.due_by::date::text as due, coalesce(t.due_by < now(), false) as late
      from property.payment_takebacks t join ${PAYMENTS} y on y.source = t.source and y.id = t.payment_id join public.customers c on c.id = y.party_id
      where t.kind = 'dispute' and (t.status in ('warning', 'open') or t.updated_at > now() - interval '30 days') order by (t.status in ('warning', 'open')) desc, t.due_by nulls last limit 50`)),
    issues: Array.from(await tx.execute<{ id: string; kind: IssueKind; what: string; at: string }>(sql`select id, kind, what, created_at::date::text as at from property.payment_issues where status = 'open' order by created_at desc limit 100`)),
  }));
}
