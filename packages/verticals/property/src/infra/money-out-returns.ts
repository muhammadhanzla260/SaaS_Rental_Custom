/**
 * Money we sent that came back, or never left: an owner payout to a closed account, a vendor's lost check,
 * a deposit refund returned by the post office. The books are put right at once and the money can be sent
 * again, always through the same two-person approval as the first time. Also an owner's check that bounced.
 */
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { audit, OrgError, type Actor } from '@rental/platform';
import { postLedgerEntriesTx } from '../books/trust-ledger';
import type { Db, Tx } from '../db';
import { trustAccounts } from './bills';
import { lockMoneyOut } from './locks';
import { workOrderEventTx } from './maintenance';
import { notifyApproversTx, notifyPartyTx, usdText } from './notices';
import { sendPayRequestTx } from './owner-pay-link';
import { run, today } from './run';

export const MONEY_OUT_REASONS = { bad_account: 'The bank details were wrong', lost_check: 'The check was lost or returned', not_sent: 'It was never sent', other: 'Another reason' } as const;
const returnSchema = z.object({
  kind: z.enum(['payout', 'vendor', 'deposit']), id: z.uuid(),
  reason: z.enum(['bad_account', 'lost_check', 'not_sent', 'other'], 'Choose what happened.'),
  note: z.string().trim().min(3, 'Write what happened, for the record.').max(300),
});
type Item = { amount: string; entry: string | null; status: string; party: string; name: string; property: string; property_id: string; lease_id: string | null; bill_id: string | null; work_order_id: string | null };

function member(actor: Actor): string {
  if (actor.type !== 'user' || !actor.userId) throw new OrgError('A team member must do this.', 'forbidden');
  return actor.userId;
}

async function itemTx(tx: Tx, kind: 'payout' | 'vendor' | 'deposit', id: string): Promise<Item | undefined> {
  const q = {
    payout: sql`select i.amount_minor::text as amount, i.journal_entry_id as entry, b.status, i.owner_party_id as party, c.display_name as name, p.name as property, i.property_id, null as lease_id, null as bill_id, null as work_order_id
      from property.payout_items i join property.payout_batches b on b.id = i.batch_id and b.tenant_id = i.tenant_id
      join public.customers c on c.id = i.owner_party_id and c.tenant_id = i.tenant_id join property.properties p on p.id = i.property_id and p.tenant_id = i.tenant_id where i.id = ${id}`,
    vendor: sql`select i.amount_minor::text as amount, i.journal_entry_id as entry, b.status, i.vendor_party_id as party, c.display_name as name, p.name as property, i.property_id, null as lease_id, i.bill_id, v.work_order_id
      from property.vendor_payment_items i join property.vendor_payment_batches b on b.id = i.batch_id and b.tenant_id = i.tenant_id join property.vendor_bills v on v.id = i.bill_id and v.tenant_id = i.tenant_id
      join public.customers c on c.id = i.vendor_party_id and c.tenant_id = i.tenant_id join property.properties p on p.id = i.property_id and p.tenant_id = i.tenant_id where i.id = ${id}`,
    deposit: sql`select d.refund_minor::text as amount, d.journal_entry_id as entry, case when d.status = 'approved' and d.sent_at is not null then 'sent' else 'open' end as status, l.tenant_party_id as party, c.display_name as name, p.name as property,
        l.property_id, d.lease_id, null as bill_id, null as work_order_id
      from property.deposit_dispositions d join property.leases l on l.id = d.lease_id and l.tenant_id = d.tenant_id
      join public.customers c on c.id = l.tenant_party_id and c.tenant_id = l.tenant_id join property.properties p on p.id = l.property_id and p.tenant_id = l.tenant_id where d.id = ${id}`,
  }[kind];
  return (await tx.execute<Item>(q))[0];
}

