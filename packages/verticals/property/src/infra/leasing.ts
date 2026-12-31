/**
 * The life of a lease after it is signed: the monthly rent bill, renewals and the owner's renewal fee.
 * Rent comes from the lease's terms (the first term, then each accepted renewal), so a rent change takes
 * effect on the day its term starts and older bills keep the old rent.
 */
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Db, Tx } from '../db';
import { audit, OrgError, type Actor } from '@rental/platform';
import { proratedRent } from '../domain/money-rules';
import { P } from '../domain/settings';
import { settingsCache, settingTx } from './config';
import { insertOwnerFeeTx } from './owner-fees';
import { dateText, notifyApproversTx, notifyPartyTx, queueScheduledNotices, usdText } from './notices';
import { applyReceiptsTx, lockLease } from './rent';
import { run, today } from './run';
import { insertChargeTx } from './setup';

function member(actor: Actor): string {
  if (actor.type !== 'user' || !actor.userId) throw new OrgError('A team member must do this.', 'forbidden');
  return actor.userId;
}

/** The rent in force on a day: the latest accepted term that has started by then. */
export async function rentOnTx(tx: Tx, leaseId: string, day: string): Promise<number | null> {
  const [r] = await tx.execute<{ rent: string }>(sql`select rent_minor::text as rent from property.lease_terms
    where lease_id = ${leaseId} and status = 'accepted' and starts_on <= ${day}::date order by starts_on desc limit 1`);
  return r ? Number(r.rent) : null;
}

const pad = (n: number) => String(n).padStart(2, '0');
const daysIn = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

/**
 * Bill rent that is due, for every active lease set to bill automatically: this month's and, once the
 * configured days before, next month's. A lease starting mid-month gets a part-month bill on its first
 * day. Never bills before the lease starts or after it ends, and never the same rent twice.
 */
export async function billRentDue(db: Db, tenantId: string, actor: Actor) {
  // 1. Work out what is due in one short read: settings once per property, and bills already made are
  //    skipped before anything is locked (QA AC-03).
  type Bill = { due: string; start: string; part: { startDay: number; days: number } | null };
  const plan = await run(db, tenantId, async (tx) => {
    const day = await today(tx);
    const setting = settingsCache(tx);
    const leases = await tx.execute<{ id: string; property_id: string; starts: string; ends: string | null }>(sql`
      select id, property_id, lower(occupancy)::text as starts, (upper(occupancy) - 1)::text as ends from property.leases
      where status = 'active' and lower(occupancy) <= ${day}::date + 31 order by id`);
    const [y, m] = [Number(day.slice(0, 4)), Number(day.slice(5, 7))];
    const [ny, nm] = m === 12 ? [y + 1, 1] : [y, m + 1];
    const months: [number, number][] = [[y, m], [ny, nm]];
    const billed = new Set(Array.from(await tx.execute<{ k: string }>(sql`
      select lease_id || '|' || due_on::text as k from property.charges
      where code = 'rent' and due_on between ${`${y}-${pad(m)}-01`}::date and ${`${ny}-${pad(nm)}-${pad(daysIn(ny, nm))}`}::date`), (r) => r.k));
    const todo = new Map<string, Bill[]>();
    for (const l of leases) {
      if (!(await setting(P.autoBillRent, l.property_id))) continue;
      const dueDay = await setting(P.rentDueDay, l.property_id);
      const ahead = await setting(P.billDaysAhead, l.property_id);
      const horizon = addDays(day, ahead);
      const bills: Bill[] = [];
      for (const [yy, mm] of months) {
        const due = `${yy}-${pad(mm)}-${pad(dueDay)}`;
        const monthStart = `${yy}-${pad(mm)}-01`;
        const monthEnd = `${yy}-${pad(mm)}-${pad(daysIn(yy, mm))}`;
        if (l.starts > monthEnd || (l.ends && l.ends < monthStart)) continue;
        if (l.starts > monthStart && l.starts.slice(0, 7) === monthStart.slice(0, 7) && Number(l.starts.slice(8)) !== dueDay) {
          // First, part month: due the day the lease starts.
          bills.push({ due: l.starts, start: l.starts, part: { startDay: Number(l.starts.slice(8)), days: daysIn(yy, mm) } });
        } else if (due >= l.starts) {
          bills.push({ due, start: due, part: null });
        }
      }
      const open = bills.filter((b) => b.due <= horizon && !billed.has(`${l.id}|${b.due}`));
      if (open.length) todo.set(l.id, open);
    }
    return todo;
  });

  // 2. Each lease in its own short transaction, so a payment can be recorded while the run goes on.
  let billed = 0;
  const failed: unknown[] = [];
  for (const [leaseId, bills] of plan) {
    try {
      billed += await run(db, tenantId, async (tx) => {
        const lease = await lockLease(tx, leaseId);
        const [s] = await tx.execute<{ status: string }>(sql`select status from property.leases where id = ${leaseId}`);
        if (s?.status !== 'active') return 0;
        let n = 0;
        for (const b of bills) {
          const rent = await rentOnTx(tx, leaseId, b.start);
          if (!rent) continue;
          const amount = b.part ? proratedRent(rent, b.part.startDay, b.part.days) : rent;
          const id = await insertChargeTx(tx, tenantId, leaseId, 'rent', amount, b.due);
          if (!id) continue;
          await audit(tx, tenantId, actor, { type: 'lease', id: leaseId }, 'rent.billed', { dueOn: b.due, amountMinor: amount, automatic: true });
          n++;
        }
        if (n) await applyReceiptsTx(tx, tenantId, actor, lease);
        return n;
      });
    } catch (e) {
      failed.push(e);
    }
  }
  // The others are billed; the run is reported as failed so the next one tries these again.
  if (failed.length) throw new Error(`${failed.length} of ${plan.size} leases could not be billed (${billed} bills made)`, { cause: failed[0] });
  return billed;
}

