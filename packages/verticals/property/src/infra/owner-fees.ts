/**
 * Fees an owner owes the broker beyond the monthly percentage: placement, renewal, or one a person adds.
 * A fee is recorded when it is earned and taken from the owner's cleared money in trust as soon as it is
 * there, split by ownership share and never more than an owner has. What is still owed shows as open.
 */
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { postLedgerEntriesTx } from '../books/trust-ledger';
import type { Db, Tx } from '../db';
import { audit, OrgError, type Actor } from '@rental/platform';
import { splitByShares } from '../domain/money-rules';
import { run, today } from './run';
import { lockMoneyIn } from './locks';

export type OwnerFeeKind = 'placement' | 'renewal' | 'other';
const MEMO: Record<OwnerFeeKind, string> = { placement: 'Placement fee', renewal: 'Renewal fee', other: 'Owner fee' };
const who = (a: Actor) => a.userId ?? a.type;

/** Record a fee the owner owes. The same source never makes two fees. Returns the fee id, or null. */
export async function insertOwnerFeeTx(tx: Tx, tenantId: string, actor: Actor, f: { propertyId: string; leaseId?: string | null; kind: OwnerFeeKind; description: string; amountMinor: number; sourceKey: string }) {
  if (f.amountMinor <= 0) return null;
  const [row] = await tx.execute<{ id: string }>(sql`insert into property.owner_fees (tenant_id, property_id, lease_id, kind, description, amount_minor, source_key, created_by)
    values (${tenantId}, ${f.propertyId}, ${f.leaseId ?? null}, ${f.kind}, ${f.description}, ${f.amountMinor}, ${f.sourceKey}, ${who(actor)})
    on conflict (tenant_id, source_key) do nothing returning id`);
  if (row) await audit(tx, tenantId, actor, { type: 'property', id: f.propertyId }, 'owner_fee.added', { kind: f.kind, amountMinor: f.amountMinor, feeId: row.id });
  return row?.id ?? null;
}

/**
 * Take open fees from owners' cleared money, oldest first. Each owner pays their share of each fee and
 * no more; an owner without money yet pays later. Returns the amount taken.
 */
export async function collectOwnerFeesTx(tx: Tx, tenantId: string, actor: Actor, propertyId?: string): Promise<number> {
  // Shared money lock: a payout (exclusive) never runs while a fee is being taken; two clearings taking
  // fees at once wait on the fee rows (for update) and the owner balance rows, never on each other's lock.
  await lockMoneyIn(tx);
  const fees = await tx.execute<{ id: string; property_id: string; kind: OwnerFeeKind; amount_minor: string; collected_minor: string }>(sql`
    select id, property_id, kind, amount_minor::text, collected_minor::text from property.owner_fees
    where status = 'open' ${propertyId ? sql`and property_id = ${propertyId}` : sql``} order by created_at, id for update`);
  if (!fees.length) return 0;
  const accounts = await tx.execute<{ book_id: string; id: string; code: string }>(sql`
    select a.book_id, a.id, a.code from platform.ledger_accounts a join platform.books b on b.id = a.book_id and b.tenant_id = a.tenant_id
    where b.kind = 'trust' and b.status = 'active'`);
  if (!accounts[0]) return 0;
  const acc = Object.fromEntries(Array.from(accounts, (r) => [r.code, r.id])) as Record<string, string>;
  const bookId = accounts[0].book_id;
  let total = 0;
  for (const fee of fees) {
    // Re-read under the lock: another transaction may have collected it meanwhile.
    const [now] = await tx.execute<{ collected: string; status: string }>(sql`select collected_minor::text as collected, status from property.owner_fees where id = ${fee.id} for update`);
    if (!now || now.status !== 'open') continue;
    const owners = await tx.execute<{ owner: string; share: number; free: string; paid: string }>(sql`
      select s.owner_party_id as owner, s.share_bp as share,
        (coalesce((select sum(b.balance_minor) from platform.ledger_balances b where b.account_id = ${acc['2000']!} and b.dim_key = 'p:' || s.owner_party_id || '|s:property:' || ${fee.property_id}), 0)
          - coalesce((select sum(h.amount_minor) from platform.fund_holds h where h.released_at is null and h.account_id = ${acc['2000']!} and h.dim_key = 'p:' || s.owner_party_id || '|s:property:' || ${fee.property_id}), 0))::text as free,
        coalesce((select sum(j.debit_minor - j.credit_minor) from platform.journal_lines j
          join platform.journal_entries e on e.id = j.entry_id and e.tenant_id = j.tenant_id
          where e.idempotency_key like ${'owner-fee:' + fee.id + ':%'} and j.account_id = ${acc['2000']!} and j.party_id = s.owner_party_id), 0)::text as paid
      from property.ownership_shares s join property.ownership_sets o on o.id = s.ownership_set_id and o.tenant_id = s.tenant_id
      where o.property_id = ${fee.property_id} and o.effective @> current_date order by s.owner_party_id`);
    const list = Array.from(owners);
    if (!list.length) continue;
    const parts = splitByShares(Number(fee.amount_minor), 'USD', list.map((o) => ({ ownerPartyId: o.owner, shareBp: o.share })));
    const takes = parts.map((p) => {
      const o = list.find((x) => x.owner === p.ownerPartyId)!;
      return { owner: p.ownerPartyId, amount: Math.max(0, Math.min(p.amount - Number(o.paid), Number(o.free))) };
    }).filter((t) => t.amount > 0);
    const taken = Math.min(takes.reduce((s, t) => s + t.amount, 0), Number(fee.amount_minor) - Number(now.collected));
    if (taken <= 0) continue;
    await postLedgerEntriesTx(tx, [{
      bookId, effectiveOn: await today(tx), kind: 'fee', idempotencyKey: `owner-fee:${fee.id}:${now.collected}`, postedBy: who(actor),
      lines: [
        ...takes.map((t) => ({ accountId: acc['2000']!, debit: t.amount, partyId: t.owner, subjectType: 'property', subjectId: fee.property_id, memo: MEMO[fee.kind] })),
        { accountId: acc['2400']!, credit: taken },
      ],
    }]);
    const collected = Number(now.collected) + taken;
    await tx.execute(sql`update property.owner_fees set collected_minor = ${collected},
      status = case when ${collected} = amount_minor then 'collected' else 'open' end where id = ${fee.id}`);
    total += taken;
  }
  if (total) await audit(tx, tenantId, actor, { type: 'book', id: bookId }, 'owner_fees.collected', { amountMinor: total, propertyId: propertyId ?? null });
  return total;
}

