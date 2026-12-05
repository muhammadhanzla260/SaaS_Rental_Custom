/**
 * CI gate (plan finding W8): every table must declare its row-level security. A table without RLS,
 * or with RLS but no policy, fails the build unless it is listed below with the reason.
 *
 *   npx tsx scripts/check-policies.ts      (after migrations, as the owner)
 */
import postgres from 'postgres';
import { requireEnv } from './env';

/** Tables that are deliberately outside tenant RLS, and why. Adding one needs a review. */
const EXEMPT: Record<string, string> = {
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
};

const sql = postgres(requireEnv('DATABASE_URL_OWNER'), { max: 1, onnotice: () => {} });
try {
  const rows = await sql<{ table: string; rls: boolean; policies: number }[]>`
    select case when n.nspname = 'public' then c.relname else n.nspname || '.' || c.relname end as table, c.relrowsecurity as rls,
           (select count(*)::int from pg_policy p where p.polrelid = c.oid) as policies
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname in ('public', 'cars', 'events', 'platform', 'property') and c.relkind in ('r', 'p') and not c.relispartition
    order by 1`;
  const problems = rows.filter((r) => !EXEMPT[r.table] && (!r.rls || r.policies === 0));
  const staleExempt = Object.keys(EXEMPT).filter((t) => !rows.some((r) => r.table === t));
  for (const p of problems) console.error(`✗ ${p.table}: ${!p.rls ? 'row-level security is off' : 'no policy'}`);
  for (const t of staleExempt) console.error(`✗ exemption for missing table ${t}: remove it`);
  // Every guarded table must also refuse portal sessions (owner and tenant logins).
  const open = await sql<{ table: string }[]>`
    select format('%s.%s', n.nspname, c.relname) as table from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname in ('public', 'cars', 'events', 'platform', 'property') and c.relkind in ('r', 'p') and not c.relispartition
      and exists (select 1 from pg_policy p where p.polrelid = c.oid)
      and not exists (select 1 from pg_policy p where p.polrelid = c.oid and p.polname like 'portal%' and not p.polpermissive)`;
  for (const o of open) console.error(`x ${o.table}: no portal policy (SELECT app_enable_portal_deny('${o.table}'::regclass))`);
  if (open.length) process.exitCode = 1;
  // A partition is reached through its parent, whose policies apply; direct access would skip them (QA JG-01).
  const parts = await sql<{ table: string }[]>`
    select format('%s.%s', n.nspname, c.relname) as table from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname in ('public', 'cars', 'events', 'platform', 'property') and c.relispartition
      and (has_table_privilege('rental_app', c.oid, 'SELECT') or has_table_privilege('rental_app', c.oid, 'INSERT')
        or has_table_privilege('rental_app', c.oid, 'UPDATE') or has_table_privilege('rental_app', c.oid, 'DELETE'))`;
  for (const p of parts) console.error(`x ${p.table}: partition open to rental_app (REVOKE ALL ON ${p.table} FROM rental_app)`);
  if (parts.length) process.exitCode = 1;
  if (problems.length || staleExempt.length) {
    console.error(`\n${problems.length + staleExempt.length} table policy problem(s). Every table needs RLS and a policy (or a reviewed exemption).`);
    process.exitCode = 1;
  } else {
    console.log(`✓ ${rows.length} tables: every table has row-level security and a policy (${Object.keys(EXEMPT).length} reviewed exemptions).`);
  }
} finally {
  await sql.end();
}
