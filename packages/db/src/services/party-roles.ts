/**
 * Party roles and the verified phone (property plan PM0-01). Shared by all verticals: a party is a row
 * in `customers`, and may be an owner, a tenant, a vendor and so on. Permission checks belong to the
 * caller (server action), as for the other services.
 */
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { defineEvent } from '@rental/kernel';
import { withTenant, type Db, type Tx } from '../client';
import { customers, partyRoles } from '../schema';
import { audit, type Actor } from './audit';
import { OrgError } from './errors';
import { appendEvent, type EventActor } from './outbox';

export const PARTY_ROLES = ['customer', 'owner', 'tenant', 'applicant', 'vendor', 'occupant', 'guarantor', 'hoa', 'emergency_contact'] as const;
export type PartyRole = (typeof PARTY_ROLES)[number];

const roleSchema = z.enum(PARTY_ROLES);
const phoneSchema = z.string().trim().regex(/^\+?[0-9 ()-]{7,25}$/, 'Enter a valid phone number.');
const roleChange = z.object({ partyId: z.uuid(), role: roleSchema });

export const PartyRoleAdded = defineEvent('platform.PartyRoleAdded.v1', { schema: roleChange, description: 'A party was given a role' });
export const PartyRoleEnded = defineEvent('platform.PartyRoleEnded.v1', { schema: roleChange, description: 'A party role was ended' });

const eventActor = (a: Actor): EventActor =>
  a.type === 'user' && a.userId ? { kind: 'user', id: a.userId } : { kind: 'system', id: null };

async function assertParty(tx: Tx, tenantId: string, partyId: string) {
  const [p] = await tx.select({ id: customers.id }).from(customers).where(and(eq(customers.tenantId, tenantId), eq(customers.id, partyId))).limit(1);
  if (!p) throw new OrgError('Person not found.', 'not_found');
}

const sameRole = (tenantId: string, partyId: string, role: PartyRole) =>
  and(eq(partyRoles.tenantId, tenantId), eq(partyRoles.partyId, partyId), eq(partyRoles.role, role));

/** Give a party a role inside the caller's transaction. Safe to repeat; an ended role is reopened. */
export async function addPartyRoleTx(tx: Tx, tenantId: string, actor: Actor, partyId: string, role: PartyRole): Promise<boolean> {
  roleSchema.parse(role);
  await assertParty(tx, tenantId, partyId);
  const changed = await tx
    .insert(partyRoles)
    .values({ tenantId, partyId, role, createdBy: actor.userId ?? 'system' })
    .onConflictDoUpdate({
      target: [partyRoles.tenantId, partyRoles.partyId, partyRoles.role],
      set: { since: new Date(), until: null },
      // Only an ended role changes; the audit log keeps the earlier period.
      setWhere: sql`${partyRoles.until} is not null`,
    })
    .returning({ role: partyRoles.role });
  if (!changed.length) return false;
  await audit(tx, tenantId, actor, { type: 'customer', id: partyId }, 'party.role_added', { role });
  await appendEvent(tx, tenantId, PartyRoleAdded, { key: `${partyId}:${role}`, actor: eventActor(actor), payload: { partyId, role } });
  return true;
}

export function addPartyRole(db: Db, tenantId: string, actor: Actor, partyId: string, role: PartyRole) {
  return withTenant(db, tenantId, (tx) => addPartyRoleTx(tx, tenantId, actor, partyId, role), { verticals: 'all' });
}

export function endPartyRole(db: Db, tenantId: string, actor: Actor, partyId: string, role: PartyRole) {
  return withTenant(db, tenantId, async (tx) => {
    const ended = await tx
      .update(partyRoles)
      .set({ until: new Date() })
      .where(and(sameRole(tenantId, partyId, roleSchema.parse(role)), isNull(partyRoles.until)))
      .returning({ role: partyRoles.role });
    if (!ended.length) throw new OrgError('This person does not have that role.', 'not_found');
    await audit(tx, tenantId, actor, { type: 'customer', id: partyId }, 'party.role_ended', { role });
    await appendEvent(tx, tenantId, PartyRoleEnded, { key: `${partyId}:${role}`, actor: eventActor(actor), payload: { partyId, role } });
  }, { verticals: 'all' });
}

/** All roles a party has held; current ones have `until` null. */
export function listPartyRoles(db: Db, tenantId: string, partyId: string) {
  return withTenant(db, tenantId, (tx) =>
    tx.select({ role: partyRoles.role, since: partyRoles.since, until: partyRoles.until })
      .from(partyRoles)
      .where(and(eq(partyRoles.tenantId, tenantId), eq(partyRoles.partyId, partyId)))
      .orderBy(asc(partyRoles.role)),
  );
}

/** Record the number a member has confirmed belongs to this person (used for callbacks). */
export function setVerifiedPhone(db: Db, tenantId: string, actor: Actor, partyId: string, phone: string) {
  const number = phoneSchema.parse(phone);
  return withTenant(db, tenantId, async (tx) => {
    if (actor.type !== 'user' || !actor.userId) throw new OrgError('A team member must verify a phone number.', 'forbidden');
    const updated = await tx
      .update(customers)
      .set({ verifiedPhone: number, verifiedPhoneAt: new Date(), verifiedPhoneBy: actor.userId })
      .where(and(eq(customers.tenantId, tenantId), eq(customers.id, partyId)))
      .returning({ id: customers.id });
    if (!updated.length) throw new OrgError('Person not found.', 'not_found');
    // The number itself stays out of the audit log; the last digits are enough to trace it.
    await audit(tx, tenantId, actor, { type: 'customer', id: partyId }, 'party.phone_verified', { last4: number.replace(/\D/g, '').slice(-4) });
  }, { verticals: 'all' });
}