export const collectOwnerFees = (db: Db, tenantId: string, actor: Actor) => run(db, tenantId, (tx) => collectOwnerFeesTx(tx, tenantId, actor));

const addSchema = z.object({ propertyId: z.uuid(), description: z.string().trim().min(1).max(200), amountMinor: z.number().int().positive().max(100_000_000) });

/** A person adds a one-off fee for an owner, for example an inspection. */
export function addOwnerFee(db: Db, tenantId: string, actor: Actor, input: z.input<typeof addSchema>) {
  const f = addSchema.parse(input);
  return run(db, tenantId, async (tx) => {
    if (actor.type !== 'user' || !actor.userId) throw new OrgError('A team member must do this.', 'forbidden');
    const [p] = await tx.execute(sql`select 1 from property.properties where id = ${f.propertyId}`);
    if (!p) throw new OrgError('Property not found.', 'not_found');
    const id = await insertOwnerFeeTx(tx, tenantId, actor, { ...f, kind: 'other', sourceKey: `manual:${randomUUID()}` });
    await collectOwnerFeesTx(tx, tenantId, actor, f.propertyId);
    return id;
  });
}

/** Forgive what is left of a fee. What was already collected stays collected. */
export function waiveOwnerFee(db: Db, tenantId: string, actor: Actor, id: string, reason: string) {
  return run(db, tenantId, async (tx) => {
    const why = z.string().trim().min(3).max(300).parse(reason);
    if (actor.type !== 'user' || !actor.userId) throw new OrgError('A team member must do this.', 'forbidden');
    const rows = await tx.execute<{ property_id: string }>(sql`update property.owner_fees set status = 'waived', waived_by = ${actor.userId}, waived_at = now(), waive_reason = ${why}
      where id = ${id} and status = 'open' returning property_id`);
    if (!rows[0]) throw new OrgError('Only an open fee can be waived.', 'conflict');
    await audit(tx, tenantId, actor, { type: 'property', id: rows[0].property_id }, 'owner_fee.waived', { feeId: id, reason: why });
  });
}

export function listOwnerFees(db: Db, tenantId: string) {
  return run(db, tenantId, async (tx) => Array.from(await tx.execute<{
    id: string; property: string; kind: OwnerFeeKind; description: string; amount: string; collected: string; status: string; createdAt: string;
  }>(sql`select f.id, p.name as property, f.kind, f.description, f.amount_minor::text as amount, f.collected_minor::text as collected, f.status, f.created_at::date::text as "createdAt"
    from property.owner_fees f join property.properties p on p.id = f.property_id and p.tenant_id = f.tenant_id
    order by (f.status = 'open') desc, f.created_at desc limit 200`)));
}
