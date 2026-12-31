/**
 * Money going out of trust: the broker's earned fees to the operating account, and owners their
 * balance less the reserve. Owners are paid in a batch that one person prepares and another approves.
 * Approval records the payment in the ledger; a person (later a payment file) then moves the money.
 */
import { createHmac, randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { postLedgerEntriesTx } from '../books/trust-ledger';
import type { Db, Tx } from '../db';
import { encryptSecret } from '@rental/platform-db';
import { audit, OrgError, type Actor } from '@rental/platform';
import { run, today } from './run';
import { lockMoneyOut } from './locks';
import { P } from '../domain/settings';
import { settingTx } from './config';
import { collectOwnerFeesTx } from './owner-fees';
import { notifyApproversTx, notifyPartyTx, usdText } from './notices';


function member(actor: Actor): string {
  if (actor.type !== 'user' || !actor.userId) throw new OrgError('A team member must do this.', 'forbidden');
  return actor.userId;
}

/** One money-out step at a time per workspace, so two people cannot spend the same balance. */

async function accounts(tx: Tx, kind: 'trust' | 'operating') {
  const rows = await tx.execute<{ book_id: string; id: string; code: string }>(sql`
    select a.book_id, a.id, a.code from platform.ledger_accounts a join platform.books b on b.id = a.book_id and b.tenant_id = a.tenant_id
    where b.kind = ${kind} and b.status = 'active'`);
  if (!rows[0]) throw new OrgError('Set up the trust account first.', 'invalid');
  return { bookId: rows[0].book_id, acc: Object.fromEntries(Array.from(rows, (r) => [r.code, r.id])) as Record<string, string> };
}

// --- owner bank accounts -------------------------------------------------------------------------

const bankSchema = z.object({
  partyId: z.uuid(),
  holderName: z.string().trim().min(1).max(120),
  routingNumber: z.string().trim().regex(/^\d{9}$/, 'The routing number is exactly 9 digits (US banks only).'),
  accountNumber: z.string().trim().regex(/^\d{4,17}$/, 'The account number is 4 to 17 digits, with no spaces or letters.'),
  accountType: z.enum(['checking', 'savings']),
});

export function addPayoutAccount(db: Db, tenantId: string, actor: Actor, input: z.input<typeof bankSchema>) {
  const a = bankSchema.parse(input);
  const pepper = process.env.APP_ENCRYPTION_KEY ?? process.env.APP_ENCRYPTION_KEYS ?? '';
  return run(db, tenantId, async (tx) => {
    const by = member(actor);
    // Keyed hash: the same account on two people can be spotted without storing it in the clear.
    const hash = createHmac('sha256', `${tenantId}/${pepper}`).update(`${a.routingNumber}:${a.accountNumber}`).digest('hex');
    const [row] = await tx.execute<{ id: string }>(sql`insert into platform.party_bank_accounts
      (tenant_id, party_id, holder_name, routing_number, account_number_enc, account_number_hash, account_number_last4, account_type, requested_by)
      values (${tenantId}, ${a.partyId}, ${a.holderName}, ${a.routingNumber}, ${encryptSecret(a.accountNumber)}, ${hash}, ${a.accountNumber.slice(-4)}, ${a.accountType}, ${by})
      returning id`);
    const [shared] = await tx.execute<{ n: number }>(sql`select count(distinct party_id)::int as n from platform.party_bank_accounts where account_number_hash = ${hash}`);
    await audit(tx, tenantId, actor, { type: 'bank_account', id: row!.id }, 'payout_account.added', { last4: a.accountNumber.slice(-4), onSeveralPeople: shared!.n > 1 });
    await notifyApproversTx(tx, tenantId, { type: 'prop_approval_needed', key: `bank:${row!.id}`, path: '/payouts', skipUser: by, what: `A new owner bank account (ending ${a.accountNumber.slice(-4)}) to verify` });
    return { id: row!.id, usedByAnotherPerson: shared!.n > 1 };
  });
}

/** A second person confirms the account, for example by calling the owner on the known number. */
export function verifyPayoutAccount(db: Db, tenantId: string, actor: Actor, id: string, v: { method: 'callback_known_number' | 'micro_deposits' | 'bank_letter'; note: string }) {
  return run(db, tenantId, async (tx) => {
    const by = member(actor);
    const [a] = await tx.execute<{ party_id: string; requested_by: string; status: string; verified_phone: string | null; phone_by: string | null }>(sql`
      select b.party_id, b.requested_by, b.status, c.verified_phone, c.verified_phone_by as phone_by from platform.party_bank_accounts b
      join public.customers c on c.id = b.party_id and c.tenant_id = b.tenant_id where b.id = ${id} for update of b`);
    if (!a || a.status !== 'pending_verification') throw new OrgError('There is nothing to verify.', 'not_found');
    if (a.requested_by === by) throw new OrgError('Someone else must verify an account you entered.', 'forbidden');
    if (v.method === 'callback_known_number' && !a.verified_phone) throw new OrgError('Record a verified phone number for this person first.', 'invalid');
    // The number called must not come from the person who entered the account (QA JG-10).
    if (v.method === 'callback_known_number' && a.phone_by === a.requested_by) {
      throw new OrgError('The phone number was recorded by the person who entered this account. Someone else must confirm the number first.', 'forbidden');
    }
    const note = z.string().trim().min(3).max(500).parse(v.note);
    const hours = await settingTx(tx, P.coolingOffHours);
    await tx.execute(sql`update platform.party_bank_accounts set status = 'superseded' where party_id = ${a.party_id} and status = 'active'`);
    await tx.execute(sql`update platform.party_bank_accounts set status = 'active', verified_by = ${by}, verified_at = now(),
      verification_method = ${v.method}, verification_note = ${note}, usable_from = now() + make_interval(hours => ${hours}::int) where id = ${id}`);
    await audit(tx, tenantId, actor, { type: 'bank_account', id }, 'payout_account.verified', { method: v.method });
  });
}

// --- fees to operating ----------------------------------------------------------------------------

/** Move fees earned on cleared money from trust to the operating account. Returns the amount moved. */
export function transferEarnedFees(db: Db, tenantId: string, actor: Actor) {
  return run(db, tenantId, async (tx) => {
    const by = member(actor);
    await lockMoneyOut(tx);
    const trust = await accounts(tx, 'trust');
    const op = await accounts(tx, 'operating');
    const [owed] = await tx.execute(sql`select 1 from platform.ledger_exceptions where status = 'open' and kind = 'fee_owed_to_trust'`);
    if (owed) throw new OrgError('Fees already moved came back with a bounced payment. Pay them back to the trust account first.', 'invalid');
    // Fees on money that has not cleared stay in trust: it could still bounce.
    const [r] = await tx.execute<{ due: string; pending: string }>(sql`select
      coalesce((select sum(balance_minor) from platform.ledger_balances where account_id = ${trust.acc['2400']!}), 0)::text as due,
      coalesce((select sum(l.credit_minor - l.debit_minor) from platform.journal_lines l
        join property.allocations a on a.journal_entry_id = l.entry_id and a.tenant_id = l.tenant_id and a.reversed_at is null
        join property.receipts p on p.id = a.receipt_id and p.tenant_id = a.tenant_id
        where l.account_id = ${trust.acc['2400']!} and p.status = 'pending'), 0)::text as pending`);
    const amount = Number(r!.due) - Number(r!.pending);
    if (amount <= 0) return 0;
    const key = `fee-transfer:${randomUUID()}`;
    const common = { effectiveOn: await today(tx), kind: 'fee_transfer', postedBy: by };
    await postLedgerEntriesTx(tx, [
      { ...common, bookId: trust.bookId, idempotencyKey: key, lines: [{ accountId: trust.acc['2400']!, debit: amount }, { accountId: trust.acc['1000']!, credit: amount }] },
      { ...common, bookId: op.bookId, idempotencyKey: key, lines: [{ accountId: op.acc['1000']!, debit: amount }, { accountId: op.acc['4000']!, credit: amount }] },
    ]);
    await audit(tx, tenantId, actor, { type: 'book', id: trust.bookId }, 'fees.transferred', { amountMinor: amount });
    return amount;
  });
}

/**
 * A bounce after the fees were moved leaves the trust account owed money by the company. This records
 * the repayment from operating; the exception closes itself when fees payable is back at zero.
 */
export function repayFeesToTrust(db: Db, tenantId: string, actor: Actor) {
  return run(db, tenantId, async (tx) => {
    const by = member(actor);
    await lockMoneyOut(tx);
    const trust = await accounts(tx, 'trust');
    const op = await accounts(tx, 'operating');
    const [r] = await tx.execute<{ due: string }>(sql`select coalesce(sum(balance_minor), 0)::text as due from platform.ledger_balances where account_id = ${trust.acc['2400']!}`);
    const amount = -Number(r!.due);
    if (amount <= 0) return 0;
    const key = `fee-repay:${randomUUID()}`;
    const common = { effectiveOn: await today(tx), kind: 'fee_transfer', memo: 'Fees repaid to trust', postedBy: by };
    await postLedgerEntriesTx(tx, [
      { ...common, bookId: trust.bookId, idempotencyKey: key, lines: [{ accountId: trust.acc['1000']!, debit: amount }, { accountId: trust.acc['2400']!, credit: amount }] },
      { ...common, bookId: op.bookId, idempotencyKey: key, lines: [{ accountId: op.acc['4000']!, debit: amount }, { accountId: op.acc['1000']!, credit: amount }] },
    ]);
    await audit(tx, tenantId, actor, { type: 'book', id: trust.bookId }, 'fees.repaid', { amountMinor: amount });
    return amount;
  });
}

// --- owner payouts -------------------------------------------------------------------------------

type Available = { ownerPartyId: string; propertyId: string; amountMinor: number };

/** Per owner and property: balance, less money still clearing, less this owner's share of the reserve. */
async function availableTx(tx: Tx): Promise<Available[]> {
  const trust = await accounts(tx, 'trust');
  const rows = await tx.execute<{ owner: string; property: string; free: string }>(sql`
    select split_part(split_part(b.dim_key, '|', 1), ':', 2) as owner, b.subject_id as property,
      (b.balance_minor
        - coalesce((select sum(h.amount_minor) from platform.fund_holds h where h.account_id = b.account_id and h.dim_key = b.dim_key and h.released_at is null), 0)
        - coalesce((select (m.reserve_target_minor * s.share_bp) / 10000 from property.management_agreements m
             join property.ownership_sets o on o.property_id = m.property_id and o.tenant_id = m.tenant_id and o.effective @> current_date
             join property.ownership_shares s on s.ownership_set_id = o.id and s.tenant_id = o.tenant_id
             where m.property_id = b.subject_id::uuid and m.status = 'active' and m.term @> current_date
               and s.owner_party_id = split_part(split_part(b.dim_key, '|', 1), ':', 2)::uuid), 0))::text as free
    from platform.ledger_balances b where b.account_id = ${trust.acc['2000']!} order by 2, 1`);
  return Array.from(rows, (r) => ({ ownerPartyId: r.owner, propertyId: r.property, amountMinor: Math.max(0, Number(r.free)) }));
}

export const availableForPayout = (db: Db, tenantId: string) => run(db, tenantId, async (tx) => (await availableTx(tx)).filter((a) => a.amountMinor > 0));

/** Put together what each owner can be paid today. Owners who cannot be paid are listed with the reason. */
export function preparePayoutBatch(db: Db, tenantId: string, actor: Actor) {
  return run(db, tenantId, async (tx) => {
    const by = member(actor);
    await lockMoneyOut(tx);
    const [open] = await tx.execute(sql`select 1 from property.payout_batches where status = 'prepared'`);
    if (open) throw new OrgError('A payout batch is already waiting for approval.', 'conflict');
    // Fees the owner owes come out before the owner is paid.
    await collectOwnerFeesTx(tx, tenantId, actor);
    const [batch] = await tx.execute<{ id: string }>(sql`insert into property.payout_batches (tenant_id, prepared_by) values (${tenantId}, ${by}) returning id`);
    const skipped: (Available & { reason: string })[] = [];
    let total = 0;
    let count = 0;
    for (const a of await availableTx(tx)) {
      if (a.amountMinor <= 0) continue;
      if (a.amountMinor < (await settingTx(tx, P.minimumPayoutMinor, a.propertyId))) {
        // A reserve being returned goes out whatever its size.
        const [back] = await tx.execute(sql`select 1 from property.owner_contributions where property_id = ${a.propertyId} and owner_party_id = ${a.ownerPartyId} and return_requested_at is not null limit 1`);
        if (!back) continue;
      }
      const method = await settingTx(tx, P.payoutMethod, a.propertyId);
      const [problem] = await tx.execute(sql`select 1 from platform.ledger_exceptions where status = 'open' and dim_key like ${`p:${a.ownerPartyId}|%`}`);
      if (problem) {
        skipped.push({ ...a, reason: 'unresolved money problem' });
        continue;
      }
      let bankAccountId: string | null = null;
      if (method === 'bank_transfer') {
        const [bank] = await tx.execute<{ id: string }>(sql`select id from platform.party_bank_accounts
          where party_id = ${a.ownerPartyId} and status = 'active' and usable_from <= now()`);
        if (!bank) {
          skipped.push({ ...a, reason: 'no verified bank account ready' });
          continue;
        }
        bankAccountId = bank.id;
      }
      await tx.execute(sql`insert into property.payout_items (tenant_id, batch_id, owner_party_id, property_id, amount_minor, method, bank_account_id)
        values (${tenantId}, ${batch!.id}, ${a.ownerPartyId}, ${a.propertyId}, ${a.amountMinor}, ${method}, ${bankAccountId})`);
      total += a.amountMinor;
      count++;
    }
    const status = count ? 'prepared' : 'void';
    await tx.execute(sql`update property.payout_batches set status = ${status}, total_minor = ${total}, item_count = ${count} where id = ${batch!.id}`);
    await audit(tx, tenantId, actor, { type: 'payout_batch', id: batch!.id }, 'payout.prepared', { totalMinor: total, count, skipped: skipped.length });
    if (count) await notifyApproversTx(tx, tenantId, { type: 'prop_approval_needed', key: `payout:${batch!.id}`, path: '/payouts', skipUser: by, what: `An owner payout of ${usdText(total)} to ${count} owner${count === 1 ? '' : 's'}` });
    return { batchId: count ? batch!.id : null, totalMinor: total, count, skipped };
  });
}

/** The second person's approval. The ledger records each payment; nothing is recorded if any one fails. */
export function approvePayoutBatch(db: Db, tenantId: string, actor: Actor, batchId: string) {
  return run(db, tenantId, async (tx) => {
    const by = member(actor);
    await lockMoneyOut(tx);
    const [batch] = await tx.execute<{ status: string; prepared_by: string }>(sql`select status, prepared_by from property.payout_batches where id = ${batchId} for update`);
    if (!batch || batch.status !== 'prepared') throw new OrgError('This batch is not waiting for approval.', 'conflict');
    if (batch.prepared_by === by) throw new OrgError('Someone else must approve a batch you prepared.', 'forbidden');
    // A bank account replaced or still waiting since the batch was prepared (the database refuses it too; QA JG-13).
    const [stale] = await tx.execute(sql`select 1 from property.payout_items i join platform.party_bank_accounts b on b.id = i.bank_account_id and b.tenant_id = i.tenant_id
      where i.batch_id = ${batchId} and (b.status <> 'active' or b.usable_from > now() or b.party_id <> i.owner_party_id)`);
    if (stale) throw new OrgError("An owner's bank account changed since this batch was prepared. Void it and prepare again.", 'conflict');
    const free = new Map((await availableTx(tx)).map((a) => [`${a.ownerPartyId}/${a.propertyId}`, a.amountMinor]));
    const items = await tx.execute<{ id: string; owner_party_id: string; property_id: string; amount_minor: string }>(
      sql`select id, owner_party_id, property_id, amount_minor::text from property.payout_items where batch_id = ${batchId} order by id`);
    await tx.execute(sql`update property.payout_batches set status = 'approved', approved_by = ${by}, approved_at = now() where id = ${batchId}`);
    const trust = await accounts(tx, 'trust');
    for (const i of items) {
      const amount = Number(i.amount_minor);
      // Balances may have moved since it was prepared (a return, a new hold).
      if (amount > (free.get(`${i.owner_party_id}/${i.property_id}`) ?? 0)) {
        throw new OrgError('Balances changed since this batch was prepared. Void it and prepare again.', 'conflict');
      }
      const [entryId] = await postLedgerEntriesTx(tx, [{
        bookId: trust.bookId, effectiveOn: await today(tx), kind: 'payout', idempotencyKey: `payout:${i.id}`, postedBy: by,
        lines: [
          { accountId: trust.acc['2000']!, debit: amount, partyId: i.owner_party_id, subjectType: 'property', subjectId: i.property_id },
          { accountId: trust.acc['1000']!, credit: amount },
        ],
      }]);
      await tx.execute(sql`update property.payout_items set journal_entry_id = ${entryId!} where id = ${i.id}`);
    }
    await audit(tx, tenantId, actor, { type: 'payout_batch', id: batchId }, 'payout.approved');
  });
}

export function voidPayoutBatch(db: Db, tenantId: string, actor: Actor, batchId: string) {
  return run(db, tenantId, async (tx) => {
    member(actor);
    await lockMoneyOut(tx);
    const rows = await tx.execute(sql`update property.payout_batches set status = 'void' where id = ${batchId} and status = 'prepared' returning id`);
    if (!rows.length) throw new OrgError('Only a batch waiting for approval can be voided.', 'conflict');
    await audit(tx, tenantId, actor, { type: 'payout_batch', id: batchId }, 'payout.voided');
  });
}

/** The money has been sent at the bank (by hand for now). */
export function markPayoutBatchSent(db: Db, tenantId: string, actor: Actor, batchId: string) {
  return run(db, tenantId, async (tx) => {
    const by = member(actor);
    const rows = await tx.execute(sql`update property.payout_batches set status = 'sent', sent_by = ${by}, sent_at = now()
      where id = ${batchId} and status = 'approved' returning id`);
    if (!rows.length) throw new OrgError('Only an approved batch can be marked sent.', 'conflict');
    await audit(tx, tenantId, actor, { type: 'payout_batch', id: batchId }, 'payout.sent');
    const items = await tx.execute<{ id: string; owner_party_id: string; property_id: string; amount_minor: string; property: string }>(sql`
      select i.id, i.owner_party_id, i.property_id, i.amount_minor::text, p.name as property from property.payout_items i
      join property.properties p on p.id = i.property_id and p.tenant_id = i.tenant_id where i.batch_id = ${batchId}`);
    for (const i of items) {
      await notifyPartyTx(tx, tenantId, { type: 'prop_payout_sent', partyId: i.owner_party_id, key: `payout:${i.id}`, propertyId: i.property_id, portal: 'owner',
        fields: { 'payout.amount': usdText(i.amount_minor), 'property.name': i.property } });
    }
  });
}
