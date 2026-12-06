/**
 * The operating dashboard (M&G plan page 7), for one month: owner conversion, homes under management,
 * days from market-ready to signed lease, occupied home-days, rent collected against rent due, repair
 * acknowledgment time, renewal rate, on-time owner statements, and contribution per occupied home.
 * Amounts are in cents; rates come back as numerator and denominator so the page words them.
 */
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Db, Tx } from '@rental/db';
import { P } from '../domain/settings';
import { settingTx } from './config';
import { run, today } from './run';

const rows = async <T>(tx: Tx, q: ReturnType<typeof sql>) => Array.from(await tx.execute(q)) as T[];

export type Ratio = { n: number; of: number };
export type Dashboard = {
  period: string; start: string; end: string; days: number; partial: boolean;
  ownerConversion: { month: Ratio; trailing12: Ratio; open: number };
  homes: number;
  daysToLease: { average: number | null; leases: number };
  occupiedHomeDays: { occupied: number; available: number };
  rent: { due: number; collected: number };
  repairAck: { averageHours: number | null; within1Day: Ratio; waiting: number };
  renewals: Ratio;
  statements: { onTime: number; issued: number; owners: number; dueOn: string; notDueYet: boolean };
  contribution: { feesEarned: number; occupiedHomes: number; servicingCost: number; perHome: number | null };
};

