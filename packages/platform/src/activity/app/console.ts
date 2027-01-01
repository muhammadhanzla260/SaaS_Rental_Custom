/**
 * Platform console actions on one product database (the property console; the events console still has
 * its own copies in @rental/db). Every function takes the admin's user id and checks it again here; every
 * change is written to the workspace's own audit log as actor "platform".
 */
import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import { RESERVED_SLUGS } from '@rental/kernel';
import { sha256Hex, withTenant, type AnyDb as Db } from '@rental/platform-db';
import { invitations, memberships, tenants } from '@rental/platform-db/schema';
import { audit, diff, type Actor } from '../../audit/contract';
import { OrgError } from '../../errors/contract';
import { loginByEmail } from '../../throttle/contract';
import { createInvitationTx, insertWorkspace, isPlatformAdmin, type Tenant } from '../../workspaces/contract';

export type ConsolePlan = 'starter' | 'growth' | 'scale';
export type ConsoleEditableStatus = 'trial' | 'active' | 'past_due' | 'suspended';

const platformActor = (adminId: string, ip?: string | null): Actor => ({ type: 'platform', userId: adminId, ip: ip ?? null });

async function assertAdmin(db: Db, adminId: string) {
  if (!(await isPlatformAdmin(db, adminId))) throw new OrgError('Only the platform owner can do this.', 'forbidden');
}

export type ConsoleNewOrg = {
  name: string; slug: string; country: string; timezone: string; currency: string; locale: string;
  plan: ConsolePlan; status: 'trial' | 'active' | 'past_due'; ownerEmail: string; ownerName?: string | null; verticals: string[];
};

/**
 * A new workspace from the console. If the owner already has a confirmed account in this app they are a
 * member straight away. Otherwise the workspace starts with no members and an owner invitation: the raw
 * link token is returned once (only its hash is stored) so the caller can email it or show it.
 */
export async function consoleCreateOrg(
  db: Db, adminId: string, input: ConsoleNewOrg, ip?: string | null,
): Promise<{ tenant: Tenant; ownerId: string | null; inviteToken: string | null }> {
  await assertAdmin(db, adminId);
  if (RESERVED_SLUGS.has(input.slug)) throw new OrgError('That address is reserved. Pick another.', 'slug_taken');
  const email = input.ownerEmail.trim().toLowerCase();
  const login = await loginByEmail(db, email);
  const owner = login?.emailVerified ? login : null;
  const actor = platformActor(adminId, ip);
  const tenant = await insertWorkspace(
    db,
    owner ? { userId: owner.id, ip } : null,
    { slug: input.slug, name: input.name, country: input.country, timezone: input.timezone, currency: input.currency, locale: input.locale, settings: {}, verticals: input.verticals as Tenant['verticals'], plan: input.plan, status: input.status },
    actor,
  );
  if (owner) return { tenant, ownerId: owner.id, inviteToken: null };
  const { token } = await withTenant(db, tenant.id, (tx) =>
    createInvitationTx(tx, tenant.id, actor, { email, name: input.ownerName?.trim() || null, role: 'owner' }),
  );
  return { tenant, ownerId: null, inviteToken: token };
}

/**
 * A fresh owner invitation for a workspace that has no owner yet (the first link was lost or expired,
 * QA DR-PC-01). The open one is replaced, so only the newest link works. Returns the raw token once.
 */
export async function consoleResendOwnerInvite(db: Db, adminId: string, tenantId: string, ip?: string | null): Promise<{ tenant: Tenant; email: string; name: string | null; token: string }> {
  await assertAdmin(db, adminId);
  return withTenant(db, tenantId, async (tx) => {
    const [t] = await tx.select().from(tenants).where(eq(tenants.id, tenantId)).limit(1);
    if (!t || t.status === 'closed') throw new OrgError('Organization not found.', 'not_found');
    const [owner] = await tx.select({ id: memberships.id }).from(memberships).where(and(eq(memberships.tenantId, tenantId), eq(memberships.role, 'owner'))).limit(1);
    if (owner) throw new OrgError('This organization already has an owner. They sign in as usual.', 'invalid');
    const [last] = await tx.select({ email: invitations.email, name: invitations.name }).from(invitations)
      .where(and(eq(invitations.tenantId, tenantId), eq(invitations.role, 'owner'), isNull(invitations.acceptedAt)))
      .orderBy(desc(invitations.createdAt)).limit(1);
    if (!last) throw new OrgError('There is no owner invitation to send again. Edit the organization or create it again.', 'invalid');
    const { token } = await createInvitationTx(tx, tenantId, platformActor(adminId, ip), { email: last.email, name: last.name, role: 'owner' });
    return { tenant: t, email: last.email, name: last.name, token };
  });
}

/** Edit a workspace (business and subscription). A changed address keeps the old one blocked for 90 days. */
export async function consoleUpdateOrg(
  db: Db, adminId: string, tenantId: string,
  input: { name: string; slug: string; timezone: string; plan: ConsolePlan; status: ConsoleEditableStatus }, ip?: string | null,
): Promise<Tenant> {
  await assertAdmin(db, adminId);
  return withTenant(db, tenantId, async (tx) => {
    const [before] = await tx.select().from(tenants).where(eq(tenants.id, tenantId)).limit(1);
    if (!before || before.status === 'closed') throw new OrgError('Organization not found.', 'not_found');
    if (input.slug !== before.slug) {
      if (RESERVED_SLUGS.has(input.slug)) throw new OrgError('That address is reserved. Pick another.', 'slug_taken');
      const [taken] = await tx.execute<{ taken: boolean }>(sql`select app_slug_taken(${input.slug}) as taken`);
      if (taken?.taken) throw new OrgError('That workspace URL is already taken.', 'slug_taken');
      await tx.execute(sql`select app_release_slug(${adminId}, ${before.slug})`);
    }
    const [after] = await tx.update(tenants)
      .set({ name: input.name, slug: input.slug, timezone: input.timezone, plan: input.plan, status: input.status })
      .where(eq(tenants.id, tenantId)).returning();
    const pick = (t: Tenant) => ({ name: t.name, slug: t.slug, timezone: t.timezone, plan: t.plan, status: t.status });
    const changes = diff(pick(before), pick(after!));
    // A save that changed nothing leaves no audit row (QA JG-04).
    if (changes && Object.keys(changes).length) await audit(tx, tenantId, platformActor(adminId, ip), { type: 'tenant', id: tenantId }, 'platform.org_updated', changes);
    return after!;
  });
}

