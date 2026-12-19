/**
 * Booking emails against the real database: confirm, pay and cancel each queue one email to the
 * customer with the booking's details; relaying the same events again queues nothing new; a hold
 * released at the counter (never confirmed) sends no cancellation.
 */
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { config } from 'dotenv';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { customerSchema } from '@rental/kernel';
import { createDb, fieldResolverFor, listLocations, messageContext, schema, setupOrganization, updatePreferences, withTenant } from '@rental/db';
import { createCustomer, relayOutbox } from '@rental/platform';
import { messagingSettingsSchema, resolveMessaging } from '@rental/core';
import { payBooking } from './billing';
import { applyPreset, createModel, createVehicle, listClasses } from './fleet';
import { registerCarMessages, replanCarReminders } from './messages';
import { cancelReservation, confirmReservation, holdReservation } from './reservations';
import { modifyReservation } from './modify';

config({ path: resolve(import.meta.dirname, '../../../../../.env'), quiet: true });
const app = createDb(process.env.DATABASE_URL!, { max: 5 });
const owner = createDb(process.env.DATABASE_URL_OWNER!, { max: 2 });
const db = app.db;
const run = randomUUID().slice(0, 8);
const actor = { type: 'user' as const, userId: `msg-owner-${run}`, role: 'owner' };
const email = `layla-${run}@example.test`;
let tenantId = '';
let locationId = '';
let econ = '';
let customerId = '';

const dubai = (day: number, hh: number) => new Date(Date.UTC(2027, 2, day, hh - 4));
const hold = (day: number) =>
  holdReservation(db, tenantId, actor, {
    classId: econ, locationId, customerId, pickupAt: dubai(day, 10), returnAt: dubai(day + 3, 10),
    drivers: [{ age: 35, primary: true, resident: true, licenceCountry: 'AE' }], driverNames: ['Layla Haddad'],
  } as never);
const relay = () => relayOutbox(owner.db, db, { tenantId });
const queued = () =>
  withTenant(db, tenantId, (tx) => tx.select().from(schema.messages).orderBy(schema.messages.createdAt), { verticals: 'cars' });

beforeAll(async () => {
  registerCarMessages();
  await owner.db.insert(schema.users).values({ id: actor.userId, name: 'Msg Owner', email: `msg-${run}@example.test` });
  const t = await setupOrganization(db, { userId: actor.userId }, {
    slug: `msg-${run}`, name: 'Msg Cars', country: 'AE',
    location: { name: 'Marina', code: 'MAR', address: { line1: 'Marina Walk', city: 'Dubai', country: 'AE', lat: 25.08, lng: 55.14 } },
  });
  tenantId = t.id;
  locationId = (await listLocations(db, tenantId))[0]!.id;
  await applyPreset(db, tenantId, actor, 'dubai_standard');
  econ = (await listClasses(db, tenantId)).find((c) => c.code === 'ECON')!.id;
  const m = await createModel(db, tenantId, actor, { classId: econ, make: 'Nissan', model: 'Sunny' });
  for (let i = 1; i <= 3; i++) await createVehicle(db, tenantId, actor, { modelId: m.id, homeLocationId: locationId, plate: `M ${i}` });
  customerId = (await createCustomer(db, tenantId, actor, customerSchema.parse({ firstName: 'Layla', lastName: 'Haddad', email, phone: '+971501234500', address: { country: 'AE' } }))).id;
  await relay(); // anything from setup
});

afterAll(async () => {
  if (tenantId) {
    await owner.db.execute(sql`delete from audit_log where tenant_id = ${tenantId}::uuid`);
    await owner.db.execute(sql`delete from tenants where id = ${tenantId}::uuid`);
  }
  await owner.db.execute(sql`delete from users where id = ${actor.userId}`);
  await app.client.end();
  await owner.client.end();
});

