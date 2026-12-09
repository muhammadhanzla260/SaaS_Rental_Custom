/** CI gate: every table of the property database declares its row-level security (after migrations, as the owner). */
import './app';
import postgres from 'postgres';
import { checkPolicies, POLICY_EXEMPT } from '@rental/platform-db';
import { assertApp, requireEnv } from '@rental/platform-db/env';
import { PROPERTY_SCHEMAS } from '../src/migrations';

assertApp('property');
const sql = postgres(requireEnv('DATABASE_URL_OWNER'), { max: 1, onnotice: () => {} });
try {
  const { tables, problems } = await checkPolicies(sql, [...PROPERTY_SCHEMAS]);
  if (problems.length) {
    for (const p of problems) console.error(`✗ ${p}`);
    console.error(`\n${problems.length} table policy problem(s). Every table needs RLS and a policy (or a reviewed exemption).`);
    process.exitCode = 1;
  } else {
    console.log(`✓ ${tables} tables: every table has row-level security and a policy (${Object.keys(POLICY_EXEMPT).length} reviewed exemptions).`);
  }
} finally {
  await sql.end();
}
