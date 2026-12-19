/**
 * Builds packages/platform-db/migrations/0000_platform_baseline.sql (plan task S1-03) from the events
 * legacy history, on a local server only. Needs pg_dump: PG_BIN=<folder with pg_dump>.
 *
 *  1. A scratch database migrated the old way (packages/db/migrations 0000-0070).
 *  2. Every events and cars object is dropped with CASCADE. The only platform objects that may disappear
 *     with them are the events-only links listed in eventsMigrations.legacyExtras (checked).
 *  3. pg_dump of what is left, plus the role, this month's audit partition and the hosted API role revokes,
 *     which a dump cannot carry.
 *  4. A second scratch database built from the baseline alone must match step 2 exactly; its snapshot is
 *     saved next to the baseline for mark-baseline.
 *
 *   PG_BIN=... pnpm --filter @rental/db exec tsx scripts/build-platform-baseline.ts
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import postgres from 'postgres';
import {
  BASELINE_TAG, baselineSnapshotPath, platformMigrations, readFolder, runPending, snapshot, type Snapshot,
} from '@rental/platform-db';
import { requireEnv } from '@rental/platform-db/env';
import { eventsMigrations, PLATFORM_FUNCTIONS, PLATFORM_TABLES } from './migrations';

const pgBin = requireEnv('PG_BIN');
const ownerUrl = new URL(requireEnv('DATABASE_URL_OWNER'));
if (!['127.0.0.1', 'localhost'].includes(ownerUrl.hostname)) throw new Error('build-platform-baseline runs against a local server only.');
const urlFor = (db: string) => Object.assign(new URL(ownerUrl.toString()), { pathname: `/${db}` }).toString();
const admin = postgres(urlFor('postgres'), { max: 1, onnotice: () => {} });
const SRC = 'rental_baseline_src';
const CHECK = 'rental_baseline_check';

async function recreate(db: string) {
  await admin.unsafe(`DROP DATABASE IF EXISTS ${db} WITH (FORCE)`);
  await admin.unsafe(`CREATE DATABASE ${db} ENCODING 'UTF8' TEMPLATE template0`);
  return postgres(urlFor(db), { max: 1, onnotice: () => {} });
}

const ownerOfKey = (k: string) => {
  const rest = k.slice(k.indexOf(':') + 1);
  if (k.startsWith('function:')) return `fn:${rest.slice('public.'.length, rest.indexOf('('))}`;
  return `rel:${rest.split(/[.:]/)[1]}`;
};
const isPlatform = (k: string) => {
  const o = ownerOfKey(k);
  return o.startsWith('fn:') ? PLATFORM_FUNCTIONS.includes(o.slice(3)) : PLATFORM_TABLES.includes(o.slice(4));
};

const log = (s: string) => console.log(s);
let src = await recreate(SRC);
try {
  // 1. The old way.
  await runPending(src, eventsMigrations, readFolder(eventsMigrations.dir).slice(0, readFolder(eventsMigrations.dir).findIndex((m) => m.tag === eventsMigrations.legacyThrough) + 1), () => {});
  const before = await snapshot(src);
  log(`legacy history applied: ${Object.keys(before.entries).length} schema entries`);

  // 2. Drop everything that is not platform.
  for (const s of await src`select nspname from pg_namespace where nspname not in ('public', 'information_schema') and nspname not like 'pg\\_%'`) {
    await src.unsafe(`DROP SCHEMA "${s.nspname}" CASCADE`);
  }
  for (const t of await src`select relname from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind in ('r', 'p') and not c.relispartition and not (relname = any(${PLATFORM_TABLES}))`) {
    await src.unsafe(`DROP TABLE IF EXISTS public."${t.relname}" CASCADE`);
  }
  for (const f of await src`select p.oid::regprocedure::text as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and not (p.proname = any(${PLATFORM_FUNCTIONS})) and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')`) {
    await src.unsafe(`DROP FUNCTION IF EXISTS ${f.sig} CASCADE`);
  }
  // Month partitions are made at run time (app_ensure_audit_partition); only the default one is schema.
  for (const p of await src`select c.relname from pg_inherits i join pg_class c on c.oid = i.inhrelid where i.inhparent = 'public.audit_log'::regclass and c.relname <> 'audit_log_default'`) {
    await src.unsafe(`DROP TABLE public."${p.relname}"`);
  }
  const after = await snapshot(src);
  const missingTables = PLATFORM_TABLES.filter((t) => !(`table:public.${t}` in after.entries));
  const missingFns = PLATFORM_FUNCTIONS.filter((f) => !Object.keys(after.entries).some((k) => k.startsWith(`function:public.${f}(`)));
  if (missingTables.length || missingFns.length) throw new Error(`Listed platform objects not found: ${[...missingTables, ...missingFns].join(', ')}`);
  const lost = Object.keys(before.entries).filter((k) => isPlatform(k) && !(k in after.entries)).sort();
  const changed = Object.keys(after.entries).filter((k) => before.entries[k] !== after.entries[k]);
  const expected = [...(eventsMigrations.legacyExtras ?? [])].sort();
  if (JSON.stringify(lost) !== JSON.stringify(expected) || changed.length) {
    throw new Error(`Dropping events objects changed the platform beyond the listed legacy extras.\n lost: ${lost.join('\n       ')}\n expected: ${expected.join('\n           ')}\n changed: ${changed.join(', ')}`);
  }
  log(`events objects dropped; platform lost exactly the ${lost.length} listed legacy extras`);

  // 3. Dump.
  const dump = spawnSync(resolve(pgBin, process.platform === 'win32' ? 'pg_dump.exe' : 'pg_dump'), ['--schema-only', '--no-owner', '--no-comments', '--dbname', urlFor(SRC)], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (dump.status !== 0) throw new Error(`pg_dump failed: ${dump.stderr}`);
  const body = dump.stdout
    .split(/\r?\n/)
    .filter((l) => !/^\\(un)?restrict /.test(l))
    .filter((l) => !/^SET [a-z_]+ = .*;$/.test(l) && !/^SELECT pg_catalog\.set_config\('search_path', '', false\);$/.test(l))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (/\bcars\b\.|\borders\b/.test(body)) throw new Error('The dump still mentions an events or cars object.');
  const header = `-- Platform baseline (docs/three-apps/plan.md, task S1-03). Generated by
-- packages/db/scripts/build-platform-baseline.ts from the events history 0000-0070 with every events and
-- cars object removed. Do not edit by hand: new platform changes are new migrations in this folder.
-- On the events database this file never runs: mark-baseline records it after checking the live schema.
SET LOCAL check_function_bodies = false;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rental_app') THEN
    CREATE ROLE rental_app NOLOGIN;
  END IF;
END $$;
`;
  const footer = `
-- This month's audit partition (the worker adds the next ones).
SELECT public.app_ensure_audit_partition();

-- Hosted databases (Supabase) expose public tables to their own API roles by default; they get nothing.
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA public FROM %I', r);
      EXECUTE format('REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM %I', r);
      EXECUTE format('REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM %I', r);
      EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM %I', r);
      EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM %I', r);
      EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM %I', r);
    END IF;
  END LOOP;
END $$;
`;
  const dir = platformMigrations.dir;
  writeFileSync(resolve(dir, `${BASELINE_TAG}.sql`), `${header}\n${body}\n${footer}`);
  const journalFile = resolve(dir, 'meta/_journal.json');
  const when = existsSync(journalFile) ? (JSON.parse(readFileSync(journalFile, 'utf8')) as { entries: { tag: string; when: number }[] }).entries.find((e) => e.tag === BASELINE_TAG)?.when : undefined;
  if (!existsSync(journalFile)) {
    writeFileSync(journalFile, `${JSON.stringify({ version: '7', dialect: 'postgresql', entries: [{ idx: 0, version: '7', when: when ?? Date.now(), tag: BASELINE_TAG, breakpoints: true }] }, null, 2)}\n`);
  }
  log(`wrote ${BASELINE_TAG}.sql`);

  // 4. The baseline alone must give the same platform.
  const check = await recreate(CHECK);
  let built: Snapshot;
  try {
    await runPending(check, platformMigrations, readFolder(dir).filter((m) => m.tag === BASELINE_TAG), () => {});
    built = await snapshot(check);
  } finally {
    await check.end();
  }
  const diff = [...new Set([...Object.keys(after.entries), ...Object.keys(built.entries)])].filter((k) => after.entries[k] !== built.entries[k]);
  if (diff.length) throw new Error(`The baseline does not rebuild the platform exactly:\n ${diff.map((k) => `${k}\n   expected: ${after.entries[k]}\n   built:    ${built.entries[k]}`).join('\n ')}`);
  writeFileSync(baselineSnapshotPath(dir), `${JSON.stringify(built, null, 2)}\n`);
  log(`baseline rebuilds the platform exactly (${Object.keys(built.entries).length} entries); snapshot saved`);
} finally {
  await src.end();
  await admin.unsafe(`DROP DATABASE IF EXISTS ${SRC} WITH (FORCE)`);
  await admin.unsafe(`DROP DATABASE IF EXISTS ${CHECK} WITH (FORCE)`);
  await admin.end();
}
