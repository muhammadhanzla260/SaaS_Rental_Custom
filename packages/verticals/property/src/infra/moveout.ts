/**
 * Move-out and the security deposit: the lease ends, deductions are listed, and a second person
 * approves. Approval moves what is kept to the owner and records the refund leaving trust.
 */
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { postLedgerEntriesTx, type TrustEntry } from '../books/trust-ledger';
import type { Db, Tx } from '../db';
import { audit, OrgError, type Actor } from '@rental/platform';
import { splitByShares } from '../domain/money-rules';
import { P } from '../domain/settings';
import { settingTx } from './config';
import { lockLease } from './rent';
import { run, today } from './run';
import { lockMoneyOut } from './locks';
import { notifyApproversTx, usdText } from './notices';
import { createChecklistTx } from './onboarding';
import { resendDepositTx } from './money-out-returns';

const rows = async <T extends Record<string, unknown>>(tx: Tx, q: ReturnType<typeof sql>) => Array.from(await tx.execute<T>(q)) as T[];

function member(actor: Actor): string {
  if (actor.type !== 'user' || !actor.userId) throw new OrgError('A team member must do this.', 'forbidden');
  return actor.userId;
}

async function depositAccounts(tx: Tx) {
  const r = await rows<{ book_id: string; id: string; code: string }>(tx, sql`
    select a.book_id, a.id, a.code from platform.ledger_accounts a join platform.books b on b.id = a.book_id and b.tenant_id = a.tenant_id and b.kind = 'trust'`);
  if (!r[0]) throw new OrgError('Set up the trust account first.', 'invalid');
  return { bookId: r[0].book_id, acc: Object.fromEntries(r.map((x) => [x.code, x.id])) as Record<string, string> };
}

const heldFor = async (tx: Tx, leaseId: string) => Number((await rows<{ n: string }>(tx, sql`
  select coalesce(sum(b.balance_minor), 0)::text as n from platform.ledger_balances b
  join platform.ledger_accounts a on a.id = b.account_id and a.tenant_id = b.tenant_id and a.code = '2100'
  where b.subject_id = ${leaseId}`))[0]!.n);

export function recordMoveOut(db: Db, tenantId: string, actor: Actor, input: { leaseId: string; surrenderedOn: string; forwardingAddress?: string }) {
  const on = z.iso.date('Pick the move-out date.').parse(input.surrenderedOn);
  return run(db, tenantId, async (tx) => {
    member(actor);
    const lease = await lockLease(tx, input.leaseId);
    if (on > (await today(tx))) throw new OrgError('The move-out date cannot be in the future.', 'invalid');
    const [l] = await rows<{ status: string; starts: string }>(tx, sql`select status, lower(occupancy)::text as starts from property.leases where id = ${lease.id}`);
    if (l!.status !== 'active') throw new OrgError('This lease has already ended.', 'conflict');
    if (on <= l!.starts) throw new OrgError('The move-out date is before the lease started.', 'invalid');
    const days = await settingTx(tx, P.depositRefundDays, lease.property_id);
    await tx.execute(sql`update property.leases set status = 'ended', occupancy = daterange(lower(occupancy), ${on}::date) where id = ${lease.id}`);
    await tx.execute(sql`insert into property.deposit_dispositions (tenant_id, lease_id, surrendered_on, due_on, forwarding_address)
      values (${tenantId}, ${lease.id}, ${on}, ${on}::date + ${days}::int, ${input.forwardingAddress?.trim().slice(0, 300) || null})`);
    // The home goes into turnover: it cannot be re-listed until the turnover checklist is approved.
    const [u] = await rows<{ unit_id: string; name: string }>(tx, sql`select l.unit_id, p.name || ' · ' || u.label as name from property.leases l
      join property.units u on u.id = l.unit_id and u.tenant_id = l.tenant_id join property.properties p on p.id = l.property_id and p.tenant_id = l.tenant_id where l.id = ${lease.id}`);
    if (u) await createChecklistTx(tx, tenantId, member(actor), { kind: 'turnover', subjectType: 'unit', subjectId: u.unit_id, title: `Turnover: ${u.name}` });
    await audit(tx, tenantId, actor, { type: 'lease', id: lease.id }, 'lease.moved_out', { surrenderedOn: on });
  });
}

