import 'server-only';
import { createDb, type AnyDb } from '@rental/platform-db';
import * as schema from '@rental/platform-db/schema';

const globalForDb = globalThis as unknown as { propertyDb?: AnyDb };

/** Opened on first use, not on import: `next build` loads every route without a database. */
function open(): AnyDb {
  if (globalForDb.propertyDb) return globalForDb.propertyDb;
  const max = Math.min(Math.max(Number(process.env.DB_POOL_MAX) || 20, 2), 100);
  const db = createDb(process.env.DATABASE_URL ?? '', schema, { max }).db;
  globalForDb.propertyDb = db;
  return db;
}

export const db: AnyDb = new Proxy({} as AnyDb, {
  get(_, key) {
    const real = open();
    const value = Reflect.get(real, key, real);
    return typeof value === 'function' ? value.bind(real) : value;
  },
});
