/**
 * Rent coming in (a slice of PM3-02, 03, 05): a receipt is posted to the trust ledger, applied to what
 * the lease owes, the owners are credited by share and the broker's fee is set aside. Until the money
 * clears it is held; if it bounces everything is reversed. Staff and the payment processor use the same
 * functions. Every function locks the lease first, so one lease is handled one change at a time.
 */
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { postLedgerEntriesTx, type TrustEntry } from '../books/trust-ledger';
import type { Db, Tx } from '../db';
import { audit, OrgError, type Actor } from '@rental/platform';
import { run, today } from './run';
import { lockMoneyIn } from './locks';
import { feeSlice, managementFee, splitByShares, type FeeMode, type Share } from '../domain/money-rules';
import { P } from '../domain/settings';
import { settingTx } from './config';
import { insertChargeTx } from './setup';
import { collectOwnerFeesTx } from './owner-fees';
import { balanceTextTx, dateText, notifyPartyTx, usdText } from './notices';

const METHOD_TEXT: Record<string, string> = { ach: 'online bank payment', card: 'card payment', check: 'check', money_order: 'money order', cashiers_check: "cashier's check", transfer_in: 'bank transfer' };


type Lease = { id: string; property_id: string; tenant_party_id: string };
type Receipt = {
  id: string; lease_id: string; method: string; amount_minor: string; status: 'pending' | 'cleared' | 'returned';
  journal_entry_id: string | null; clear_entry_id: string | null; refunded_minor: string; source: 'manual' | 'processor';
};

const who = (a: Actor) => a.userId ?? a.type;
/** Where the money is before it is in the trust bank account. */
const ARRIVES_IN: Record<string, string> = { ach: '1020', card: '1020', check: '1010', money_order: '1010', cashiers_check: '1010', transfer_in: '1000' };


export async function lockLease(tx: Tx, leaseId: string): Promise<Lease> {
  // Shared money lock first, then the lease row (see locks.ts): payments on different leases run side by side.
  await lockMoneyIn(tx);
  const rows = await tx.execute<Lease>(sql`select id, property_id, tenant_party_id from property.leases where id = ${leaseId} for update`);
  if (!rows[0]) throw new OrgError('Lease not found.', 'not_found');
  return rows[0];
}

async function trustBook(tx: Tx) {
  const rows = await tx.execute<{ book_id: string; id: string; code: string }>(sql`
    select a.book_id, a.id, a.code from platform.ledger_accounts a join platform.books b on b.id = a.book_id and b.tenant_id = a.tenant_id
    where b.kind = 'trust' and b.status = 'active'`);
  if (!rows[0]) throw new OrgError('Set up the trust account first.', 'invalid');
  const acc = Object.fromEntries(Array.from(rows, (r) => [r.code, r.id])) as Record<string, string>;
  return { bookId: rows[0].book_id, acc };
}

const post = async (tx: Tx, entry: TrustEntry) => (await postLedgerEntriesTx(tx, [entry]))[0]!;

