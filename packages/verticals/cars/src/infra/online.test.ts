/**
 * Online booking (QA DR-29) against the real database: off by default; a branch set to "instant" confirms
 * a booking straight away; "request" leaves it held for the office; notice, dates and sold-out are enforced.
 */
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { config } from 'dotenv';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, listLocations, schema, setupOrganization } from '@rental/db';
import { publishSettingDrafts, saveSettingDraft } from '@rental/platform';
import { carsSettings } from '../domain/settings';
import { createVehicle, listClasses, startCarRental } from './fleet';
import { onlineBook, onlineBranches, onlineCatalog, onlineSearch } from './online';
import { getReservation } from './reservations';

config({ path: resolve(import.meta.dirname, '../../../../../.env'), quiet: true });
const app = createDb(process.env.DATABASE_URL!, { max: 4 });
const owner = createDb(process.env.DATABASE_URL_OWNER!, { max: 2 });
const db = app.db;
const run = randomUUID().slice(0, 8);
const actor = { type: 'user' as const, userId: `ob-owner-${run}`, role: 'owner' };
let tenantId = '';
let locationId = '';
let econ = '';

const setMode = async (value: 'off' | 'request' | 'instant') => {
  const d = await saveSettingDraft(db, tenantId, actor, carsSettings, { key: 'cars.online_booking', level: 'workspace', value });
  await publishSettingDrafts(db, tenantId, actor, [d.id]);
};
const inDays = (d: number, h = 10) => { const x = new Date(Date.now() + d * 86_400_000); x.setUTCHours(h, 0, 0, 0); return x; };
const search = { driver: { age: 32, resident: true, licenceCountry: 'US' }, extras: [], protection: null };
const person = (n: string) => ({ firstName: 'Lena', lastName: `Park ${n}`, email: `lena-${n}-${run}@example.test`, phone: '+1 512 555 0142', acceptTerms: true });

beforeAll(async () => {
  await owner.db.insert(schema.users).values({ id: actor.userId, name: 'Online Owner', email: `ob-${run}@example.test` });
  const t = await setupOrganization(db, { userId: actor.userId }, {
    slug: `ob-${run}`, name: 'Online Cars', country: 'US',
    location: { name: 'Austin', code: 'AUS', address: { line1: '1 Main St', city: 'Austin', region: 'TX', country: 'US', lat: 30.27, lng: -97.74 } },
  });
  tenantId = t.id;
  await startCarRental(db, tenantId, actor);
  locationId = (await listLocations(db, tenantId))[0]!.id;
  econ = (await listClasses(db, tenantId)).find((c) => c.code === 'ECON')!.id;
  await createVehicle(db, tenantId, actor, { make: 'Mitsubishi', model: 'Mirage', classId: econ, homeLocationId: locationId, plate: `OB ${run.slice(0, 4)}` } as never);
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

describe('online booking', () => {
  it('is off until the owner switches it on', async () => {
    expect(await onlineBranches(db, tenantId)).toEqual([]);
    expect(await onlineCatalog(db, tenantId)).toBeNull();
  });

  it('instant: the free class is offered with its price, booking confirms at once and gives the customer link', async () => {
    await setMode('instant');
    const cat = await onlineCatalog(db, tenantId);
    expect(cat!.branches[0]).toMatchObject({ id: locationId, mode: 'instant' });
    const offers = await onlineSearch(db, tenantId, { ...search, locationId, pickupAt: inDays(5), returnAt: inDays(8) });
    const e = offers.find((o) => o.code === 'ECON')!;
    expect(e).toMatchObject({ allowed: true, free: 1, total: 3 * 4500, currency: 'USD' });
    expect(offers.find((o) => o.code === 'LUX')!.allowed).toBe(false); // no car in that class
    const b = await onlineBook(db, tenantId, { ...search, ...person('a'), locationId, classId: econ, pickupAt: inDays(5), returnAt: inDays(8) });
    expect(b.status).toBe('confirmed');
    expect(b.link).toMatch(/\/q\/[A-Za-z0-9_-]+\/booking$/);
    expect((await getReservation(db, tenantId, b.reservationId)).reservation.channel).toBe('online');
    // The only Economy car is now taken for those dates.
    await expect(onlineBook(db, tenantId, { ...search, ...person('b'), locationId, classId: econ, pickupAt: inDays(6), returnAt: inDays(7) })).rejects.toThrow(/No car left/);
  });

  it('request: the booking waits for the office (held); notice and past dates are refused', async () => {
    await setMode('request');
    const b = await onlineBook(db, tenantId, { ...search, ...person('c'), locationId, classId: econ, pickupAt: inDays(20), returnAt: inDays(22) });
    expect(b.status).toBe('requested');
    expect((await getReservation(db, tenantId, b.reservationId)).reservation.status).toBe('held');
    await expect(onlineSearch(db, tenantId, { ...search, locationId, pickupAt: new Date(Date.now() + 30 * 60_000), returnAt: inDays(3) })).rejects.toThrow(/notice/);
    await expect(onlineSearch(db, tenantId, { ...search, locationId, pickupAt: new Date('2020-01-01'), returnAt: new Date('2020-01-03') })).rejects.toThrow(/past/);
  });
});
