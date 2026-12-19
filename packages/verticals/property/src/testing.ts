/** Test helpers: a connection to the property database and a fresh workspace (tests only). */
import { createDb } from '@rental/platform-db';
import * as schema from '@rental/platform-db/schema';
import { insertWorkspace } from '@rental/platform';
import type { Db } from './db';

export { schema };

/**
 * A pool on the property database (DATABASE_URL or DATABASE_URL_OWNER from .env.property). Sessions run in UTC, like
 * the test workspaces, so "today" is the same day in a test, in the database and in the code at any hour.
 */
export function testDb(url: string, options: { max?: number } = {}) {
  return createDb(url, schema, { ...options, connection: { TimeZone: 'UTC' } });
}

/**
 * A workspace owned by this user, in UTC (see testDb). The location some tests pass is ignored: property has none.
 */
export function setupWorkspace(db: Db, owner: { userId: string }, input: { slug: string; name: string; country?: string; location?: unknown; verticals?: ('events' | 'cars' | 'property')[] }) {
  return insertWorkspace(db, owner, {
    slug: input.slug, name: input.name, country: input.country ?? 'US', timezone: 'UTC', currency: 'USD', locale: 'en-US', settings: {}, verticals: input.verticals ?? ['property'],
  });
}
