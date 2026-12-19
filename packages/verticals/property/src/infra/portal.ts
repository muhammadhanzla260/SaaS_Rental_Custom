/** Owner and tenant portals: invitations, and what each may see. Read-only by design. */
export type PortalKind = 'owner' | 'tenant';
import { createHash, randomBytes } from 'node:crypto';
import { sql } from 'drizzle-orm';
import type { Db, Tx } from '../db';
import { withTenant } from '@rental/platform-db';
import { audit, OrgError, type Actor } from '@rental/platform';
import { run } from './run';

const rows = async <T extends Record<string, unknown>>(tx: Tx | Db, q: ReturnType<typeof sql>) => Array.from(await tx.execute<T>(q)) as T[];
const hash = (token: string) => createHash('sha256').update(token).digest('hex');
const DAYS = 7;

/** A new link replaces any earlier unused one. The token is returned once and only its hash is stored. */
export function invitePortal(db: Db, tenantId: string, actor: Actor, partyId: string, kind: PortalKind) {
  return run(db, tenantId, (tx) => {
    if (actor.type !== 'user' || !actor.userId) throw new OrgError('A team member must send invitations.', 'forbidden');
    return invitePortalTx(tx, tenantId, actor, partyId, kind);
  });
}

/** The same inside an open transaction: signing an agreement invites the owner this way. */
export async function invitePortalTx(tx: Tx, tenantId: string, actor: Actor, partyId: string, kind: PortalKind) {
  {
    const [owner] = await rows<{ email: string | null; name: string }>(tx, sql`
      select c.email::text as email, c.display_name as name from public.customers c
      join platform.party_roles r on r.party_id = c.id and r.tenant_id = c.tenant_id and r.role = ${kind} and r.until is null
      where c.id = ${partyId}`);
    if (!owner) throw new OrgError('Person not found.', 'not_found');
    if (!owner.email) throw new OrgError('Add an email address for this person first.', 'invalid');
    const token = randomBytes(32).toString('base64url');
    await tx.execute(sql`update property.portal_access set revoked_at = now() where party_id = ${partyId} and kind = ${kind} and accepted_at is null and revoked_at is null`);
    await tx.execute(sql`insert into property.portal_access (tenant_id, party_id, kind, email, token_hash, expires_at, invited_by)
      values (${tenantId}, ${partyId}, ${kind}, ${owner.email}, ${hash(token)}, now() + make_interval(days => ${DAYS}), ${actor.userId ?? 'system'})`);
    await audit(tx, tenantId, actor, { type: 'customer', id: partyId }, 'portal.invited', { kind });
    return { token, email: owner.email, name: owner.name };
  }
}

export function removePortalAccess(db: Db, tenantId: string, actor: Actor, partyId: string, kind: PortalKind) {
  return run(db, tenantId, async (tx) => {
    await tx.execute(sql`update property.portal_access set revoked_at = now() where party_id = ${partyId} and kind = ${kind} and revoked_at is null`);
    await audit(tx, tenantId, actor, { type: 'customer', id: partyId }, 'portal.removed', { kind });
  });
}

/** Per person: do they have access, or an invitation waiting? */
export function portalStates(db: Db, tenantId: string, kind: PortalKind) {
  return run(db, tenantId, async (tx) => {
    const r = await rows<{ partyId: string; state: 'active' | 'invited' }>(tx, sql`
      select party_id as "partyId", case when bool_or(accepted_at is not null) then 'active' else 'invited' end as state
      from property.portal_access where kind = ${kind} and revoked_at is null and (accepted_at is not null or expires_at > now()) group by party_id`);
    return new Map(r.map((x) => [x.partyId, x.state]));
  });
}

export async function findPortalInvite(db: Db, token: string) {
  const [r] = await rows<{ email: string; party_name: string; business: string; slug: string; state: 'open' | 'used' | 'expired' | 'invalid'; kind: PortalKind }>(
    db, sql`select * from property.portal_invite(${hash(token)})`);
  return r ?? null;
}

/** Returns the workspace address, or null when the link or the email does not fit. */
export async function acceptPortalInvite(db: Db, token: string, userId: string): Promise<string | null> {
  const [r] = await rows<{ slug: string | null }>(db, sql`select property.portal_accept(${hash(token)}, ${userId}) as slug`);
  return r?.slug ?? null;
}

