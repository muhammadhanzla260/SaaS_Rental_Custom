/**
 * Onboarding "We rent cars": the country's starting preset is applied once and the workspace becomes a
 * car rental business; calling again changes nothing; a country with no preset just switches cars on.
 */
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { config } from 'dotenv';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, listLocations, schema, setupOrganization } from '@rental/db';
import { listClasses, quoteFromStore, startCarRental } from './fleet';

config({ path: resolve(import.meta.dirname, '../../../../../.env'), quiet: true });
const app = createDb(process.env.DATABASE_URL!, { max: 3 });
const owner = createDb(process.env.DATABASE_URL_OWNER!, { max: 2 });
const db = app.db;
const run = randomUUID().slice(0, 8);
const actor = { type: 'user' as const, userId: `onb-owner-${run}`, role: 'owner' };
const tenants: string[] = [];

const verticals = async (id: string) => ((await owner.db.execute(sql`select verticals from tenants where id = ${id}::uuid`)) as unknown as [{ verticals: string[] }])[0].verticals;

async function workspace(country: string, currency: string, slug: string) {
  const t = await setupOrganization(db, { userId: actor.userId }, {
    slug: `${slug}-${run}`, name: `Onb ${slug}`, country,
    location: { name: 'Main', code: 'MAIN', address: { line1: 'Main street', city: 'City', country, lat: 25.2, lng: 51.5 } },
  });
  tenants.push(t.id);
  await owner.db.execute(sql`update tenants set currency = ${currency} where id = ${t.id}::uuid`);
  return t.id;
}

beforeAll(async () => {
  await owner.db.insert(schema.users).values({ id: actor.userId, name: 'Onb Owner', email: `onb-${run}@example.test` });
});

afterAll(async () => {
  for (const id of tenants) {
    await owner.db.execute(sql`delete from audit_log where tenant_id = ${id}::uuid`);
    await owner.db.execute(sql`delete from tenants where id = ${id}::uuid`);
  }
  await owner.db.execute(sql`delete from users where id = ${actor.userId}`);
  await app.client.end();
  await owner.client.end();
});

describe('start car rental from onboarding', () => {
  it('Qatar (QAR): applies the Doha preset once and the workspace becomes cars-only', async () => {
    const id = await workspace('QA', 'QAR', 'doha');
    const first = await startCarRental(db, id, actor);
    expect(first.preset).toBe('Doha');
    expect(await verticals(id)).toEqual(['cars']);
    const classes = await listClasses(db, id);
    expect(classes.length).toBeGreaterThan(0);
    // It can price a booking in QAR, with the preset's unlimited mileage read back as unlimited.
    const loc = (await listLocations(db, id))[0]!.id;
    const q = await quoteFromStore(db, id, {
      classId: classes[0]!.id, locationId: loc, pickupAt: new Date('2027-05-01T07:00:00Z'), returnAt: new Date('2027-05-04T07:00:00Z'),
      drivers: [{ age: 35, primary: true, resident: true, licenceCountry: 'QA' }],
    } as never);
    expect(q.quote.total.currency).toBe('QAR');
    expect(q.quote.total.amount).toBeGreaterThan(0);
    expect(q.settings['cars.km_per_day']).toBeNull();
    const again = await startCarRental(db, id, actor);
    expect(again.preset).toBeNull();
    expect((await listClasses(db, id)).length).toBe(classes.length);
  });

  it('a US workspace starts with the United States preset', async () => {
    const id = await workspace('US', 'USD', 'us');
    expect((await startCarRental(db, id, actor)).preset).toBe('United States');
    expect((await listClasses(db, id)).length).toBe(20);
  });

  it('a country without a preset just switches car rental on', async () => {
    const id = await workspace('GB', 'GBP', 'gb');
    expect((await startCarRental(db, id, actor)).preset).toBeNull();
    expect(await verticals(id)).toEqual(['cars']);
  });

  it('only owners and admins can do it', async () => {
    const id = await workspace('GB', 'GBP', 'gb2');
    await expect(startCarRental(db, id, { ...actor, role: 'sales' })).rejects.toThrow(/owners and admins/);
  });
});
