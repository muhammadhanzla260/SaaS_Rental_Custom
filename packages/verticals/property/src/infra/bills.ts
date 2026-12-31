/**
 * Vendor bills and paying them from trust. A bill is paid from the owners' money held for that property,
 * split by ownership share, plus the maintenance fee if one is set. Bills are paid in a batch one person
 * prepares and another approves; nothing is paid that an owner cannot cover, or that still waits for an
 * approval. When an owner is short, they are asked to add money, and it is recorded when it comes.
 */
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { postLedgerEntriesTx, type TrustEntry } from '../books/trust-ledger';
import type { Db, Tx } from '../db';
import { audit, OrgError, type Actor } from '@rental/platform';
import type { UploadedFile } from '@rental/platform';
import { managementFee, splitByShares } from '../domain/money-rules';
import { P } from '../domain/settings';
import { settingTx } from './config';
import { uploadDocumentTx } from './documents';
import { approvalStateTx, jobTokenRef, requestApprovalsTx, workOrderEventTx } from './maintenance';
import { notifyApproversTx, usdText } from './notices';
import { payLinkTx, sendPayRequestTx } from './owner-pay-link';
import { run, today } from './run';
import { lockMoneyOut } from './locks';
import { vendorBlockTx } from './vendors';

const who = (a: Actor) => a.userId ?? a.type;
function member(actor: Actor): string {
  if (actor.type !== 'user' || !actor.userId) throw new OrgError('A team member must do this.', 'forbidden');
  return actor.userId;
}

export async function trustAccounts(tx: Tx, kind: 'trust' | 'operating' = 'trust') {
  const rows = await tx.execute<{ book_id: string; id: string; code: string }>(sql`
    select a.book_id, a.id, a.code from platform.ledger_accounts a join platform.books b on b.id = a.book_id and b.tenant_id = a.tenant_id
    where b.kind = ${kind} and b.status = 'active'`);
  if (!rows[0]) throw new OrgError(`Set up the ${kind} account first.`, 'invalid');
  return { bookId: rows[0].book_id, acc: Object.fromEntries(Array.from(rows, (r) => [r.code, r.id])) as Record<string, string> };
}

async function sharesOf(tx: Tx, propertyId: string) {
  return Array.from(await tx.execute<{ ownerPartyId: string; shareBp: number; name: string }>(sql`
    select s.owner_party_id as "ownerPartyId", s.share_bp as "shareBp", c.display_name as name from property.ownership_sets o
    join property.ownership_shares s on s.ownership_set_id = o.id and s.tenant_id = o.tenant_id
    join public.customers c on c.id = s.owner_party_id and c.tenant_id = s.tenant_id
    where o.property_id = ${propertyId} and o.effective @> current_date order by s.owner_party_id`));
}

/** Each owner's money for a property that is not on hold. Repairs may use the reserve. */
async function ownerFreeTx(tx: Tx, propertyId: string) {
  const { acc } = await trustAccounts(tx);
  const rows = await tx.execute<{ owner: string; free: string }>(sql`
    select split_part(split_part(b.dim_key, '|', 1), ':', 2) as owner,
      (b.balance_minor - coalesce((select sum(h.amount_minor) from platform.fund_holds h where h.account_id = b.account_id and h.dim_key = b.dim_key and h.released_at is null), 0))::text as free
    from platform.ledger_balances b where b.account_id = ${acc['2000']!} and b.subject_id = ${propertyId}`);
  return new Map(Array.from(rows, (r) => [r.owner, Number(r.free)]));
}

// --- bills ----------------------------------------------------------------------------------------

const billSchema = z.object({
  vendorPartyId: z.uuid(),
  propertyId: z.uuid().nullish(),
  workOrderId: z.uuid().nullish(),
  invoiceNumber: z.string().trim().max(60).nullish().transform((v) => v || null),
  billDate: z.iso.date().optional(),
  dueOn: z.iso.date().nullish(),
  amountMinor: z.number().int().positive('Enter the amount.').max(100_000_000, 'Up to $1,000,000.'),
  description: z.string().trim().max(300).nullish().transform((v) => v || null),
});