/** Apply any money waiting on this lease to what it owes, in the configured order, oldest first. */
export async function applyReceiptsTx(tx: Tx, tenantId: string, actor: Actor, lease: Lease) {
  const [waiting] = await tx.execute(sql`select 1 from property.receipts where lease_id = ${lease.id} and status <> 'returned' limit 1`);
  if (!waiting) return;
  const book = await trustBook(tx);
  const order = await settingTx(tx, P.allocationOrder, lease.property_id);
  // Holds are lifted by clearing, not by the clock; this is only when someone should look.
  const clearingDays = await settingTx(tx, P.clearingDays, lease.property_id);
  const receipts = await tx.execute<{ id: string; status: string; free: string }>(sql`
    select r.id, r.status, (r.amount_minor - r.refunded_minor - coalesce((select sum(amount_minor) from property.allocations a where a.receipt_id = r.id and a.reversed_at is null), 0))::text as free
    from property.receipts r where r.lease_id = ${lease.id} and r.status <> 'returned' order by r.received_at, r.id`);
  for (const r of receipts) {
    let free = Number(r.free);
    if (free <= 0) continue;
    const charges = await tx.execute<{ id: string; code: 'rent' | 'deposit' | 'late_fee' | 'returned_fee'; due_on: string; total: string; open: string }>(sql`
      select c.id, c.code, c.due_on::text, c.amount_minor::text as total, (c.amount_minor - coalesce((select sum(amount_minor) from property.allocations a where a.charge_id = c.id and a.reversed_at is null), 0))::text as open
      from property.charges c where c.lease_id = ${lease.id} order by (c.code = ${order[0]!}) desc, (c.code in ('late_fee', 'returned_fee')), c.due_on, c.id`);
    for (const c of charges) {
      const amount = Math.min(free, Number(c.open));
      if (amount <= 0) continue;
      free -= amount;
      const allocationId = randomUUID();
      const lines: TrustEntry['lines'] = [{ accountId: book.acc['2110']!, debit: amount, subjectType: 'lease', subjectId: lease.id }];
      const holds: NonNullable<TrustEntry['holds']> = [];
      const hold = (accountId: string, amountMinor: number, dims: { partyId: string; subjectType: string; subjectId: string }) => {
        if (r.status === 'pending' && amountMinor > 0) {
          holds.push({ accountId, amountMinor, reason: 'uncleared_receipt', releaseAt: new Date(Date.now() + clearingDays * 86_400_000).toISOString(), ...dims });
        }
      };
      if (c.code === 'late_fee' || c.code === 'returned_fee') {
        const fee = c.code === 'late_fee' ? { bp: P.lateFeeCompanyBp, memo: 'Late fee' } : { bp: P.returnedFeeCompanyBp, memo: 'Returned payment fee' };
        const owners = await tx.execute<{ owner_party_id: string; share_bp: number }>(sql`
          select s.owner_party_id, s.share_bp from property.ownership_shares s
          join property.ownership_sets o on o.id = s.ownership_set_id and o.tenant_id = s.tenant_id
          where o.property_id = ${lease.property_id} and o.effective @> ${c.due_on}::date order by s.owner_party_id`);
        if (!owners.length) throw new OrgError('This property has no owner for that date.', 'invalid');
        const mine = managementFee(amount, await settingTx(tx, fee.bp, lease.property_id));
        const rest = amount - mine;
        for (const part of rest ? splitByShares(rest, 'USD', Array.from(owners, (s) => ({ ownerPartyId: s.owner_party_id, shareBp: s.share_bp }))) : []) {
          if (!part.amount) continue;
          const dims = { partyId: part.ownerPartyId, subjectType: 'property', subjectId: lease.property_id };
          lines.push({ accountId: book.acc['2000']!, credit: part.amount, memo: fee.memo, ...dims });
          hold(book.acc['2000']!, part.amount, dims);
        }
        if (mine) lines.push({ accountId: book.acc['2400']!, credit: mine });
      } else if (c.code === 'deposit') {
        const dims = { partyId: lease.tenant_party_id, subjectType: 'lease', subjectId: lease.id };
        lines.push({ accountId: book.acc['2100']!, credit: amount, ...dims });
        hold(book.acc['2100']!, amount, dims);
      } else {
        // Owners and fee as they stood on the day the rent was due.
        const shares = await tx.execute<{ owner_party_id: string; share_bp: number }>(sql`
          select s.owner_party_id, s.share_bp from property.ownership_shares s
          join property.ownership_sets o on o.id = s.ownership_set_id and o.tenant_id = s.tenant_id
          where o.property_id = ${lease.property_id} and o.effective @> ${c.due_on}::date order by s.owner_party_id`);
        const [terms] = await tx.execute<{ management_bp: number; fee_mode: FeeMode; fee_flat_minor: string }>(sql`
          select management_bp, fee_mode, fee_flat_minor::text from property.management_agreements where property_id = ${lease.property_id} and status = 'active' and term @> ${c.due_on}::date`);
        if (!shares.length || !terms) throw new OrgError('This property has no owner or management terms for that date.', 'invalid');
        const owners: Share[] = Array.from(shares, (s) => ({ ownerPartyId: s.owner_party_id, shareBp: s.share_bp }));
        const fee = feeSlice(Number(c.total), Number(c.total) - Number(c.open), amount, { mode: terms.fee_mode, bp: terms.management_bp, flatMinor: Number(terms.fee_flat_minor) });
        const fees = new Map(fee ? splitByShares(fee, 'USD', owners).map((p) => [p.ownerPartyId, p.amount]) : []);
        for (const part of splitByShares(amount, 'USD', owners)) {
          if (!part.amount) continue;
          const dims = { partyId: part.ownerPartyId, subjectType: 'property', subjectId: lease.property_id };
          const cut = fees.get(part.ownerPartyId) ?? 0;
          lines.push({ accountId: book.acc['2000']!, credit: part.amount, ...dims });
          if (cut) lines.push({ accountId: book.acc['2000']!, debit: cut, memo: 'Management fee', ...dims });
          hold(book.acc['2000']!, part.amount - cut, dims);
        }
        if (fee) lines.push({ accountId: book.acc['2400']!, credit: fee });
      }
      await tx.execute(sql`insert into property.allocations (tenant_id, id, receipt_id, charge_id, amount_minor)
        values (${tenantId}, ${allocationId}, ${r.id}, ${c.id}, ${amount})`);
      const entryId = await post(tx, {
        bookId: book.bookId, effectiveOn: await today(tx), kind: 'allocation', idempotencyKey: `allocation:${allocationId}`, postedBy: who(actor), lines, holds,
      });
      await tx.execute(sql`update property.allocations set journal_entry_id = ${entryId} where id = ${allocationId}`);
    }
  }
  // Owner fees waiting for money are taken as soon as it is there (cleared money only).
  await collectOwnerFeesTx(tx, tenantId, actor, lease.property_id);
}

