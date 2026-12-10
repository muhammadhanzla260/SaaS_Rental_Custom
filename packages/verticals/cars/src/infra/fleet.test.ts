/**
 * Cars fleet, presets and quoting against the real database as the restricted app role.
 */
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { config } from 'dotenv';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, listLocations, schema, setupOrganization } from '@rental/db';
import { publishSettingDrafts, saveSettingDraft } from '@rental/platform';
import { carsSettings } from '../domain/settings';
import { applyPreset, carsEnabled, createClass, createModel, createVehicle, listClasses, listRatePlans, listVehicles, quoteFromStore, setVehicleStatus } from './fleet';

config({ path: resolve(import.meta.dirname, '../../../../../.env'), quiet: true });
const app = createDb(process.env.DATABASE_URL!, { max: 4 });
const owner = createDb(process.env.DATABASE_URL_OWNER!, { max: 2 });
const db = app.db;
const run = randomUUID().slice(0, 8);
const ownerActor = { type: 'user' as const, userId: `cars-owner-${run}`, role: 'owner' };
let tenantId = '';
let otherId = '';
let locationId = '';

const dubai = (day: number, hh: number) => new Date(Date.UTC(2026, 11, day, hh - 4));

beforeAll(async () => {
  await owner.db.insert(schema.users).values({ id: ownerActor.userId, name: 'Cars Owner', email: `cars-${run}@example.test` });
  const t = await setupOrganization(db, { userId: ownerActor.userId }, {
    slug: `cars-${run}`, name: 'Marina Cars', country: 'AE',
    location: { name: 'Dubai Marina', code: 'DXB', address: { line1: 'Marina Walk', city: 'Dubai', country: 'AE', lat: 25.08, lng: 55.14 } },
  });
  tenantId = t.id;
  locationId = (await listLocations(db, tenantId))[0]!.id;
  const o = await setupOrganization(db, { userId: ownerActor.userId }, {
    slug: `cars-b-${run}`, name: 'Other Cars', country: 'AE',
    location: { name: 'Deira', code: 'DEI', address: { line1: '1 Road', city: 'Dubai', country: 'AE', lat: 25.27, lng: 55.31 } },
  });
  otherId = o.id;
});

afterAll(async () => {
  for (const id of [tenantId, otherId]) {
    if (!id) continue;
    await owner.db.execute(sql`delete from audit_log where tenant_id = ${id}::uuid`);
    await owner.db.execute(sql`delete from tenants where id = ${id}::uuid`);
  }
  await owner.db.execute(sql`delete from users where id = ${ownerActor.userId}`);
  await app.client.end();
  await owner.client.end();
});

describe('presets', () => {
  it('a UAE workspace starts without cars; the Dubai standard preset switches it on and fills the catalog', async () => {
    expect((await carsEnabled(db, tenantId)).enabled).toBe(false);
    await expect(applyPreset(db, tenantId, { ...ownerActor, role: 'sales' }, 'dubai_standard')).rejects.toThrow(/owners and admins/);
    await expect(applyPreset(db, tenantId, ownerActor, 'muscat')).rejects.toThrow(/OMR/);
    const added = await applyPreset(db, tenantId, ownerActor, 'dubai_standard');
    expect(added).toMatchObject({ classes: 3, ratePlans: 3, extras: 4, protection: 2 });
    expect(added.rules).toBe(6);
    expect(added.settings).toBeGreaterThan(10);
    expect(await carsEnabled(db, tenantId)).toMatchObject({ enabled: true, country: 'AE', currency: 'AED' });
    const again = await applyPreset(db, tenantId, ownerActor, 'dubai_standard');
    expect(again).toEqual({ classes: 0, ratePlans: 0, extras: 0, protection: 0, settings: 0, rules: 0 });
    expect((await listClasses(db, tenantId)).map((c) => c.code)).toEqual(['ECON', 'SUV', 'PREM']);
    expect(await listClasses(db, otherId)).toEqual([]);
  });
});

