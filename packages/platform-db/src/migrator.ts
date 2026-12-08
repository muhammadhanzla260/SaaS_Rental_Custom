/**
 * The two-folder migrator (docs/three-apps/plan.md §3.4): every product database runs the platform folder
 * first, then its own product folder, each with its own journal table.
 *
 * A folder is drizzle's layout: NNNN_name.sql files plus meta/_journal.json. A journal table has drizzle's
 * shape (id, hash, created_at) and the same rule decides what is pending: a migration runs when its
 * `when` is later than the newest created_at in the table. So a database migrated earlier by drizzle's
 * migrator (the events database, journal drizzle.__drizzle_migrations) carries on without any change.
 *
 * A product whose history predates the split (events: 0000-0070 created the platform tables too) declares
 * `legacyThrough`. On such a database the platform baseline is never run: the legacy history runs (on a
 * fresh database), then the live schema is checked against the baseline and the baseline is recorded as
 * applied. See markBaseline.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Sql } from 'postgres';
import { diffAgainstBaseline, loadBaselineSnapshot, snapshot, type Extra } from './snapshot';

export type MigrationFolder = {
  /** Shown in messages. */
  name: string;
  dir: string;
  /** Schema-qualified journal table, e.g. drizzle.__migrations_platform. */
  journal: string;
};

export type ProductMigrations = MigrationFolder & {
  /**
   * Last migration (tag) of a history written before the split, which also created the platform tables.
   * Only the events product has one.
   */
  legacyThrough?: string;
  /** Objects on platform tables that this product's legacy history added (packages/platform-db/LEGACY.md). */
  legacyExtras?: Extra[];
};

export type Migration = { tag: string; when: number; hash: string; sql: string };

const here = dirname(fileURLToPath(import.meta.url));

/** The platform folder, shipped with this package. */
export const platformMigrations: MigrationFolder = {
  name: 'platform',
  dir: resolve(here, '../migrations'),
  journal: 'drizzle.__migrations_platform',
};

export const BASELINE_TAG = '0000_platform_baseline';

export function readFolder(dir: string): Migration[] {
  const journalFile = resolve(dir, 'meta/_journal.json');
  if (!existsSync(journalFile)) throw new Error(`No meta/_journal.json in ${dir}`);
  const journal = JSON.parse(readFileSync(journalFile, 'utf8')) as { entries: { tag: string; when: number }[] };
  return journal.entries.map((e) => {
    const sql = readFileSync(resolve(dir, `${e.tag}.sql`), 'utf8');
    return { tag: e.tag, when: e.when, hash: createHash('sha256').update(sql).digest('hex'), sql };
  });
}

const JOURNAL_RE = /^[a-z_][a-z0-9_]*\.[a-z_][a-z0-9_]*$/;

function journalIdent(journal: string) {
  if (!JOURNAL_RE.test(journal)) throw new Error(`Invalid journal table name ${journal}`);
  return journal;
}

async function ensureJournal(sql: Sql, journal: string) {
  const [schema] = journalIdent(journal).split('.');
  await sql.unsafe(`CREATE SCHEMA IF NOT EXISTS ${schema}`);
  await sql.unsafe(`CREATE TABLE IF NOT EXISTS ${journal} (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at bigint)`);
}

/** The newest applied `when`, or null when nothing was applied (or the journal table does not exist). */
export async function lastApplied(sql: Sql, journal: string): Promise<number | null> {
  const exists = await sql`select to_regclass(${journalIdent(journal)}) is not null as ok`;
  if (!exists[0]!.ok) return null;
  const rows = await sql.unsafe<{ created_at: string | null }[]>(`select created_at from ${journal} order by created_at desc nulls last limit 1`);
  return rows[0]?.created_at == null ? null : Number(rows[0].created_at);
}

export function pending(all: Migration[], last: number | null): Migration[] {
  return all.filter((m) => last === null || last < m.when);
}

/** Runs one migration in its own transaction: its statements (split on breakpoints), then the journal row. */
async function apply(sql: Sql, journal: string, m: Migration) {
  const statements = m.sql.split('--> statement-breakpoint').map((s) => s.trim()).filter(Boolean);
  await sql.begin(async (tx) => {
    for (const s of statements) await tx.unsafe(s);
    await tx.unsafe(`insert into ${journal} (hash, created_at) values ($1, $2)`, [m.hash, m.when]);
  });
}