/** A payment we made came back, or was approved and never sent. It can then be paid again. */
export function returnMoneyOut(db: Db, tenantId: string, actor: Actor, input: z.input<typeof returnSchema>) {
  const r = returnSchema.parse(input);
  return run(db, tenantId, async (tx) => {
    const by = member(actor);
    await lockMoneyOut(tx);
    const i = await itemTx(tx, r.kind, r.id);
    if (!i) throw new OrgError('Payment not found.', 'not_found');
    const open = await tx.execute(sql`select 1 from property.money_out_returns where kind = ${r.kind} and item_id = ${r.id} and resent_at is null`);
    if (open.length) throw new OrgError('This is already recorded as come back.', 'conflict');
    if (!i.entry || !['approved', 'sent'].includes(i.status) || Number(i.amount) <= 0) throw new OrgError(r.kind === 'deposit' ? 'Only a refund already marked sent can come back.' : 'Only an approved or sent payment can come back.', 'invalid');
    const amount = Number(i.amount);
    const why = `Came back: ${MONEY_OUT_REASONS[r.reason]}`;
    let entry: string;
    if (r.kind === 'deposit') {
      // The itemisation stays as approved; the refund itself is the tenant's money in trust again.
      const trust = await trustAccounts(tx);
      const [n] = await tx.execute<{ n: number }>(sql`select count(*)::int as n from property.money_out_returns where kind = 'deposit' and item_id = ${r.id}`);
      [entry] = (await postLedgerEntriesTx(tx, [{
        bookId: trust.bookId, effectiveOn: await today(tx), kind: 'return', memo: why, voluntary: false, idempotencyKey: `out-return:${r.id}:${n!.n}`, postedBy: by,
        lines: [{ accountId: trust.acc['1000']!, debit: amount }, { accountId: trust.acc['2100']!, credit: amount, partyId: i.party, subjectType: 'lease', subjectId: i.lease_id! }],
      }])) as [string];
      await tx.execute(sql`update property.deposit_dispositions set sent_at = null where id = ${r.id}`);
    } else {
      const [x] = await tx.execute<{ id: string }>(sql`select platform.reverse_entry(${i.entry}, ${why}, ${`out-return:${r.id}`}, ${by}, false) as id`);
      entry = x!.id;
    }
    await tx.execute(sql`insert into property.money_out_returns (tenant_id, kind, item_id, amount_minor, reason, note, returned_by, journal_entry_id)
      values (${tenantId}, ${r.kind}, ${r.id}, ${amount}, ${r.reason}, ${r.note}, ${by}, ${entry})`);
    if (r.kind === 'vendor') {
      await tx.execute(sql`update property.vendor_bills set status = 'open' where id = ${i.bill_id} and status = 'paid'`);
      if (i.work_order_id) await workOrderEventTx(tx, tenantId, i.work_order_id, 'bill', `The payment of ${usdText(amount)} to ${i.name} came back (${MONEY_OUT_REASONS[r.reason].toLowerCase()}). The bill is open again`, by);
    }
    // The same wrong account must never be paid twice: it has to be entered and verified again.
    if (r.reason === 'bad_account') await tx.execute(sql`update platform.party_bank_accounts set status = 'rejected' where party_id = ${i.party} and status = 'active'`);
    await audit(tx, tenantId, actor, { type: `${r.kind}_payment`, id: r.id }, 'money_out.returned', { amountMinor: amount, reason: r.reason, note: r.note });
    const where = { payout: '/payouts', vendor: '/bills', deposit: '/move-out' }[r.kind];
    await notifyApproversTx(tx, tenantId, { type: 'prop_deadline', key: `out-return:${entry}`, path: where, skipUser: by, what: `${usdText(amount)} to ${i.name} (${i.property}) came back: ${MONEY_OUT_REASONS[r.reason].toLowerCase()}. It must be sent again` });
    if (r.kind === 'payout' && i.status === 'sent' && r.reason !== 'not_sent') {
      await notifyPartyTx(tx, tenantId, { type: 'prop_payout_returned', partyId: i.party, key: `payout-returned:${r.id}`, propertyId: i.property_id, portal: 'owner', fields: { 'payout.amount': usdText(amount), 'property.name': i.property } });
    }
    return { amount: usdText(amount), name: i.name };
  });
}

