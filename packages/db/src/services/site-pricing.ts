/** Marketing-site pricing (migration 0071): public read, platform-admin write with a kept history. */
import { sql } from 'drizzle-orm';
import { normalizeSitePricing, type SitePricing } from '@rental/core/site-pricing';
import type { Db } from '../client';

/** The published config, filled out with defaults (the defaults alone when nothing was saved yet). */
export async function getSitePricing(db: Db): Promise<SitePricing> {
  const [row] = await db.execute<{ config: unknown }>(sql`select app_site_pricing() as config`);
  return normalizeSitePricing(row?.config ?? null);
}

/** Save a new config (already validated by the caller). Throws 42501 for a non-admin. */
export async function setSitePricing(db: Db, adminId: string, config: SitePricing): Promise<string> {
  const { updatedAt: _ignored, ...body } = config;
  const [row] = await db.execute<{ at: string | Date }>(sql`select app_platform_set_site_pricing(${adminId}, ${JSON.stringify(body)}::jsonb) as at`);
  return new Date(row!.at).toISOString();
}

export type SitePricingVersion = { at: string; adminName: string | null; config: SitePricing };

export async function listSitePricingHistory(db: Db, adminId: string, limit = 20): Promise<SitePricingVersion[]> {
  const rows = await db.execute<{ at: string | Date; admin_name: string | null; config: unknown }>(
    sql`select at, admin_name, config from app_platform_site_pricing_history(${adminId}, ${limit})`,
  );
  return rows.map((r) => ({ at: new Date(r.at).toISOString(), adminName: r.admin_name, config: normalizeSitePricing(r.config) }));
}
