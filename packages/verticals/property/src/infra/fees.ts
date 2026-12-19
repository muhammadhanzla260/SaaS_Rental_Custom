/**
 * Late fees (PM2-04) and the monthly minimum management fee (PM4-01). Both are run by a person, are
 * safe to run again, and take their values from settings and the management agreement. Legal limits
 * are placeholders until Texas counsel confirms them.
 */
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { postLedgerEntriesTx } from '../books/trust-ledger';
import type { Db } from '../db';
import { audit, OrgError, type Actor } from '@rental/platform';
import { splitByShares } from '../domain/money-rules';
import { lateFeeAmount } from '../domain/late-fee';
import { P } from '../domain/settings';
import { settingsCache } from './config';
import { applyReceiptsTx, lockLease } from './rent';
import { run, today } from './run';
import { lockMoneyOut } from './locks';

function member(actor: Actor): string {
  if (actor.type !== 'user' || !actor.userId) throw new OrgError('A team member must do this.', 'forbidden');
  return actor.userId;
}

/** One late fee per unpaid rent charge, only after the grace days have fully passed. */
export async function chargeLateFees(db: Db, tenantId: string, actor: Actor) {
  // A person, or the scheduler when the workspace turned on automatic late fees.
  if (actor.type !== 'system') member(actor);
  // 1. One short read of what may be late; settings once per property, and properties whose late fee is
  //    $0 are skipped at once (QA AC-03).
  type Late = { chargeId: string; dueOn: string; rent: number; grace: number; amount: number };
  const plan = await run(db, tenantId, async (tx) => {
    const setting = settingsCache(tx);
    const late = await tx.execute<{ lease_id: string; property_id: string; due_on: string; rent: string; days: number; charge_id: string }>(sql`
      select c.id as charge_id, c.lease_id, l.property_id, c.due_on::text, c.amount_minor::text as rent, (current_date - c.due_on) as days
      from property.charges c join property.leases l on l.id = c.lease_id and l.tenant_id = c.tenant_id and l.status = 'active'
      where c.code = 'rent'
        -- This month and last only: turning late fees on, or raising them, never bills old months (QA JG-17).
        and c.due_on >= (date_trunc('month', current_date) - interval '1 month')::date
        and not exists (select 1 from property.charges f where f.tenant_id = c.tenant_id and f.lease_id = c.lease_id and f.code = 'late_fee' and f.due_on = c.due_on)
      order by c.lease_id, c.due_on`);
    const todo = new Map<string, Late[]>();
    for (const c of Array.from(late)) {
      const fee = await setting(P.lateFeeMinor, c.property_id);
      if (!fee) continue;
      const grace = await setting(P.lateFeeGraceDays, c.property_id);
      if (c.days <= grace) continue;
      const amount = lateFeeAmount(Number(c.rent), fee, await setting(P.lateFeeMaxBp, c.property_id));
      if (!amount) continue;
      const list = todo.get(c.lease_id) ?? [];
      list.push({ chargeId: c.charge_id, dueOn: c.due_on, rent: Number(c.rent), grace, amount });
      todo.set(c.lease_id, list);
    }
    return todo;
  });

  // 2. Each lease in its own short transaction: payments can be recorded while the run goes on, and the
  //    "paid in time?" check is made under the lease lock, so a payment that just landed counts.
  let charged = 0;
  const failed: unknown[] = [];
  for (const [leaseId, items] of plan) {
    try {
      charged += await run(db, tenantId, async (tx) => {
        const lease = await lockLease(tx, leaseId);
        let n = 0;
        for (const c of items) {
          const [paid] = await tx.execute<{ short: boolean }>(sql`
            select ${c.rent} > coalesce((select sum(a.amount_minor) from property.allocations a
              join property.receipts r on r.id = a.receipt_id and r.tenant_id = a.tenant_id
              where a.charge_id = ${c.chargeId} and a.reversed_at is null and r.received_at::date <= ${c.dueOn}::date + ${c.grace}::int), 0) as short`);
          if (!paid!.short) continue;
          const [row] = await tx.execute<{ id: string }>(sql`insert into property.charges (tenant_id, lease_id, code, amount_minor, due_on)
            values (${tenantId}, ${leaseId}, 'late_fee', ${c.amount}, ${c.dueOn}) on conflict (tenant_id, lease_id, code, due_on) where code <> 'returned_fee' do nothing returning id`);
          if (!row) continue;
          await audit(tx, tenantId, actor, { type: 'lease', id: lease.id }, 'late_fee.charged', { amountMinor: c.amount, rentDue: c.dueOn, graceDays: c.grace });
          n++;
        }
        if (n) await applyReceiptsTx(tx, tenantId, actor, lease);
        return n;
      });
    } catch (e) {
      failed.push(e);
    }
  }
  if (failed.length) {
    const first = failed[0];
    if (first instanceof OrgError && failed.length === plan.size) throw first;
    throw new OrgError(`${charged} late fees charged; ${failed.length} of ${plan.size} leases could not be done just now. Run it again to finish them.`, 'conflict');
  }
  return charged;
}

