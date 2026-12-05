/**
 * An empty property management workspace for local use: run seed-demo first (it creates the logins).
 * jordan owns it and alex is a second admin, because payouts need two people.
 *
 *   cd packages/db && npx tsx ../../apps/web/scripts/seed-property.ts
 */
import { createDb, createWorkspace } from '../../../packages/db/src';
import { requireEnv } from '../../../packages/db/scripts/env';

const SLUG = 'mg-property-demo';
const url = new URL(requireEnv('DATABASE_URL_OWNER'));
if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('Local databases only.');
const app = createDb(requireEnv('DATABASE_URL'), { max: 2 });
const owner = createDb(requireEnv('DATABASE_URL_OWNER'), { max: 1 });

const users = await owner.client<{ id: string; email: string }[]>`select id, email from users where email in ('jordan@demo.tentpole.test', 'alex@demo.tentpole.test')`;
const jordan = users.find((u) => u.email.startsWith('jordan'));
const alex = users.find((u) => u.email.startsWith('alex'));
if (!jordan || !alex) throw new Error('Run seed-demo first.');

await owner.client`delete from users where email in ('olive@example.test', 'terry@example.test')`;
await owner.client`delete from audit_log where tenant_id in (select id from tenants where slug = ${SLUG})`;
// The demo is reset on purpose: the four-year records rule allows it only with this override.
await owner.client`select set_config('app.retention_override', 'on', false)`;
await owner.client`delete from tenants where slug = ${SLUG}`;
await owner.client`delete from released_slugs where slug = ${SLUG}`;
const t = await createWorkspace(app.db, { userId: jordan.id }, { name: 'M&G Property (demo)', slug: SLUG, country: 'US', plan: 'growth', status: 'active' });
await owner.client`update tenants set verticals = '{property}', currency = 'USD', timezone = 'America/Chicago' where id = ${t.id}`;
await owner.client`insert into memberships (tenant_id, user_id, role, status) values (${t.id}, ${alex.id}, 'admin', 'active') on conflict do nothing`;
console.log(`Ready: /${SLUG}/property (jordan prepares, alex approves)`);
await app.client.end();
await owner.client.end();
