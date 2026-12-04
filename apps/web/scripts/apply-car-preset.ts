/**
 * Give an existing car workspace its country's starting setup (classes, rates, extras, protection, rules).
 * Only fills what is missing; never overwrites. Usage (from packages/db):
 *   npx tsx ../../apps/web/scripts/apply-car-preset.ts <workspace-slug>
 */
import { config } from 'dotenv';
import { resolve } from 'node:path';
import { listClasses, startCarRental } from '@rental/cars/server';
import { createDb } from '@rental/db';

config({ path: resolve(import.meta.dirname, '../../../.env'), quiet: true });
const slug = process.argv[2];
if (!slug) throw new Error('Pass the workspace slug.');
const owner = createDb(process.env.DATABASE_URL_OWNER!, { max: 1 });
const app = createDb(process.env.DATABASE_URL!, { max: 2 });
const [t] = await owner.client<{ id: string; owner_id: string; country: string; currency: string }[]>`
  select t.id, m.user_id as owner_id, t.country, t.currency from tenants t join memberships m on m.tenant_id = t.id and m.role = 'owner' where t.slug = ${slug} limit 1`;
if (!t) throw new Error(`No workspace ${slug}`);
const r = await startCarRental(app.db, t.id, { type: 'user', userId: t.owner_id, role: 'owner' });
const classes = await listClasses(app.db, t.id);
console.log(`${slug} (${t.country}/${t.currency}): preset ${r.preset ?? 'none'}; ${classes.length} classes: ${classes.map((c) => c.code).join(', ')}`);
await owner.client.end();
await app.client.end();
