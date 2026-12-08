/**
 * The events database under the two-folder migrator (plan task S1-03):
 *  - a fresh events database built by the new migrator equals one built the old way (drizzle, one folder);
 *  - mark-baseline records the baseline on an old-way database (what production is), once;
 *  - it refuses, and records nothing, when the schema differs from the baseline or history is missing;
 *  - two runs at once record it once.
 */
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { lastApplied, markBaseline, migrateProduct, platformMigrations, readFolder, runPending, snapshot } from '@rental/platform-db';
import { requireEnv } from '@rental/platform-db/env';
import { eventsMigrations } from '../scripts/migrations';

const owner = new URL(requireEnv('DATABASE_URL_OWNER'));
const urlFor = (db: string) => Object.assign(new URL(owner.toString()), { pathname: `/${db}` }).toString();
const admin = postgres(urlFor('postgres'), { max: 1, onnotice: () => {} });
const P = `rental_mig_${process.pid}`;
const OLD = `${P}_old`;
const made: string[] = [];
const open: postgres.Sql[] = [];
const ALL = ['public', 'cars'];

async function fresh(db: string, template = 'template0') {
  await admin.unsafe(`DROP DATABASE IF EXISTS ${db} WITH (FORCE)`);
  await admin.unsafe(`CREATE DATABASE ${db} ENCODING 'UTF8' TEMPLATE ${template}`);
  made.push(db);
  const sql = postgres(urlFor(db), { max: 2, onnotice: () => {} });
  open.push(sql);
  return sql;
}

/** A copy of the old-way database (production as it is today). */
const copyOfOld = (name: string) => fresh(`${P}_${name}`, OLD);
const platformCount = readFolder(platformMigrations.dir).length;
const platformRows = async (sql: postgres.Sql) => (await sql`select count(*)::int as n from drizzle.__migrations_platform`.catch(() => [{ n: 0 }]))[0]!.n;

beforeAll(async () => {
  const old = await fresh(OLD);
  const all = readFolder(eventsMigrations.dir);
  // The old way: one folder, drizzle's journal, no platform journal.
  await runPending(old, eventsMigrations, all.slice(0, all.findIndex((m) => m.tag === eventsMigrations.legacyThrough) + 1), () => {});
  await old.end();
  open.splice(open.indexOf(old), 1);
}, 300_000);

afterAll(async () => {
  for (const s of open) await s.end();
  for (const db of made) await admin.unsafe(`DROP DATABASE IF EXISTS ${db} WITH (FORCE)`);
  await admin.end();
});