export const DEDUCTION_CATEGORIES = ['damage', 'cleaning', 'unpaid_rent', 'unpaid_utilities', 'rekey', 'other'] as const;
export const DEDUCTION_LABELS: Record<(typeof DEDUCTION_CATEGORIES)[number], string> = { damage: 'Damage beyond normal wear', cleaning: 'Cleaning beyond normal', unpaid_rent: 'Unpaid rent or fees', unpaid_utilities: 'Unpaid utilities', rekey: 'Rekey (lease allows)', other: 'Other' };
/**
 * Texas Property Code 92.104: no deduction for normal wear and tear; damage and charges are itemised.
 * Damage and cleaning need the person preparing to confirm it is beyond normal wear. Every deduction
 * needs evidence (a photo, invoice or bill uploaded to the lease) except unpaid rent, which is checked
 * against what the lease's own ledger says is still owed (QA JG-G-01).
 */
const deductionSchema = z.object({
  description: z.string().trim().min(3, 'Describe each deduction.').max(200),
  amountMinor: z.number().int().positive(),
  category: z.enum(DEDUCTION_CATEGORIES).default('other'),
  area: z.string().trim().max(80).nullish(),
  beyondWear: z.boolean().default(false),
  documentId: z.uuid().nullish(),
}).superRefine((d, ctx) => {
  if ((d.category === 'damage' || d.category === 'cleaning') && !d.beyondWear) ctx.addIssue({ code: 'custom', message: `"${d.description}": confirm it is beyond normal wear and tear, or remove it.` });
  if (d.category !== 'unpaid_rent' && !d.documentId) ctx.addIssue({ code: 'custom', message: `"${d.description}": attach a photo or invoice (upload it to the lease's documents first).` });
});

/** One person lists the deductions (none is fine: the whole deposit goes back). */
export function prepareDisposition(db: Db, tenantId: string, actor: Actor, id: string, deductions: z.input<typeof deductionSchema>[]) {
  return run(db, tenantId, async (tx) => {
    const parsed = z.array(deductionSchema).max(30).safeParse(deductions);
    if (!parsed.success) throw new OrgError(parsed.error.issues[0]?.message ?? "Check the deductions.", "invalid");
    const lines = parsed.data;
    const by = member(actor);
    const [d] = await rows<{ lease_id: string; status: string }>(tx, sql`select lease_id, status from property.deposit_dispositions where id = ${id} for update`);
    if (!d || d.status === 'approved') throw new OrgError('This deposit can no longer be changed.', 'conflict');
    for (const l of lines.filter((x) => x.documentId)) {
      const [doc] = await rows<{ id: string }>(tx, sql`select id from property.documents where id = ${l.documentId!} and removed_at is null and subject_type = 'lease' and subject_id = ${d.lease_id}`);
      if (!doc) throw new OrgError(`"${l.description}": the evidence must be a document on this lease.`, 'invalid');
    }
    const unpaid = lines.filter((l) => l.category === 'unpaid_rent').reduce((s, l) => s + l.amountMinor, 0);
    if (unpaid) {
      const [o] = await rows<{ n: string }>(tx, sql`select (coalesce((select sum(c.amount_minor) from property.charges c where c.lease_id = ${d.lease_id} and c.code <> 'deposit'), 0)
        - coalesce((select sum(a.amount_minor) from property.allocations a join property.charges c on c.id = a.charge_id and c.tenant_id = a.tenant_id
                    where c.lease_id = ${d.lease_id} and c.code <> 'deposit' and a.reversed_at is null), 0))::text as n`);
      if (unpaid > Number(o!.n)) throw new OrgError(`Unpaid rent and fees on this lease come to ${usdText(Math.max(0, Number(o!.n)))}: the deduction cannot be more than that.`, 'invalid');
    }
    const held = await heldFor(tx, d.lease_id);
    const total = lines.reduce((s, l) => s + l.amountMinor, 0);
    const applied = Math.min(total, held);
    await tx.execute(sql`update property.deposit_dispositions set status = 'prepared', held_minor = ${held}, applied_minor = ${applied},
      refund_minor = ${held - applied}, balance_due_minor = ${total - applied}, lines = ${JSON.stringify(lines)}::text::jsonb, prepared_by = ${by} where id = ${id}`);
    await audit(tx, tenantId, actor, { type: 'deposit', id }, 'deposit.prepared', { heldMinor: held, appliedMinor: applied });
    await notifyApproversTx(tx, tenantId, { type: 'prop_approval_needed', key: `deposit:${id}`, path: '/move-out', skipUser: by, what: `A deposit refund of ${usdText(held - applied)}` });
    return { held, applied, refund: held - applied, balanceDue: total - applied };
  });
}