/** Tell the tenant about their lease, with the property and current balance filled in. */
async function tellTenantTx(tx: Tx, tenantId: string, lease: Lease, type: 'prop_payment_received' | 'prop_payment_returned', key: string, fields: Record<string, string>) {
  const [p] = await tx.execute<{ name: string; number: string }>(sql`select p.name, l.number from property.leases l join property.properties p on p.id = l.property_id and p.tenant_id = l.tenant_id where l.id = ${lease.id}`);
  await notifyPartyTx(tx, tenantId, { type, partyId: lease.tenant_party_id, key, propertyId: lease.property_id, portal: 'tenant',
    fields: { 'property.name': p!.name, 'lease.number': p!.number, 'balance.due': await balanceTextTx(tx, lease.id), ...fields } });
}

/** Bill rent or a deposit; money already waiting on the lease pays it at once. */
export function postCharge(db: Db, tenantId: string, actor: Actor, c: { leaseId: string; code: 'rent' | 'deposit'; amountMinor: number; dueOn: string }) {
  return run(db, tenantId, async (tx) => {
    const lease = await lockLease(tx, c.leaseId);
    const id = await insertChargeTx(tx, tenantId, lease.id, c.code, c.amountMinor, c.dueOn);
    if (id) await applyReceiptsTx(tx, tenantId, actor, lease);
    return id;
  });
}

const receiptSchema = z.object({
  leaseId: z.uuid(),
  amountMinor: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  method: z.enum(['ach', 'card', 'check', 'money_order', 'cashiers_check', 'transfer_in']),
  idempotencyKey: z.string().min(1).max(200),
  processor: z.object({ gateway: z.string().min(1), ref: z.string().min(1) }).optional(),
  /** The day the money arrived, when it is typed in later. */
  receivedOn: z.iso.date().optional(),
});

