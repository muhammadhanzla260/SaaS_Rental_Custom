/**
 * Local QA only: a Dubai car rental demo workspace, "Marina Drive Rentals (demo)", owned by the
 * Freedom Fun demo owner (jordan@demo.tentpole.test), so one login sees both verticals.
 * Two branches, the Dubai standard and Dubai luxury presets, models and 12 cars.
 * Safe to rerun: the previous copy of this workspace is removed first.
 *
 *   cd packages/db && npx tsx ../../apps/web/scripts/seed-c1-cars.ts
 */
import { config } from 'dotenv';
import { resolve } from 'node:path';
import { locationSchema } from '@rental/core';
import { customerSchema } from '@rental/kernel';
import { applyPreset, createModel, createVehicle, listClasses, setVehicleStatus } from '@rental/cars/server';
import { createDb, createLocation, listLocations, setupOrganization } from '@rental/db';
import { createCustomer } from '@rental/platform';

config({ path: resolve(import.meta.dirname, '../../../.env'), quiet: true });
const owner = createDb(process.env.DATABASE_URL_OWNER!, { max: 1 });
const app = createDb(process.env.DATABASE_URL!, { max: 2 });
const SLUG = 'marina-drive-demo';

const [user] = await owner.client<{ id: string }[]>`select id from users where email = 'jordan@demo.tentpole.test'`;
if (!user) throw new Error('Run seed-demo first (it creates jordan@demo.tentpole.test).');
await owner.client`delete from audit_log where tenant_id in (select id from tenants where slug = ${SLUG})`;
await owner.client`delete from tenants where slug = ${SLUG}`;
await owner.client`delete from released_slugs where slug = ${SLUG}`;

const actor = { type: 'user' as const, userId: user.id, role: 'owner' };
const t = await setupOrganization(app.db, { userId: user.id }, {
  slug: SLUG,
  name: 'Marina Drive Rentals (demo)',
  country: 'AE',
  location: { name: 'Dubai Marina', code: 'MAR', address: { line1: 'Marina Walk, Dubai Marina', city: 'Dubai', country: 'AE', lat: 25.0805, lng: 55.1403 } },
});
await owner.client`update tenants set onboarded_at = now(), status = 'active' where id = ${t.id}`;
await createLocation(app.db, t.id, actor, locationSchema.parse({ name: 'Dubai Airport T3', code: 'DXB', address: { line1: 'Terminal 3, Dubai International Airport', city: 'Dubai', country: 'AE', lat: 25.2528, lng: 55.3644 } }), 5);
const [marina, airport] = await listLocations(app.db, t.id);

const standard = await applyPreset(app.db, t.id, actor, 'dubai_standard');
const luxury = await applyPreset(app.db, t.id, actor, 'dubai_luxury');
const classes = await listClasses(app.db, t.id);
const cls = (code: string) => classes.find((c) => c.code === code)!.id;

const models = {
  sunny: await createModel(app.db, t.id, actor, { classId: cls('ECON'), make: 'Nissan', model: 'Sunny' }),
  yaris: await createModel(app.db, t.id, actor, { classId: cls('ECON'), make: 'Toyota', model: 'Yaris' }),
  rav4: await createModel(app.db, t.id, actor, { classId: cls('SUV'), make: 'Toyota', model: 'RAV4 Hybrid', fuel: 'hybrid' }),
  eclass: await createModel(app.db, t.id, actor, { classId: cls('PREM'), make: 'Mercedes-Benz', model: 'E 200' }),
  rrs: await createModel(app.db, t.id, actor, { classId: cls('LUX'), make: 'Land Rover', model: 'Range Rover Sport' }),
  p911: await createModel(app.db, t.id, actor, { classId: cls('SPORT'), make: 'Porsche', model: '911 Carrera', seats: 4 }),
  huracan: await createModel(app.db, t.id, actor, { classId: cls('EXOTIC'), make: 'Lamborghini', model: 'Huracán EVO', seats: 2 }),
};

const cars: [keyof typeof models, string, string, Record<string, unknown>?][] = [
  ['sunny', 'D 14521', 'White'], ['sunny', 'D 14522', 'Silver'], ['yaris', 'D 20318', 'Red'], ['yaris', 'D 20319', 'White'],
  ['rav4', 'F 50211', 'Grey'], ['rav4', 'F 50212', 'Black'], ['rav4', 'F 50213', 'White', { ownership: 'leased', ownerName: 'Emirates NBD Leasing', monthlyCost: 280000 }],
  ['eclass', 'K 7712', 'Black', { purchaseCost: 23500000 }], ['rrs', 'R 911', 'Santorini Black', { ownership: 'investor', ownerName: 'Al Noor Holdings', investorShareBp: 6000 }],
  ['p911', 'S 3', 'Guards Red', { ownership: 'hired_in', ownerName: 'Prestige Supercars LLC', monthlyCost: 4500000 }], ['huracan', 'V 777', 'Verde Mantis'], ['sunny', 'D 14523', 'Blue'],
];
let n = 0;
for (const [m, plate, colour, extra] of cars) {
  const v = await createVehicle(app.db, t.id, actor, { modelId: models[m].id, homeLocationId: (n++ % 3 === 2 ? airport : marina)!.id, plate, plateEmirate: 'Dubai', colour, year: 2026, odometerKm: 1200 + n * 3150, ...extra });
  if (plate === 'D 14523') await setVehicleStatus(app.db, t.id, actor, v.id, 'maintenance');
}

// Customers for counter bookings: a returning resident, a first-time visitor and a young driver.
for (const c of [
  { firstName: 'Omar', lastName: 'Khalid', email: 'omar.khalid@example.test', phone: '+971501110001', address: { country: 'AE' } },
  { firstName: 'Raj', lastName: 'Patel', email: 'raj.patel@example.test', phone: '+971501110002', address: { country: 'IN' } },
  { firstName: 'Lina', lastName: 'Haddad', email: 'lina.haddad@example.test', phone: '+971501110003', address: { country: 'AE' } },
]) await createCustomer(app.db, t.id, actor, customerSchema.parse(c));
// A manager who can approve bookings (the owner cannot approve their own requests).
const [mgr] = await owner.client<{ id: string }[]>`select id from users where email = 'priya@demo.tentpole.test'`;
if (mgr) await owner.client`insert into memberships (tenant_id, user_id, role, status) values (${t.id}, ${mgr.id}, 'manager', 'active') on conflict do nothing`;

console.log(`Marina Drive Rentals (demo) ready → /${SLUG} (sign in as jordan@demo.tentpole.test)`);
console.log(`  presets: standard ${JSON.stringify(standard)}, luxury ${JSON.stringify(luxury)}; ${cars.length} cars`);
await owner.client.end();
await app.client.end();
