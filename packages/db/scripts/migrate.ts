/**
 * Brings the events database up to date as its owner (two-folder migrator, docs/three-apps/plan.md §3.4):
 * the platform folder, then the events folder. On a fresh database the events history 0000-0070 runs first
 * and the platform baseline is checked and recorded instead of run. Then rental_app gets its login
 * password (APP_DB_PASSWORD).
 */
import postgres from 'postgres';
import { migrateProduct, setAppPassword } from '@rental/platform-db';
import { assertApp, requireEnv } from '@rental/platform-db/env';
import { eventsMigrations } from './migrations';

assertApp('events');
const client = postgres(requireEnv('DATABASE_URL_OWNER'), { max: 1, onnotice: () => {} });
try {
  await migrateProduct(client, eventsMigrations, { log: (s) => console.log(s) });
  const password = process.env.APP_DB_PASSWORD;
  if (password) await setAppPassword(client, password);
  console.log('Migrations applied.');
} finally {
  await client.end();
}