export async function recordReceiptTx(tx: Tx, tenantId: string, actor: Actor, input: z.input<typeof receiptSchema>): Promise<string> {
  const r = receiptSchema.parse(input);
  const lease = await lockLease(tx, r.leaseId);
  const [again] = await tx.execute<{ id: string; lease_id: string; amount_minor: string }>(
    sql`select id, lease_id, amount_minor::text from property.receipts where idempotency_key = ${r.idempotencyKey}`);
  if (again) {
    if (again.lease_id !== r.leaseId || Number(again.amount_minor) !== r.amountMinor) throw new OrgError('That payment reference was already used.', 'conflict');
    return again.id;
  }
  // A processor payment already happened at the bank, so it is recorded even if the method was since switched off.
  if (!r.processor && !(await settingTx(tx, P.paymentMethods, lease.property_id)).includes(r.method)) {
    throw new OrgError('That payment method is not accepted for this property.', 'invalid');
  }
  if (r.receivedOn) {
    const [lock] = await tx.execute<{ d: string }>(sql`select locked_through::text as d from property.book_locks`);
    if (lock && r.receivedOn <= lock.d) throw new OrgError(`The books are locked through ${lock.d}. Use a later date.`, 'invalid');
    const [ok] = await tx.execute<{ ok: boolean }>(sql`select ${r.receivedOn}::date between current_date - 90 and current_date as ok`);
    if (!ok!.ok) throw new OrgError('The received date must be within the last 90 days.', 'invalid');
  }
  const book = await trustBook(tx);
  const id = randomUUID();
  await tx.execute(sql`insert into property.receipts (tenant_id, id, lease_id, method, source, amount_minor, gateway, gateway_ref, idempotency_key, recorded_by, received_at)
    values (${tenantId}, ${id}, ${lease.id}, ${r.method}, ${r.processor ? 'processor' : 'manual'}, ${r.amountMinor}, ${r.processor?.gateway ?? null}, ${r.processor?.ref ?? null}, ${r.idempotencyKey}, ${who(actor)},
      ${r.receivedOn ? sql`case when ${r.receivedOn}::date = current_date then now() else (${r.receivedOn}::date + time '12:00')::timestamptz end` : sql`now()`})`);
  const entryId = await post(tx, {
    bookId: book.bookId, effectiveOn: await today(tx), kind: 'receipt', idempotencyKey: `receipt:${id}`, postedBy: who(actor),
    lines: [
      { accountId: book.acc[ARRIVES_IN[r.method]!]!, debit: r.amountMinor },
      { accountId: book.acc['2110']!, credit: r.amountMinor, subjectType: 'lease', subjectId: lease.id },
    ],
  });
  // A bank transfer a person has seen in the account is already cleared.
  const status = r.method === 'transfer_in' ? 'cleared' : 'pending';
  // A processor payment or a transfer is in the trust account already: deposited the day it arrived.
  await tx.execute(sql`update property.receipts set journal_entry_id = ${entryId}, status = ${status},
    cleared_at = case when ${status} = 'cleared' then now() end,
    deposited_on = case when ${!!r.processor || r.method === 'transfer_in'} then received_at::date end where id = ${id}`);
  await audit(tx, tenantId, actor, { type: 'receipt', id }, 'receipt.recorded', { method: r.method, amountMinor: r.amountMinor, leaseId: lease.id });
  await applyReceiptsTx(tx, tenantId, actor, lease);
  await tellTenantTx(tx, tenantId, lease, 'prop_payment_received', `receipt:${id}`, { 'payment.amount': usdText(r.amountMinor), 'payment.detail': `${METHOD_TEXT[r.method]}, ${dateText(r.receivedOn ?? (await today(tx)))}` });
  return id;
}

/** A payment of this very amount on this lease in the last 3 days: most likely the same one again. */
export async function samePaymentTx(tx: Tx, leaseId: string, amountMinor: number): Promise<string | null> {
  const [r] = await tx.execute<{ on: string }>(sql`select received_at::date::text as on from property.receipts where lease_id = ${leaseId} and amount_minor = ${amountMinor}
    and status <> 'returned' and refunded_minor = 0 and received_at > now() - interval '3 days' order by received_at desc limit 1`);
  return r?.on ?? null;
}

/** A person records money received: check, money order or bank transfer. ACH comes from the processor. */
export function recordManualReceipt(db: Db, tenantId: string, actor: Actor, input: { leaseId: string; amountMinor: number; idempotencyKey: string; method: 'check' | 'money_order' | 'cashiers_check' | 'transfer_in'; receivedOn?: string;
  /** They know the same amount was just recorded and mean it. */
  again?: boolean }) {
  return run(db, tenantId, async (tx) => {
    if (actor.type !== 'user' || !actor.userId) throw new OrgError('A team member must record this payment.', 'forbidden');
    const method = z.enum(['check', 'money_order', 'cashiers_check', 'transfer_in']).parse(input.method);
    const [l] = await tx.execute<{ certified_funds_only: boolean }>(sql`select certified_funds_only from property.leases where id = ${input.leaseId}`);
    if (l?.certified_funds_only && method === 'check') throw new OrgError('This tenant pays by certified funds only (money order, cashier\'s check or bank transfer) after bounced payments.', 'invalid');
    if (input.again === false) {
      await lockLease(tx, input.leaseId);
      const [done] = await tx.execute(sql`select 1 from property.receipts where idempotency_key = ${input.idempotencyKey}`);
      const same = done ? null : await samePaymentTx(tx, input.leaseId, input.amountMinor);
      if (same) throw new OrgError(`A payment of ${usdText(input.amountMinor)} from this tenant is already recorded for ${dateText(same)}. If this is a second payment, tick "This is a second payment" and save again.`, 'conflict');
    }
    return recordReceiptTx(tx, tenantId, actor, { leaseId: input.leaseId, amountMinor: input.amountMinor, idempotencyKey: input.idempotencyKey, method, receivedOn: input.receivedOn });
  });
}

