/**
 * Platform console actions on one product database (the property console; the events console still has
 * its own copies in @rental/db). Every function takes the admin's user id and checks it again here; every
 * change is written to the workspace's own audit log as actor "platform".
 */
import { and, eq, sql } from 'drizzle-orm';
import { RESERVED_SLUGS } from '@rental/kernel';
import { sha256Hex, withTenant, type AnyDb as Db } from '@rental/platform-db';
import { memberships, tenants } from '@rental/platform-db/schema';
import { audit, diff, type Actor } from '../../audit/contract';
import { OrgError } from '../../errors/contract';
import { loginByEmail } from '../../throttle/contract';
import { insertWorkspace, isPlatformAdmin, type Tenant } from '../../workspaces/contract';

export type ConsolePlan = 'starter' | 'growth' | 'scale';
export type ConsoleEditableStatus = 'trial' | 'active' | 'past_due' | 'suspended';

const platformActor = (adminId: string, ip?: string | null): Actor => ({ type: 'platform', userId: adminId, ip: ip ?? null });

async function assertAdmin(db: Db, adminId: string) {
  if (!(await isPlatformAdmin(db, adminId))) throw new OrgError('Only the platform owner can do this.', 'forbidden');
}

export type ConsoleNewOrg = {
  name: string; slug: string; country: string; timezone: string; currency: string; locale: string;
  plan: ConsolePlan; status: 'trial' | 'active' | 'past_due'; ownerEmail: string; verticals: string[];
};

/**
 * A new workspace from the console, owned by someone who already has an account in this app (they signed
 * up and confirmed their email). The owner is a member straight away; nothing is emailed.
 */
export async function consoleCreateOrg(db: Db, adminId: string, input: ConsoleNewOrg, ip?: string | null): Promise<{ tenant: Tenant; ownerId: string }> {
  await assertAdmin(db, adminId);
  if (RESERVED_SLUGS.has(input.slug)) throw new OrgError('That address is reserved. Pick another.', 'slug_taken');
  const owner = await loginByEmail(db, input.ownerEmail.trim().toLowerCase());
  if (!owner) throw new OrgError('No account with that email in this app yet. Ask the owner to sign up first, then create the workspace for them.', 'invalid');
  if (!owner.emailVerified) throw new OrgError('That account has not confirmed its email yet.', 'invalid');
  const tenant = await insertWorkspace(
    db,
    { userId: owner.id, ip },
    { slug: input.slug, name: input.name, country: input.country, timezone: input.timezone, currency: input.currency, locale: input.locale, settings: {}, verticals: input.verticals as Tenant['verticals'], plan: input.plan, status: input.status },
    platformActor(adminId, ip),
  );
  return { tenant, ownerId: owner.id };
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
