/** PM0-02: a portal session reads nothing, writes nothing and cannot call the ledger. */
import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { customerSchema } from '@rental/core';
import '../../scripts/env';
import { createDb, withTenant } from '../client';
import { users } from '../schema';
import { createCustomer } from './customers';
import { setupOrganization } from './organizations';

const app = createDb(process.env.DATABASE_URL!, { max: 3 });
const owner = createDb(process.env.DATABASE_URL_OWNER!, { max: 1 });
const run = randomUUID().slice(0, 8);
const actor = { type: 'user' as const, userId: `fence-${run}` };

afterAll(async () => {
  await app.client.end();
  await owner.client.end();
});

describe('portal fence', () => {
  it('hides every table from a portal session and leaves staff as they were', async () => {
    await owner.db.insert(users).values({ id: actor.userId, name: 'f', email: `${actor.userId}@example.test` });
    const tenantId = (await setupOrganization(app.db, { userId: actor.userId }, {
      slug: actor.userId, name: 'f',
      location: { name: 'Austin', code: 'AUS', address: { line1: '1', city: 'Austin', country: 'US', lat: 30, lng: -97 } },
    })).id;
    await createCustomer(app.db, tenantId, actor, customerSchema.parse({ firstName: 'A', lastName: 'B', email: `a-${run}@example.test`, address: { country: 'US' } }));

    const tables = Array.from(await owner.db.execute<{ t: string }>(sql`
      select format('%I.%I', n.nspname, c.relname) as t from pg_class c join pg_namespace n on n.oid = c.relnamespace
      join pg_policy p on p.polrelid = c.oid and p.polname = 'portal_staff_only'
      where has_table_privilege('rental_app', c.oid, 'SELECT')`)).map((r) => r.t);
    expect(tables.length).toBeGreaterThan(60);

    const staff = await withTenant(app.db, tenantId, (tx) => tx.execute<{ n: number }>(sql`select count(*)::int as n from customers`));
    expect(staff[0]!.n).toBe(1);

    await withTenant(app.db, tenantId, async (tx) => {
      await tx.execute(sql`select set_config('app.portal_kind', 'tenant', true)`);
      for (const t of tables) {
        const r = await tx.execute<{ n: number }>(sql.raw(`select count(*)::int as n from ${t}`));
        expect(r[0]!.n, t).toBe(0);
      }
    });

    for (const q of [
      sql`insert into platform.party_roles (tenant_id, party_id, role) select ${tenantId}, gen_random_uuid(), 'owner'`,
      sql`select platform.post_entries('[]'::jsonb)`,
      sql`select platform.verify_ledger(gen_random_uuid())`,
    ]) {
      const e = await withTenant(app.db, tenantId, async (tx) => {
        await tx.execute(sql`select set_config('app.portal_kind', 'owner', true)`);
        await tx.execute(q);
      }).then(() => null, (x: Error & { cause?: Error }) => `${x.message} ${x.cause?.message}`);
      expect(e).toMatch(/PORTAL|row-level security/);
    }
  });
});