async function lockReceipt(tx: Tx, receiptId: string) {
  const [found] = await tx.execute<{ lease_id: string }>(sql`select lease_id from property.receipts where id = ${receiptId}`);
  if (!found) throw new OrgError('Payment not found.', 'not_found');
  await lockLease(tx, found.lease_id);
  const [r] = await tx.execute<Receipt>(sql`select * from property.receipts where id = ${receiptId}`);
  return r!;
}

/** The money is in the trust bank account: move it there in the books and lift the holds. */
export async function clearReceiptTx(tx: Tx, tenantId: string, actor: Actor, receiptId: string) {
  const receipt = await lockReceipt(tx, receiptId);
  if (receipt.status !== 'pending') return false;
  const book = await trustBook(tx);
  const entryId = await post(tx, {
    bookId: book.bookId, effectiveOn: await today(tx), kind: 'clearing', idempotencyKey: `clearing:${receipt.id}`, postedBy: who(actor),
    lines: [
      { accountId: book.acc['1000']!, debit: Number(receipt.amount_minor) },
      { accountId: book.acc[ARRIVES_IN[receipt.method]!]!, credit: Number(receipt.amount_minor) },
    ],
  });
  await tx.execute(sql`select platform.release_hold(h.id, 'cleared') from platform.fund_holds h
    join property.allocations a on a.journal_entry_id = h.source_entry_id and a.tenant_id = h.tenant_id
    where a.receipt_id = ${receipt.id} and h.released_at is null`);
  // Money that cleared was deposited: if nobody recorded the deposit, today is the latest it can have been.
  await tx.execute(sql`update property.receipts set status = 'cleared', cleared_at = now(), clear_entry_id = ${entryId},
    deposit_note = case when deposited_on is null then 'Deposit date not recorded; the clearing date is used.' else deposit_note end,
    deposited_on = coalesce(deposited_on, current_date) where id = ${receipt.id}`);
  await audit(tx, tenantId, actor, { type: 'receipt', id: receipt.id }, 'receipt.cleared');
  const [l] = await tx.execute<{ property_id: string }>(sql`select property_id from property.leases where id = ${receipt.lease_id}`);
  await collectOwnerFeesTx(tx, tenantId, actor, l!.property_id);
  return true;
}

export const clearReceipt = (db: Db, tenantId: string, actor: Actor, receiptId: string) =>
  run(db, tenantId, (tx) => clearReceiptTx(tx, tenantId, actor, receiptId));

/** The payment bounced: undo the allocations, the clearing and the receipt, newest effect first. */
export async function returnReceiptTx(tx: Tx, tenantId: string, actor: Actor, receiptId: string, returnCode: string, opts: { mistake?: boolean } = {}) {
  const receipt = await lockReceipt(tx, receiptId);
  if (receipt.status === 'returned') return false;
  const allocations = await tx.execute<{ journal_entry_id: string }>(
    sql`select journal_entry_id from property.allocations where receipt_id = ${receipt.id} and reversed_at is null`);
  const entries = [...Array.from(allocations, (a) => a.journal_entry_id), receipt.clear_entry_id, receipt.journal_entry_id].filter((e): e is string => !!e);
  for (const entryId of entries) {
    // Nobody chose this, so it may leave an owner short; the ledger records that as an exception.
    await tx.execute(sql`select platform.reverse_entry(${entryId}, ${opts.mistake ? 'Entered by mistake' : 'Returned ' + returnCode}, ${'return:' + entryId}, ${who(actor)}, false)`);
  }
  await tx.execute(sql`update property.allocations set reversed_at = now() where receipt_id = ${receipt.id} and reversed_at is null`);
  await tx.execute(sql`update property.receipts set status = 'returned', returned_at = now(), return_code = ${returnCode},
    deposit_note = case when deposited_on is null then 'Deposit date not recorded; the return date is used.' else deposit_note end,
    deposited_on = coalesce(deposited_on, current_date) where id = ${receipt.id}`);
  await audit(tx, tenantId, actor, { type: 'receipt', id: receipt.id }, 'receipt.returned', { returnCode });
  const lease = await lockLease(tx, receipt.lease_id);
  // Typed in by mistake: the tenant did nothing wrong, so no fee, no lock-out and no "your payment bounced" notice.
  if (opts.mistake) { await applyReceiptsTx(tx, tenantId, actor, lease); return true; }
  const after = await bouncedPaymentTx(tx, tenantId, actor, lease, receipt.id);
  await tellTenantTx(tx, tenantId, lease, 'prop_payment_returned', `returned:${receipt.id}`, { 'payment.amount': usdText(receipt.amount_minor), reason: `code ${returnCode}`, 'payment.next': after });
  return true;
}

