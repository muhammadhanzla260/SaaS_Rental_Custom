import { describe, expect, it } from 'vitest';
import { withTenant, type AnyDb } from './client';

const tenant = '00000000-0000-4000-8000-000000000001';
// Every case must be refused before the database is touched.
const untouchable = new Proxy({}, { get: () => { throw new Error('database touched'); } }) as AnyDb;

describe('withTenant', () => {
  it('refuses a bad tenant id', async () => {
    await expect(withTenant(untouchable, "x'--", async () => 1)).rejects.toThrow('Invalid tenant id');
  });
  it.each(['app.tenant_id', 'app.location_ids', "'; drop table x;--", 'app.x y', 'APP.x', 'app.a.b', 'evil', 'app.x\n'])(
    'refuses the setting name %j',
    async (name) => {
      await expect(withTenant(untouchable, tenant, async () => 1, { settings: { [name]: 'v' } })).rejects.toThrow('Invalid setting name');
    },
  );
});
