/**
 * One-off, per events database (plan task S1-03): checks that the live schema matches the platform
 * baseline and records the baseline as applied. It runs no DDL. If anything differs it prints every
 * difference and records nothing.
 *
 * Run it on a restored copy of production first, then on staging, then on production, before the first
 * deploy that carries the two-folder migrator. Uses DATABASE_URL_OWNER (or MARK_BASELINE_URL).
 *
 *   pnpm --filter @rental/db exec tsx scripts/mark-baseline.ts
 */
import postgres from 'postgres';
import { markBaseline } from '@rental/platform-db';
import { requireEnv } from '@rental/platform-db/env';
import { eventsMigrations } from './migrations';

const url = process.env.MARK_BASELINE_URL ?? requireEnv('DATABASE_URL_OWNER');
const client = postgres(url, { max: 1, onnotice: () => {} });
try {
  await markBaseline(client, eventsMigrations);
  console.log(`✓ The live schema matches the platform baseline; recorded in drizzle.__migrations_platform (${new URL(url).hostname}/${new URL(url).pathname.slice(1)}).`);
} catch (e) {
  console.error(`✗ ${(e as Error).message}`);
  process.exitCode = 1;
} finally {
  await client.end();
}