/**
 * After a bounce: charge the returned-payment fee, pause autopay, and after repeated bounces accept only
 * certified funds. Each rule is a setting; returns the sentence added to the tenant's notice.
 */
async function bouncedPaymentTx(tx: Tx, tenantId: string, actor: Actor, lease: Lease, receiptId: string): Promise<string> {
  const notes: string[] = [];
  const fee = await settingTx(tx, P.returnedFeeMinor, lease.property_id);
  if (fee > 0) {
    // One fee per bounced payment, even two on the same day (QA AM-02).
    const [row] = await tx.execute<{ id: string }>(sql`insert into property.charges (tenant_id, lease_id, code, amount_minor, due_on, source_key)
      values (${tenantId}, ${lease.id}, 'returned_fee', ${fee}, current_date, ${'returned:' + receiptId}) on conflict (tenant_id, source_key) where source_key is not null do nothing returning id`);
    if (row) {
      await audit(tx, tenantId, actor, { type: 'lease', id: lease.id }, 'returned_fee.charged', { amountMinor: fee, receiptId });
      notes.push(`A returned-payment fee of ${usdText(fee)} was added.`);
    }
  }
  const paused = await tx.execute(sql`update property.autopay_enrollments set status = 'paused', paused_reason = 'A payment bounced', updated_at = now()
    where lease_id = ${lease.id} and status = 'active' returning id`);
  if (paused.length) notes.push('Autopay is paused until your manager turns it back on.');
  const limit = await settingTx(tx, P.certifiedAfterReturns, lease.property_id);
  if (limit > 0) {
    const [n] = await tx.execute<{ n: number; on: boolean }>(sql`select (select count(*) from property.receipts where lease_id = ${lease.id} and status = 'returned' and return_code <> 'MISTAKE' and returned_at > now() - interval '12 months')::int as n,
      (select certified_funds_only from property.leases where id = ${lease.id}) as on`);
    if (n!.n >= limit && !n!.on) {
      await tx.execute(sql`update property.leases set certified_funds_only = true, certified_funds_note = ${`${n!.n} bounced payments in 12 months`} where id = ${lease.id}`);
      await audit(tx, tenantId, actor, { type: 'lease', id: lease.id }, 'lease.certified_funds_only', { returns: n!.n });
      notes.push("From now on please pay by money order, cashier's check or bank transfer.");
    }
  }
  return notes.join(' ');
}

/** Undo a payment someone typed in by mistake (the wrong tenant, the wrong amount, never received). */
export function voidReceipt(db: Db, tenantId: string, actor: Actor, receiptId: string, reason: string) {
  return run(db, tenantId, async (tx) => {
    if (actor.type !== 'user' || !actor.userId) throw new OrgError('A team member must do this.', 'forbidden');
    const why = z.string().trim().min(3, 'Write what was wrong.').max(300).parse(reason);
    const r = await lockReceipt(tx, receiptId);
    if (r.source !== 'manual') throw new OrgError('This payment came in online, so it really happened. Refund it instead.', 'invalid');
    if (r.status === 'returned') throw new OrgError('This payment was already taken back.', 'conflict');
    await returnReceiptTx(tx, tenantId, actor, receiptId, 'MISTAKE', { mistake: true });
    await audit(tx, tenantId, actor, { type: 'receipt', id: receiptId }, 'receipt.voided', { reason: why });
  });
}

/**
 * Give back `amount` of a cleared payment: what it paid is undone (newest charge first) until that much is
 * free, the money leaves trust, and whatever remains pays the charges again. `chosen` money must really be
 * there (not yet paid to the owner); money a bank takes is recorded whatever it does to a balance.
 */
