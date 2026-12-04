/**
 * The United States preset and the car catalog, against the real database as the restricted app role:
 * a US (USD) workspace gets every standard class with rates, a catalog car books into its class, and a
 * quote prices in USD with unlimited miles on everyday classes.
 */
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { config } from 'dotenv';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, listLocations, schema, setupOrganization } from '@rental/db';
import { CAR_CATALOG, CATALOG_MAKES, findCatalogModel, RENTAL_CLASSES } from '../domain/catalog';
import { PRESETS } from '../domain/presets';
import { applyPreset, createVehicle, listClasses, listRatePlans, quoteFromStore, startCarRental } from './fleet';

config({ path: resolve(import.meta.dirname, '../../../../../.env'), quiet: true });
const app = createDb(process.env.DATABASE_URL!, { max: 4 });
const owner = createDb(process.env.DATABASE_URL_OWNER!, { max: 2 });
const db = app.db;
const run = randomUUID().slice(0, 8);
const actor = { type: 'user' as const, userId: `us-owner-${run}`, role: 'owner' };
let tenantId = '';
let locationId = '';

beforeAll(async () => {
  await owner.db.insert(schema.users).values({ id: actor.userId, name: 'US Owner', email: `us-${run}@example.test` });
  const t = await setupOrganization(db, { userId: actor.userId }, {
    slug: `us-cars-${run}`, name: 'Sunset Rentals', country: 'US',
    location: { name: 'LAX', code: 'LAX', address: { line1: '1 World Way', city: 'Los Angeles', region: 'CA', country: 'US', lat: 33.94, lng: -118.41 } },
  });
  tenantId = t.id;
  locationId = (await listLocations(db, tenantId))[0]!.id;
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

describe('car catalog', () => {
  it('has every class a model points at, and the makes people ask for', () => {
    const codes = new Set(RENTAL_CLASSES.map((c) => c.code));
    expect(CAR_CATALOG.every((m) => codes.has(m.classCode))).toBe(true);
    for (const make of ['Toyota', 'Honda', 'Mercedes-Benz', 'BMW', 'Lamborghini', 'Ferrari', 'Rolls-Royce', 'Bentley', 'Tesla', 'Ford']) expect(CATALOG_MAKES).toContain(make);
    expect(CAR_CATALOG.length).toBeGreaterThan(400);
    expect(findCatalogModel('mercedes benz', 'g class')).toMatchObject({ make: 'Mercedes-Benz', model: 'G-Class', classCode: 'LSUV' });
    expect(findCatalogModel('Rolls-Royce', 'Cullinan')?.classCode).toBe('ULUX');
    expect(findCatalogModel('Toyota', 'Corolla')?.classCode).toBe('MID');
  });
});

describe('United States preset', () => {
  it('a US workspace starts with all 20 classes and USD rate plans', async () => {
    const r = await startCarRental(db, tenantId, actor);
    expect(r.preset).toBe(PRESETS.united_states!.name);
    const classes = await listClasses(db, tenantId);
    expect(classes.map((c) => c.code).sort()).toEqual(RENTAL_CLASSES.map((c) => c.code).sort());
    const plans = await listRatePlans(db, tenantId);
    expect(plans.length).toBe(20);
    expect(plans.every((p) => p.currency === 'USD')).toBe(true);
    // Applying again changes nothing.
    await applyPreset(db, tenantId, actor, 'united_states');
    expect((await listClasses(db, tenantId)).length).toBe(20);
  });

  it('a catalog car (Rolls-Royce Cullinan) goes into Ultra-luxury, and an Economy quote is USD with unlimited miles', async () => {
    const classes = await listClasses(db, tenantId);
    const ulux = classes.find((c) => c.code === 'ULUX')!;
    const v = await createVehicle(db, tenantId, actor, { make: 'Rolls-Royce', model: 'Cullinan', classId: ulux.id, homeLocationId: locationId, plate: `RR ${run.slice(0, 4)}` } as never);
    expect(v.classId).toBe(ulux.id);
    const econ = classes.find((c) => c.code === 'ECON')!;
    const pickupAt = new Date(Date.now() + 3 * 86_400_000);
    const q = await quoteFromStore(db, tenantId, {
      classId: econ.id, locationId, pickupAt, returnAt: new Date(pickupAt.getTime() + 3 * 86_400_000),
      drivers: [{ age: 30, primary: true, resident: true, licenceCountry: 'US' }],
    } as never);
    expect(q.quote.total.currency).toBe('USD');
    expect(q.quote.total.amount).toBe(3 * 4500);
    expect(q.quote.includedKm).toBeNull();
  });
});
