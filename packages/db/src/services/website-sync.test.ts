/** Website sync storage: address + encrypted key per workspace, and which products are sent. Real database, restricted role. */
import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { productSchema } from '@rental/core';
import '@rental/platform-db/env';
import { createDb } from '../client';
import { tenants, users } from '../schema';
import { createProduct, setProductStatus } from './catalog';
import { setupOrganization } from './organizations';
import { disconnectWebsite, getWebsiteConnection, getWebsiteCredentials, productsForWebsite, recordWebsiteSync, saveWebsiteConnection } from './website-sync';

const app = createDb(process.env.DATABASE_URL!, { max: 4 });
const owner = createDb(process.env.DATABASE_URL_OWNER!, { max: 2 });
const db = app.db;
const run = randomUUID().slice(0, 8);
const actor = { type: 'user' as const, userId: `ws-${run}` };
let tenantId = '';
let otherId = '';

const org = (slug: string) => setupOrganization(db, { userId: actor.userId! }, {
  slug, name: slug, location: { name: 'Austin', code: 'AUS', address: { line1: '700 Congress Ave', city: 'Austin', country: 'US', lat: 30.2692, lng: -97.7428 } },
});
const product = (name: string, kind: 'rental' | 'addon' = 'rental') => createProduct(db, tenantId, actor, productSchema.parse({ name, kind, priceStaffed: 100, inventory: {} }));

beforeAll(async () => {
  await owner.db.insert(users).values({ id: actor.userId!, name: 'WS Owner', email: `ws-${run}@example.test` });
  tenantId = (await org(`ws-${run}`)).id;
  otherId = (await org(`wo-${run}`)).id;
});

describe('website connection', () => {
  it('starts empty and never shows the key', async () => {
    expect(await getWebsiteConnection(db, tenantId)).toEqual({ url: '', hasKey: false, since: null, lastSyncAt: null, lastSummary: null });
    const v = await saveWebsiteConnection(db, tenantId, actor, { url: 'https://www.example.com/api/sync/products', key: 'secret-key-1234567890-abcdefgh' });
    expect(v.hasKey).toBe(true);
    expect(JSON.stringify(v)).not.toContain('secret-key');
    // Stored encrypted, not as text.
    const [row] = await owner.db.select({ s: tenants.settings }).from(tenants).where(eq(tenants.id, tenantId));
    expect(JSON.stringify(row!.s)).not.toContain('secret-key-1234567890');
    expect(await getWebsiteCredentials(db, tenantId)).toEqual({ url: 'https://www.example.com/api/sync/products', key: 'secret-key-1234567890-abcdefgh' });
  });

  it('keeps the key when only saved again, but needs it retyped for a new address', async () => {
    await saveWebsiteConnection(db, tenantId, actor, { url: 'https://www.example.com/api/sync/products' });
    expect((await getWebsiteCredentials(db, tenantId))?.key).toBe('secret-key-1234567890-abcdefgh');
    await expect(saveWebsiteConnection(db, tenantId, actor, { url: 'https://evil.example.net/steal' })).rejects.toThrow(/enter the key again/);
  });

  it('is private to each workspace', async () => {
    expect(await getWebsiteCredentials(db, otherId)).toBeNull();
  });

  it('keeps the encrypted key out of the audit log', async () => {
    const rows = await owner.db.execute(`select action, changes from audit_log where tenant_id = '${tenantId}' and action like 'website.%'` as never);
    const text = JSON.stringify(rows);
    expect(text).toContain('website.connection_saved');
    expect(text).not.toContain('secret-key');
  });

  it('records the last sync and disconnects cleanly', async () => {
    await recordWebsiteSync(db, tenantId, '3 sent');
    expect((await getWebsiteConnection(db, tenantId)).lastSummary).toBe('3 sent');
    await disconnectWebsite(db, tenantId, actor);
    expect(await getWebsiteCredentials(db, tenantId)).toBeNull();
  });
});

describe('products sent to the website', () => {
  it('sends rentals (drafts and archived too, so the website hides them), never add-ons', async () => {
    await saveWebsiteConnection(db, tenantId, actor, { url: 'https://www.example.com/api/sync/products', key: 'secret-key-1234567890-abcdefgh' });
    await disconnectWebsite(db, tenantId, actor); // not connected: nothing is held back
    const a = await product('Bungee');
    await product('Wall');
    await product('Extension cord', 'addon');
    const gone = await product('Old thing');
    await setProductStatus(db, tenantId, actor, gone.id, 'archived');
    await setProductStatus(db, tenantId, actor, a.id, 'draft');
    const sent = await productsForWebsite(db, tenantId);
    expect(sent.map((p) => p.name).sort()).toEqual(['Bungee', 'Old thing', 'Wall']);
    expect(sent.find((p) => p.name === 'Old thing')?.status).toBe('archived');
    expect(sent.find((p) => p.name === 'Bungee')?.status).toBe('draft');
    expect(await productsForWebsite(db, otherId)).toEqual([]);
  });
});

describe('only products added after connecting', () => {
  it('holds back what existed before the first connection and sends what comes later', async () => {
    // A workspace that was never connected (the earlier tests already fixed a start for `tenantId`).
    tenantId = (await org(`wc-${run}`)).id;
    await product('Before connect');
    await new Promise((r) => setTimeout(r, 25));
    const v = await saveWebsiteConnection(db, tenantId, actor, { url: 'https://www.example.com/api/sync/products', key: 'secret-key-1234567890-abcdefgh' });
    expect(v.since).toBeTruthy();
    await new Promise((r) => setTimeout(r, 25));
    await product('After connect');
    expect((await productsForWebsite(db, tenantId)).map((p) => p.name)).toEqual(['After connect']);
    // Saving again keeps the same start; disconnecting keeps it too.
    expect((await saveWebsiteConnection(db, tenantId, actor, { url: v.url })).since).toBe(v.since);
    await disconnectWebsite(db, tenantId, actor);
    expect((await getWebsiteConnection(db, tenantId)).since).toBe(v.since); // kept, so reconnecting still sends what was added meanwhile
  });
});