describe('car booking emails', () => {
  it('confirm, pay and cancel queue one email each, with the booking details', async () => {
    const h = await hold(5);
    await confirmReservation(db, tenantId, actor, h.id);
    await payBooking(db, tenantId, actor, { reservationId: h.id, method: 'cash', amount: 10_000, idempotencyKey: randomUUID() });
    await cancelReservation(db, tenantId, actor, h.id, 'Flight cancelled');
    const r1 = await relay();
    expect(r1.failed).toBe(0);

    const msgs = (await queued()).filter((m) => m.orderId === h.id);
    expect(msgs.map((m) => m.type).sort()).toEqual(['car_cancelled', 'car_confirmed', 'car_receipt']);
    for (const m of msgs) {
      expect(m.status).toBe('queued');
      expect(m.toAddress).toBe(email);
      expect(m.channel).toBe('email');
    }
    const conf = msgs.find((m) => m.type === 'car_confirmed')!;
    const f = (conf.meta as { fields: Record<string, string> }).fields;
    expect(f['booking.number']).toBe(h.number);
    expect(f['booking.car']).toMatch(/^Economy/);
    expect(f['booking.branch']).toBe('Marina');
    expect(f['invoice.number']).toMatch(/^INV-\d{6}$/);
    expect(f['order.total']).toMatch(/AED/);

    const rec = msgs.find((m) => m.type === 'car_receipt')!;
    const rf = (rec.meta as { fields: Record<string, string> }).fields;
    expect(rf['payment.number']).toMatch(/^RCT-\d{6}$/);
    expect(rf['payment.amount']).toMatch(/AED\s?100\.00/);
    expect(rf['payment.detail']).toBe('cash');

    const cx = msgs.find((m) => m.type === 'car_cancelled')!;
    const cm = cx.meta as { reason: string; outcome: string; fields: Record<string, string> };
    expect(cm.reason).toBe('Flight cancelled');
    expect(cm.fields['invoice.number']).toMatch(/^CN-\d{6}$/);
    expect(cm.outcome).toMatch(/You have paid AED\s?100\.00/);

    // The shared message context can read the car order (it used to see event orders only).
    const ctx = await messageContext(db, tenantId, conf.id);
    expect(ctx?.order?.number).toBe(h.number);
    expect(ctx?.customer?.email).toBe(email);

    // Relaying again (or the same events handled twice) sends nothing new.
    await owner.db.execute(sql`update outbox_events set published_at = null where tenant_id = ${tenantId}::uuid`);
    await owner.db.execute(sql`delete from outbox_deliveries where tenant_id = ${tenantId}::uuid`);
    await relay();
    expect((await queued()).filter((m) => m.orderId === h.id)).toHaveLength(3);
  });

  it('a hold released before confirmation sends no cancellation', async () => {
    const h = await hold(12);
    await cancelReservation(db, tenantId, actor, h.id, 'Released at the counter');
    await relay();
    expect((await queued()).filter((m) => m.orderId === h.id)).toHaveLength(0);
  });

  it('a car email switched off in Email & SMS is logged as skipped; the others still go', async () => {
    const off = resolveMessaging(messagingSettingsSchema.parse({ instant: { car_receipt: false } }));
    expect(off.instant.car_receipt).toBe(false); // kept by resolveMessaging (it used to drop car switches)
    await updatePreferences(db, tenantId, actor, 'messaging', messagingSettingsSchema.parse({ instant: { car_receipt: false } }));
    const h = await hold(20);
    await confirmReservation(db, tenantId, actor, h.id);
    await payBooking(db, tenantId, actor, { reservationId: h.id, method: 'cash', amount: 5_000, idempotencyKey: randomUUID() });
    await relay();
    const msgs = (await queued()).filter((m) => m.orderId === h.id);
    expect(msgs.find((m) => m.type === 'car_confirmed')?.status).toBe('queued');
    const r = msgs.find((m) => m.type === 'car_receipt');
    expect(r?.status).toBe('skipped');
    expect(r?.lastError).toMatch(/switched off/);
    await updatePreferences(db, tenantId, actor, 'messaging', messagingSettingsSchema.parse({}));
  });

  it('with texts set up, confirmation also goes by SMS (once); without, no text is queued', async () => {
    const before = await hold(24);
    await confirmReservation(db, tenantId, actor, before.id);
    await relay();
    expect((await queued()).filter((m) => m.orderId === before.id && m.channel === 'sms')).toHaveLength(0);

    await owner.db.execute(sql`insert into sms_accounts (tenant_id, provider, sending_number, account_id) values (${tenantId}::uuid, 'twilio', '+15550100001', 'ACtest')`);
    const h = await hold(27);
    await confirmReservation(db, tenantId, actor, h.id);
    await relay();
    await relay();
    const texts = (await queued()).filter((m) => m.orderId === h.id && m.channel === 'sms');
    // The confirmation by text, plus its two reminders (also by text, sent later).
    expect(texts.map((m) => m.type).sort()).toEqual(['car_confirmed', 'car_pickup_reminder', 'car_return_reminder']);
    texts.sort((a, b) => (a.type === 'car_confirmed' ? -1 : b.type === 'car_confirmed' ? 1 : 0));
    expect(texts[0]!.toAddress).toBe('+971501234500');
    expect(texts[0]!.status).toBe('queued');
    await owner.db.execute(sql`delete from sms_accounts where tenant_id = ${tenantId}::uuid`);
  });

  it('reminders: planned from the booking times, re-planned on change, fresh at send time, gone on cancel', async () => {
    const h = await hold(15); // pick-up 15 March 10:00 Dubai, return 18 March 10:00
    await confirmReservation(db, tenantId, actor, h.id);
    await relay();
    const reminders = async () => (await queued()).filter((m) => m.orderId === h.id && m.type.endsWith('_reminder') && m.channel === 'email');
    let rs = await reminders();
    const pick = rs.find((m) => m.type === 'car_pickup_reminder' && m.status === 'queued');
    const ret = rs.find((m) => m.type === 'car_return_reminder' && m.status === 'queued');
    expect(pick?.scheduledFor.toISOString()).toBe('2027-03-14T06:00:00.000Z'); // the day before, 10:00 Dubai
    expect(ret?.scheduledFor.toISOString()).toBe('2027-03-18T03:00:00.000Z'); // 3 hours before return

    // Fresh at send time: what is still missing right now.
    const resolve = fieldResolverFor('car_pickup_reminder')!;
    const f = await resolve(db, tenantId, pick!);
    expect(f?.fields?.['booking.todo']).toMatch(/Emirates ID/);
    expect(f?.fields?.['booking.todo']).toMatch(/sign the rental agreement/);
    expect(f?.fields?.['booking.map_link']).toMatch(/maps\.google\.com\/\?q=25\.08,55\.14/);
    expect(f?.fields?.['booking.return_branch']).toBe('Marina');

    // A day longer: a new return reminder, the old one cancelled; the pick-up reminder stays.
    await modifyReservation(db, tenantId, actor, h.id, { returnAt: new Date(Date.UTC(2027, 2, 19, 6)) });
    await relay();
    rs = await reminders();
    expect(rs.filter((m) => m.type === 'car_return_reminder' && m.status === 'queued').map((m) => m.scheduledFor.toISOString())).toEqual(['2027-03-19T03:00:00.000Z']);
    expect(rs.find((m) => m.id === ret!.id)?.status).toBe('cancelled');
    expect(rs.find((m) => m.id === pick!.id)?.status).toBe('queued');

    // Cancelled booking: reminders cancelled, and a stray one would be skipped at send time.
    await cancelReservation(db, tenantId, actor, h.id, 'Plans changed');
    await relay();
    expect((await reminders()).filter((m) => m.status === 'queued')).toHaveLength(0);
    expect((await resolve(db, tenantId, pick!))?.skip).toMatch(/cancelled/);
  });

  it('changing the reminder time in Settings moves upcoming reminders', async () => {
    const h = await hold(22); // pick-up 22 March
    await confirmReservation(db, tenantId, actor, h.id);
    await relay();
    await updatePreferences(db, tenantId, actor, 'messaging', messagingSettingsSchema.parse({ carReminders: { pickupAt: '18:00', returnHoursBefore: 6 } }));
    expect(await replanCarReminders(db, tenantId)).toBeGreaterThan(0);
    const live = (await queued()).filter((m) => m.orderId === h.id && m.status === 'queued' && m.channel === 'email' && m.type.endsWith('_reminder'));
    expect(live.find((m) => m.type === 'car_pickup_reminder')?.scheduledFor.toISOString()).toBe('2027-03-21T14:00:00.000Z');
    expect(live.find((m) => m.type === 'car_return_reminder')?.scheduledFor.toISOString()).toBe('2027-03-25T00:00:00.000Z');
    await updatePreferences(db, tenantId, actor, 'messaging', messagingSettingsSchema.parse({}));
  });
});