export async function portalFor(db: Db, userId: string, slug: string, kind: PortalKind) {
  const [r] = await rows<{ tenant_id: string; party_id: string; party_name: string; business: string; timezone: string }>(
    db, sql`select * from property.portal_for(${userId}, ${slug}, ${kind})`);
  return r ?? null;
}

/** A transaction that can only read, and only this person's rows. */
export function asPortal<T>(db: Db, tenantId: string, kind: PortalKind, partyId: string, fn: (tx: Tx) => Promise<T>) {
  return withTenant(db, tenantId, async (tx) => {
    await tx.execute(sql`select set_config('app.portal_kind', ${kind}, true), set_config('app.party_id', ${partyId}, true),
      set_config('TimeZone', coalesce((select timezone from public.tenants where id = ${tenantId}), 'UTC'), true)`);
    await tx.execute(sql`set local transaction_read_only = on`);
    return fn(tx);
  });
}

export function ownerOverview(db: Db, tenantId: string, partyId: string) {
  return asPortal(db, tenantId, 'owner', partyId, async (tx) => ({
    properties: await rows<{ id: string; name: string; line1: string; city: string; balance: string; clearing: string }>(tx, sql`
      with funds as (select id from platform.ledger_accounts where code = '2000')
      select p.id, p.name, p.line1, p.city,
        coalesce((select sum(balance_minor) from platform.ledger_balances b where b.account_id in (select id from funds) and b.dim_key like ${'p:' + partyId + '|%'} and b.subject_id = p.id::text), 0)::text as balance,
        coalesce((select sum(amount_minor) from platform.fund_holds h where h.released_at is null and h.account_id in (select id from funds) and split_part(h.dim_key, ':', 4) = p.id::text), 0)::text as clearing
      from property.properties p order by p.name`),
    payouts: await rows<{ date: string; property: string; amount: string; status: string }>(tx, sql`
      select b.approved_at::date::text as date, p.name as property, i.amount_minor::text as amount, case when exists (select 1 from property.money_out_returns m where m.kind = 'payout' and m.item_id = i.id) then 'returned' else b.status end as status
      from property.payout_items i join property.payout_batches b on b.id = i.batch_id join property.properties p on p.id = i.property_id
      where b.status in ('approved', 'sent') order by b.approved_at desc limit 50`),
    approvals: await rows<{ id: string; workOrderId: string | null; what: string; amount: string; property: string; at: string }>(tx, sql`
      select a.id, case when a.subject_type = 'work_order' then a.subject_id end as "workOrderId", a.what, a.amount_minor::text as amount, p.name as property, a.requested_at::text as at
      from property.spend_approvals a join property.properties p on p.id = a.property_id where a.status = 'pending' order by a.requested_at`),
    repairs: await rows<{ id: string; number: string; title: string; property: string; status: string; at: string; cost: string | null; waiting: boolean }>(tx, sql`
      select w.id, w.number, w.title, p.name as property, w.status, exists (select 1 from property.spend_approvals a where a.subject_type = 'work_order' and a.subject_id = w.id and a.status = 'pending') as waiting, w.created_at::date::text as at, w.estimate_minor::text as cost
      from property.work_orders w join property.properties p on p.id = w.property_id order by w.created_at desc limit 30`),
    requests: await rows<{ id: string; amount: string; reason: string; property: string; status: string; at: string; cleared: boolean; reserve: boolean }>(tx, sql`
      select o.id, o.amount_minor::text as amount, o.reason, p.name as property, o.status, o.requested_at::date::text as at, o.cleared, o.is_reserve as reserve
      from property.owner_contributions o join property.properties p on p.id = o.property_id where o.status <> 'cancelled' order by o.requested_at desc limit 20`),
    statements: await rows<{ id: string; period: string; beginning: string; receipts: string; fees: string; payouts: string; other: string; ending: string; lines: { date: string; property: string; amount: number; what: string }[] }>(tx, sql`
      select id, period, beginning_minor::text as beginning, receipts_minor::text as receipts, fees_minor::text as fees,
        payouts_minor::text as payouts, other_minor::text as other, ending_minor::text as ending, lines
      from property.owner_statements order by period desc limit 36`),
  }));
}

