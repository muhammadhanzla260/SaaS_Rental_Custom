/**
 * Late fees (PM2-04) and the monthly minimum management fee (PM4-01). Both are run by a person, are
 * safe to run again, and take their values from settings and the management agreement. Legal limits
 * are placeholders until Texas counsel confirms them.
 */
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { audit, OrgError, postLedgerEntriesTx, type Actor, type Db } from '@rental/db';
import { splitByShares } from '../domain/money-rules';
import { lateFeeAmount } from '../domain/late-fee';
import { P } from '../domain/settings';
import { settingTx } from './config';
import { applyReceiptsTx, lockLease } from './rent';
import { run, today } from './run';

function member(actor: Actor): string {
  if (actor.type !== 'user' || !actor.userId) throw new OrgError('A team member must do this.', 'forbidden');
  return actor.userId;
}

/** One late fee per unpaid rent charge, only after the grace days have fully passed. */
export function chargeLateFees(db: Db, tenantId: string, actor: Actor) {
  return run(db, tenantId, async (tx) => {
    member(actor);
    const late = await tx.execute<{ lease_id: string; property_id: string; due_on: string; rent: string; days: number; charge_id: string }>(sql`
      select c.id as charge_id, c.lease_id, l.property_id, c.due_on::text, c.amount_minor::text as rent, (current_date - c.due_on) as days
      from property.charges c join property.leases l on l.id = c.lease_id and l.tenant_id = c.tenant_id and l.status = 'active'
      where c.code = 'rent'
        -- This month and last only: turning late fees on, or raising them, never bills old months (QA JG-17).
        and c.due_on >= (date_trunc('month', current_date) - interval '1 month')::date
        and not exists (select 1 from property.charges f where f.lease_id = c.lease_id and f.code = 'late_fee' and f.due_on = c.due_on)
      order by c.lease_id, c.due_on`);
    let charged = 0;
    for (const c of Array.from(late)) {
      const grace = await settingTx(tx, P.lateFeeGraceDays, c.property_id);
      if (c.days <= grace) continue;
      const [paid] = await tx.execute<{ short: boolean }>(sql`
        select ${Number(c.rent)} > coalesce((select sum(a.amount_minor) from property.allocations a
          join property.receipts r on r.id = a.receipt_id and r.tenant_id = a.tenant_id
          where a.charge_id = ${c.charge_id} and a.reversed_at is null and r.received_at::date <= ${c.due_on}::date + ${grace}::int), 0) as short`);
      if (!paid!.short) continue;
      const amount = lateFeeAmount(Number(c.rent), await settingTx(tx, P.lateFeeMinor, c.property_id), await settingTx(tx, P.lateFeeMaxBp, c.property_id));
      if (!amount) continue;
      const lease = await lockLease(tx, c.lease_id);
      const [row] = await tx.execute<{ id: string }>(sql`insert into property.charges (tenant_id, lease_id, code, amount_minor, due_on)
        values (${tenantId}, ${c.lease_id}, 'late_fee', ${amount}, ${c.due_on}) on conflict (tenant_id, lease_id, code, due_on) where code <> 'returned_fee' do nothing returning id`);
      if (!row) continue;
      await audit(tx, tenantId, actor, { type: 'lease', id: lease.id }, 'late_fee.charged', { amountMinor: amount, rentDue: c.due_on, graceDays: grace });
      await applyReceiptsTx(tx, tenantId, actor, lease);
      charged++;
    }
    return charged;
  });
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
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'payouts/' + tenantId}, 0))`);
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