const offerSchema = z.object({
  leaseId: z.uuid(),
  rentMinor: z.number().int().positive().max(100_000_000),
  /** Defaults to the day after the current term ends. */
  startsOn: z.iso.date().optional(),
  /** None means the tenant goes month to month at the new rent. */
  endsOn: z.iso.date().nullish(),
  note: z.string().trim().max(500).optional(),
});

/** Offer the tenant a renewal: new end date and rent. One open offer per lease. */
export function offerRenewal(db: Db, tenantId: string, actor: Actor, input: z.input<typeof offerSchema>) {
  const o = offerSchema.parse(input);
  return run(db, tenantId, async (tx) => {
    const by = member(actor);
    const lease = await lockLease(tx, o.leaseId);
    const [l] = await tx.execute<{ status: string; term_ends_on: string | null; starts: string }>(sql`
      select status, term_ends_on::text, lower(occupancy)::text as starts from property.leases where id = ${lease.id}`);
    if (l!.status !== 'active') throw new OrgError('Only an active lease can be renewed.', 'invalid');
    const day = await today(tx);
    const startsOn = o.startsOn ?? (l!.term_ends_on ? addDays(l!.term_ends_on, 1) : day);
    if (startsOn <= l!.starts) throw new OrgError('A renewal starts after the lease began.', 'invalid');
    if (o.endsOn && o.endsOn <= startsOn) throw new OrgError('The renewal must end after it starts.', 'invalid');
    const [open] = await tx.execute(sql`select 1 from property.lease_terms where lease_id = ${lease.id} and status = 'offered'`);
    if (open) throw new OrgError('This lease already has an open renewal offer. Withdraw it first.', 'conflict');
    const days = await settingTx(tx, P.renewalOfferDays, lease.property_id);
    const [row] = await tx.execute<{ id: string }>(sql`insert into property.lease_terms (tenant_id, lease_id, kind, starts_on, ends_on, rent_minor, status, offer_expires_on, note, offered_by)
      values (${tenantId}, ${lease.id}, 'renewal', ${startsOn}, ${o.endsOn ?? null}, ${o.rentMinor}, 'offered', ${day}::date + ${days}::int, ${o.note ?? null}, ${by}) returning id`);
    await audit(tx, tenantId, actor, { type: 'lease', id: lease.id }, 'renewal.offered', { termId: row!.id, startsOn, endsOn: o.endsOn ?? null, rentMinor: o.rentMinor });
    const [x] = await tx.execute<{ name: string; expires: string }>(sql`select p.name, t.offer_expires_on::text as expires from property.lease_terms t
      join property.leases l on l.id = t.lease_id and l.tenant_id = t.tenant_id join property.properties p on p.id = l.property_id and p.tenant_id = l.tenant_id where t.id = ${row!.id}`);
    await notifyPartyTx(tx, tenantId, { type: 'prop_renewal_offer', partyId: lease.tenant_party_id, key: `renewal:${row!.id}`, propertyId: lease.property_id, portal: 'tenant',
      fields: { 'property.name': x!.name, 'renewal.rent': usdText(o.rentMinor), 'renewal.term': o.endsOn ? `${dateText(startsOn)} to ${dateText(o.endsOn)}` : `from ${dateText(startsOn)}, month to month`, 'renewal.expires': dateText(x!.expires) } });
    return row!.id;
  });
}

