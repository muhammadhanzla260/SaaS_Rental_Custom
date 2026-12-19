/**
 * Re-encrypt every stored secret with the current key (APP_ENCRYPTION_KEYS, first entry), in format v2.
 * Run after adding a new key in front of the list; once it reports 0 left, the old key can be removed.
 *
 *   npx tsx scripts/rotate-secrets.ts            dry run: counts what would change
 *   npx tsx scripts/rotate-secrets.ts --apply    rewrites, in batches, one row at a time
 */
import postgres from 'postgres';
import { currentKeyId, needsRotation, rotateSecret } from '@rental/platform-db';
import { requireEnv } from '@rental/platform-db/env';

/** Every encrypted column. A new one must be added here (the check below fails if one is missing). */
const COLUMNS = [
  { table: 'mail_accounts', column: 'secret_enc' },
  { table: 'sms_accounts', column: 'secret_enc' },
  { table: 'payment_accounts', column: 'secret_enc' },
  { table: 'orders', column: 'access_token_enc' },
] as const;

const apply = process.argv.includes('--apply');
const sql = postgres(requireEnv('DATABASE_URL_OWNER'), { max: 1, onnotice: () => {} });
try {
  const found = await sql<{ table_name: string; column_name: string }[]>`
    select table_name, column_name from information_schema.columns where table_schema = 'public' and column_name like '%\_enc'`;
  const missing = found.filter((f) => !COLUMNS.some((c) => c.table === f.table_name && c.column === f.column_name));
  if (missing.length) throw new Error(`Encrypted columns not covered: ${missing.map((m) => `${m.table_name}.${m.column_name}`).join(', ')}`);

  console.log(`Current key: ${currentKeyId()}${apply ? '' : ' (dry run)'}`);
  let total = 0;
  for (const { table, column } of COLUMNS) {
    const rows = await sql<{ tenant_id: string; id: string; v: string }[]>`
      select tenant_id, id, ${sql(column)} as v from ${sql(table)} where ${sql(column)} is not null`;
    const stale = rows.filter((r) => needsRotation(r.v));
    if (apply) {
      for (const r of stale) {
        await sql`update ${sql(table)} set ${sql(column)} = ${rotateSecret(r.v)} where tenant_id = ${r.tenant_id} and id = ${r.id} and ${sql(column)} = ${r.v}`;
      }
    }
    total += stale.length;
    console.log(`${table}.${column}: ${rows.length} stored, ${stale.length} ${apply ? 're-encrypted' : 'to re-encrypt'}`);
  }
  console.log(apply ? `Done: ${total} secret(s) moved to key ${currentKeyId()}.` : `${total} secret(s) would move. Run with --apply.`);
} finally {
  await sql.end();
}
