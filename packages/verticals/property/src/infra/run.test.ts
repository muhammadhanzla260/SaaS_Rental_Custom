import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { config } from 'dotenv';
import { afterAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { createDb, schema, setupOrganization } from '@rental/db';
import { run, today } from './run';

config({ path: resolve(import.meta.dirname, '../../../../../.env'), quiet: true });
const app = createDb(process.env.DATABASE_URL!, { max: 2 });
const owner = createDb(process.env.DATABASE_URL_OWNER!, { max: 1 });
const id = randomUUID().slice(0, 8);

afterAll(async () => {
  await app.client.end();
  await owner.client.end();
});

describe('business time zone', () => {
  it('dates money by the workspace clock, and leaves the connection as it was', async () => {
    await owner.db.insert(schema.users).values({ id: `tz-${id}`, name: 'tz', email: `tz-${id}@example.test` });
    const tenantId = (await setupOrganization(app.db, { userId: `tz-${id}` }, {
      slug: `tz-${id}`, name: 'tz',
      location: { name: 'Austin', code: 'AUS', address: { line1: '1', city: 'Austin', country: 'US', lat: 30, lng: -97 } },
    })).id;
    // Far enough ahead that its date differs from UTC for most of the day.
    await owner.db.execute(sql`update public.tenants set timezone = 'Pacific/Kiritimati' where id = ${tenantId}`);
    const want = new Intl.DateTimeFormat('en-CA', { timeZone: 'Pacific/Kiritimati' }).format(new Date());
    expect(await run(app.db, tenantId, today)).toBe(want);
    // 11 pm on 30 November in Texas is already 1 December in UTC.
    await owner.db.execute(sql`update public.tenants set timezone = 'America/Chicago' where id = ${tenantId}`);
    const rows = await run(app.db, tenantId, async (tx) => Array.from(await tx.execute<{ d: string }>(sql`select ('2026-12-01T05:00:00Z'::timestamptz)::date::text as d`)));
    expect(rows[0]!.d).toBe('2026-11-30');
  });
});
