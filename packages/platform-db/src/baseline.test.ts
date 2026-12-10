/**
 * A new product database (property, cars) gets the platform from the baseline, then the platform migrations
 * after it. This builds one from scratch and checks the baseline against the saved snapshot, then the RLS
 * rule, the audit partitions, and that a second run changes nothing.
 */
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { requireEnv } from './env';
import { BASELINE_TAG, lastApplied, migrateProduct, platformMigrations, readFolder, runPending, type ProductMigrations } from './migrator';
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
  it('the baseline alone builds the platform exactly as the saved snapshot', async () => {
    await runPending(sql, platformMigrations, readFolder(platformMigrations.dir).filter((m) => m.tag === BASELINE_TAG), () => {});
    expect(await snapshot(sql)).toEqual(loadBaselineSnapshot(platformMigrations.dir));
  });

  it('reads the same snapshot whatever the session search_path is', async () => {
    const expected = loadBaselineSnapshot(platformMigrations.dir);
    for (const path of ['pg_catalog', "''", '"$user"', 'pg_catalog, information_schema']) {
      const s = postgres(urlFor(DB), { max: 1, onnotice: () => {} });
      try {
        await s.unsafe(`set search_path = ${path}`);
        expect(await snapshot(s), path).toEqual(expected);
      } finally {
        await s.end();
      }
    }
  });

  it('records the runtime role without bypass rights', () => {
    expect(loadBaselineSnapshot(platformMigrations.dir).entries['role:rental_app']).toBe('super=false bypassrls=false createrole=false createdb=false replication=false member_of=');
  });

  it('then runs the platform migrations after the baseline, and nothing in the product journal', async () => {
    await migrateProduct(sql, product);
    expect(await lastApplied(sql, platformMigrations.journal)).toBe(readFolder(platformMigrations.dir).at(-1)!.when);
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

  it('keeps the runtime role out of audit partitions: only the parent, with its RLS and grants, reaches them', async () => {
    await sql`select app_ensure_audit_partition('2031-05-01')`;
    const parts = await sql`select c.oid::regclass::text as name, c.relrowsecurity as rls, has_table_privilege('rental_app', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE') as any
      from pg_inherits i join pg_class c on c.oid = i.inhrelid where i.inhparent = 'public.audit_log'::regclass`;
    expect(parts.map((p) => p.name)).toContain('audit_log_2031_05');
    for (const p of parts) expect({ name: p.name, rls: p.rls, any: p.any }).toEqual({ name: p.name, rls: true, any: false });
    // Named directly, a partition refuses the runtime role (it used to show every tenant's rows).
    await expect(
      sql.begin(async (tx) => {
        await tx`set local role rental_app`;
        await tx`select 1 from audit_log_default limit 1`;
      }),
    ).rejects.toThrow(/permission denied/);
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

describe('one product per database (S6-03)', () => {
  it('refuses another product on this database, before running anything', async () => {
    const other: ProductMigrations = { name: 'other', dir: productDir, journal: 'drizzle.__migrations_other' };
    const before = await snapshot(sql);
    await expect(migrateProduct(sql, other)).rejects.toThrow(/another product's migrations \(drizzle\.__migrations_empty\)/);
    expect(await sql`select to_regclass('drizzle.__migrations_other') as t`).toEqual([{ t: null }]);
    expect(await snapshot(sql)).toEqual(before);
  });

  it('refuses a product on the events database (its journal is drizzle.__drizzle_migrations)', async () => {
    await sql.unsafe('create table drizzle.__drizzle_migrations (id serial primary key, hash text not null, created_at bigint)');
    try {
      await expect(migrateProduct(sql, product)).rejects.toThrow(/drizzle\.__drizzle_migrations/);
    } finally {
      await sql.unsafe('drop table drizzle.__drizzle_migrations');
    }
    await migrateProduct(sql, product);
  });
});