/** One repair for an owner of the home: photos before and after, the cost, their decision, and every step (not the team's own notes). */
export function ownerRepair(db: Db, tenantId: string, partyId: string, id: string) {
  return asPortal(db, tenantId, 'owner', partyId, async (tx) => {
    const [w] = await rows<{ id: string; number: string; title: string; description: string | null; property: string; status: string; priority: string; source: string; cost: string | null;
      scheduledOn: string | null; reported: string; doneOn: string | null; doneNote: string | null; confirmed: string | null; cancelReason: string | null; sent: boolean }>(tx, sql`
      select w.id, w.number, w.title, w.description, p.name as property, w.status, w.priority, w.source, w.estimate_minor::text as cost, w.scheduled_on::text as "scheduledOn", w.created_at::date::text as reported,
        w.completed_at::date::text as "doneOn", w.completion_note as "doneNote", w.tenant_confirmation as confirmed, w.cancel_reason as "cancelReason", w.vendor_party_id is not null as sent
      from property.work_orders w join property.properties p on p.id = w.property_id where w.id = ${id}`);
    if (!w) return null;
    return {
      ...w,
      approvals: await rows<{ id: string; amount: string; status: string; note: string | null; asked: string; decided: string | null }>(tx, sql`select id, amount_minor::text as amount, status, note, requested_at::date::text as asked, decided_at::date::text as decided
        from property.spend_approvals where subject_type = 'work_order' and subject_id = ${id} and status <> 'cancelled' order by requested_at desc`),
      photos: await rows<{ id: string; title: string; proof: boolean }>(tx, sql`select id, title, proof from property.documents where subject_type = 'work_order' and subject_id = ${id} and kind = 'photo' order by created_at`),
      events: await rows<{ id: string; body: string; at: string }>(tx, sql`select id, body, created_at::text as at from property.work_order_events
        where work_order_id = ${id} and kind <> 'note' and by_who <> 'system' order by created_at, id`),
    };
  });
}

export function tenantOverview(db: Db, tenantId: string, partyId: string) {
  return asPortal(db, tenantId, 'tenant', partyId, async (tx) => ({
    leases: await rows<{ property: string; line1: string; rent: string; owed: string; deposit: string }>(tx, sql`
      select p.name as property, p.line1, l.rent_minor::text as rent,
        (coalesce((select sum(amount_minor) from property.charges c where c.lease_id = l.id), 0)
          - coalesce((select sum(a.amount_minor) from property.allocations a join property.charges c on c.id = a.charge_id where c.lease_id = l.id and a.reversed_at is null), 0))::text as owed,
        coalesce((select sum(b.balance_minor) from platform.ledger_balances b
          where b.account_id in (select id from platform.ledger_accounts where code = '2100') and b.subject_id = l.id::text), 0)::text as deposit
      from property.leases l join property.properties p on p.id = l.property_id where l.status = 'active' order by l.number`),
    // Only once approved: a draft can still change. "Sent" only once the office marks it sent (QA AM-G-12).
    deposits: await rows<{ movedOut: string; held: string; applied: string; refund: string; sentOn: string | null; lines: { description: string; amountMinor: number }[] }>(tx, sql`
      select surrendered_on::text as "movedOut", held_minor::text as held, applied_minor::text as applied, refund_minor::text as refund, sent_at::date::text as "sentOn", lines
      from property.deposit_dispositions where status = 'approved' order by surrendered_on desc limit 10`),
    charges: await rows<{ due: string; code: string; amount: string; paid: string }>(tx, sql`
      select c.due_on::text as due, c.code, c.amount_minor::text as amount,
        coalesce((select sum(a.amount_minor) from property.allocations a where a.charge_id = c.id and a.reversed_at is null), 0)::text as paid
      from property.charges c order by c.due_on desc, c.code limit 60`),
    payments: await rows<{ date: string; method: string; amount: string; refunded: string; status: 'pending' | 'cleared' | 'returned' }>(tx, sql`
      select received_at::date::text as date, method, amount_minor::text as amount, refunded_minor::text as refunded, status from property.receipts where return_code is distinct from 'MISTAKE' order by received_at desc limit 60`),
  }));
}

/** Every portal a person can open, across workspaces (QA DR-13: where a tenant or owner lands after signing in). */
export async function portalsOf(db: Db, userId: string): Promise<{ slug: string; kind: PortalKind; business: string }[]> {
  return rows<{ slug: string; kind: PortalKind; business: string }>(db, sql`select * from property.portals_of(${userId})`);
}
