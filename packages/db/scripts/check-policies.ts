/** CI gate: every table of the events database declares its row-level security (after migrations, as the owner). */
import postgres from 'postgres';
import { checkPolicies, POLICY_EXEMPT } from '@rental/platform-db';
import { assertApp, requireEnv } from '@rental/platform-db/env';

assertApp('events');
/** Events-database only (the property database has no site pricing). */
const EVENTS_EXEMPT: Record<string, string> = {
  site_pricing: 'marketing-site prices: RLS on with no policy; read by app_site_pricing, written only by a platform admin through app_platform_set_site_pricing (0071)',
  site_pricing_history: 'every site_pricing save: RLS on with no policy; read only by a platform admin through app_platform_site_pricing_history (0071)',
};
const sql = postgres(requireEnv('DATABASE_URL_OWNER'), { max: 1, onnotice: () => {} });
try {
  const { tables, problems } = await checkPolicies(sql, ['public', 'cars', 'events'], EVENTS_EXEMPT);
  if (problems.length) {
    for (const p of problems) console.error(`✗ ${p}`);
    console.error(`\n${problems.length} table policy problem(s). Every table needs RLS and a policy (or a reviewed exemption).`);
    process.exitCode = 1;
  } else {
    console.log(`✓ ${tables} tables: every table has row-level security and a policy (${Object.keys(POLICY_EXEMPT).length + Object.keys(EVENTS_EXEMPT).length} reviewed exemptions).`);
  }
} finally {
  await sql.end();
}
