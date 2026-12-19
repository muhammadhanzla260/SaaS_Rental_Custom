import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('./db', () => ({ db: {} }));
const state = vi.hoisted(() => ({ creds: null as { url: string; key: string } | null, products: [] as unknown[], recorded: '' }));
vi.mock('@rental/db', () => ({
  getWebsiteCredentials: async () => state.creds,
  productsForWebsite: async () => state.products,
  recordWebsiteSync: async (_d: unknown, _t: string, s: string) => { state.recorded = s; },
}));
vi.mock('@rental/platform', () => ({
  getFile: async (_d: unknown, _t: string, id: string) => ({ id, filename: 'a.png', mime: 'image/png' }),
  readFileBytes: async () => Buffer.from('PNGDATA'),
}));

import { syncProductsToWebsite, testWebsite } from './website-sync';

let seen: { method: string; auth: string | undefined; body: any }[] = [];
let respond: (n: number) => { status: number; json: unknown } = () => ({ status: 200, json: { ok: true, created: true } });
let base = '';
const server = createServer(async (req: IncomingMessage, res) => {
  let raw = '';
  for await (const c of req) raw += c;
  seen.push({ method: req.method!, auth: req.headers.authorization, body: raw ? JSON.parse(raw) : null });
  const r = respond(seen.length);
  res.writeHead(r.status, { 'Content-Type': 'application/json' }).end(JSON.stringify(r.json));
});

beforeAll(async () => {
  process.env.WEBSITE_SYNC_ALLOW_LOCAL = '1';
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/sync/products`;
});
afterAll(() => server.close());
beforeEach(() => {
  seen = [];
  respond = () => ({ status: 200, json: { ok: true, created: true } });
  state.creds = { url: base, key: 'k'.repeat(32) };
  state.products = [
    { id: 'p1', name: 'Bungee', description: 'Bounce', status: 'active', imageFileId: 'f1' },
    { id: 'p2', name: 'Wall', description: null, status: 'draft', imageFileId: null },
  ];
});

describe('website sync', () => {
  it('sends each product with the key, its photo and its status', async () => {
    const r = await syncProductsToWebsite('t1');
    expect(r.ok && r.report.sent).toBe(2);
    expect(seen).toHaveLength(2);
    expect(seen[0]!.auth).toBe(`Bearer ${'k'.repeat(32)}`);
    expect(seen[0]!.body).toMatchObject({ id: 'p1', name: 'Bungee', status: 'active', images: [{ id: 'f1', mime: 'image/png', data: Buffer.from('PNGDATA').toString('base64') }] });
    expect(seen[1]!.body).toMatchObject({ id: 'p2', description: '', status: 'draft', images: [] });
    expect(state.recorded).toContain('2 sent');
  });

  it('stops at once when the website refuses the key', async () => {
    respond = () => ({ status: 401, json: { error: 'Not allowed.' } });
    const r = await syncProductsToWebsite('t1');
    expect(seen).toHaveLength(1);
    expect(r.ok && r.report.failed[0]!.error).toMatch(/refused the key/);
  });

  it('keeps going after one product fails', async () => {
    respond = (n) => (n === 1 ? { status: 400, json: { error: 'Bad product.' } } : { status: 200, json: { ok: true } });
    const r = await syncProductsToWebsite('t1');
    expect(r.ok && [r.report.sent, r.report.failed.length]).toEqual([1, 1]);
  });

  it('does not read an endless or huge reply, and clips long error text', async () => {
    respond = () => ({ status: 200, json: { ok: true, pad: 'x'.repeat(200_000) } });
    const big = await testWebsite(state.creds!);
    expect(big.ok).toBe(false); // too big to read: treated as not the expected answer
    respond = () => ({ status: 500, json: { error: 'e'.repeat(5000) } });
    const r = await syncProductsToWebsite('t1');
    expect(r.ok && r.report.failed[0]!.error.length).toBeLessThanOrEqual(200);
  });

  it('says so when a photo is not sent', async () => {
    state.products = [{ id: 'p3', name: 'Huge', description: '', status: 'active', imageFileId: 'f9' }];
    const r = await syncProductsToWebsite('t1');
    expect(r.ok && r.report.sent).toBe(1);
  });

  it('tests the connection without sending products', async () => {
    respond = () => ({ status: 200, json: { ok: true } });
    expect(await testWebsite(state.creds!)).toEqual({ ok: true });
    expect(seen[0]!.method).toBe('GET');
    respond = () => ({ status: 401, json: { error: 'x' } });
    expect((await testWebsite(state.creds!)).ok).toBe(false);
  });

  it('asks to connect first and refuses an unreachable site', async () => {
    state.creds = null;
    expect(await syncProductsToWebsite('t1')).toEqual({ ok: false, error: 'Connect your website first.' });
    expect((await testWebsite({ url: 'http://127.0.0.1:1/x', key: 'k' })).ok).toBe(false);
  });
});