function addDays(day: string, n: number) {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/**
 * The tenant's answer, recorded by staff, or the offer withdrawn. Accepting sets the lease's new end
 * date and rent from the term's start, and records the owner's renewal fee.
 */
export function decideRenewal(db: Db, tenantId: string, actor: Actor, termId: string, decision: 'accepted' | 'declined' | 'withdrawn') {
  z.enum(['accepted', 'declined', 'withdrawn']).parse(decision);
  return run(db, tenantId, (tx) => decideRenewalTx(tx, tenantId, actor, member(actor), termId, decision));
}

/** The tenant answers the offer in their portal; the team is told. Only offers on their own lease. */
export function tenantDecideRenewal(db: Db, tenantId: string, partyId: string, termId: string, decision: 'accepted' | 'declined') {
  z.enum(['accepted', 'declined']).parse(decision);
  return run(db, tenantId, async (tx) => {
    const [mine] = await tx.execute<{ name: string; property: string }>(sql`select c.display_name as name, p.name as property from property.lease_terms t
      join property.leases l on l.id = t.lease_id and l.tenant_id = t.tenant_id join property.properties p on p.id = l.property_id and p.tenant_id = l.tenant_id
      join public.customers c on c.id = l.tenant_party_id and c.tenant_id = l.tenant_id where t.id = ${z.uuid().parse(termId)} and l.tenant_party_id = ${partyId}`);
    if (!mine) throw new OrgError('Renewal not found.', 'not_found');
    await decideRenewalTx(tx, tenantId, { type: 'customer', userId: `tenant:${partyId}` }, `tenant:${partyId}`, termId, decision);
    await notifyApproversTx(tx, tenantId, { type: 'prop_deadline', key: `renewal-answer:${termId}`, path: '/leases', what: `${mine.name} ${decision === 'accepted' ? 'accepted' : 'turned down'} the renewal for ${mine.property}` });
  });
}

/** Renewal offers waiting for this tenant's answer. */
export function tenantRenewals(db: Db, tenantId: string, partyId: string) {
  return run(db, tenantId, async (tx) => Array.from(await tx.execute<{ id: string; property: string; rent: string; startsOn: string; endsOn: string | null; expiresOn: string }>(sql`
    select t.id, p.name as property, t.rent_minor::text as rent, t.starts_on::text as "startsOn", t.ends_on::text as "endsOn", t.offer_expires_on::text as "expiresOn"
    from property.lease_terms t join property.leases l on l.id = t.lease_id and l.tenant_id = t.tenant_id join property.properties p on p.id = l.property_id and p.tenant_id = l.tenant_id
    where l.tenant_party_id = ${partyId} and l.status = 'active' and t.status = 'offered' and t.offer_expires_on >= current_date order by t.starts_on`)));
}

async function decideRenewalTx(tx: Tx, tenantId: string, actor: Actor, by: string, termId: string, decision: 'accepted' | 'declined' | 'withdrawn') {
  {
    const [found] = await tx.execute<{ lease_id: string }>(sql`select lease_id from property.lease_terms where id = ${termId}`);
    if (!found) throw new OrgError('Renewal not found.', 'not_found');
    const lease = await lockLease(tx, found.lease_id);
    const [t] = await tx.execute<{ status: string; starts_on: string; ends_on: string | null; rent_minor: string; lapsed: boolean; number: string; lease_status: string }>(sql`
      select t.status, t.starts_on::text, t.ends_on::text, t.rent_minor::text, t.offer_expires_on < current_date as lapsed, l.number, l.status as lease_status
      from property.lease_terms t join property.leases l on l.id = t.lease_id and l.tenant_id = t.tenant_id where t.id = ${termId}`);
    if (t!.status !== 'offered') throw new OrgError('This offer was already answered.', 'conflict');
    if (decision === 'accepted' && t!.lapsed) throw new OrgError('This offer has lapsed. Withdraw it and make a new one.', 'invalid');
    if (decision === 'accepted' && t!.lease_status !== 'active') throw new OrgError('The lease is no longer active.', 'invalid');
    await tx.execute(sql`update property.lease_terms set status = ${decision}, decided_by = ${by}, decided_at = now() where id = ${termId}`);
    if (decision === 'accepted') {
      await tx.execute(sql`update property.leases set term_ends_on = ${t!.ends_on}, rent_minor = ${Number(t!.rent_minor)} where id = ${lease.id}`);
      const fee = await settingTx(tx, P.renewalFeeMinor, lease.property_id);
      await insertOwnerFeeTx(tx, tenantId, actor, { propertyId: lease.property_id, leaseId: lease.id, kind: 'renewal', description: `Renewal fee, lease ${t!.number}`, amountMinor: fee, sourceKey: `renewal:${termId}` });
    }
    await audit(tx, tenantId, actor, { type: 'lease', id: lease.id }, `renewal.${decision}`, { termId });
  }
}

export type RenewalRow = {
  leaseId: string; number: string; tenant: string; property: string; endsOn: string | null; rent: string; daysLeft: number | null;
  offer: { id: string; startsOn: string; endsOn: string | null; rent: string; expiresOn: string; lapsed: boolean } | null;
};

/** Leases ending inside their renewal window, or already past their end and running month to month. */
export function renewalsDue(db: Db, tenantId: string) {
  return run(db, tenantId, async (tx) => {
    const rows = await tx.execute<{ id: string; number: string; tenant: string; property: string; property_id: string; ends: string | null; rent: string; days: number | null;
      o_id: string | null; o_start: string | null; o_end: string | null; o_rent: string | null; o_exp: string | null; o_lapsed: boolean | null }>(sql`
      select l.id, l.number, c.display_name as tenant, p.name as property, p.id as property_id, l.term_ends_on::text as ends, l.rent_minor::text as rent,
        (l.term_ends_on - current_date) as days,
        t.id as o_id, t.starts_on::text as o_start, t.ends_on::text as o_end, t.rent_minor::text as o_rent, t.offer_expires_on::text as o_exp, t.offer_expires_on < current_date as o_lapsed
      from property.leases l
      join property.properties p on p.id = l.property_id and p.tenant_id = l.tenant_id
      join public.customers c on c.id = l.tenant_party_id and c.tenant_id = l.tenant_id
      left join property.lease_terms t on t.lease_id = l.id and t.tenant_id = l.tenant_id and t.status = 'offered'
      where l.status = 'active' and l.term_ends_on is not null and l.term_ends_on <= current_date + 180
      order by l.term_ends_on, l.number`);
    const out: RenewalRow[] = [];
    for (const r of rows) {
      if (r.days !== null && r.days > (await settingTx(tx, P.renewalNoticeDays, r.property_id))) continue;
      out.push({
        leaseId: r.id, number: r.number, tenant: r.tenant, property: r.property, endsOn: r.ends, rent: r.rent, daysLeft: r.days,
        offer: r.o_id ? { id: r.o_id, startsOn: r.o_start!, endsOn: r.o_end, rent: r.o_rent!, expiresOn: r.o_exp!, lapsed: !!r.o_lapsed } : null,
      });
    }
    return out;
  });
}

/** Every term of one lease, newest first: the rent history. */
export function leaseTerms(db: Db, tenantId: string, leaseId: string) {
  return run(db, tenantId, async (tx) => Array.from(await tx.execute<{ id: string; kind: string; startsOn: string; endsOn: string | null; rent: string; status: string }>(sql`
    select id, kind, starts_on::text as "startsOn", ends_on::text as "endsOn", rent_minor::text as rent, status
    from property.lease_terms where lease_id = ${leaseId} order by starts_on desc, created_at desc`)));
}


/**
 * The scheduler's daily property work for one workspace: bill rent that is due, queue reminders and alerts, and, where the workspace
 * turned it on, charge last month's minimum fees. Does nothing until the trust accounts exist.
 */
export async function runPropertySchedule(db: Db, tenantId: string, chargeMinimum: (period: string) => Promise<unknown>) {
  const ready = await run(db, tenantId, async (tx) => {
    const [t] = await tx.execute<{ on: boolean }>(sql`select 'property' = any(verticals) as on from public.tenants where id = ${tenantId}`);
    const [book] = await tx.execute(sql`select 1 from platform.books where kind = 'trust' and status = 'active'`);
    return { on: !!t?.on && !!book, auto: t?.on ? await settingTx(tx, P.minimumFeeAuto) : false, day: await today(tx) };
  });
  if (!ready.on) return { billed: 0 };
  const billed = await billRentDue(db, tenantId, { type: 'system' });
  // After billing, so a rent bill made today can be reminded about today.
  await queueScheduledNotices(db, tenantId);
  if (ready.auto) {
    const [y, m] = [Number(ready.day.slice(0, 4)), Number(ready.day.slice(5, 7))];
    await chargeMinimum(m === 1 ? `${y - 1}-12` : `${y}-${pad(m - 1)}`);
  }
  return { billed };
}