export function approveDisposition(db: Db, tenantId: string, actor: Actor, id: string) {
  return run(db, tenantId, async (tx) => {
    const by = member(actor);
    await lockMoneyOut(tx);
    const [d] = await rows<{ lease_id: string; status: string; held: string; applied: string; refund: string; prepared_by: string; property_id: string; tenant_party_id: string; ended: string }>(tx, sql`
      select d.lease_id, d.status, d.held_minor::text as held, d.applied_minor::text as applied, d.refund_minor::text as refund, d.prepared_by,
        l.property_id, l.tenant_party_id, d.surrendered_on::text as ended
      from property.deposit_dispositions d join property.leases l on l.id = d.lease_id and l.tenant_id = d.tenant_id where d.id = ${id} for update of d`);
    if (!d || d.status !== 'prepared') throw new OrgError('This is not waiting for approval.', 'conflict');
    if (d.prepared_by === by) throw new OrgError('Someone else must approve what you prepared.', 'forbidden');
    const [pos] = await rows<{ p: string | null }>(tx, sql`select possession_confirmed_at::text as p from property.deposit_dispositions where id = ${id}`);
    if (!pos?.p) throw new OrgError('Record the keys returned and confirm possession first.', 'invalid');
    const held = Number(d.held);
    if ((await heldFor(tx, d.lease_id)) !== held) throw new OrgError('The deposit held has changed. Prepare it again.', 'conflict');
    await tx.execute(sql`update property.deposit_dispositions set status = 'approved', approved_by = ${by}, approved_at = now() where id = ${id}`);
    if (held) {
      const book = await depositAccounts(tx);
      const lines: TrustEntry['lines'] = [{ accountId: book.acc['2100']!, debit: held, partyId: d.tenant_party_id, subjectType: 'lease', subjectId: d.lease_id }];
      if (Number(d.applied)) {
        const owners = await rows<{ owner: string; share: number }>(tx, sql`
          select s.owner_party_id as owner, s.share_bp as share from property.ownership_shares s
          join property.ownership_sets o on o.id = s.ownership_set_id and o.tenant_id = s.tenant_id
          where o.property_id = ${d.property_id} and o.effective @> ${d.ended}::date order by s.owner_party_id`);
        if (!owners.length) throw new OrgError('This property had no owner on the move-out date.', 'invalid');
        for (const part of splitByShares(Number(d.applied), 'USD', owners.map((o) => ({ ownerPartyId: o.owner, shareBp: o.share })))) {
          if (part.amount) lines.push({ accountId: book.acc['2000']!, credit: part.amount, partyId: part.ownerPartyId, subjectType: 'property', subjectId: d.property_id, memo: 'Deposit deduction' });
        }
      }
      if (Number(d.refund)) lines.push({ accountId: book.acc['1000']!, credit: Number(d.refund) });
      // The database refuses this if the deposit has not cleared.
      const [entryId] = await postLedgerEntriesTx(tx, [{ bookId: book.bookId, effectiveOn: await today(tx), kind: 'deposit_disposition', idempotencyKey: `deposit:${id}`, postedBy: by, lines }]);
      await tx.execute(sql`update property.deposit_dispositions set journal_entry_id = ${entryId!} where id = ${id}`);
    }
    await audit(tx, tenantId, actor, { type: 'deposit', id }, 'deposit.approved');
  });
}

export function markRefundSent(db: Db, tenantId: string, actor: Actor, id: string) {
  return run(db, tenantId, async (tx) => {
    const by = member(actor);
    await lockMoneyOut(tx);
    await resendDepositTx(tx, by, id);
    const r = await rows(tx, sql`update property.deposit_dispositions set sent_at = now() where id = ${id} and status = 'approved' and sent_at is null returning id`);
    if (!r.length) throw new OrgError('Only an approved, unsent itemisation can be marked sent.', 'conflict');
    await audit(tx, tenantId, actor, { type: 'deposit', id }, 'deposit.sent');
  });
}