/**
 * For a finished month: where rent was collected but the percentage fee came to less than the agreed
 * minimum, charge the difference. Never more than was collected, never more than the owner has.
 */
export function chargeMinimumFees(db: Db, tenantId: string, actor: Actor, period: string) {
  z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).parse(period);
  return run(db, tenantId, async (tx) => {
    // A person at month end, or the scheduler when the workspace turned on the automatic run.
    const by = actor.type === 'system' ? 'system' : member(actor);
    if (period >= (await today(tx)).slice(0, 7)) throw new OrgError('The month has not ended.', 'invalid');
    await lockMoneyOut(tx);
    const accounts = await tx.execute<{ book_id: string; id: string; code: string }>(sql`
      select a.book_id, a.id, a.code from platform.ledger_accounts a join platform.books b on b.id = a.book_id and b.tenant_id = a.tenant_id and b.kind = 'trust'`);
    if (!accounts[0]) throw new OrgError('Set up the trust account first.', 'invalid');
    const acc = Object.fromEntries(Array.from(accounts, (r) => [r.code, r.id])) as Record<string, string>;

    const due = await tx.execute<{ property_id: string; minimum: string; collected: string; fees: string }>(sql`
      with rent as (
        select l.property_id, a.amount_minor, a.journal_entry_id
        from property.allocations a
        join property.charges c on c.id = a.charge_id and c.tenant_id = a.tenant_id and c.code = 'rent'
        join property.leases l on l.id = c.lease_id and l.tenant_id = c.tenant_id
        join platform.journal_entries e on e.id = a.journal_entry_id and e.tenant_id = a.tenant_id
        where a.reversed_at is null and e.period = ${period})
      select m.property_id, m.minimum_minor::text as minimum, sum(r.amount_minor)::text as collected,
        coalesce((select sum(j.debit_minor) from platform.journal_lines j where j.memo = 'Management fee'
          and j.entry_id in (select journal_entry_id from rent x where x.property_id = m.property_id)), 0)::text as fees
      from property.management_agreements m join rent r on r.property_id = m.property_id
      where m.status = 'active' and m.minimum_minor > 0 and m.term @> ((${period} || '-01')::date + interval '1 month' - interval '1 day')::date
        and not exists (select 1 from property.fee_runs f where f.property_id = m.property_id and f.period = ${period})
      group by m.property_id, m.minimum_minor`);

    let total = 0;
    for (const d of Array.from(due)) {
      const owed = Math.max(0, Math.min(Number(d.minimum), Number(d.collected)) - Number(d.fees));
      const owners = await tx.execute<{ owner: string; share: number; free: string }>(sql`
        select s.owner_party_id as owner, s.share_bp as share,
          (coalesce((select sum(b.balance_minor) from platform.ledger_balances b where b.account_id = ${acc['2000']!} and b.dim_key = 'p:' || s.owner_party_id || '|s:property:' || ${d.property_id}), 0)
            - coalesce((select sum(h.amount_minor) from platform.fund_holds h where h.released_at is null and h.account_id = ${acc['2000']!} and h.dim_key = 'p:' || s.owner_party_id || '|s:property:' || ${d.property_id}), 0))::text as free
        from property.ownership_shares s join property.ownership_sets o on o.id = s.ownership_set_id and o.tenant_id = s.tenant_id
        where o.property_id = ${d.property_id} and o.effective @> current_date order by s.owner_party_id`);
      const list = Array.from(owners);
      const parts = owed ? splitByShares(owed, 'USD', list.map((o) => ({ ownerPartyId: o.owner, shareBp: o.share }))) : [];
      const takes = parts.map((p) => ({ owner: p.ownerPartyId, amount: Math.max(0, Math.min(p.amount, Number(list.find((o) => o.owner === p.ownerPartyId)!.free))) })).filter((t) => t.amount > 0);
      const charged = takes.reduce((s, t) => s + t.amount, 0);
      let entryId: string | null = null;
      if (charged) {
        [entryId = null] = await postLedgerEntriesTx(tx, [{
          bookId: accounts[0].book_id, effectiveOn: await today(tx), kind: 'fee', idempotencyKey: `minimum-fee:${d.property_id}:${period}`, postedBy: by,
          lines: [
            ...takes.map((t) => ({ accountId: acc['2000']!, debit: t.amount, partyId: t.owner, subjectType: 'property', subjectId: d.property_id, memo: 'Management fee' })),
            { accountId: acc['2400']!, credit: charged },
          ],
        }]);
      }
      await tx.execute(sql`insert into property.fee_runs (tenant_id, property_id, period, collected_minor, charged_minor, uncollected_minor, journal_entry_id, run_by)
        values (${tenantId}, ${d.property_id}, ${period}, ${Number(d.collected)}, ${charged}, ${owed - charged}, ${entryId}, ${by})`);
      total += charged;
    }
    await audit(tx, tenantId, actor, { type: 'book', id: accounts[0].book_id }, 'minimum_fees.run', { period, properties: due.length, chargedMinor: total });
    return { properties: due.length, chargedMinor: total };
  });
}
