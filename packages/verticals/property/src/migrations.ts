/**
 * The property database's migrations (docs/three-apps/plan.md §3.4, task S2-01): the platform folder first,
 * then this folder, journal drizzle.__migrations_property. Property has no history from before the split,
 * so a fresh property database runs the platform baseline itself.
 */
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ProductMigrations } from '@rental/platform-db';

export const propertyMigrations: ProductMigrations = {
  name: 'property',
  dir: resolve(dirname(fileURLToPath(import.meta.url)), '../migrations'),
  journal: 'drizzle.__migrations_property',
};

/** The schemas of a property database that hold tables: the platform's, then the product's. */
export const PROPERTY_SCHEMAS = ['public', 'platform', 'property'] as const;
