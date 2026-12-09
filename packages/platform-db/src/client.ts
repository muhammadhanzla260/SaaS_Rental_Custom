import { sql } from 'drizzle-orm';
import { drizzle, type PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';

/** A database handle for any product's schema. Each app passes its own schema to createDb. */
export type DbOf<S extends Record<string, unknown>> = PostgresJsDatabase<S>;
export type AnyDb = PostgresJsDatabase<any>;
export type TxOf<D extends AnyDb> = Parameters<Parameters<D['transaction']>[0]>[0];

export function createDb<S extends Record<string, unknown>>(url: string, schema: S, options: { max?: number; connection?: Record<string, string> } = {}) {
  if (!url) throw new Error('Database URL is not set. Copy .env.example to .env.');
  // prepare:false keeps us compatible with pooled (PgBouncer) endpoints.
  const client = postgres(url, { prepare: false, max: options.max ?? 10, idle_timeout: 20, ...(options.connection ? { connection: options.connection } : {}) });
  return { db: drizzle(client, { schema }), client };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SETTING_RE = /^app\.[a-z_]+$/;
/** Set by withTenant itself; a product setting may never replace them (tenant isolation). */
const RESERVED = new Set(['app.tenant_id', 'app.location_ids']);

/**
 * Run `fn` in a transaction scoped to one tenant. Row-level security reads app.tenant_id, so every query
 * inside only sees and writes this tenant's rows. set_config(..., true) is transaction-local, so pooled
 * connections never leak it.
 *
 * `settings` adds more transaction-local `app.*` values a product's row-level security reads; the shared
 * package never decides what they are.
 */
export async function withTenant<D extends AnyDb, T>(
  db: D,
  tenantId: string,
  fn: (tx: TxOf<D>) => Promise<T>,
  opts: { settings?: Record<string, string> } = {},
): Promise<T> {
  if (!UUID_RE.test(tenantId)) throw new Error('Invalid tenant id');
  const locations = scopeOf()?.filter((id) => UUID_RE.test(id)) ?? null;
  const extra = Object.entries(opts.settings ?? {});
  for (const [name] of extra) if (!SETTING_RE.test(name) || RESERVED.has(name)) throw new Error(`Invalid setting name ${name}`);
  return db.transaction(async (tx) => {
    const parts = [
      sql`set_config('app.tenant_id', ${tenantId}, true)`,
      sql`set_config('app.location_ids', ${locations ? locations.join(',') || 'none' : ''}, true)`,
      ...extra.map(([name, value]) => sql`set_config(${name}, ${value}, true)`),
    ];
    await tx.execute(sql`select ${sql.join(parts, sql`, `)}`);
    return fn(tx as TxOf<D>);
  });
}

let scopeOf: () => string[] | null = () => null;

/**
 * The app tells withTenant which locations the signed-in member may see (null: all of them).
 * Row-level security then limits rows to those locations. A worker never sets one, so it sees everything.
 */
export function setLocationScope(resolve: () => string[] | null) {
  scopeOf = resolve;
}
