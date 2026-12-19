import { and, asc, eq, gte } from 'drizzle-orm';
import { parsePreferences, type WebsiteSync } from '@rental/core';
import { audit, OrgError, type Actor } from '@rental/platform';
import { decryptSecret, encryptSecret } from '@rental/platform-db';
import { withTenant, type Db } from '../client';
import { products, tenants } from '../schema';

/**
 * Website sync: a workspace connects its own website and pushes its catalog there.
 * The address and the (encrypted) key live in tenants.settings → website. Screens only ever get the view,
 * never the key. Writes skip the generic preferences audit so the encrypted key never lands in the log.
 */

export type WebsiteConnectionView = { url: string; hasKey: boolean; since: string | null; lastSyncAt: string | null; lastSummary: string | null };

const view = (w: WebsiteSync): WebsiteConnectionView => ({ url: w.url, hasKey: !!w.keyEnc, since: w.since, lastSyncAt: w.lastSyncAt, lastSummary: w.lastSummary });

async function read(tx: Parameters<Parameters<typeof withTenant>[2]>[0], tenantId: string) {
  const [row] = await tx.select({ settings: tenants.settings }).from(tenants).where(eq(tenants.id, tenantId)).limit(1);
  if (!row) throw new OrgError('Organization not found.', 'not_found');
  return parsePreferences(row.settings);
}

async function write(tx: Parameters<Parameters<typeof withTenant>[2]>[0], tenantId: string, website: WebsiteSync) {
  const prefs = await read(tx, tenantId);
  await tx.update(tenants).set({ settings: { ...prefs, website } }).where(eq(tenants.id, tenantId));
}

export function getWebsiteConnection(db: Db, tenantId: string) {
  return withTenant(db, tenantId, async (tx) => view((await read(tx, tenantId)).website));
}

/** The address and plain key, for the server that sends the request. Never pass this to a screen. */
export function getWebsiteCredentials(db: Db, tenantId: string) {
  return withTenant(db, tenantId, async (tx) => {
    const w = (await read(tx, tenantId)).website;
    return w.url && w.keyEnc ? { url: w.url, key: decryptSecret(w.keyEnc) } : null;
  });
}

/** An empty key keeps the saved one. Changing the address needs the key typed again, so a key never travels to a new site by accident. */
export function saveWebsiteConnection(db: Db, tenantId: string, actor: Actor, input: { url: string; key?: string | null }) {
  return withTenant(db, tenantId, async (tx) => {
    const current = (await read(tx, tenantId)).website;
    const key = input.key?.trim();
    if (!key && input.url !== current.url && current.keyEnc) throw new OrgError('You changed the address, so enter the key again.', 'invalid');
    if (!key && !current.keyEnc) throw new OrgError('Enter the key from your website.', 'invalid');
    // The first connection fixes the start: products that already exist are never sent, only ones added afterwards.
    await write(tx, tenantId, { ...current, url: input.url, keyEnc: key ? encryptSecret(key) : current.keyEnc, since: current.since ?? new Date().toISOString() });
    await audit(tx, tenantId, actor, { type: 'tenant', id: tenantId }, 'website.connection_saved', { url: input.url, keyChanged: !!key });
    return view((await read(tx, tenantId)).website);
  });
}

export function disconnectWebsite(db: Db, tenantId: string, actor: Actor) {
  return withTenant(db, tenantId, async (tx) => {
    // `since` stays: reconnecting later still sends what was added in between.
    const w = (await read(tx, tenantId)).website;
    await write(tx, tenantId, { url: '', keyEnc: '', since: w.since, lastSyncAt: null, lastSummary: null });
    await audit(tx, tenantId, actor, { type: 'tenant', id: tenantId }, 'website.disconnected', {});
  });
}

export function recordWebsiteSync(db: Db, tenantId: string, summary: string) {
  return withTenant(db, tenantId, async (tx) => {
    const w = (await read(tx, tenantId)).website;
    await write(tx, tenantId, { ...w, lastSyncAt: new Date().toISOString(), lastSummary: summary.slice(0, 500) });
  });
}

/** What the website receives: rentable items added since the website was connected (add-ons, fees and services are not catalog pages). Archived ones are sent too, as status "archived", so the website hides them.. */
export type WebsiteProduct = { id: string; name: string; description: string | null; status: 'active' | 'draft' | 'archived'; imageFileId: string | null };

export function productsForWebsite(db: Db, tenantId: string): Promise<WebsiteProduct[]> {
  return withTenant(db, tenantId, async (tx) => {
    const since = (await read(tx, tenantId)).website.since;
    const rows = await tx
      .select({ id: products.id, name: products.name, description: products.description, status: products.status, imageFileId: products.imageFileId })
      .from(products)
      .where(and(eq(products.tenantId, tenantId), eq(products.kind, 'rental'), since ? gte(products.createdAt, new Date(since)) : undefined))
      .orderBy(asc(products.sort), asc(products.name));
    return rows.map((r) => ({ ...r, status: r.status as WebsiteProduct['status'] }));
  });
}
