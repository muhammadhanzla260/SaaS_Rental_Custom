import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { objectStore, setObjectStore } from './storage';

/**
 * R2 refuses an upload that has no Content-Length (411), and on Vercel Next.js wraps fetch and can turn a Request body
 * into a chunked stream. The upload must always carry its length (Mark's first product photo on live failed on this).
 */
const seen: { method?: string; length?: string; chunked: boolean; type?: string; auth: boolean; bytes: number }[] = [];
let server: http.Server;
const saved = { ...process.env };

beforeAll(async () => {
  server = http.createServer((req, res) => {
    let bytes = 0;
    req.on('data', (c: Buffer) => (bytes += c.length));
    req.on('end', () => {
      seen.push({ method: req.method, length: req.headers['content-length'], chunked: !!req.headers['transfer-encoding'], type: req.headers['content-type'], auth: !!req.headers.authorization, bytes });
      res.statusCode = req.headers['content-length'] ? 200 : 411;
      res.end();
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  Object.assign(process.env, {
    R2_ENDPOINT: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, R2_ACCESS_KEY_ID: 'id', R2_SECRET_ACCESS_KEY: 'secret', R2_BUCKET: 'bucket',
  });
  setObjectStore(undefined);
});

afterAll(async () => {
  process.env = saved;
  await new Promise((r) => server.close(r));
});

describe('object storage upload', () => {
  it('sends the file with its Content-Length, signed, and not chunked', async () => {
    await objectStore()!.put('tenant/file', Buffer.alloc(300_000, 7), 'image/png');
    expect(seen.at(-1)).toMatchObject({ method: 'PUT', length: '300000', chunked: false, type: 'image/png', auth: true, bytes: 300_000 });
  });
});
