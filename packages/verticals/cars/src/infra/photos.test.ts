/**
 * Car photos against the real database: real image types only, up to 8, the cover moves to the front,
 * a model photo stands in for cars without their own.
 */
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { config } from 'dotenv';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, listLocations, schema, setupOrganization } from '@rental/db';
import { createVehicle, getVehicle, listClasses, listVehicles, startCarRental } from './fleet';
import { addVehiclePhotos, coverVehiclePhoto, removeVehiclePhoto, useAsModelPhoto } from './photos';

config({ path: resolve(import.meta.dirname, '../../../../../.env'), quiet: true });
const app = createDb(process.env.DATABASE_URL!, { max: 4 });
const owner = createDb(process.env.DATABASE_URL_OWNER!, { max: 2 });
const db = app.db;
const run = randomUUID().slice(0, 8);
const actor = { type: 'user' as const, userId: `ph-owner-${run}`, role: 'owner' };
const PNG = { bytes: Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4a00000000049454e44ae426082', 'hex'), mime: 'image/png', filename: 'car.png' };
let tenantId = '';
let a = '';
let b = '';

beforeAll(async () => {
  await owner.db.insert(schema.users).values({ id: actor.userId, name: 'Photo Owner', email: `ph-${run}@example.test` });
  const t = await setupOrganization(db, { userId: actor.userId }, {
    slug: `ph-${run}`, name: 'Photo Cars', country: 'US',
    location: { name: 'Austin', code: 'AUS', address: { line1: '1 Main St', city: 'Austin', region: 'TX', country: 'US', lat: 30.27, lng: -97.74 } },
  });
  tenantId = t.id;
  await startCarRental(db, tenantId, actor);
  const loc = (await listLocations(db, tenantId))[0]!.id;
  const mid = (await listClasses(db, tenantId)).find((c) => c.code === 'MID')!.id;
  a = (await createVehicle(db, tenantId, actor, { make: 'Toyota', model: 'Corolla', classId: mid, homeLocationId: loc, plate: `PA ${run.slice(0, 3)}` } as never)).id;
  b = (await createVehicle(db, tenantId, actor, { make: 'Toyota', model: 'Corolla', classId: mid, homeLocationId: loc, plate: `PB ${run.slice(0, 3)}` } as never)).id;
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

describe('car photos', () => {
  it('adds real images only, keeps the order, moves the cover, removes, and caps at 8', async () => {
    await expect(addVehiclePhotos(db, tenantId, actor, a, [{ bytes: Buffer.from('<html>no</html>'), mime: 'image/png', filename: 'x.png' }])).rejects.toThrow(/JPG, PNG, WebP or HEIC/);
    const photos = await addVehiclePhotos(db, tenantId, actor, a, [PNG, PNG, PNG]);
    expect(photos).toHaveLength(3);
    const covered = await coverVehiclePhoto(db, tenantId, actor, a, photos[2]!);
    expect(covered[0]).toBe(photos[2]);
    expect(await removeVehiclePhoto(db, tenantId, actor, a, photos[0]!)).toHaveLength(2);
    await expect(addVehiclePhotos(db, tenantId, actor, a, Array(7).fill(PNG))).rejects.toThrow(/up to 8/);
  });

  it('a model photo shows for another car of the same model without its own', async () => {
    const car = await getVehicle(db, tenantId, a);
    await useAsModelPhoto(db, tenantId, actor, a, car.photos[0]!);
    const other = (await listVehicles(db, tenantId, { q: 'PB' })).rows.find((r) => r.id === b)!;
    expect(other.photos).toEqual([]);
    expect(other.modelPhoto).toBe(car.photos[0]);
  });
});