export function operatingDashboard(db: Db, tenantId: string, period?: string): Promise<Dashboard> {
  return run(db, tenantId, async (tx) => {
    const now = await today(tx);
    const p = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).parse(period ?? now.slice(0, 7));
    const [b] = await rows<{ start: string; end: string; days: number; next: string }>(tx, sql`
      select ${p + '-01'}::date::text as start, (${p + '-01'}::date + interval '1 month - 1 day')::date::text as end,
        extract(day from ${p + '-01'}::date + interval '1 month - 1 day')::int as days, (${p + '-01'}::date + interval '1 month')::date::text as next`);
    const { start, next } = b!;
    // For the current month, count up to today only.
    const end = b!.end > now && start <= now ? now : b!.end;
    const days = Math.round((Date.parse(end) - Date.parse(start)) / 86_400_000) + 1;
    const dueDay = await settingTx(tx, P.statementDueDay);
    const servicing = await settingTx(tx, P.servicingCostMinor);

    const [m] = await rows<{
      signed_m: number; decided_m: number; signed_12: number; leads_12: number; open: number; homes: number; lease_days: number | null; leases: number;
      occupied: number; available: number; due: string; collected: string; ack_hours: number | null; ack_1d: number; wo: number; wo_waiting: number;
      renewed: number; renewal_decided: number; on_time: number; issued: number; owners: number; fees: string;
    }>(tx, sql`
      with range as (select ${start}::date as s, ${end}::date as e),
      homes as (select distinct a.property_id from property.management_agreements a, range where a.status = 'active' and a.term @> range.e),
      wo as (select w.id, w.created_at,
          (select min(ev.created_at) from property.work_order_events ev where ev.work_order_id = w.id and ev.tenant_id = w.tenant_id and ev.kind <> 'created'
             and ev.by_who not like 'tenant:%' and ev.by_who not like 'vendor:%') as ack
        from property.work_orders w, range where w.created_at::date between range.s and range.e),
      leased as (select l.id, coalesce((select min(e.signed_at) from property.esign_requests e where e.lease_id = l.id and e.tenant_id = l.tenant_id and e.signed_at is not null), l.created_at)::date as signed_on,
          li.published_at::date as listed_on
        from property.applications ap join property.leases l on l.id = ap.lease_id and l.tenant_id = ap.tenant_id
        join property.listings li on li.id = ap.listing_id and li.tenant_id = ap.tenant_id where li.published_at is not null)
      select
        (select count(*) from property.owner_leads o, range where o.signed_at::date between range.s and range.e)::int as signed_m,
        (select count(*) from property.owner_leads o, range where o.signed_at::date between range.s and range.e or o.lost_at::date between range.s and range.e)::int as decided_m,
        (select count(*) from property.owner_leads o, range where o.created_at::date > range.e - 365 and o.created_at::date <= range.e and o.stage = 'signed')::int as signed_12,
        (select count(*) from property.owner_leads o, range where o.created_at::date > range.e - 365 and o.created_at::date <= range.e)::int as leads_12,
        (select count(*) from property.owner_leads where stage in ('inquiry','consultation','proposal'))::int as open,
        (select count(*) from homes)::int as homes,
        (select avg(signed_on - listed_on)::float from leased, range where signed_on between range.s and range.e) as lease_days,
        (select count(*) from leased, range where signed_on between range.s and range.e)::int as leases,
        (select coalesce(sum(upper(x) - lower(x)), 0) from (select l.occupancy * daterange(range.s, range.e, '[]') as x from property.leases l, range
            where l.status in ('active','ended') and l.occupancy && daterange(range.s, range.e, '[]')) q where not isempty(x))::int as occupied,
        ((select count(*) from property.units u where u.property_id in (select property_id from homes)) * ${days})::int as available,
        (select coalesce(sum(c.amount_minor), 0) from property.charges c, range where c.code = 'rent' and c.due_on between range.s and range.e)::text as due,
        (select coalesce(sum(a.amount_minor), 0) from property.allocations a join property.charges c on c.id = a.charge_id and c.tenant_id = a.tenant_id, range
            where c.code = 'rent' and c.due_on between range.s and range.e and a.reversed_at is null)::text as collected,
        (select avg(extract(epoch from ack - created_at) / 3600)::float from wo where ack is not null) as ack_hours,
        (select count(*) from wo where ack is not null and ack - created_at <= interval '1 day')::int as ack_1d,
        (select count(*) from wo)::int as wo,
        (select count(*) from wo where ack is null)::int as wo_waiting,
        (select count(*) from property.lease_terms t, range where t.kind = 'renewal' and t.status = 'accepted' and t.decided_at::date between range.s and range.e)::int as renewed,
        (select count(*) from property.lease_terms t, range where t.kind = 'renewal' and t.status in ('accepted','declined') and t.decided_at::date between range.s and range.e)::int as renewal_decided,
        (select count(*) from property.owner_statements s where s.period = ${p} and s.issued_at::date <= ${next}::date + ${dueDay - 1}::int)::int as on_time,
        (select count(*) from property.owner_statements s where s.period = ${p})::int as issued,
        (select count(distinct sh.owner_party_id) from property.ownership_shares sh join property.ownership_sets os on os.id = sh.ownership_set_id and os.tenant_id = sh.tenant_id, range
            where os.property_id in (select property_id from homes) and os.effective @> range.e)::int as owners,
        -- Fees the company earned: credits to fees payable (2400) in the trust books.
        (select coalesce(sum(jl.credit_minor), 0) from platform.journal_lines jl join platform.journal_entries je on je.id = jl.entry_id and je.tenant_id = jl.tenant_id
            join platform.ledger_accounts la on la.id = jl.account_id and la.tenant_id = jl.tenant_id join platform.books bk on bk.id = la.book_id and bk.tenant_id = la.tenant_id, range
            where bk.kind = 'trust' and la.code = '2400' and je.effective_on between range.s and range.e)::text as fees`);
    const x = m!;
    const occupiedHomes = days ? x.occupied / days : 0;
    const feesEarned = Number(x.fees);
    const statementDue = new Date(`${next}T00:00:00Z`);
    statementDue.setUTCDate(dueDay);
    const dueOn = statementDue.toISOString().slice(0, 10);
    return {
      period: p, start, end, days, partial: end !== b!.end,
      ownerConversion: { month: { n: x.signed_m, of: x.decided_m }, trailing12: { n: x.signed_12, of: x.leads_12 }, open: x.open },
      homes: x.homes,
      daysToLease: { average: x.lease_days === null ? null : Math.round(x.lease_days * 10) / 10, leases: x.leases },
      occupiedHomeDays: { occupied: x.occupied, available: x.available },
      rent: { due: Number(x.due), collected: Number(x.collected) },
      repairAck: { averageHours: x.ack_hours === null ? null : Math.round(x.ack_hours * 10) / 10, within1Day: { n: x.ack_1d, of: x.wo }, waiting: x.wo_waiting },
      renewals: { n: x.renewed, of: x.renewal_decided },
      statements: { onTime: x.on_time, issued: x.issued, owners: x.owners, dueOn, notDueYet: now <= dueOn },
      contribution: { feesEarned, occupiedHomes: Math.round(occupiedHomes * 10) / 10, servicingCost: servicing, perHome: occupiedHomes > 0 ? Math.round(feesEarned / occupiedHomes - servicing) : null },
    };
  });
}
