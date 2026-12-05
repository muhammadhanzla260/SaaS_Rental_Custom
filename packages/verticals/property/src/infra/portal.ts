/** The owner portal: invitations, and what a signed-in owner may see. Read-only by design. */
import { createHash, randomBytes } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { audit, OrgError, withTenant, type Actor, type Db, type Tx } from '@rental/db';
import { run } from './run';

const rows = async <T extends Record<string, unknown>>(tx: Tx | Db, q: ReturnType<typeof sql>) => Array.from(await tx.execute<T>(q)) as T[];
const hash = (token: string) => createHash('sha256').update(token).digest('hex');
const DAYS = 7;

/** A new link replaces any earlier unused one. The token is returned once and only its hash is stored. */
export function inviteOwner(db: Db, tenantId: string, actor: Actor, partyId: string) {
  return run(db, tenantId, async (tx) => {
    if (actor.type !== 'user' || !actor.userId) throw new OrgError('A team member must send invitations.', 'forbidden');
    const [owner] = await rows<{ email: string | null; name: string }>(tx, sql`
      select c.email::text as email, c.display_name as name from public.customers c
      join platform.party_roles r on r.party_id = c.id and r.tenant_id = c.tenant_id and r.role = 'owner' and r.until is null
      where c.id = ${partyId}`);
    if (!owner) throw new OrgError('Owner not found.', 'not_found');
    if (!owner.email) throw new OrgError('Add an email address for this owner first.', 'invalid');
    const token = randomBytes(32).toString('base64url');
    await tx.execute(sql`update property.portal_access set revoked_at = now() where party_id = ${partyId} and accepted_at is null and revoked_at is null`);
    await tx.execute(sql`insert into property.portal_access (tenant_id, party_id, email, token_hash, expires_at, invited_by)
      values (${tenantId}, ${partyId}, ${owner.email}, ${hash(token)}, now() + make_interval(days => ${DAYS}), ${actor.userId})`);
    await audit(tx, tenantId, actor, { type: 'customer', id: partyId }, 'portal.invited');
    return { token, email: owner.email, name: owner.name };
  });
}

export function removeOwnerAccess(db: Db, tenantId: string, actor: Actor, partyId: string) {
  return run(db, tenantId, async (tx) => {
    await tx.execute(sql`update property.portal_access set revoked_at = now() where party_id = ${partyId} and revoked_at is null`);
    await audit(tx, tenantId, actor, { type: 'customer', id: partyId }, 'portal.removed');
  });
}

/** Per owner: do they have access, or an invitation waiting? */
export function portalStates(db: Db, tenantId: string) {
  return run(db, tenantId, async (tx) => {
    const r = await rows<{ partyId: string; state: 'active' | 'invited' }>(tx, sql`
      select party_id as "partyId", case when bool_or(accepted_at is not null) then 'active' else 'invited' end as state
      from property.portal_access where revoked_at is null and (accepted_at is not null or expires_at > now()) group by party_id`);
    return new Map(r.map((x) => [x.partyId, x.state]));
  });
}

export async function findPortalInvite(db: Db, token: string) {
  const [r] = await rows<{ email: string; party_name: string; business: string; slug: string; state: 'open' | 'used' | 'expired' | 'invalid' }>(
    db, sql`select * from property.portal_invite(${hash(token)})`);
  return r ?? null;
}

/** Returns the workspace address, or null when the link or the email does not fit. */
export async function acceptPortalInvite(db: Db, token: string, userId: string): Promise<string | null> {
  const [r] = await rows<{ slug: string | null }>(db, sql`select property.portal_accept(${hash(token)}, ${userId}) as slug`);
  return r?.slug ?? null;
}

export async function portalFor(db: Db, userId: string, slug: string) {
  const [r] = await rows<{ tenant_id: string; party_id: string; party_name: string; business: string; timezone: string }>(
    db, sql`select * from property.portal_for(${userId}, ${slug})`);
  return r ?? null;
}

/** A transaction that can only read, and only this owner's rows. */
export function asOwner<T>(db: Db, tenantId: string, partyId: string, fn: (tx: Tx) => Promise<T>) {
  return withTenant(db, tenantId, async (tx) => {
    await tx.execute(sql`select set_config('app.portal_kind', 'owner', true), set_config('app.party_id', ${partyId}, true),
      set_config('TimeZone', coalesce((select timezone from public.tenants where id = ${tenantId}), 'UTC'), true)`);
    await tx.execute(sql`set local transaction_read_only = on`);
    return fn(tx);
  }, { verticals: 'all' });
}

export function ownerOverview(db: Db, tenantId: string, partyId: string) {
  return asOwner(db, tenantId, partyId, async (tx) => ({
    properties: await rows<{ id: string; name: string; line1: string; city: string; balance: string; clearing: string }>(tx, sql`
      with funds as (select id from platform.ledger_accounts where code = '2000')
      select p.id, p.name, p.line1, p.city,
        coalesce((select sum(balance_minor) from platform.ledger_balances b where b.account_id in (select id from funds) and b.dim_key like ${'p:' + partyId + '|%'} and split_part(b.dim_key, ':', 4) = p.id::text), 0)::text as balance,
        coalesce((select sum(amount_minor) from platform.fund_holds h where h.released_at is null and h.account_id in (select id from funds) and split_part(h.dim_key, ':', 4) = p.id::text), 0)::text as clearing
      from property.properties p order by p.name`),
    payouts: await rows<{ date: string; property: string; amount: string; status: string }>(tx, sql`
      select b.approved_at::date::text as date, p.name as property, i.amount_minor::text as amount, b.status
      from property.payout_items i join property.payout_batches b on b.id = i.batch_id join property.properties p on p.id = i.property_id
      where b.status in ('approved', 'sent') order by b.approved_at desc limit 50`),
    statements: await rows<{ id: string; period: string; beginning: string; receipts: string; fees: string; payouts: string; other: string; ending: string; lines: { date: string; property: string; amount: number; what: string }[] }>(tx, sql`
      select id, period, beginning_minor::text as beginning, receipts_minor::text as receipts, fees_minor::text as fees,
        payouts_minor::text as payouts, other_minor::text as other, ending_minor::text as ending, lines
      from property.owner_statements order by period desc limit 36`),
  }));
}