/** Suspend (members can look but change nothing) or reactivate. */
export async function consoleSetStatus(db: Db, adminId: string, tenantId: string, status: 'suspended' | 'active' | 'trial', ip?: string | null): Promise<Tenant> {
  await assertAdmin(db, adminId);
  return withTenant(db, tenantId, async (tx) => {
    const [before] = await tx.select().from(tenants).where(eq(tenants.id, tenantId)).limit(1);
    if (!before || before.status === 'closed') throw new OrgError('Organization not found.', 'not_found');
    const [after] = await tx.update(tenants).set({ status }).where(eq(tenants.id, tenantId)).returning();
    await audit(tx, tenantId, platformActor(adminId, ip), { type: 'tenant', id: tenantId }, status === 'suspended' ? 'platform.org_suspended' : 'platform.org_reactivated', {
      status: { from: before.status, to: status },
    });
    return after!;
  });
}

/**
 * Close a workspace: members lose access at once. Nothing is deleted (trust-account records must be kept), so it
 * can be restored at any time. The caller must type the workspace address exactly.
 */
export async function consoleCloseOrg(db: Db, adminId: string, tenantId: string, typedSlug: string, ip?: string | null): Promise<Tenant> {
  await assertAdmin(db, adminId);
  return withTenant(db, tenantId, async (tx) => {
    const [before] = await tx.select().from(tenants).where(eq(tenants.id, tenantId)).limit(1);
    if (!before || before.status === 'closed') throw new OrgError('Organization not found.', 'not_found');
    if (typedSlug.trim() !== before.slug) throw new OrgError(`Type ${before.slug} exactly to confirm.`, 'invalid');
    const [after] = await tx.update(tenants).set({ status: 'closed', closedAt: new Date(), purgeAfter: null }).where(eq(tenants.id, tenantId)).returning();
    await audit(tx, tenantId, platformActor(adminId, ip), { type: 'tenant', id: tenantId }, 'platform.org_closed', { previousStatus: before.status });
    return after!;
  });
}

/** Reopen a closed workspace. */
export async function consoleRestoreOrg(db: Db, adminId: string, tenantId: string, ip?: string | null): Promise<Tenant> {
  await assertAdmin(db, adminId);
  return withTenant(db, tenantId, async (tx) => {
    const [before] = await tx.select().from(tenants).where(eq(tenants.id, tenantId)).limit(1);
    if (!before || before.status !== 'closed') throw new OrgError('Only a closed organization can be restored.', 'invalid');
    // Back to the status it had when it was closed (QA JG-03); older closes fall back to active or trial.
    const [closedRow] = await tx.execute<{ previous: string | null }>(sql`
      select changes->>'previousStatus' as previous from audit_log
      where tenant_id = ${tenantId} and action = 'platform.org_closed' order by at desc limit 1`);
    const previous = closedRow?.previous;
    const status = previous && ['trial', 'active', 'past_due', 'suspended'].includes(previous) ? previous : before.onboardedAt ? 'active' : 'trial';
    const [after] = await tx.update(tenants).set({ status, closedAt: null, purgeAfter: null }).where(eq(tenants.id, tenantId)).returning();
    await audit(tx, tenantId, platformActor(adminId, ip), { type: 'tenant', id: tenantId }, 'platform.org_restored', { status: { from: 'closed', to: status } });
    return after!;
  });
}

/** Start a support session for this sign-in: 'view' is read-only, 'fix' works like a workspace Admin. */
export async function consoleStartSupport(db: Db, adminId: string, tenantId: string, sessionToken: string, reason: string, mode: 'view' | 'fix'): Promise<string> {
  await assertAdmin(db, adminId);
  const r = reason.trim();
  if (r.length < 3) throw new OrgError('Say why you are opening this organization (at least 3 characters).', 'invalid');
  // A member's own role always wins over a support session, so the banner and read-only limits would not apply (QA AM-03).
  const member = await withTenant(db, tenantId, async (tx) => (await tx.select({ id: memberships.id }).from(memberships)
    .where(and(eq(memberships.tenantId, tenantId), eq(memberships.userId, adminId), eq(memberships.status, 'active'))).limit(1))[0]);
  if (member) throw new OrgError('You are on this workspace’s team, so a support session would not apply. Open it from your workspaces instead.', 'invalid');
  const [row] = await db.execute<{ id: string }>(
    sql`select app_platform_start_support(${adminId}, ${tenantId}::uuid, ${sha256Hex(sessionToken)}, ${r.slice(0, 500)}, ${mode === 'fix' ? 'fix' : 'view'}) as id`,
  );
  return row!.id;
}

/** End this sign-in's support session (audited by the SQL function). */
export async function consoleEndSupport(db: Db, adminId: string, sessionToken: string): Promise<void> {
  await db.execute(sql`select app_platform_end_impersonation(${adminId}, ${sha256Hex(sessionToken)})`);
}
