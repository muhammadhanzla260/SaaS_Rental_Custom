/**
 * Connect with Stripe (payment plan, release 2), without a Stripe account: the signed state, the authorize link,
 * and what a connected account changes in the database (the payment code uses the platform key acting on the
 * owner's account; the browser gets "pk_…#acct_…"; Disconnect stops it). The Stripe page itself needs real keys.
 */
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createDb, disconnectStripeAccount, getIntegrations, getPaymentCredentials, saveConnectedStripeAccount, schema, setupOrganization, stripeConnectTarget, stripeSecrets,
} from '@rental/db';
import { connectAuthorizeUrl, readConnectState, signConnectState } from './connect';

try { process.loadEnvFile(resolve(import.meta.dirname, '../../../.env')); } catch { /* no .env */ }
process.env.STRIPE_PLATFORM_SECRET_KEY = 'sk_test_platform';
process.env.STRIPE_PLATFORM_PUBLISHABLE_KEY = 'pk_test_platform';
process.env.STRIPE_CONNECT_CLIENT_ID = 'ca_test_client';

const app = createDb(process.env.DATABASE_URL!, { max: 3 });
const owner = createDb(process.env.DATABASE_URL_OWNER!, { max: 1 });
const db = app.db;
const run = randomUUID().slice(0, 8);
const actor = { type: 'user' as const, userId: `cn-${run}` };
const acct = `acct_test${run}`;
let tenantId = '';

beforeAll(async () => {
  await owner.db.insert(schema.users).values({ id: actor.userId, name: 'CN Owner', email: `cn-${run}@example.test` });
  tenantId = (await setupOrganization(db, { userId: actor.userId }, {
    slug: `cn-${run}`, name: 'Connect Rentals', location: { name: 'Austin', code: 'AUS', address: { line1: '700 Congress Ave', city: 'Austin', country: 'US', lat: 30.2692, lng: -97.7428 } },
  })).id;
});

afterAll(async () => {
  await owner.db.execute(sql`delete from audit_log where tenant_id = ${tenantId}::uuid`);
  await owner.db.execute(sql`delete from tenants where id = ${tenantId}::uuid`);
  await owner.db.execute(sql`delete from users where id = ${actor.userId}`);
  await app.client.end();
  await owner.client.end();
});

describe('Connect with Stripe: the round trip', () => {
  it('the state names the workspace and person, and cannot be tampered with or reused after 10 minutes', () => {
    const now = Date.now();
    const s = signConnectState({ tenantId: 't1', slug: 'acme', userId: 'u1' }, now);
    expect(readConnectState(s, now)).toMatchObject({ tenantId: 't1', slug: 'acme', userId: 'u1' });
    const [body, mac] = s.split('.');
    const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body!, 'base64url').toString()), tenantId: 't2' })).toString('base64url');
    expect(readConnectState(`${forged}.${mac}`, now)).toBeNull();
    expect(readConnectState(s, now + 11 * 60_000)).toBeNull();
    expect(readConnectState('junk', now)).toBeNull();
  });

  it('the button goes to Stripe\'s own page with our client id, the return address and the state', () => {
    const u = new URL(connectAuthorizeUrl('STATE', 'http://localhost:3000/api/stripe/connect/callback', 'owner@example.test'));
    expect(u.origin + u.pathname).toBe('https://connect.stripe.com/oauth/authorize');
    expect(Object.fromEntries(u.searchParams)).toMatchObject({ client_id: 'ca_test_client', scope: 'read_write', state: 'STATE', 'stripe_user[email]': 'owner@example.test' });
  });
});

describe('Connect with Stripe: a connected account', () => {
  it('is stored as an account id only, never a secret', async () => {
    await saveConnectedStripeAccount(db, tenantId, actor, { stripeAccountId: acct, livemode: false, name: 'Connect Rentals' });
    const view = (await getIntegrations(db, tenantId)).orgPayments!;
    expect(view).toMatchObject({ provider: 'stripe', connectionMode: 'connect', stripeAccountId: acct, keyMode: 'test', hasSecret: false });
    expect(await stripeConnectTarget(db, acct)).toMatchObject({ tenantId });
  });

  it('payments use the platform key acting on the owner\'s account; the browser gets pk#acct', async () => {
    const c = (await getPaymentCredentials(db, tenantId, null))!;
    expect(c).toMatchObject({ mode: 'connect', stripeAccountId: acct, secret: 'sk_test_platform', publishableKey: `pk_test_platform#${acct}` });
    expect(await stripeSecrets(db, tenantId)).toEqual([{ secret: 'sk_test_platform', account: acct }]);
  });

  it('Disconnect stops it at once: no card gateway, no account lookup', async () => {
    const id = (await getIntegrations(db, tenantId)).orgPayments!.id;
    await disconnectStripeAccount(db, tenantId, actor, id, 'owner');
    expect(await getPaymentCredentials(db, tenantId, null)).toBeNull();
    expect(await stripeConnectTarget(db, acct)).toBeNull();
    expect((await getIntegrations(db, tenantId)).orgPayments).toMatchObject({ status: 'disconnected', provider: 'manual' });
  });
});