export type MoveOutRow = {
  id: string; lease: string; tenant: string; property: string; surrenderedOn: string; dueOn: string; overdue: boolean; address: string | null;
  status: 'open' | 'prepared' | 'approved'; held: string; heldNow: string; applied: string; refund: string; balanceDue: string;
  lines: { description: string; amountMinor: number; category?: string; area?: string | null; beyondWear?: boolean; documentId?: string | null }[]; preparedBy: string | null; sent: boolean;
  leaseId: string; keysReturned: number | null; keysReturnedOn: string | null; possession: string | null; turnoverId: string | null;
  /** The refund came back and must be sent again; not by the person who recorded that. */
  cameBack: string | null; cameBackBy: string | null;
};

export function listMoveOuts(db: Db, tenantId: string) {
  return run(db, tenantId, (tx) => rows<MoveOutRow>(tx, sql`
    select d.id, l.number as lease, c.display_name as tenant, p.name as property, d.surrendered_on::text as "surrenderedOn", d.due_on::text as "dueOn",
      (d.due_on < current_date and d.sent_at is null) as overdue, d.forwarding_address as address, d.status,
      d.lease_id as "leaseId", d.keys_returned as "keysReturned", d.keys_returned_on::text as "keysReturnedOn", d.possession_confirmed_at::date::text as possession,
      (select ck.id from property.checklists ck where ck.kind = 'turnover' and ck.subject_id = l.unit_id order by ck.created_at desc limit 1) as "turnoverId",
      d.held_minor::text as held, d.applied_minor::text as applied, d.refund_minor::text as refund, d.balance_due_minor::text as "balanceDue",
      d.lines, d.prepared_by as "preparedBy", d.sent_at is not null as sent,
      (select m.note from property.money_out_returns m where m.kind = 'deposit' and m.item_id = d.id and m.resent_at is null) as "cameBack",
      (select m.returned_by from property.money_out_returns m where m.kind = 'deposit' and m.item_id = d.id and m.resent_at is null) as "cameBackBy",
      coalesce((select sum(b.balance_minor) from platform.ledger_balances b join platform.ledger_accounts a on a.id = b.account_id and a.code = '2100'
        where b.subject_id = l.id::text), 0)::text as "heldNow"
    from property.deposit_dispositions d
    join property.leases l on l.id = d.lease_id and l.tenant_id = d.tenant_id
    join property.properties p on p.id = l.property_id and p.tenant_id = l.tenant_id
    join public.customers c on c.id = l.tenant_party_id and c.tenant_id = l.tenant_id
    order by (d.sent_at is not null), d.due_on limit 200`));
}

const keysSchema = z.object({ keys: z.number().int().min(0).max(100), returnedOn: z.iso.date('Enter the date the keys came back.'), note: z.string().trim().max(500).optional() });

/** Keys and remotes back, and possession of the home confirmed (needed before the refund is approved). */
export function recordKeysAndPossession(db: Db, tenantId: string, actor: Actor, id: string, input: z.input<typeof keysSchema>) {
  const k = keysSchema.parse(input);
  return run(db, tenantId, async (tx) => {
    const by = member(actor);
    if (k.returnedOn > (await today(tx))) throw new OrgError('The date cannot be in the future.', 'invalid');
    const [d] = await rows<{ surrendered: string; status: string }>(tx, sql`select surrendered_on::text as surrendered, status from property.deposit_dispositions where id = ${z.uuid().parse(id)} for update`);
    if (!d) throw new OrgError('Not found.', 'not_found');
    if (d.status === 'approved') throw new OrgError('The refund is already approved; keys and possession can no longer change.', 'conflict');
    if (k.returnedOn < d.surrendered) throw new OrgError(`The keys cannot come back before the move-out date (${d.surrendered}).`, 'invalid');
    await tx.execute(sql`update property.deposit_dispositions set keys_returned = ${k.keys}, keys_returned_on = ${k.returnedOn}, possession_confirmed_at = now(), possession_by = ${by},
      possession_note = ${k.note || null} where id = ${id}`);
    await audit(tx, tenantId, actor, { type: 'deposit', id }, 'deposit.possession', { keys: k.keys });
  });
}
