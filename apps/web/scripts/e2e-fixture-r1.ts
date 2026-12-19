/**
 * Fixture for e2e-r1-payments.mjs (payment plan, release 1), on the freedom-fun-demo workspace:
 *   reset            → removes its payment options and promises, so each run starts from nothing
 *   pay <orderId> <dollars> → records a Zelle payment as staff (what the office does when the money arrives)
 */
import { config } from 'dotenv';
import { resolve } from 'node:path';
import { addDays, orderSchema, parsePreferences, wallTimeToUtc } from '@rental/core';
import { customerSchema } from '@rental/kernel';
import { createDb, createOrder, ensureOrderToken, quoteUrl, recordPayment, transitionOrder, withTenant } from '@rental/db';
import { createCustomer } from '@rental/platform';

config({ path: resolve(import.meta.dirname, '../../../.env'), quiet: true });
const { db, client: app } = createDb(process.env.DATABASE_URL!, { max: 2 });
const { client: owner } = createDb(process.env.DATABASE_URL_OWNER!, { max: 1 });

const [t] = await owner<{ id: string; settings: unknown }[]>`select id, settings from tenants where slug = 'freedom-fun-demo'`;
const [jordan] = await owner<{ id: string }[]>`select id from users where email = 'jordan@demo.tentpole.test'`;
if (!t || !jordan) throw new Error('Run pnpm seed:demo first.');

if (process.argv[2] === 'reset') {
  await owner`delete from payment_promises where tenant_id = ${t.id}`;
  await owner`delete from payment_options where tenant_id = ${t.id}`;
  console.log('{"reset":true}');
} else if (process.argv[2] === 'quote') {
  // A staffed Giant Jenga quote with a 30% deposit, sent, with its customer link.
  const actor = { type: 'user' as const, userId: jordan.id };
  const prefs = parsePreferences(t.settings);
  const email = 'qa-quote@example.test';
  const [found] = await owner<{ id: string }[]>`select id from customers where tenant_id = ${t.id} and email = ${email} limit 1`;
  const customerId = found?.id ?? (await createCustomer(db, t.id, actor, customerSchema.parse({ firstName: 'Quinn', lastName: 'Tester', email, phone: '512-555-0131', address: { country: 'US' } }))).id;
  const [aus] = await owner<{ id: string }[]>`select id from locations where tenant_id = ${t.id} and code = 'AUS'`;
  const [jenga] = await owner<{ id: string }[]>`select id from products where tenant_id = ${t.id} and name = 'Giant Jenga' and status = 'active'`;
  const day = addDays(new Date().toISOString().slice(0, 10), 60 + Math.floor(Math.random() * 90));
  const o = await createOrder(db, t.id, actor, orderSchema.parse({
    customerId, locationId: aus!.id, eventType: 'Birthday',
    startsAt: wallTimeToUtc(day, '13:00', 'America/Chicago'), endsAt: wallTimeToUtc(day, '17:00', 'America/Chicago'),
    eventAddress: { line1: '1100 Congress Ave', city: 'Austin', region: 'TX', postalCode: '78701', country: 'US', lat: 30.2747, lng: -97.7404 }, eventMiles: 4,
    eventContactName: 'Quinn Tester', eventContactMobile: '512-555-0131', contactConfirmed: true,
    lines: [{ productId: jenga!.id, quantity: 1, serviceMode: 'staffed' }], deposit: { kind: 'percent', value: 30 },
  }), prefs);
  await transitionOrder(db, t.id, actor, o.id, 'send_quote', prefs);
  const token = await withTenant(db, t.id, (tx) => ensureOrderToken(tx, t.id, o.id));
  console.log(JSON.stringify({ id: o.id, number: o.number, url: quoteUrl(token), totalCents: o.totalCents }));
} else if (process.argv[2] === 'pay') {
  const r = await recordPayment(db, t.id, { type: 'user', userId: jordan.id }, process.argv[3]!, parsePreferences(t.settings), { method: 'zelle', amount: Number(process.argv[4]), receipt: false });
  console.log(JSON.stringify({ number: r.payment.number }));
}
await app.end();
await owner.end();
