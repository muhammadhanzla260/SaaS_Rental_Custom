/**
 * Brings the property database up to date as its owner: the platform folder, then the property folder.
 * Then rental_app gets its login password (APP_DB_PASSWORD). Run it with pnpm db:migrate:property:
 * it loads .env.property, and refuses with any other app's settings or on another product's database.
 */
import './app';
import postgres from 'postgres';
import { migrateProduct, setAppPassword } from '@rental/platform-db';
import { assertApp, requireEnv } from '@rental/platform-db/env';
import { propertyMigrations } from '../src/migrations';

assertApp('property');
const client = postgres(requireEnv('DATABASE_URL_OWNER'), { max: 1, onnotice: () => {} });
try {
  await migrateProduct(client, propertyMigrations, { log: (s) => console.log(s) });
  const password = process.env.APP_DB_PASSWORD;
  if (password) await setAppPassword(client, password);
  console.log('Property migrations applied.');
} finally {
  await client.end();
}
