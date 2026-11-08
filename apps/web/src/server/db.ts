import 'server-only';
import { createDb, type Db } from '@rental/db';
// Registers the per-request location scope with withTenant.
import './scope';

// One pool per server process; reused across hot reloads in development.
const globalForDb = globalThis as unknown as { rentalDb?: Db };

/** Opened on first use, not on import: `next build` loads every route without a database. */
function open(): Db {
  if (globalForDb.rentalDb) return globalForDb.rentalDb;
  // Connections per server process. 10 as before; on serverless behind a transaction pooler, 1 to 3
  // per instance keeps many instances under the pooler's limit (QA C-13): set DB_POOL_MAX.
  const max = Math.min(50, Math.max(1, Number(process.env.DB_POOL_MAX) || 10));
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
