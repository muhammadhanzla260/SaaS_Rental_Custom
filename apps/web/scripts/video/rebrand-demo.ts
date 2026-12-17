/**
 * LOCAL ONLY. Turns the seeded demo workspace into a fictional business for the public website videos:
 * Freedom Fun USA -> Hatchville Party Rentals (slug hatchville-demo), Tim Masters -> Sam Carter.
 * Then lists every remaining "Freedom Fun" / "Tentpole" string so nothing client-specific is filmed.
 *   pnpm --filter @rental/db exec tsx ../../apps/web/scripts/video/rebrand-demo.ts
 */
import { config } from 'dotenv';
import { resolve } from 'node:path';
import { createDb } from '@rental/db';

// REBRAND_ENV=.env.property renames the property demo instead (M&G -> Hatchville Property Co.).
config({ path: resolve(import.meta.dirname, '../../../..', process.env.REBRAND_ENV ?? '.env'), quiet: true });
const url = process.env.DATABASE_URL_OWNER!;
if (!/@(127\.0\.0\.1|localhost)[:/]/.test(url)) throw new Error('Refusing: DATABASE_URL_OWNER is not a local database.');
const { client: sql } = createDb(url, { max: 1 });
const PAIRS: [string, string][] = [
  ['Freedom Fun USA', 'Hatchville Party Rentals'],
  ['Freedom Fun', 'Hatchville'],
  ['freedomfunusa', 'hatchvillerentals'],
  ['freedom-fun-demo', 'hatchville-demo'],
  ['Tim Masters', 'Sam Carter'],
  ['Tentpole', 'Rent Hatch'],
  ['demo.tentpole.test', 'hatchville.test'],
  ['tim@hatchville.test', 'sam.carter@hatchville.test'],
  ['M&G Property (demo)', 'Hatchville Property Co.'],
  ['M&G Property (test data)', 'Hatchville Property Co.'],
  ['Terry Tenant', 'Terry Walsh'],
  ['Dana Departing', 'Dana Price'],
  ['Alice Accommodation', 'Alice Foster'],
  ['Sam Screening', 'Sam Ellis'],
  ['Nina New', 'Nina Patel'],
  ['Wendy Withdrawn', 'Wendy Hughes'],
  ['Derek Declined', 'Derek Ward'],
  ['Ivan Inquiry', 'Ivan Lopez'],
  ['tester+tenant-', ''],
  ['tester+owner-', ''],
  ['tester+', ''],
  ['M&G', 'Hatchville'],
  ['mg-test-data', 'hatchville-homes'],
  ['mg-property-demo', 'hatchville-property'],
  ['Muhammad Hanzla', 'Taylor Brooks'],
  ['muhammadhanzla260', 'taylor.brooks'],
];
try {
  const cols = await sql<{ table_schema: string; table_name: string; column_name: string; data_type: string }[]>`
    select c.table_schema, c.table_name, c.column_name, case when c.udt_name = 'citext' then 'citext' else c.data_type end as data_type from information_schema.columns c
    join information_schema.tables t on t.table_schema = c.table_schema and t.table_name = c.table_name and t.table_type = 'BASE TABLE'
    where c.table_schema not in ('pg_catalog', 'information_schema') and (c.data_type in ('text', 'character varying', 'jsonb', 'json') or c.udt_name = 'citext') and c.is_generated = 'NEVER'`;
  let changed = 0;
  for (const c of cols) {
    for (const [from, to] of PAIRS) {
      const col = sql(c.column_name);
      const r = await (c.data_type.startsWith('json')
        ? sql`update ${sql(c.table_schema)}.${sql(c.table_name)} set ${col} = replace(${col}::text, ${from}, ${to})::${sql.unsafe(c.data_type)} where ${col}::text like ${'%' + from + '%'}`
        : sql`update ${sql(c.table_schema)}.${sql(c.table_name)} set ${col} = replace(${col}::text, ${from}, ${to}) where ${col}::text like ${'%' + from + '%'}`).catch((e: Error) => { console.log(`skip ${c.table_name}.${c.column_name}: ${e.message}`); return { count: 0 }; });
      if (r.count) { changed += r.count; console.log(`${c.table_schema}.${c.table_name}.${c.column_name}: ${from} -> ${to} (${r.count})`); }
    }
  }
  // Test surnames kept in their own column (shown joined to the first name).
  const LAST: Record<string, string> = { Tenant: 'Walsh', Departing: 'Price', Accommodation: 'Foster', Screening: 'Ellis', New: 'Patel', Withdrawn: 'Hughes', Declined: 'Ward', Inquiry: 'Lopez' };
  for (const c of cols.filter((x) => /^(last|family|sur)_?name$/.test(x.column_name))) {
    for (const [from, to] of Object.entries(LAST)) {
      const r = await sql`update ${sql(c.table_schema)}.${sql(c.table_name)} set ${sql(c.column_name)} = ${to} where ${sql(c.column_name)}::text = ${from}`.catch((e: Error) => { console.log(`skip ${c.table_name}.${c.column_name}: ${e.message}`); return { count: 0 }; });
      if (r.count) { changed += r.count; console.log(`${c.table_schema}.${c.table_name}.${c.column_name}: ${from} -> ${to} (${r.count})`); }
    }
  }
  console.log(`changed ${changed} values`);
} finally {
  await sql.end();
}