describe('quoting from the store', () => {
  it('matches reference case R1 (resident, economy, 3 days: AED 297.00, deposit 1,000 from class Economy)', async () => {
    const econ = (await listClasses(db, tenantId)).find((c) => c.code === 'ECON')!;
    const q = await quoteFromStore(db, tenantId, {
      classId: econ.id, locationId, pickupAt: dubai(1, 10), returnAt: dubai(4, 10),
      drivers: [{ age: 30, primary: true, resident: true, licenceCountry: 'AE' }],
    });
    expect(q.quote.total.amount).toBe(29700);
    expect(q.quote.deposit.amount).toBe(100000);
    expect(q.provenance['cars.deposit_amount']).toMatchObject({ level: 'vehicle_class', refLabel: 'Economy' });
    expect(q.outcome.decision).toBe('allow');
    expect(q.outcome.requirements.map((r) => r.key)).toEqual(['emirates_id', 'uae_licence']);
  });

  it('a published branch override wins; extras and protection come by code', async () => {
    const draft = await saveSettingDraft(db, tenantId, ownerActor, carsSettings, { key: 'cars.deposit_amount', level: 'branch', refId: locationId, value: 250000 });
    await publishSettingDrafts(db, tenantId, ownerActor, [draft.id]);
    const suv = (await listClasses(db, tenantId)).find((c) => c.code === 'SUV')!;
    const q = await quoteFromStore(db, tenantId, {
      classId: suv.id, locationId, pickupAt: dubai(1, 10), returnAt: dubai(4, 10),
      drivers: [{ age: 23, primary: true, resident: false, licenceCountry: 'IN' }],
      extras: [{ code: 'CHILD_SEAT', quantity: 1 }], protection: 'CDW',
    });
    // 3 × 199 + young 3 × 30 + child seat 3 × 25 + CDW 3 × 35 = 597 + 90 + 75 + 105 = 867.00
    expect(q.quote.total.amount).toBe(86700);
    // Levels run platform → country → business → branch → class → booking: the class value (1,500) is
    // more specific than the branch value, so it still wins for SUV…
    expect(q.quote.deposit.amount).toBe(150000);
    expect(q.provenance['cars.deposit_amount']).toMatchObject({ level: 'vehicle_class', refLabel: 'Mid-size SUV' });
    expect(q.outcome.requirements.map((r) => r.key).sort()).toEqual(['idp', 'passport', 'visa']);
    // …while the branch override applies where no class sets it (deposit release days).
    const d2 = await saveSettingDraft(db, tenantId, ownerActor, carsSettings, { key: 'cars.deposit_release_days', level: 'branch', refId: locationId, value: 14 }, 30);
    await publishSettingDrafts(db, tenantId, ownerActor, [d2.id]);
    const q2 = await quoteFromStore(db, tenantId, { classId: suv.id, locationId, pickupAt: dubai(1, 10), returnAt: dubai(2, 10), drivers: [{ age: 40, primary: true, resident: true, licenceCountry: 'AE' }] });
    expect(q2.settings['cars.deposit_release_days']).toBe(14);
    expect(q2.provenance['cars.deposit_release_days']).toMatchObject({ level: 'branch' });
  });
});

describe('fleet', () => {
  it('adds models and cars, refuses duplicate plates, pages the list and searches it', async () => {
    const suv = (await listClasses(db, tenantId)).find((c) => c.code === 'SUV')!;
    const model = await createModel(db, tenantId, ownerActor, { classId: suv.id, make: 'Toyota', model: 'RAV4 Hybrid', fuel: 'hybrid' });
    for (let i = 1; i <= 5; i++) await createVehicle(db, tenantId, ownerActor, { modelId: model.id, homeLocationId: locationId, plate: `D ${10000 + i}`, plateEmirate: 'Dubai' });
    await expect(createVehicle(db, tenantId, ownerActor, { modelId: model.id, homeLocationId: locationId, plate: 'd 10001', plateEmirate: 'Dubai' })).rejects.toThrow(/already exists/);
    await expect(createVehicle(db, tenantId, ownerActor, { modelId: model.id, homeLocationId: locationId, plate: 'X1', ownership: 'investor' })).rejects.toThrow(/revenue share/);
    await expect(createVehicle(db, tenantId, ownerActor, { modelId: model.id, homeLocationId: locationId, plate: 'X2', vin: 'BADVIN' })).rejects.toThrow(/17 letters/);
    const p1 = await listVehicles(db, tenantId, { limit: 2 });
    expect(p1.rows.map((r) => r.plate)).toEqual(['D 10001', 'D 10002']);
    const p2 = await listVehicles(db, tenantId, { limit: 2, after: p1.next });
    expect(p2.rows.map((r) => r.plate)).toEqual(['D 10003', 'D 10004']);
    const p3 = await listVehicles(db, tenantId, { limit: 2, after: p2.next });
    expect(p3.rows.map((r) => r.plate)).toEqual(['D 10005']);
    expect(p3.next).toBeNull();
    expect((await listVehicles(db, tenantId, { q: 'rav4' })).rows).toHaveLength(5);
    expect((await listVehicles(db, otherId)).rows).toHaveLength(0);
    await setVehicleStatus(db, tenantId, ownerActor, p1.rows[0]!.id, 'maintenance');
    const counts = (await listClasses(db, tenantId)).find((c) => c.code === 'SUV')!;
    expect(counts).toMatchObject({ vehicles: 5, available: 4 });
  });

  it('class codes are unique and validated; rate plans exist per class', async () => {
    await expect(createClass(db, tenantId, ownerActor, { code: 'econ', name: 'Dup' })).rejects.toThrow(/already exists/);
    await expect(createClass(db, tenantId, ownerActor, { code: 'bad code!', name: 'X' })).rejects.toThrow();
    expect((await listRatePlans(db, tenantId)).map((p) => p.code).sort()).toEqual(['ECON-STD', 'PREM-STD', 'SUV-STD']);
  });
});

describe('stacking presets', () => {
  it('a second preset scopes its business-wide settings to its own classes', async () => {
    await applyPreset(db, tenantId, ownerActor, 'dubai_luxury');
    const classes = await listClasses(db, tenantId);
    const lux = classes.find((c) => c.code === 'LUX')!;
    const econ = classes.find((c) => c.code === 'ECON')!;
    const at = (id: string) => quoteFromStore(db, tenantId, { classId: id, locationId, pickupAt: dubai(1, 10), returnAt: dubai(2, 10), drivers: [{ age: 40, primary: true, resident: true, licenceCountry: 'AE' }] });
    const [l, e] = await Promise.all([at(lux.id), at(econ.id)]);
    expect(l.settings['cars.booked_as']).toBe('vehicle');
    expect(l.provenance['cars.booked_as']).toMatchObject({ level: 'vehicle_class' });
    expect(e.settings['cars.booked_as']).toBe('class'); // economy untouched
    expect(e.settings['cars.excess_per_km']).toBe(75);
  });
});
