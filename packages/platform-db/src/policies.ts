/**
 * Every table must declare its row-level security (plan finding W8). A table without RLS, or with RLS but no
 * policy, is a problem unless it is exempt with the reason. Run after migrations, as the owner, on every
 * product database (each product passes the schemas it owns).
 */
import type { Sql } from 'postgres';

/** Platform tables that are deliberately outside tenant RLS, and why. Adding one needs a review. */
export const POLICY_EXEMPT: Record<string, string> = {
  users: 'login table (better-auth); finding W5: moves behind definer functions',
  sessions: 'login table (better-auth); W5',
  accounts: 'login table (better-auth); W5',
  verifications: 'login table (better-auth); W5',
  webhook_events: 'gateway events before they are matched to a workspace; RLS on with no policy, reached only through definer functions',
  two_factors: 'login table (better-auth two-factor; secrets encrypted by better-auth); W5',
  platform_impersonations: 'RLS on with no policy = no access for the app role; only definer functions read it',
  released_slugs: 'RLS on with no policy = no access for the app role; only definer functions read it',
  auth_throttle: 'RLS on with no policy = no access for the app role; only app_throttle_* definer functions (0058)',
  activity_events: 'platform activity log: RLS on with no policy; written by app_log_activity, read only by the platform owner through app_platform_activity* (0069)',
  site_pricing: 'marketing-site prices: RLS on with no policy; read by app_site_pricing, written only by a platform admin through app_platform_set_site_pricing (0071)',
  site_pricing_history: 'every site_pricing save: RLS on with no policy; read only by a platform admin through app_platform_site_pricing_history (0071)',
};

export type PolicyReport = { tables: number; problems: string[] };

/** `schemas`: public plus the product's own schemas. Tables outside public are named schema.table. */
export async function checkPolicies(sql: Sql, schemas: string[], extraExempt: Record<string, string> = {}): Promise<PolicyReport> {
  const exempt = { ...POLICY_EXEMPT, ...extraExempt };
  const rows = await sql<{ table: string; rls: boolean; policies: number }[]>`
    select case when n.nspname = 'public' then c.relname else n.nspname || '.' || c.relname end as table, c.relrowsecurity as rls,
           (select count(*)::int from pg_policy p where p.polrelid = c.oid) as policies
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = any(${schemas}) and c.relkind in ('r', 'p') and not c.relispartition
    order by 1`;
  const problems = rows.filter((r) => !exempt[r.table] && (!r.rls || r.policies === 0)).map((p) => `${p.table}: ${!p.rls ? 'row-level security is off' : 'no policy'}`);
  for (const t of Object.keys(exempt)) if (!rows.some((r) => r.table === t)) problems.push(`exemption for missing table ${t}: remove it`);
  return { tables: rows.length, problems };
}