async function insertBillTx(tx: Tx, tenantId: string, actor: Actor, input: z.input<typeof billSchema>, status: 'open' | 'submitted', file?: UploadedFile | null) {
  const b = billSchema.parse(input);
  let propertyId = b.propertyId ?? null;
  let wo: { number: string; title: string; estimate: string | null; priority: string; property: string } | undefined;
  if (b.workOrderId) {
    [wo] = await tx.execute<{ number: string; title: string; estimate: string | null; priority: string; property: string; property_id: string }>(sql`
      select w.number, w.title, w.estimate_minor::text as estimate, w.priority, p.name as property, w.property_id from property.work_orders w
      join property.properties p on p.id = w.property_id and p.tenant_id = w.tenant_id where w.id = ${b.workOrderId}`).then((r) => {
      if (r[0]) propertyId = r[0].property_id;
      return Array.from(r);
    });
    if (!wo) throw new OrgError('Work order not found.', 'not_found');
  }
  if (!propertyId) throw new OrgError('Choose the property or the job this bill is for.', 'invalid');
  const [v] = await tx.execute<{ name: string }>(sql`select c.display_name as name from property.vendors v join public.customers c on c.id = v.party_id and c.tenant_id = v.tenant_id where v.party_id = ${b.vendorPartyId}`);
  if (!v) throw new OrgError('This contact is not set up as a vendor.', 'invalid');
  const day = b.billDate ?? (await today(tx));
  const markup = managementFee(b.amountMinor, await settingTx(tx, P.maintenanceMarkupBp, propertyId));
  const description = b.description ?? (wo ? `${wo.number} ${wo.title}` : `Bill from ${v.name}`);
  if (!b.invoiceNumber) {
    // No invoice number to catch a double submit, so the same vendor, amount and job within three days is refused (QA JG-23).
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'bill/' + b.vendorPartyId}, 0))`);
    const [dup] = await tx.execute(sql`select 1 from property.vendor_bills where vendor_party_id = ${b.vendorPartyId} and amount_minor = ${b.amountMinor}
      and property_id = ${propertyId} and work_order_id is not distinct from ${b.workOrderId ?? null}::uuid and status <> 'void' and created_at > now() - interval '3 days'`);
    if (dup) throw new OrgError(`A bill for ${usdText(b.amountMinor)} from ${v.name} was already entered in the last 3 days. If this is a second bill, add its invoice number.`, 'conflict');
  }
  let documentId: string | null = null;
  if (file) {
    documentId = await uploadDocumentTx(tx, tenantId, actor, {
      subjectType: b.workOrderId ? 'work_order' : 'vendor', subjectId: b.workOrderId ?? b.vendorPartyId, kind: 'invoice', title: `Invoice ${b.invoiceNumber ?? ''} ${v.name}`.trim(),
    }, file);
  }
  let row: { id: string } | undefined;
  try {
    [row] = await tx.execute<{ id: string }>(sql`insert into property.vendor_bills
        (tenant_id, vendor_party_id, property_id, work_order_id, invoice_number, bill_date, due_on, amount_minor, markup_minor, description, status, document_id, created_by)
      values (${tenantId}, ${b.vendorPartyId}, ${propertyId}, ${b.workOrderId ?? null}, ${b.invoiceNumber}, ${day}, ${b.dueOn ?? day}, ${b.amountMinor}, ${markup}, ${description}, ${status}, ${documentId}, ${who(actor)})
      returning id`);
  } catch (e) {
    if (String((e as { cause?: { message?: string } }).cause?.message ?? e).includes('vendor_bills_no_duplicate')) throw new OrgError(`Invoice ${b.invoiceNumber} from ${v.name} is already entered.`, 'conflict');
    throw e;
  }
  const id = row!.id;
  if (b.workOrderId) await workOrderEventTx(tx, tenantId, b.workOrderId, 'bill', `${status === 'submitted' ? 'Vendor sent' : 'Bill entered:'} invoice ${b.invoiceNumber ?? ''} for ${usdText(b.amountMinor)}`.replace('  ', ' '), who(actor));
  if (status === 'open') await openBillTx(tx, tenantId, actor, id);
  await audit(tx, tenantId, actor, { type: 'vendor_bill', id }, status === 'submitted' ? 'bill.submitted' : 'bill.entered', { amountMinor: b.amountMinor, markupMinor: markup });
  return id;
}

/** A bill ready to pay: ask for approvals if it costs more than what was approved for the job. */
async function openBillTx(tx: Tx, tenantId: string, actor: Actor, id: string) {
  const [b] = await tx.execute<{ property_id: string; work_order_id: string | null; amount: string; markup: string; description: string; estimate: string | null; priority: string | null; number: string | null; title: string | null; property: string }>(sql`
    select b.property_id, b.work_order_id, b.amount_minor::text as amount, b.markup_minor::text as markup, b.description, w.estimate_minor::text as estimate, w.priority, w.number, w.title, p.name as property
    from property.vendor_bills b join property.properties p on p.id = b.property_id and p.tenant_id = b.tenant_id
    left join property.work_orders w on w.id = b.work_order_id and w.tenant_id = b.tenant_id where b.id = ${id}`);
  const total = Number(b!.amount) + Number(b!.markup);
  // Covered when the job's estimate was approved (or needed no approval) and the bill is not more than it.
  const covered = b!.work_order_id && b!.estimate !== null && Number(b!.amount) <= Number(b!.estimate)
    && ['approved', 'none'].includes(await approvalStateTx(tx, 'work_order', b!.work_order_id));
  if (covered) return [];
  return requestApprovalsTx(tx, tenantId, actor, { subjectType: 'bill', subjectId: id, propertyId: b!.property_id, amountMinor: total, what: b!.description, emergency: b!.priority === 'emergency',
    job: b!.work_order_id ? { number: b!.number!, title: b!.title!, property: b!.property, workOrderId: b!.work_order_id } : undefined });
}

export function addBill(db: Db, tenantId: string, actor: Actor, input: z.input<typeof billSchema>, file?: UploadedFile | null) {
  return run(db, tenantId, async (tx) => {
    member(actor);
    return insertBillTx(tx, tenantId, actor, input, 'open', file);
  });
}

/** A bill the vendor sent through the job link becomes payable once a team member accepts it. */
export function acceptBill(db: Db, tenantId: string, actor: Actor, id: string) {
  return run(db, tenantId, async (tx) => {
    member(actor);
    const rows = await tx.execute(sql`update property.vendor_bills set status = 'open' where id = ${id} and status = 'submitted' returning id`);
    if (!rows[0]) throw new OrgError('Only a bill sent by a vendor can be accepted.', 'conflict');
    await openBillTx(tx, tenantId, actor, id);
    await audit(tx, tenantId, actor, { type: 'vendor_bill', id }, 'bill.accepted');
  });
}

export function voidBill(db: Db, tenantId: string, actor: Actor, id: string, reason: string) {
  return run(db, tenantId, async (tx) => {
    const by = member(actor);
    const why = z.string().trim().min(3, 'Say why.').max(300).parse(reason);
    const rows = await tx.execute(sql`update property.vendor_bills set status = 'void', voided_by = ${by}, voided_at = now(), void_reason = ${why}
      where id = ${id} and status in ('submitted','open') returning id`);
    if (!rows[0]) throw new OrgError('Only an unpaid bill not in a payment batch can be voided.', 'conflict');
    await tx.execute(sql`update property.spend_approvals set status = 'cancelled', decided_by = ${by}, decided_via = 'system', decided_at = now()
      where subject_type = 'bill' and subject_id = ${id} and status = 'pending'`);
    await audit(tx, tenantId, actor, { type: 'vendor_bill', id }, 'bill.voided', { reason: why });
  });
}

/** The vendor sends their invoice through the job link. A team member checks it before it can be paid. */
export async function vendorSubmitInvoice(db: Db, token: string, input: { amountMinor: number; invoiceNumber?: string | null; note?: string | null }, file?: UploadedFile | null) {
  const ref = await jobTokenRef(db, token);
  if (!ref) throw new OrgError('This link no longer works.', 'not_found');
  return run(db, ref.tenant_id, async (tx) => {
    const [w] = await tx.execute<{ vendor_party_id: string }>(sql`select vendor_party_id from property.work_orders where id = ${ref.work_order_id}`);
    const actor: Actor = { type: 'customer', userId: null };
    const id = await insertBillTx(tx, ref.tenant_id, { ...actor, userId: `vendor:${w!.vendor_party_id}` } as Actor, {
      vendorPartyId: w!.vendor_party_id, workOrderId: ref.work_order_id, amountMinor: input.amountMinor, invoiceNumber: input.invoiceNumber, description: input.note,
    }, 'submitted', file);
    await notifyApproversTx(tx, ref.tenant_id, { type: 'prop_approval_needed', key: `bill-in:${id}`, path: `/maintenance/${ref.work_order_id}`, what: `A vendor sent an invoice for ${usdText(input.amountMinor)}. Check it and accept it` });
    return id;
  });
}

export type BillRow = { id: string; vendor: string; vendorPartyId: string; property: string; propertyId: string; workOrderId: string | null; workOrder: string | null; invoice: string | null;
  billDate: string; dueOn: string; amount: string; markup: string; description: string; status: string; approval: string; documentId: string | null };

export function listBills(db: Db, tenantId: string, filter: { workOrderId?: string; unpaid?: boolean } = {}) {
  return run(db, tenantId, async (tx) => Array.from(await tx.execute<BillRow>(sql`
    select b.id, c.display_name as vendor, b.vendor_party_id as "vendorPartyId", p.name as property, p.id as "propertyId", b.work_order_id as "workOrderId", w.number as "workOrder",
      b.invoice_number as invoice, b.bill_date::text as "billDate", b.due_on::text as "dueOn", b.amount_minor::text as amount, b.markup_minor::text as markup, b.description, b.status,
      case when exists (select 1 from property.spend_approvals a where a.subject_type = 'bill' and a.subject_id = b.id and a.status = 'pending') then 'pending'
        when exists (select 1 from property.spend_approvals a where a.subject_type = 'bill' and a.subject_id = b.id and a.status = 'declined') then 'declined' else 'ok' end as approval,
      b.document_id as "documentId"
    from property.vendor_bills b join public.customers c on c.id = b.vendor_party_id and c.tenant_id = b.tenant_id
    join property.properties p on p.id = b.property_id and p.tenant_id = b.tenant_id
    left join property.work_orders w on w.id = b.work_order_id and w.tenant_id = b.tenant_id
    where true ${filter.workOrderId ? sql`and b.work_order_id = ${filter.workOrderId}` : sql``} ${filter.unpaid ? sql`and b.status in ('submitted','open','in_batch')` : sql``}
    order by case b.status when 'submitted' then 0 when 'open' then 1 when 'in_batch' then 2 else 3 end, b.due_on, b.created_at limit 500`)));
}

// --- paying vendors -------------------------------------------------------------------------------

export type Shortfall = { billId: string; propertyId: string; ownerPartyId: string; owner: string; shortMinor: number };

/** Why a bill cannot be paid now, or null. */
async function billBlockTx(tx: Tx, b: { id: string; work_order_id: string | null; vendor_party_id: string }) {
  const state = await approvalStateTx(tx, 'bill', b.id);
  if (state === 'pending') return 'waiting for approval';
  if (state === 'declined') return 'approval declined';
  if (b.work_order_id) {
    const wo = await approvalStateTx(tx, 'work_order', b.work_order_id);
    if (wo === 'pending') return 'the job is waiting for approval';
    if (wo === 'declined' && state !== 'approved') return 'the job was declined';
  }
  return vendorBlockTx(tx, b.vendor_party_id, 'payment');
}

/** Put together the bills that can be paid today. Bills that cannot are listed with the reason. */
export function prepareVendorPayments(db: Db, tenantId: string, actor: Actor) {
  return run(db, tenantId, async (tx) => {
    const by = member(actor);
    await lockMoneyOut(tx);
    const [open] = await tx.execute(sql`select 1 from property.vendor_payment_batches where status = 'prepared'`);
    if (open) throw new OrgError('A vendor payment batch is already waiting for approval.', 'conflict');
    const bills = await tx.execute<{ id: string; vendor_party_id: string; property_id: string; work_order_id: string | null; amount: string; markup: string; vendor: string; invoice: string | null }>(sql`
      select b.id, b.vendor_party_id, b.property_id, b.work_order_id, b.amount_minor::text as amount, b.markup_minor::text as markup, c.display_name as vendor, b.invoice_number as invoice
      from property.vendor_bills b join public.customers c on c.id = b.vendor_party_id and c.tenant_id = b.tenant_id
      where b.status = 'open' order by b.due_on, b.created_at for update of b`);
    const [batch] = await tx.execute<{ id: string }>(sql`insert into property.vendor_payment_batches (tenant_id, prepared_by) values (${tenantId}, ${by}) returning id`);
    const free = new Map<string, Map<string, number>>();
    const skipped: { billId: string; vendor: string; reason: string }[] = [];
    const shortfalls: Shortfall[] = [];
    let total = 0;
    let count = 0;
    for (const b of bills) {
      const block = await billBlockTx(tx, b);
      if (block) { skipped.push({ billId: b.id, vendor: b.vendor, reason: block }); continue; }
      if (!free.has(b.property_id)) free.set(b.property_id, await ownerFreeTx(tx, b.property_id));
      const pool = free.get(b.property_id)!;
      const shares = await sharesOf(tx, b.property_id);
      const parts = splitByShares(Number(b.amount) + Number(b.markup), 'USD', shares);
      const short = parts.filter((p) => p.amount > (pool.get(p.ownerPartyId) ?? 0));
      if (short.length) {
        for (const s of short) shortfalls.push({ billId: b.id, propertyId: b.property_id, ownerPartyId: s.ownerPartyId, owner: shares.find((x) => x.ownerPartyId === s.ownerPartyId)!.name, shortMinor: s.amount - Math.max(0, pool.get(s.ownerPartyId) ?? 0) });
        skipped.push({ billId: b.id, vendor: b.vendor, reason: `not enough owner money (${short.map((s) => shares.find((x) => x.ownerPartyId === s.ownerPartyId)!.name).join(', ')})` });
        continue;
      }
      for (const p of parts) pool.set(p.ownerPartyId, pool.get(p.ownerPartyId)! - p.amount);
      const [bank] = await tx.execute(sql`select 1 from platform.party_bank_accounts where party_id = ${b.vendor_party_id} and status = 'active' and usable_from <= now()`);
      await tx.execute(sql`insert into property.vendor_payment_items (tenant_id, batch_id, bill_id, vendor_party_id, property_id, amount_minor, markup_minor, method)
        values (${tenantId}, ${batch!.id}, ${b.id}, ${b.vendor_party_id}, ${b.property_id}, ${Number(b.amount)}, ${Number(b.markup)}, ${bank ? 'bank_transfer' : 'check'})`);
      await tx.execute(sql`update property.vendor_bills set status = 'in_batch' where id = ${b.id}`);
      total += Number(b.amount);
      count++;
    }
    await tx.execute(sql`update property.vendor_payment_batches set status = ${count ? 'prepared' : 'void'}, total_minor = ${total}, item_count = ${count} where id = ${batch!.id}`);
    await audit(tx, tenantId, actor, { type: 'vendor_payment_batch', id: batch!.id }, 'vendor_payments.prepared', { totalMinor: total, count, skipped: skipped.length });
    if (count) await notifyApproversTx(tx, tenantId, { type: 'prop_approval_needed', key: `vendorpay:${batch!.id}`, path: '/bills', skipUser: by, what: `Vendor payments of ${usdText(total)} (${count} bill${count === 1 ? '' : 's'})` });
    return { batchId: count ? batch!.id : null, totalMinor: total, count, skipped, shortfalls };
  });
}

/** The second person's approval. Each bill is recorded in the ledger; nothing is if any one fails. */
export function approveVendorPayments(db: Db, tenantId: string, actor: Actor, batchId: string) {
  return run(db, tenantId, async (tx) => {
    const by = member(actor);
    await lockMoneyOut(tx);
    const [batch] = await tx.execute<{ status: string; prepared_by: string }>(sql`select status, prepared_by from property.vendor_payment_batches where id = ${batchId} for update`);
    if (!batch || batch.status !== 'prepared') throw new OrgError('This batch is not waiting for approval.', 'conflict');
    if (batch.prepared_by === by) throw new OrgError('Someone else must approve a batch you prepared.', 'forbidden');
    const items = await tx.execute<{ id: string; bill_id: string; property_id: string; amount: string; markup: string; vendor: string; invoice: string | null; vendor_party_id: string; work_order_id: string | null }>(sql`
      select i.id, i.bill_id, i.property_id, i.amount_minor::text as amount, i.markup_minor::text as markup, c.display_name as vendor, b.invoice_number as invoice, i.vendor_party_id, b.work_order_id
      from property.vendor_payment_items i join property.vendor_bills b on b.id = i.bill_id and b.tenant_id = i.tenant_id
      join public.customers c on c.id = i.vendor_party_id and c.tenant_id = i.tenant_id where i.batch_id = ${batchId} order by i.id`);
    await tx.execute(sql`update property.vendor_payment_batches set status = 'approved', approved_by = ${by}, approved_at = now() where id = ${batchId}`);
    const trust = await trustAccounts(tx);
    const free = new Map<string, Map<string, number>>();
    for (const i of items) {
      // Rules and balances may have changed since it was prepared.
      if (await billBlockTx(tx, { id: i.bill_id, work_order_id: i.work_order_id, vendor_party_id: i.vendor_party_id })) {
        throw new OrgError('A bill in this batch can no longer be paid. Void the batch and prepare again.', 'conflict');
      }
      if (!free.has(i.property_id)) free.set(i.property_id, await ownerFreeTx(tx, i.property_id));
      const pool = free.get(i.property_id)!;
      const shares = await sharesOf(tx, i.property_id);
      const amount = Number(i.amount);
      const markup = Number(i.markup);
      const vendorParts = splitByShares(amount, 'USD', shares);
      const markupParts = splitByShares(markup, 'USD', shares);
      for (const s of shares) {
        const need = vendorParts.find((p) => p.ownerPartyId === s.ownerPartyId)!.amount + markupParts.find((p) => p.ownerPartyId === s.ownerPartyId)!.amount;
        if (need > (pool.get(s.ownerPartyId) ?? 0)) throw new OrgError('Balances changed since this batch was prepared. Void it and prepare again.', 'conflict');
        pool.set(s.ownerPartyId, pool.get(s.ownerPartyId)! - need);
      }
      const memo = `Repair: ${i.vendor}${i.invoice ? ` invoice ${i.invoice}` : ''}`.slice(0, 120);
      const dims = (owner: string) => ({ partyId: owner, subjectType: 'property', subjectId: i.property_id });
      const lines: TrustEntry['lines'] = [
        ...vendorParts.filter((p) => p.amount > 0).map((p) => ({ accountId: trust.acc['2000']!, debit: p.amount, memo, ...dims(p.ownerPartyId) })),
        ...markupParts.filter((p) => p.amount > 0).map((p) => ({ accountId: trust.acc['2000']!, debit: p.amount, memo: 'Maintenance fee', ...dims(p.ownerPartyId) })),
        { accountId: trust.acc['1000']!, credit: amount },
        ...(markup > 0 ? [{ accountId: trust.acc['2400']!, credit: markup }] : []),
      ];
      const [entryId] = await postLedgerEntriesTx(tx, [{ bookId: trust.bookId, effectiveOn: await today(tx), kind: 'vendor_payment', idempotencyKey: `vendorpay:${i.id}`, postedBy: by, lines }]);
      await tx.execute(sql`update property.vendor_payment_items set journal_entry_id = ${entryId!} where id = ${i.id}`);
      await tx.execute(sql`update property.vendor_bills set status = 'paid' where id = ${i.bill_id}`);
      if (i.work_order_id) await workOrderEventTx(tx, tenantId, i.work_order_id, 'bill', `Paid ${usdText(amount)} to ${i.vendor}`, by);
    }
    await audit(tx, tenantId, actor, { type: 'vendor_payment_batch', id: batchId }, 'vendor_payments.approved');
  });
}

export function voidVendorPayments(db: Db, tenantId: string, actor: Actor, batchId: string) {
  return run(db, tenantId, async (tx) => {
    member(actor);
    await lockMoneyOut(tx);
    const rows = await tx.execute(sql`update property.vendor_payment_batches set status = 'void' where id = ${batchId} and status = 'prepared' returning id`);
    if (!rows.length) throw new OrgError('Only a batch waiting for approval can be voided.', 'conflict');
    await tx.execute(sql`update property.vendor_bills set status = 'open' where id in (select bill_id from property.vendor_payment_items where batch_id = ${batchId}) and status = 'in_batch'`);
    await audit(tx, tenantId, actor, { type: 'vendor_payment_batch', id: batchId }, 'vendor_payments.voided');
  });
}

/** The checks are written or the transfers sent. Check numbers or bank references can be recorded. */
export function markVendorPaymentsSent(db: Db, tenantId: string, actor: Actor, batchId: string, references: Record<string, string> = {}) {
  return run(db, tenantId, async (tx) => {
    const by = member(actor);
    const rows = await tx.execute(sql`update property.vendor_payment_batches set status = 'sent', sent_by = ${by}, sent_at = now() where id = ${batchId} and status = 'approved' returning id`);
    if (!rows.length) throw new OrgError('Only an approved batch can be marked sent.', 'conflict');
    for (const [itemId, ref] of Object.entries(references)) {
      if (ref.trim()) await tx.execute(sql`update property.vendor_payment_items set reference = ${ref.trim().slice(0, 60)} where id = ${itemId} and batch_id = ${batchId}`);
    }
    await audit(tx, tenantId, actor, { type: 'vendor_payment_batch', id: batchId }, 'vendor_payments.sent');
  });
}

export type VendorBatchRow = { id: string; status: string; total: string; count: number; preparedBy: string; preparedByName: string; preparedAt: string;
  lines: { itemId: string; vendor: string; property: string; amount: number; markup: number; method: string; reference: string | null; back: boolean }[] };

export function listVendorBatches(db: Db, tenantId: string) {
  return run(db, tenantId, async (tx) => Array.from(await tx.execute<VendorBatchRow>(sql`
    select b.id, b.status, b.total_minor::text as total, b.item_count as count, b.prepared_by as "preparedBy", coalesce(u.name, 'someone') as "preparedByName",
      to_char(b.prepared_at, 'YYYY-MM-DD HH24:MI') as "preparedAt",
      coalesce((select json_agg(json_build_object('itemId', i.id, 'vendor', c.display_name, 'property', p.name, 'amount', i.amount_minor, 'markup', i.markup_minor, 'method', i.method, 'reference', i.reference, 'back', exists (select 1 from property.money_out_returns m where m.kind = 'vendor' and m.item_id = i.id)) order by c.display_name)
        from property.vendor_payment_items i join public.customers c on c.id = i.vendor_party_id and c.tenant_id = i.tenant_id
        join property.properties p on p.id = i.property_id and p.tenant_id = i.tenant_id where i.batch_id = b.id), '[]') as lines
    from property.vendor_payment_batches b left join public.users u on u.id = b.prepared_by where b.status <> 'void' order by b.prepared_at desc limit 30`)));
}

// --- owner contributions --------------------------------------------------------------------------

const askSchema = z.object({
  propertyId: z.uuid(), ownerPartyId: z.uuid().nullish(), amountMinor: z.number().int().positive('Enter the amount.').max(100_000_000, 'Up to $1,000,000.'),
  reason: z.string().trim().min(3, 'Say what the money is for.').max(300), workOrderId: z.uuid().nullish(),
  /** The repair reserve: shown with the refund promise, and can be returned when the home was not rented. */
  isReserve: z.boolean().default(false),
});

/** Ask the owner (or every owner, by share) to add money. Returns the request ids. */
export function requestOwnerContribution(db: Db, tenantId: string, actor: Actor, input: z.input<typeof askSchema>) {
  return run(db, tenantId, async (tx) => {
    const by = member(actor);
    const a = askSchema.parse(input);
    // Signing asks for the reserve by itself: the same request again would bill the owner twice.
    const [open] = a.workOrderId ? [] : await tx.execute<{ reason: string }>(sql`select min(reason) as reason from property.owner_contributions
      where property_id = ${a.propertyId} and status = 'requested' and work_order_id is null and (${a.ownerPartyId ?? null}::uuid is null or owner_party_id = ${a.ownerPartyId ?? null}::uuid)
      group by requested_at having sum(amount_minor) = ${a.amountMinor} limit 1`);
    if (open) throw new OrgError(`The owner was already asked for ${usdText(a.amountMinor)} (${open.reason}) and has not paid yet. Cancel that request first if you want a new one.`, 'conflict');
    return requestOwnerContributionTx(tx, tenantId, actor, by, input);
  });
}

/** `by` is the team member, or "system" when a signed agreement asks for the repair reserve. */
export async function requestOwnerContributionTx(tx: Tx, tenantId: string, actor: Actor, by: string, input: z.input<typeof askSchema>) {
    const a = askSchema.parse(input);
    const shares = await sharesOf(tx, a.propertyId);
    if (!shares.length) throw new OrgError('This property has no owner.', 'invalid');
    const parts = a.ownerPartyId ? [{ ownerPartyId: a.ownerPartyId, amount: a.amountMinor }] : splitByShares(a.amountMinor, 'USD', shares);
    if (a.ownerPartyId && !shares.some((s) => s.ownerPartyId === a.ownerPartyId)) throw new OrgError('That person does not own this property.', 'invalid');
    const ids: string[] = [];
    for (const part of parts.filter((x) => x.amount > 0)) {
      const [row] = await tx.execute<{ id: string }>(sql`insert into property.owner_contributions (tenant_id, property_id, owner_party_id, amount_minor, reason, work_order_id, is_reserve, requested_by)
        values (${tenantId}, ${a.propertyId}, ${part.ownerPartyId}, ${part.amount}, ${a.reason}, ${a.workOrderId ?? null}, ${a.isReserve}, ${by}) returning id`);
      ids.push(row!.id);
      await sendPayRequestTx(tx, tenantId, row!.id, `contribution:${row!.id}`);
      await audit(tx, tenantId, actor, { type: 'owner_contribution', id: row!.id }, 'contribution.requested', { amountMinor: part.amount });
    }
    if (a.workOrderId) await workOrderEventTx(tx, tenantId, a.workOrderId, 'note', `Asked the owner to add ${usdText(a.amountMinor)}`, by);
    return ids;
}

const CLEARED_METHODS = new Set(['transfer_in']);

/** Record money an owner sent. A check is held until it clears; a bank transfer counts at once. */
export function recordOwnerContribution(db: Db, tenantId: string, actor: Actor, id: string, input: { amountMinor: number; method: string }) {
  return run(db, tenantId, async (tx) => {
    const by = member(actor);
    const amount = z.number().int().positive().parse(input.amountMinor);
    const method = z.enum(['check', 'transfer_in', 'ach', 'money_order', 'cashiers_check']).parse(input.method);
    const [c] = await tx.execute<{ property_id: string; owner_party_id: string; status: string; amount: string; reason: string; work_order_id: string | null; is_reserve: boolean; tries: number }>(sql`select property_id, owner_party_id, status, amount_minor::text as amount, reason, work_order_id, is_reserve,
      (select count(*)::int from platform.journal_entries e where e.idempotency_key = ${`contribution:${id}`} or e.idempotency_key like ${`contribution:${id}:again:%`}) as tries from property.owner_contributions where id = ${id} for update`);
    if (!c || c.status !== 'requested') throw new OrgError('This request is not open.', 'conflict');
    const trust = await trustAccounts(tx);
    const cleared = CLEARED_METHODS.has(method);
    const dims = { partyId: c.owner_party_id, subjectType: 'property', subjectId: c.property_id };
    const days = await settingTx(tx, P.clearingDays, c.property_id);
    const [entryId] = await postLedgerEntriesTx(tx, [{
      bookId: trust.bookId, effectiveOn: await today(tx), kind: 'owner_contribution', idempotencyKey: c.tries ? `contribution:${id}:again:${c.tries}` : `contribution:${id}`, postedBy: by,
      lines: [{ accountId: trust.acc['1000']!, debit: amount }, { accountId: trust.acc['2000']!, credit: amount, memo: 'Owner contribution', ...dims }],
      holds: cleared ? [] : [{ accountId: trust.acc['2000']!, amountMinor: amount, reason: 'uncleared_receipt', releaseAt: new Date(Date.now() + days * 86_400_000).toISOString(), ...dims }],
    }]);
    await tx.execute(sql`update property.owner_contributions set status = 'received', received_minor = ${amount}, received_method = ${method}, received_by = ${by}, received_at = now(),
      journal_entry_id = ${entryId!}, cleared = ${cleared} where id = ${id}`);
    await audit(tx, tenantId, actor, { type: 'owner_contribution', id }, 'contribution.received', { amountMinor: amount, method });
    // Less than was asked: the rest is still owed, so it stays on the list instead of being forgotten.
    const rest = Number(c.amount) - amount;
    if (rest > 0) await requestOwnerContributionTx(tx, tenantId, actor, by, { propertyId: c.property_id, ownerPartyId: c.owner_party_id, amountMinor: rest, reason: c.reason.startsWith('Rest of: ') ? c.reason : `Rest of: ${c.reason}`.slice(0, 300), workOrderId: c.work_order_id, isReserve: c.is_reserve });
    return { rest: Math.max(0, rest) };
  });
}

/** The owner's check cleared: the money can now be spent. */
export function clearOwnerContribution(db: Db, tenantId: string, actor: Actor, id: string) {
  return run(db, tenantId, async (tx) => {
    member(actor);
    const [c] = await tx.execute<{ journal_entry_id: string | null; cleared: boolean; status: string }>(sql`select journal_entry_id, cleared, status from property.owner_contributions where id = ${id} for update`);
    if (!c || c.status !== 'received' || c.cleared) throw new OrgError('Nothing to clear.', 'conflict');
    const [online] = await tx.execute(sql`select 1 from property.owner_payments where journal_entry_id = ${c.journal_entry_id}`);
    if (online) throw new OrgError('This was paid online: it clears by itself when the bank confirms it.', 'invalid');
    await tx.execute(sql`select platform.release_hold(h.id, 'cleared') from platform.fund_holds h where h.source_entry_id = ${c.journal_entry_id} and h.released_at is null`);
    await tx.execute(sql`update property.owner_contributions set cleared = true where id = ${id}`);
    await audit(tx, tenantId, actor, { type: 'owner_contribution', id }, 'contribution.cleared');
  });
}

export function cancelOwnerContribution(db: Db, tenantId: string, actor: Actor, id: string) {
  return run(db, tenantId, async (tx) => {
    member(actor);
    const rows = await tx.execute(sql`update property.owner_contributions set status = 'cancelled' where id = ${id} and status = 'requested' returning id`);
    if (!rows[0]) throw new OrgError('Only an open request can be cancelled.', 'conflict');
    await audit(tx, tenantId, actor, { type: 'owner_contribution', id }, 'contribution.cancelled');
  });
}

export type ContributionRow = { id: string; property: string; owner: string; amount: string; reason: string; status: string; requestedAt: string; received: string | null; method: string | null; cleared: boolean; online: boolean; reserve: boolean; returning: boolean; canReturn: boolean; /** The owner's money still held for this home: the reserve less what was spent. */ left: string; link: string | null };

export function listOwnerContributions(db: Db, tenantId: string) {
  return run(db, tenantId, async (tx) => {
    const list = Array.from(await tx.execute<ContributionRow>(sql`
    select o.id, p.name as property, c.display_name as owner, o.amount_minor::text as amount, o.reason, o.status, o.requested_at::text as "requestedAt",
      o.received_minor::text as received, o.received_method as method, o.cleared,
      exists (select 1 from property.owner_payments x where x.tenant_id = o.tenant_id and x.journal_entry_id = o.journal_entry_id) as online,
      o.is_reserve as reserve, o.return_requested_at is not null as returning,
      o.is_reserve and o.cleared and o.return_requested_at is null and not exists (select 1 from property.leases l where l.property_id = o.property_id and l.tenant_id = o.tenant_id and l.status in ('active', 'ended')) as "canReturn", null as link,
      coalesce((select sum(j.credit_minor - j.debit_minor) from platform.journal_lines j join platform.ledger_accounts a on a.tenant_id = j.tenant_id and a.id = j.account_id and a.code = '2000'
        where j.tenant_id = o.tenant_id and j.subject_type = 'property' and j.subject_id = o.property_id and j.party_id = o.owner_party_id), 0)::text as "left"
    from property.owner_contributions o join property.properties p on p.id = o.property_id and p.tenant_id = o.tenant_id
    join public.customers c on c.id = o.owner_party_id and c.tenant_id = o.tenant_id
    where o.status <> 'cancelled' order by (o.status = 'requested' or not o.cleared) desc, o.requested_at desc limit 200`));
    // The payment link, to send by text as well: only while there is something to pay.
    for (const c of list) if (c.status === 'requested') c.link = await payLinkTx(tx, tenantId, c.id);
    return list;
  });
}

/** The vendor adds a photo (before, after) through the job link. The owner can see repair photos. */
export async function vendorAddPhoto(db: Db, token: string, file: UploadedFile) {
  const ref = await jobTokenRef(db, token);
  if (!ref) throw new OrgError('This link no longer works.', 'not_found');
  return run(db, ref.tenant_id, async (tx) => {
    const [w] = await tx.execute<{ vendor_party_id: string }>(sql`select vendor_party_id from property.work_orders where id = ${ref.work_order_id}`);
    const by = `vendor:${w!.vendor_party_id}`;
    const id = await uploadDocumentTx(tx, ref.tenant_id, { type: 'customer', userId: by }, { subjectType: 'work_order', subjectId: ref.work_order_id, kind: 'photo', shareOwner: true }, file);
    await workOrderEventTx(tx, ref.tenant_id, ref.work_order_id, 'vendor', 'Vendor added a photo', by);
    return id;
  });
}
