/**
 * An empty property management workspace for local use, in the property database: jordan owns it and alex
 * is a second admin, because payouts need two people. The browser test (apps/property/scripts/e2e-property.mjs)
 * starts from here.
 *
 *   pnpm seed:property
 */
import './app';
import postgres from 'postgres';
import { insertWorkspace } from '@rental/platform';
import { createDb } from '@rental/platform-db';
import { assertApp, requireEnv } from '@rental/platform-db/env';
import * as schema from '@rental/platform-db/schema';
import { demoLogins, localOnly } from './demo-logins';

assertApp('property');
const SLUG = 'mg-property-demo';
localOnly(requireEnv('DATABASE_URL_OWNER'), requireEnv('DATABASE_URL'));
const owner = postgres(requireEnv('DATABASE_URL_OWNER'), { max: 1, onnotice: () => {} });
const app = createDb(requireEnv('DATABASE_URL'), schema, { max: 2 });
try {
  const { jordan, alex } = await demoLogins(owner);
  await owner`delete from users where email in ('olive@example.test', 'terry@example.test')`;
  await owner`delete from audit_log where tenant_id in (select id from tenants where slug = ${SLUG})`;
  // The demo is reset on purpose: the four-year records rule allows it only with this override.
  await owner`select set_config('app.retention_override', 'on', false)`;
  await owner`delete from tenants where slug = ${SLUG}`;
  await owner`delete from released_slugs where slug = ${SLUG}`;
  const t = await insertWorkspace(app.db, { userId: jordan.id }, {
    name: 'M&G Property (demo)', slug: SLUG, country: 'US', timezone: 'America/Chicago', currency: 'USD', locale: 'en-US', settings: {}, verticals: ['property'], status: 'active',
  });
  await owner`insert into memberships (tenant_id, user_id, role, status) values (${t.id}, ${alex.id}, 'admin', 'active') on conflict do nothing`;
  console.log(`Ready: /${SLUG} (jordan prepares, alex approves)`);
} finally {
  await app.client.end();
  await owner.end();
}