export async function runPending(sql: Sql, folder: MigrationFolder, list: Migration[], log: (s: string) => void) {
  await ensureJournal(sql, folder.journal);
  for (const m of list) {
    await apply(sql, folder.journal, m);
    log(`  ${folder.name}: ${m.tag}`);
  }
}

/**
 * Checks the live schema against the platform baseline and records the baseline as applied, without
 * running any DDL on the product's tables. Refuses (and changes nothing) when:
 *  - the platform journal already has rows (it was marked or migrated before);
 *  - a migration of the legacy history is still pending;
 *  - the live schema differs from the baseline in any way other than objects the product owns
 *    (tables, functions... not in the baseline) and the product's listed legacy extras.
 */
export async function markBaseline(sql: Sql, product: ProductMigrations, opts: { platform?: MigrationFolder } = {}) {
  const platform = opts.platform ?? platformMigrations;
  if (!product.legacyThrough) throw new Error(`${product.name} has no legacy history: run the platform baseline instead of marking it.`);
  if ((await lastApplied(sql, platform.journal)) !== null) throw new Error(`The platform journal ${platform.journal} already has rows: the baseline is recorded already.`);
  const all = readFolder(product.dir);
  const cut = all.findIndex((m) => m.tag === product.legacyThrough);
  if (cut === -1) throw new Error(`${product.legacyThrough} is not in ${product.dir}`);
  const stillPending = pending(all.slice(0, cut + 1), await lastApplied(sql, product.journal));
  if (stillPending.length) throw new Error(`${stillPending.length} migration(s) of the ${product.name} history up to ${product.legacyThrough} are not applied (first: ${stillPending[0]!.tag}).`);

  const baseline = readFolder(platform.dir).find((m) => m.tag === BASELINE_TAG);
  if (!baseline) throw new Error(`${BASELINE_TAG} is missing from ${platform.dir}`);
  const problems = diffAgainstBaseline(await snapshot(sql), loadBaselineSnapshot(platform.dir), product.legacyExtras ?? []);
  if (problems.length) {
    throw new Error(`The live schema does not match the platform baseline (${problems.length} difference(s)); nothing was recorded:\n${problems.map((p) => `  ${p}`).join('\n')}`);
  }
  await ensureJournal(sql, platform.journal);
  await sql.begin(async (tx) => {
    // Re-check inside the transaction: two runs at once must not both record it.
    await tx.unsafe(`lock table ${platform.journal} in exclusive mode`);
    const rows = await tx.unsafe(`select 1 from ${platform.journal} limit 1`);
    if (rows.length) throw new Error('The baseline was recorded by another run.');
    await tx.unsafe(`insert into ${platform.journal} (hash, created_at) values ($1, $2)`, [baseline.hash, baseline.when]);
  });
}

/**
 * Brings a product database up to date: platform folder first, then the product folder.
 * A product with a legacy history runs that history (fresh database) and marks the baseline instead of
 * running it. One migrator at a time per database (advisory lock).
 */
export async function migrateProduct(sql: Sql, product: ProductMigrations, opts: { platform?: MigrationFolder; log?: (s: string) => void } = {}) {
  const platform = opts.platform ?? platformMigrations;
  const log = opts.log ?? (() => {});
  if (product.journal === platform.journal) throw new Error('The product journal must differ from the platform journal.');
  await sql`select pg_advisory_lock(hashtext('rental.migrate'))`;
  try {
    const productAll = readFolder(product.dir);
    const platformAll = readFolder(platform.dir);
    if (product.legacyThrough && (await lastApplied(sql, platform.journal)) === null) {
      const cut = productAll.findIndex((m) => m.tag === product.legacyThrough);
      if (cut === -1) throw new Error(`${product.legacyThrough} is not in ${product.dir}`);
      await runPending(sql, product, pending(productAll.slice(0, cut + 1), await lastApplied(sql, product.journal)), log);
      await markBaseline(sql, product, { platform });
      log(`  platform: ${BASELINE_TAG} (recorded; the ${product.name} history created it)`);
    }
    await runPending(sql, platform, pending(platformAll, await lastApplied(sql, platform.journal)), log);
    await runPending(sql, product, pending(productAll, await lastApplied(sql, product.journal)), log);
  } finally {
    await sql`select pg_advisory_unlock(hashtext('rental.migrate'))`;
  }
}

/** Gives the runtime role its login password. Owner connection only. */
export async function setAppPassword(sql: Sql, password: string) {
  await sql.unsafe(`ALTER ROLE rental_app WITH LOGIN PASSWORD '${password.replace(/'/g, "''")}'`);
}