describe('events database, two-folder migrator', () => {
  it('a fresh events database equals one built the old way and then migrated', async () => {
    const sql = await fresh(`${P}_new`);
    await migrateProduct(sql, eventsMigrations);
    const oldSql = await copyOfOld('compare');
    await migrateProduct(oldSql, eventsMigrations);
    expect(await snapshot(sql, ALL)).toEqual(await snapshot(oldSql, ALL));
    expect(await platformRows(sql)).toBe(platformCount);
    expect(await lastApplied(sql, eventsMigrations.journal)).toBe(readFolder(eventsMigrations.dir).at(-1)!.when);
    // Running again changes nothing.
    await migrateProduct(sql, eventsMigrations);
    expect(await platformRows(sql)).toBe(platformCount);
  });

  it('mark-baseline records the baseline on an old-way database once, without touching its schema', async () => {
    const sql = await copyOfOld('mark');
    const before = await snapshot(sql, ALL);
    await markBaseline(sql, eventsMigrations);
    expect(await snapshot(sql, ALL)).toEqual(before);
    const baseline = readFolder(platformMigrations.dir)[0]!;
    expect(await lastApplied(sql, platformMigrations.journal)).toBe(baseline.when);
    await expect(markBaseline(sql, eventsMigrations)).rejects.toThrow(/already has rows/);
    // The migrator then runs only the platform migrations after the baseline.
    await migrateProduct(sql, eventsMigrations);
    expect(await platformRows(sql)).toBe(platformCount);
  });

  it("reads the schema the same way whatever the owner role's search_path is", async () => {
    await copyOfOld('path');
    const s = postgres(urlFor(`${P}_path`), { max: 1, onnotice: () => {} });
    open.push(s);
    await s.unsafe("set search_path = ''");
    await markBaseline(s, eventsMigrations);
    expect(await platformRows(s)).toBe(1);
  });

  const tampered: [string, string, RegExp][] = [
    ['column added to a platform table', 'ALTER TABLE tenants ADD COLUMN extra int', /added to a platform object: column:public\.tenants\.extra/],
    ['platform function changed', `CREATE OR REPLACE FUNCTION app_current_tenant() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULL::uuid $$`, /differs: function:public\.app_current_tenant\(\)/],
    ['platform index dropped', 'DROP INDEX messages_due_idx', /missing: index:public\.messages\.messages_due_idx/],
    ['listed legacy policy missing', 'DROP POLICY messages_order_scope ON messages', /legacy extra not found.*messages_order_scope/],
    ['grant to the app role widened', 'GRANT UPDATE ON audit_log TO rental_app', /differs: grant:public\.audit_log:rental_app/],
    ['RLS switched off on a platform table', 'ALTER TABLE memberships DISABLE ROW LEVEL SECURITY', /differs: table:public\.memberships/],
    ['policy added to a platform table', `CREATE POLICY sneaky ON tenants FOR SELECT USING (true)`, /added to a platform object: policy:public\.tenants\.sneaky/],
    ['extension installed in another schema', 'CREATE SCHEMA extensions; ALTER EXTENSION citext SET SCHEMA extensions', /differs: extension:citext[\s\S]*schema=extensions/],
    ['SECURITY DEFINER function handed to the app role', 'ALTER FUNCTION app_find_invitation(text) OWNER TO rental_app', /differs: function:public\.app_find_invitation\(text\)[\s\S]*owner: rental_app/],
    ['platform table owned by the app role', 'ALTER TABLE webhook_events OWNER TO rental_app', /differs: table:public\.webhook_events/],
    ['platform table made unlogged', 'ALTER TABLE auth_throttle SET UNLOGGED', /differs: table:public\.auth_throttle/],
    ['trigger added on an audit partition', 'CREATE TRIGGER sneaky BEFORE INSERT ON audit_log_default FOR EACH ROW EXECUTE FUNCTION app_fill_currency()', /differs: partitions:public\.audit_log/],
    ['audit partition opened to the app role', 'GRANT TRUNCATE ON audit_log_default TO rental_app', /differs: partitions:public\.audit_log/],
  ];
  it.each(tampered)('refuses and records nothing when a %s', async (_name, ddl, why) => {
    const sql = await copyOfOld(`t${tampered.findIndex((t) => t[1] === ddl)}`);
    await sql.unsafe(ddl);
    await expect(markBaseline(sql, eventsMigrations)).rejects.toThrow(why);
    expect(await platformRows(sql)).toBe(0);
  });

  it('refuses when the events history is not fully applied', async () => {
    const sql = await copyOfOld('behind');
    await sql`delete from drizzle.__drizzle_migrations where created_at = (select max(created_at) from drizzle.__drizzle_migrations)`;
    await expect(markBaseline(sql, eventsMigrations)).rejects.toThrow(/not applied \(first: 0070_quickbooks_full_sync\)/);
    expect(await platformRows(sql)).toBe(0);
  });

  it('refuses on an empty database', async () => {
    const sql = await fresh(`${P}_empty`);
    await expect(markBaseline(sql, eventsMigrations)).rejects.toThrow(/not applied/);
  });

  it('two runs at once record the baseline once', async () => {
    const sql = await copyOfOld('race');
    const other = postgres(urlFor(`${P}_race`), { max: 1, onnotice: () => {} });
    open.push(other);
    const results = await Promise.allSettled([markBaseline(sql, eventsMigrations), markBaseline(other, eventsMigrations)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await platformRows(sql)).toBe(1);
  });
});
