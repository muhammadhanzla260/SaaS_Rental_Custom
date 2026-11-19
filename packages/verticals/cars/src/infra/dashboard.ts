/**
 * The car rental Home: what happens today (pick-ups, returns), what needs someone (holds to confirm,
 * approvals, money due, deposits to release, car papers expiring), and how busy the fleet is.
 * One read-only transaction in the cars scope; times are the workspace's day.
 */
import { sql } from 'drizzle-orm';
import { addDays, utcToWallTime, wallTimeToUtc } from '@rental/core';
import { withTenant, type Db } from '@rental/db';

const CARS = { verticals: 'cars' as const };

export type DashboardMove = { id: string; number: string; at: Date; customer: string; className: string; status: string; branch: string; balance: number; vehicle: string | null };

export async function carsDashboard(db: Db, tenantId: string, opts: { timezone: string; currency: string; now?: Date }) {
  const now = opts.now ?? new Date();
  const today = utcToWallTime(now, opts.timezone).date;
  const from = wallTimeToUtc(today, '00:00', opts.timezone);
  const to = wallTimeToUtc(addDays(today, 1), '00:00', opts.timezone);
  const week = wallTimeToUtc(addDays(today, 7), '00:00', opts.timezone);
  return withTenant(db, tenantId, async (tx) => {
    // Paid = rental payments captured less refunded; owed = invoices less credit notes once invoiced, else the total.
    const money = sql`
      coalesce((select sum(case when p.purpose = 'deposit' then p.applied else p.captured - p.refunded end) from gateway_payments p where p.order_id = o.id), 0) as paid,
      case when exists (select 1 from issued_documents d where d.order_id = o.id and d.kind = 'tax_invoice')
        then (select coalesce(sum(case d.kind when 'tax_invoice' then d.gross when 'credit_note' then -d.gross else 0 end), 0) from issued_documents d where d.order_id = o.id)
        else o.total_cents end as owed`;
    const moves = (await tx.execute(sql`
      select r.id, o.number, r.status, r.pickup_at, r.return_at, c.name as class_name, l.name as branch,
        coalesce(nullif(trim(coalesce(cu.first_name, '') || ' ' || coalesce(cu.last_name, '')), ''), cu.company_name, '—') as customer,
        v.plate as vehicle, ${money}
      from cars.reservations r
      join orders o on o.tenant_id = r.tenant_id and o.id = r.id
      join cars.vehicle_classes c on c.tenant_id = r.tenant_id and c.id = r.class_id
      join locations l on l.tenant_id = r.tenant_id and l.id = r.pickup_location_id
      join customers cu on cu.tenant_id = o.tenant_id and cu.id = o.customer_id
      left join cars.vehicles v on v.tenant_id = r.tenant_id and v.id = r.vehicle_id
      where (r.status in ('confirmed','ready') and r.pickup_at >= ${from.toISOString()}::timestamptz and r.pickup_at < ${to.toISOString()}::timestamptz)
         or (r.status in ('confirmed','ready','on_rent') and r.return_at >= ${from.toISOString()}::timestamptz and r.return_at < ${to.toISOString()}::timestamptz)
      order by least(r.pickup_at, r.return_at)`)) as unknown as {
      id: string; number: string; status: string; pickup_at: Date; return_at: Date; class_name: string; branch: string; customer: string; vehicle: string | null; paid: string; owed: string;
    }[];
    const toMove = (m: (typeof moves)[number], at: Date): DashboardMove => ({
      id: m.id, number: m.number, at: new Date(at), customer: m.customer, className: m.class_name, status: m.status, branch: m.branch, vehicle: m.vehicle,
      balance: Math.max(0, Number(m.owed) - Number(m.paid)),
    });
    const inDay = (d: Date) => new Date(d) >= from && new Date(d) < to;
    const pickups = moves.filter((m) => ['confirmed', 'ready'].includes(m.status) && inDay(m.pickup_at)).map((m) => toMove(m, m.pickup_at));
    const returns = moves.filter((m) => inDay(m.return_at)).map((m) => toMove(m, m.return_at));

    const [counts] = (await tx.execute(sql`
      select
        count(*) filter (where r.status = 'held')::int as held,
        count(*) filter (where r.status = 'pending_approval')::int as pending_approval,
        count(*) filter (where r.status = 'on_rent')::int as on_rent,
        count(*) filter (where r.status in ('confirmed','ready') and r.pickup_at >= ${from.toISOString()}::timestamptz and r.pickup_at < ${week.toISOString()}::timestamptz)::int as week_pickups,
        coalesce(sum(o.total_cents) filter (where r.status in ('confirmed','ready','on_rent','closed') and r.confirmed_at >= ${from.toISOString()}::timestamptz - interval '6 days'), 0)::bigint as booked_7d
      from cars.reservations r join orders o on o.tenant_id = r.tenant_id and o.id = r.id`)) as unknown as [{ held: number; pending_approval: number; on_rent: number; week_pickups: number; booked_7d: string }];

    // Fleet use right now: cars held by a live booking over the cars that can be rented.
    const [fleet] = (await tx.execute(sql`
      select
        (select count(*) from cars.vehicles v where v.status = 'available')::int as available,
        (select count(*) from cars.vehicles v where v.status in ('maintenance','out_of_service'))::int as off_road,
        (select count(*) from cars.holds h where h.active and h.during @> now())::int as busy`)) as unknown as [{ available: number; off_road: number; busy: number }];

    // Money: what is still owed on bookings picked up in the next 7 days; deposits ready to release.
    const [due] = (await tx.execute(sql`
      select coalesce(sum(greatest(x.owed - x.paid, 0)), 0)::bigint as due_week, count(*) filter (where x.owed - x.paid > 0)::int as due_count
      from (select o.id, ${money} from cars.reservations r join orders o on o.tenant_id = r.tenant_id and o.id = r.id
            where r.status in ('confirmed','ready') and r.pickup_at < ${week.toISOString()}::timestamptz) x`)) as unknown as [{ due_week: string; due_count: number }];
    const [deps] = (await tx.execute(sql`
      select count(*)::int as n, coalesce(sum(case when p.status = 'authorized' then p.amount else p.captured - p.refunded end), 0)::bigint as amount
      from gateway_payments p join cars.reservations r on r.id = p.order_id
      where p.purpose = 'deposit' and p.status in ('authorized','succeeded','partially_refunded') and p.release_after <= current_date and r.status in ('closed','cancelled','no_show')`)) as unknown as [{ n: number; amount: string }];
    const [docs] = (await tx.execute(sql`
      select count(*)::int as n from cars.vehicles v where v.status <> 'retired'
        and (v.registration_expiry <= current_date + 30 or v.insurance_expiry <= current_date + 30)`)) as unknown as [{ n: number }];

    return {
      today, currency: opts.currency, pickups, returns,
      held: counts.held, pendingApproval: counts.pending_approval, onRent: counts.on_rent, weekPickups: counts.week_pickups, booked7d: Number(counts.booked_7d),
      fleet: { available: fleet.available, offRoad: fleet.off_road, busy: fleet.busy },
      dueWeek: Number(due.due_week), dueCount: due.due_count,
      depositsToRelease: { count: deps.n, amount: Number(deps.amount) },
      expiringDocuments: docs.n,
    };
  }, CARS);
}
