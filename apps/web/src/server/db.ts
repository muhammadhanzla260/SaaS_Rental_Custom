import 'server-only';
import { createDb, type Db } from '@rental/db';
// Registers the per-request location scope with withTenant.
import './scope';

// One pool per server process; reused across hot reloads in development.
const globalForDb = globalThis as unknown as { rentalDb?: Db };

/** Opened on first use, not on import: `next build` loads every route without a database. */
function open(): Db {
  if (globalForDb.rentalDb) return globalForDb.rentalDb;
  // Connections per server process (DB_POOL_MAX, default 20; QA AC-09). Keep it under the database's limit / instances.
  const max = Math.min(Math.max(Number(process.env.DB_POOL_MAX) || 20, 2), 100);
  const db = createDb(process.env.DATABASE_URL ?? '', { max }).db;
  globalForDb.rentalDb = db;
  return db;
}

export const db: Db = new Proxy({} as Db, {
  get(_, key) {
    const real = open();
    const value = Reflect.get(real, key, real);
    return typeof value === 'function' ? value.bind(real) : value;
  },
});