/** Called when a deposit refund is marked sent: after one came back, it leaves trust again. Never by the person who recorded the return. */
export async function resendDepositTx(tx: Tx, by: string, dispositionId: string) {
  const [r] = await tx.execute<{ id: string; returned_by: string }>(sql`select id, returned_by from property.money_out_returns where kind = 'deposit' and item_id = ${dispositionId} and resent_at is null for update`);
  if (!r) return;
  if (r.returned_by === by) throw new OrgError('You recorded that this refund came back, so someone else must send it again.', 'forbidden');
  const i = (await itemTx(tx, 'deposit', dispositionId))!;
  const trust = await trustAccounts(tx);
  const [entry] = await postLedgerEntriesTx(tx, [{
    bookId: trust.bookId, effectiveOn: await today(tx), kind: 'deposit_disposition', memo: 'Deposit refund sent again', idempotencyKey: `out-resend:${r.id}`, postedBy: by,
    lines: [{ accountId: trust.acc['2100']!, debit: Number(i.amount), partyId: i.party, subjectType: 'lease', subjectId: i.lease_id! }, { accountId: trust.acc['1000']!, credit: Number(i.amount) }],
  }]);
  await tx.execute(sql`update property.money_out_returns set resent_at = now(), resent_by = ${by}, resend_entry_id = ${entry!} where id = ${r.id}`);
}

const backSchema = z.object({ why: z.enum(['bounced', 'mistake'], 'Choose what happened.'), note: z.string().trim().min(3, 'Write what happened, for the record.').max(300) });

/** An owner's check bounced, or someone recorded money that never came. The owner owes it again. */
export function returnOwnerContribution(db: Db, tenantId: string, actor: Actor, id: string, input: z.input<typeof backSchema>) {
  const b = backSchema.parse(input);
  return run(db, tenantId, async (tx) => {
    member(actor);
    await lockMoneyOut(tx);
    const [c] = await tx.execute<{ status: string; entry: string | null; online: boolean; name: string; property: string; received: string | null }>(sql`
      select o.status, o.journal_entry_id as entry, exists (select 1 from property.owner_payments x where x.journal_entry_id = o.journal_entry_id) as online, c.display_name as name, p.name as property, o.received_minor::text as received
      from property.owner_contributions o join public.customers c on c.id = o.owner_party_id and c.tenant_id = o.tenant_id join property.properties p on p.id = o.property_id and p.tenant_id = o.tenant_id where o.id = ${z.uuid().parse(id)} for update of o`);
    if (!c || c.status !== 'received' || !c.entry) throw new OrgError('No money is recorded for this request.', 'conflict');
    if (c.online) throw new OrgError('This was paid online, so it really happened. Refund it under Rent, Online payments.', 'invalid');
    await tx.execute(sql`select platform.reverse_entry(${c.entry}, ${b.why === 'bounced' ? 'Returned by the bank' : 'Entered by mistake'}, ${`return:${c.entry}`}, ${actor.userId}, false)`);
    await tx.execute(sql`update property.owner_contributions set status = 'requested', received_minor = null, received_method = null, received_by = null, received_at = null, journal_entry_id = null, cleared = false,
      return_requested_at = null, return_requested_by = null where id = ${id}`);
    if (b.why === 'bounced') {
      await sendPayRequestTx(tx, tenantId, id, `contribution:${id}:returned:${c.entry}`, ' (your bank returned the last payment)');
      await notifyApproversTx(tx, tenantId, { type: 'prop_deadline', key: `owner-money-returned:${c.entry}`, path: '/bills', skipUser: actor.userId, what: `The payment of ${usdText(c.received!)} from ${c.name} for ${c.property} bounced. They were asked to pay again` });
    }
    await audit(tx, tenantId, actor, { type: 'owner_contribution', id }, b.why === 'bounced' ? 'contribution.returned' : 'contribution.voided', { note: b.note });
  });
}