export async function takeFromReceiptTx(tx: Tx, tenantId: string, actor: Actor, receiptId: string, amount: number, o: { key: string; memo: string; chosen: boolean }): Promise<string> {
  const r = await lockReceipt(tx, receiptId);
  if (r.status !== 'cleared') throw new OrgError('The bank has not confirmed this payment, or already took it back.', 'conflict');
  const paid = Array.from(await tx.execute<{ id: string; amount: string; journal_entry_id: string }>(sql`select a.id, a.amount_minor::text as amount, a.journal_entry_id from property.allocations a
    join property.charges c on c.id = a.charge_id and c.tenant_id = a.tenant_id where a.receipt_id = ${r.id} and a.reversed_at is null order by c.due_on desc, a.id`));
  let free = Number(r.amount_minor) - Number(r.refunded_minor) - paid.reduce((s, a) => s + Number(a.amount), 0);
  if (amount > Number(r.amount_minor) - Number(r.refunded_minor)) throw new OrgError('That is more than is left of this payment.', 'invalid');
  for (const a of paid) {
    if (free >= amount) break;
    await tx.execute(sql`select platform.reverse_entry(${a.journal_entry_id}, ${o.memo}, ${`${o.key}:${a.id}`}, ${who(actor)}, ${o.chosen})`);
    await tx.execute(sql`update property.allocations set reversed_at = now() where id = ${a.id}`);
    free += Number(a.amount);
  }
  const book = await trustBook(tx);
  const entry = await post(tx, {
    bookId: book.bookId, effectiveOn: await today(tx), kind: o.chosen ? 'refund' : 'return', memo: o.memo, idempotencyKey: o.key, postedBy: who(actor), voluntary: o.chosen,
    lines: [{ accountId: book.acc['2110']!, debit: amount, subjectType: 'lease', subjectId: r.lease_id, memo: o.memo }, { accountId: book.acc['1000']!, credit: amount }],
  });
  await tx.execute(sql`update property.receipts set refunded_minor = refunded_minor + ${amount} where id = ${r.id}`);
  await audit(tx, tenantId, actor, { type: 'receipt', id: r.id }, 'receipt.given_back', { amountMinor: amount, why: o.memo });
  await applyReceiptsTx(tx, tenantId, actor, await lockLease(tx, r.lease_id));
  return entry;
}

/** The money stayed after all: it is there again, and pays what the lease owes. */
export async function putBackReceiptTx(tx: Tx, tenantId: string, actor: Actor, receiptId: string, amount: number, entryId: string, why: string) {
  const r = await lockReceipt(tx, receiptId);
  await tx.execute(sql`select platform.reverse_entry(${entryId}, ${why}, ${`put-back:${entryId}`}, ${who(actor)}, false)`);
  await tx.execute(sql`update property.receipts set refunded_minor = refunded_minor - ${amount} where id = ${r.id}`);
  await applyReceiptsTx(tx, tenantId, actor, await lockLease(tx, r.lease_id));
}

/** A person lifts the certified-funds rule for a lease. */
export function setCertifiedFunds(db: Db, tenantId: string, actor: Actor, leaseId: string, on: boolean) {
  return run(db, tenantId, async (tx) => {
    if (actor.type !== 'user' || !actor.userId) throw new OrgError('A team member must do this.', 'forbidden');
    await lockLease(tx, leaseId);
    await tx.execute(sql`update property.leases set certified_funds_only = ${on}, certified_funds_note = ${on ? 'Set by staff' : null} where id = ${leaseId}`);
    await audit(tx, tenantId, actor, { type: 'lease', id: leaseId }, on ? 'lease.certified_funds_only' : 'lease.certified_funds_lifted');
  });
}

export const returnReceipt = (db: Db, tenantId: string, actor: Actor, receiptId: string, returnCode: string) =>
  run(db, tenantId, (tx) => returnReceiptTx(tx, tenantId, actor, receiptId, z.string().min(1).max(20).parse(returnCode)));

/** What the lease still owes (charges less money applied). */
export function leaseBalance(db: Db, tenantId: string, leaseId: string) {
  return run(db, tenantId, async (tx) => {
    const [r] = await tx.execute<{ n: string }>(sql`select (coalesce((select sum(amount_minor) from property.charges where lease_id = ${leaseId}), 0)
      - coalesce((select sum(a.amount_minor) from property.allocations a join property.charges c on c.id = a.charge_id and c.tenant_id = a.tenant_id
                  where c.lease_id = ${leaseId} and a.reversed_at is null), 0))::text as n`);
    return Number(r!.n);
  });
}
