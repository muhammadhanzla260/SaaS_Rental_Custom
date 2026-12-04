/**
 * Local QA only: a fresh, not-yet-onboarded workspace in Qatar ("Doha Drive (onboarding)"), owned by the
 * demo owner, to walk the setup wizard as a car rental business. Safe to rerun.
 *
 *   cd packages/db && npx tsx ../../apps/web/scripts/seed-c3-onboarding.ts
 */
import { config } from 'dotenv';
import { resolve } from 'node:path';
import { startCarRental } from '@rental/cars/server';
import { createDb, setupOrganization } from '@rental/db';

config({ path: resolve(import.meta.dirname, '../../../.env'), quiet: true });
const owner = createDb(process.env.DATABASE_URL_OWNER!, { max: 1 });
const app = createDb(process.env.DATABASE_URL!, { max: 2 });
const SLUG = 'doha-drive-onboarding';

const [user] = await owner.client<{ id: string }[]>`select id from users where email = 'jordan@demo.tentpole.test'`;
if (!user) throw new Error('Run seed-demo first (it creates jordan@demo.tentpole.test).');
await owner.client`delete from audit_log where tenant_id in (select id from tenants where slug = ${SLUG})`;
await owner.client`delete from tenants where slug = ${SLUG}`;
await owner.client`delete from released_slugs where slug = ${SLUG}`;
const t = await setupOrganization(app.db, { userId: user.id }, {
  slug: SLUG, name: 'Doha Drive (onboarding)', country: 'QA',
  location: { name: 'West Bay', code: 'WB', address: { line1: 'Diplomatic Street, West Bay', city: 'Doha', country: 'QA', lat: 25.3214, lng: 51.5317 } },
});
// As a car business that just signed up: car rental on with the Doha preset (QAR), not launched yet.
await startCarRental(app.db, t.id, { type: 'user', userId: user.id, role: 'owner' });
// Back to the start of setup, as a brand-new sign-up would be.
await owner.client`update tenants set onboarded_at = null, status = 'trial', settings = settings - 'onboarding' where id = ${t.id}`;
console.log(`Doha Drive (onboarding) ready → /onboarding/${SLUG} (sign in as jordan@demo.tentpole.test)`);
await owner.client.end();
await app.client.end();
