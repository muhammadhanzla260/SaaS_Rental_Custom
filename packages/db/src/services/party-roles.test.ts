/** PM0-01 against the real database as the restricted app role. */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { customerSchema } from '@rental/core';
import '../../scripts/env';
import { createDb, withTenant } from '../client';
import { users } from '../schema';
import { createCustomer } from './customers';
import { setupOrganization } from './organizations';
import { addPartyRole, endPartyRole, listPartyRoles, setVerifiedPhone } from './party-roles';

const app = createDb(process.env.DATABASE_URL!, { max: 4 });
const owner = createDb(process.env.DATABASE_URL_OWNER!, { max: 2 });
const db = app.db;
const run = randomUUID().slice(0, 8);
const actor = { type: 'user' as const, userId: `pm0-${run}` };
let tenantId = '';
let otherTenantId = '';
let partyId = '';

async function rejectsWith(p: Promise<unknown>, re: RegExp) {
  const e = await p.then(() => null, (x: unknown) => x as Error & { cause?: Error });
  expect(e, 'expected a rejection').not.toBeNull();
  expect(`${e!.message} ${e!.cause?.message ?? ''}`).toMatch(re);
}

beforeAll(async () => {
  await owner.db.insert(users).values({ id: actor.userId, name: 'PM0', email: `pm0-${run}@example.test` });
  const org = (slug: string) =>
    setupOrganization(db, { userId: actor.userId }, {
      slug,
      name: slug,
      location: { name: 'San Antonio', code: 'SAT', address: { line1: '1 Main', city: 'San Antonio', country: 'US', lat: 29.42, lng: -98.49 } },
    });
  tenantId = (await org(`pm0-${run}`)).id;
  otherTenantId = (await org(`pm0b-${run}`)).id;
  partyId = (await createCustomer(db, tenantId, actor, customerSchema.parse({ firstName: 'Olive', lastName: 'Owner', email: `o-${run}@example.test`, address: { country: 'US' } }))).id;
});

afterAll(async () => {
  await app.client.end();
  await owner.client.end();
});

describe('party roles', () => {
  it('adds a role once, even when asked twice', async () => {
    expect(await addPartyRole(db, tenantId, actor, partyId, 'owner')).toBe(true);
    expect(await addPartyRole(db, tenantId, actor, partyId, 'owner')).toBe(false);
    expect((await listPartyRoles(db, tenantId, partyId)).map((r) => r.role)).toEqual(['owner']);
  });

  it('ends a role and can reopen it', async () => {
    await endPartyRole(db, tenantId, actor, partyId, 'owner');
    expect((await listPartyRoles(db, tenantId, partyId))[0]!.until).not.toBeNull();
    await rejectsWith(endPartyRole(db, tenantId, actor, partyId, 'owner'), /does not have that role/);
    expect(await addPartyRole(db, tenantId, actor, partyId, 'owner')).toBe(true);
    expect((await listPartyRoles(db, tenantId, partyId))[0]!.until).toBeNull();
  });

  it('is isolated between workspaces', async () => {
    expect(await listPartyRoles(db, otherTenantId, partyId)).toEqual([]);
    await rejectsWith(addPartyRole(db, otherTenantId, actor, partyId, 'tenant'), /Person not found/);
  });

  it('never lets the app role delete a role', async () => {
    await rejectsWith(withTenant(db, tenantId, (tx) => tx.execute(sql`delete from platform.party_roles`)), /permission denied/);
  });

  it('refuses a half-filled verified phone, and records a full one', async () => {
    await rejectsWith(
      withTenant(db, tenantId, (tx) => tx.execute(sql`update customers set verified_phone = '+12105550100' where id = ${partyId}`)),
      /customers_verified_phone/,
    );
    await setVerifiedPhone(db, tenantId, actor, partyId, '+1 210 555 0100');
    const rows = await withTenant(db, tenantId, (tx) =>
      tx.execute<{ verified_phone: string; verified_phone_by: string }>(sql`select verified_phone, verified_phone_by from customers where id = ${partyId}`),
    );
    expect(rows[0]).toEqual({ verified_phone: '+1 210 555 0100', verified_phone_by: actor.userId });
  });
});
