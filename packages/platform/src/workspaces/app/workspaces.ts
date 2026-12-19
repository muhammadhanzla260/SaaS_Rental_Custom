/**
 * Workspaces (tenants) and who belongs to them: the same in every product database (platform baseline).
 * Moved from @rental/db (plan task S2-02) so every app creates, finds and opens workspaces the same way.
 */
import { randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { sha256Hex, withTenant, type AnyDb as Db } from '@rental/platform-db';
import { memberships, tenants } from '@rental/platform-db/schema';
import { audit, type Actor } from '../../audit/contract';
import { OrgError } from '../../errors/contract';
import type { Role } from '@rental/kernel';

export type Tenant = typeof tenants.$inferSelect;
export type Membership = typeof memberships.$inferSelect;

/** Free when no live org uses it and it was not released in the last 90 days. */
export async function isSlugAvailable(db: Db, slug: string): Promise<boolean> {
  const [row] = await db.execute<{ taken: boolean }>(sql`select app_slug_taken(${slug}) as taken`);
  return !row?.taken;
}

/** The app role may read only the current workspace's row, so the slug is resolved to an id first. */
export async function getTenantBySlug(db: Db, slug: string): Promise<Tenant | null> {
  const [hit] = await db.execute<{ id: string | null }>(sql`select app_tenant_id_by_slug(${slug}) as id`);
  if (!hit?.id) return null;
  return withTenant(db, hit.id, async (tx) => (await tx.select().from(tenants).where(eq(tenants.id, hit.id!)).limit(1))[0] ?? null);
}

export type UserTenant = {
  tenant_id: string; slug: string; name: string; role: Role; brand_color: string; logo_file_id: string | null;
  status: string; onboarded: boolean; locations: number; verticals: string[];
};

/** Organizations a user belongs to (crosses tenants, so it uses a SECURITY DEFINER function). */
export async function listUserTenants(db: Db, userId: string): Promise<UserTenant[]> {
  const rows = await db.execute<UserTenant>(sql`select * from app_user_tenants(${userId})`);
  return [...rows];
}

/** Membership of the signed-in user in the tenant with this slug, or null. */
export async function resolveTenantMembership(db: Db, slug: string, userId: string) {
  const tenant = await getTenantBySlug(db, slug);
  if (!tenant || tenant.status === 'closed') return null;
  const membership = await withTenant(db, tenant.id, async (tx) => {
    const rows = await tx
      .select()
      .from(memberships)
      .where(and(eq(memberships.userId, userId), eq(memberships.status, 'active')))
      .limit(1);
    return rows[0] ?? null;
  });
  return { tenant, membership };
}

/** What a new workspace starts with. The product decides the region values and its own settings. */
export type NewWorkspace = {
  slug: string;
  name: string;
  country: string;
  timezone: string;
  currency: string;
  locale: string;
  settings: unknown;
  plan?: 'starter' | 'growth' | 'scale';
  status?: 'trial' | 'active' | 'past_due';
  /** Which product the workspace runs (the database default is events). */
  verticals?: ('events' | 'cars' | 'property')[];
};

/**
 * Creates a workspace (registration, or the platform console). With `owner` the person becomes its owner
 * now; without (console), the owner joins through an invitation.
 */
export async function insertWorkspace(db: Db, owner: { userId: string; ip?: string | null } | null, input: NewWorkspace, actor?: Actor): Promise<Tenant> {
  if (!(await isSlugAvailable(db, input.slug))) throw new OrgError('That workspace URL is already taken.', 'slug_taken');
  return db.transaction(async (tx) => {
    // The new row is only readable as the current workspace, so become it before inserting.
    const id = randomUUID();
    await tx.execute(sql`select set_config('app.tenant_id', ${id}, true)`);
    const [tenant] = await tx
      .insert(tenants)
      .values({
        id,
        slug: input.slug,
        name: input.name,
        status: input.status ?? 'trial',
        plan: input.plan ?? 'growth',
        country: input.country,
        addressCountry: input.country,
        timezone: input.timezone,
        currency: input.currency,
        locale: input.locale,
        settings: input.settings,
        ...(input.verticals ? { verticals: input.verticals } : {}),
      })
      .returning();
    if (!tenant) throw new Error('Tenant insert returned nothing');
    await tx.execute(sql`select set_config('app.tenant_id', ${tenant.id}, true)`);
    if (owner) await tx.insert(memberships).values({ tenantId: tenant.id, userId: owner.userId, role: 'owner' });
    const who: Actor = actor ?? { type: 'user', userId: owner?.userId ?? null, ip: owner?.ip ?? null };
    await audit(tx, tenant.id, who, { type: 'tenant', id: tenant.id }, 'tenant.created', {
      slug: input.slug, name: input.name, plan: tenant.plan, status: tenant.status, timezone: tenant.timezone, currency: input.currency,
    });
    return tenant;
  });
}

/** A free workspace address from a business name: desert-wheels, then desert-wheels-2, -3 ... (DR-02). */
export async function freeSlugFor(db: Db, base: string): Promise<string> {
  const root = base.replace(/-+$/, '').slice(0, 34) || 'rental';
  for (let i = 1; i <= 50; i++) {
    const s = i === 1 ? root : `${root}-${i}`;
    if (await isSlugAvailable(db, s)) return s;
  }
  return `${root}-${randomUUID().slice(0, 6)}`;
}

/** Platform admins (the Rent Hatch team), per database. */
export async function isPlatformAdmin(db: Db, userId: string): Promise<boolean> {
  const [row] = await db.execute<{ ok: boolean }>(sql`select app_is_platform_admin(${userId}) as ok`);
  return !!row?.ok;
}

export type SupportMode = 'view' | 'fix';

/** An open support session of this platform admin in this workspace, or null. 'fix' sessions act as a workspace Admin. */
export async function activeImpersonation(db: Db, userId: string, sessionToken: string, tenantId: string) {
  const [row] = await db.execute<{ id: string; reason: string; started_at: string; mode: string }>(
    sql`select * from app_active_support(${userId}, ${sha256Hex(sessionToken)}, ${tenantId}::uuid)`,
  );
  return row ? { id: row.id, reason: row.reason, startedAt: new Date(row.started_at), mode: (row.mode === 'fix' ? 'fix' : 'view') as SupportMode } : null;
}
