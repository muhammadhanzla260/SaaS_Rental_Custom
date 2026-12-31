/**
 * Clients: owners who signed with us. A lead becomes a client the moment the agreement is signed, and an owner
 * whose home is already managed is a client too, even when they never came in as a lead. One entry per person.
 */
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../db';
import { run } from './run';

/** Rented, waiting for a tenant, or still going through the owner's first checks. */
export type ClientHomeStatus = 'rented' | 'vacant' | 'setup';
export type OwnerClient = {
  id: string; name: string; email: string | null; phone: string | null; signedAt: string | null;
  homes: { id: string; name: string; address: string; status: ClientHomeStatus; tenant: string | null; checklistId: string | null }[];
  /** The inquiries this client signed, newest first. */
  agreements: { leadId: string; address: string | null; signedAt: string; referralDue: boolean; notes: string | null }[];
  /** Money asked for and not paid yet, in cents. */
  reserveDue: string; otherDue: string;
};

export function listOwnerClients(db: Db, tenantId: string, partyId?: string): Promise<OwnerClient[]> {
  const only = partyId ? z.uuid().parse(partyId) : null;
  return run(db, tenantId, async (tx) => Array.from(await tx.execute<OwnerClient>(sql`
    with home as (
      select s.owner_party_id as party, p.id, p.name, p.line1 || ', ' || p.city as address,
        (select c.display_name from property.leases l join public.customers c on c.id = l.tenant_party_id and c.tenant_id = l.tenant_id
          where l.property_id = p.id and l.status = 'active' limit 1) as tenant,
        exists (select 1 from property.leases l where l.property_id = p.id and l.status = 'active') as rented,
        (select k.id from property.checklists k where k.kind = 'owner_onboarding' and k.subject_id = p.id and k.status <> 'approved' limit 1) as checklist
      from property.ownership_sets o
      join property.ownership_shares s on s.ownership_set_id = o.id and s.tenant_id = o.tenant_id
      join property.properties p on p.id = o.property_id and p.tenant_id = o.tenant_id
      where o.effective @> current_date),
    signed as (select * from property.owner_leads where stage = 'signed' and owner_party_id is not null),
    party as (select party as id from home union select owner_party_id from signed)
    select c.id, c.display_name as name, c.email::text as email, c.phone,
      (select to_char(min(g.signed_at), 'YYYY-MM-DD') from signed g where g.owner_party_id = c.id) as "signedAt",
      coalesce((select json_agg(json_build_object('id', h.id, 'name', h.name, 'address', h.address, 'tenant', h.tenant, 'checklistId', h.checklist,
        'status', case when h.rented then 'rented' when h.checklist is not null then 'setup' else 'vacant' end) order by h.name) from home h where h.party = c.id), '[]') as homes,
      coalesce((select json_agg(json_build_object('leadId', g.id, 'address', g.property_address, 'signedAt', to_char(g.signed_at, 'YYYY-MM-DD'), 'notes', g.notes,
        'referralDue', g.referral_asked_at is null and (exists (select 1 from property.owner_statements t where t.owner_party_id = c.id)
          or exists (select 1 from home h join property.leases l on l.property_id = h.id where h.party = c.id and l.created_at > g.signed_at))) order by g.signed_at desc) from signed g where g.owner_party_id = c.id), '[]') as agreements,
      coalesce((select sum(m.amount_minor) from property.owner_contributions m where m.owner_party_id = c.id and m.status = 'requested' and m.is_reserve), 0)::text as "reserveDue",
      coalesce((select sum(m.amount_minor) from property.owner_contributions m where m.owner_party_id = c.id and m.status = 'requested' and not m.is_reserve), 0)::text as "otherDue"
    from party join public.customers c on c.id = party.id
    where ${only}::uuid is null or c.id = ${only}::uuid
    order by (select max(g.signed_at) from signed g where g.owner_party_id = c.id) desc nulls last, c.display_name`)));
}
