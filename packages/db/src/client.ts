import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import { createDb as createProductDb, withTenant as withProductTenant, type TxOf } from '@rental/platform-db';
import * as schema from './schema';

export { setLocationScope } from '@rental/platform-db';

export type Db = PostgresJsDatabase<typeof schema>;
export type Tx = TxOf<Db>;

/** The events database, typed with the events schema. */
export function createDb(url: string, options: { max?: number } = {}) {
  return createProductDb(url, schema, options);
}

export type VerticalScope = 'events' | 'cars' | 'all';

/**
 * Run `fn` in a transaction scoped to one tenant (see @rental/platform-db withTenant).
 *
 * `verticals` limits which orders the transaction can see on the shared order header (migration 0047):
 * by default only event orders, so event code never meets a car booking. Car code passes 'cars'; shared
 * screens that show both (a customer's history) pass 'all'. It goes away with the car data (plan task S5).
 */
export function withTenant<T>(db: Db, tenantId: string, fn: (tx: Tx) => Promise<T>, opts: { verticals?: VerticalScope } = {}): Promise<T> {
  const verticals = opts.verticals === 'cars' ? 'cars' : opts.verticals === 'all' ? 'all' : '';
  return withProductTenant(db, tenantId, fn, { settings: { 'app.verticals': verticals } });
}
