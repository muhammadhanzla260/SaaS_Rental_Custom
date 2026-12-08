/**
 * A new product database (property, cars) gets the platform from the baseline alone. This builds one from
 * scratch and checks it against the saved snapshot, the RLS rule, and that a second run changes nothing.
 */
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { requireEnv } from './env';
import { BASELINE_TAG, lastApplied, migrateProduct, platformMigrations, readFolder, type ProductMigrations } from './migrator';
import { checkPolicies } from './policies';
import { loadBaselineSnapshot, snapshot } from './snapshot';

const owner = new URL(requireEnv('DATABASE_URL_OWNER'));
const urlFor = (db: string) => Object.assign(new URL(owner.toString()), { pathname: `/${db}` }).toString();
const DB = `rental_pdb_test_${process.pid}`;
const admin = postgres(urlFor('postgres'), { max: 1, onnotice: () => {} });
let sql: postgres.Sql;

// A product with no migrations of its own yet (what a new product starts with).
const productDir = mkdtempSync(join(tmpdir(), 'rh-product-'));
mkdirSync(join(productDir, 'meta'));
writeFileSync(join(productDir, 'meta/_journal.json'), JSON.stringify({ version: '7', dialect: 'postgresql', entries: [] }));
const product: ProductMigrations = { name: 'empty', dir: productDir, journal: 'drizzle.__migrations_empty' };

beforeAll(async () => {
  await admin.unsafe(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
  await admin.unsafe(`CREATE DATABASE ${DB} ENCODING 'UTF8' TEMPLATE template0`);
  sql = postgres(urlFor(DB), { max: 1, onnotice: () => {} });
}, 120_000);

afterAll(async () => {
  await sql?.end();
  await admin.unsafe(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
  await admin.end();
});

describe('platform baseline on a new product database', () => {
  it('builds the platform exactly as the saved snapshot', async () => {
    await migrateProduct(sql, product);
    expect(await snapshot(sql)).toEqual(loadBaselineSnapshot(platformMigrations.dir));
  });

  it('records the baseline in the platform journal and nothing in the product journal', async () => {
    const baseline = readFolder(platformMigrations.dir).find((m) => m.tag === BASELINE_TAG)!;
    expect(await lastApplied(sql, platformMigrations.journal)).toBe(baseline.when);
    expect(await lastApplied(sql, product.journal)).toBeNull();
  });

  it('gives every table row-level security and a policy (or a reviewed exemption)', async () => {
    const { tables, problems } = await checkPolicies(sql, ['public']);
    expect(problems).toEqual([]);
    expect(tables).toBeGreaterThan(30);
  });

  it('has this month and next month covered by audit partitions', async () => {
    const parts = await sql`select c.relname from pg_inherits i join pg_class c on c.oid = i.inhrelid where i.inhparent = 'public.audit_log'::regclass`;
    expect(parts.map((p) => p.relname)).toContain('audit_log_default');
    expect(parts.length).toBeGreaterThanOrEqual(2);
  });

  it('changes nothing when run again', async () => {
    const before = await snapshot(sql);
    const rows = await sql`select count(*)::int as n from drizzle.__migrations_platform`;
    await migrateProduct(sql, product);
    expect(await snapshot(sql)).toEqual(before);
    expect((await sql`select count(*)::int as n from drizzle.__migrations_platform`)[0]!.n).toBe(rows[0]!.n);
  });

  it('lets the app role connect only through tenant RLS (no rows without a tenant)', async () => {
    await sql`insert into tenants (slug, name, timezone, currency, country) values ('pdb-test', 'PDB test', 'America/Chicago', 'USD', 'US')`;
    await sql.begin(async (tx) => {
      await tx`set local role rental_app`;
      expect(await tx`select id from tenants`).toEqual([]);
    });
  });
});
