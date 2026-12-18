import 'server-only';
import { getFile, readFileBytes } from '@rental/platform';
import { getWebsiteCredentials, productsForWebsite, recordWebsiteSync, type WebsiteProduct } from '@rental/db';
import { db } from './db';
import { assertPublicHost, parseSyncUrl } from './website-net';

/**
 * Sends a workspace's rentable products to its own website (the contract is in docs/website-sync.md).
 * One request per product so a big catalog never makes one huge request; stops cleanly before the
 * serverless time limit and says how many are left.
 */

// A run must finish inside the 60 s page limit: no new request after TOTAL_MS, each ends within REQUEST_MS.
const REQUEST_MS = 20_000;
const TOTAL_MS = 25_000;
const MAX_REPLY_BYTES = 64 * 1024;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024; // the website accepts at most 8 MB per photo (docs/website-sync.md)

type Creds = { url: string; key: string };

async function call(creds: Creds, init: { method: 'GET' | 'POST'; body?: unknown }): Promise<{ status: number; json: Record<string, unknown> | null }> {
  const parsed = parseSyncUrl(creds.url);
  if (!parsed.ok) throw new Error(parsed.error);
  await assertPublicHost(parsed.url);
  const res = await fetch(parsed.url, {
    method: init.method,
    redirect: 'manual', // a redirect could point at a private address
    signal: AbortSignal.timeout(REQUEST_MS),
    headers: { Authorization: `Bearer ${creds.key}`, ...(init.body ? { 'Content-Type': 'application/json' } : {}), 'User-Agent': 'RentHatch-WebsiteSync/1' },
    body: init.body ? JSON.stringify(init.body) : undefined,
  }).catch((e: unknown) => {
    throw new Error(e instanceof Error && e.name === 'TimeoutError' ? 'The website took too long to answer.' : 'The website could not be reached.');
  });
  if (res.status >= 300 && res.status < 400) throw new Error('The website redirected the request. Use the final address (check www and https).');
  return { status: res.status, json: await readJson(res) };
}

/** Reads the reply up to a small cap, so a huge or endless reply can never fill the server's memory. */
async function readJson(res: Response): Promise<Record<string, unknown> | null> {
  const reader = res.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_REPLY_BYTES) { await reader.cancel().catch(() => {}); return null; }
    chunks.push(value);
  }
  try {
    const v: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const clip = (t: string) => (t.length > 200 ? `${t.slice(0, 197)}…` : t);

const reason = (status: number, json: Record<string, unknown> | null) => {
  if (status === 401 || status === 403) return 'The website refused the key. Check that it is the same key the website expects.';
  if (status === 404) return 'The website has no sync address there. Check the address.';
  if (typeof json?.error === 'string') return clip(json.error);
  return status === 200 ? 'The website answered, but not in the expected format. Check the sync address.' : `The website answered with an error (${status}).`;
};

/** Checks the address and key without changing anything on the website. */
export async function testWebsite(creds: Creds): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const { status, json } = await call(creds, { method: 'GET' });
    return status === 200 && json?.ok === true ? { ok: true } : { ok: false, error: reason(status, json) };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : 'The website could not be reached.' };
  }
}

async function payload(tenantId: string, p: WebsiteProduct, notes: string[]) {
  const images: { id: string; filename: string; mime: string; data: string }[] = [];
  if (p.imageFileId) {
    const file = await getFile(db, tenantId, p.imageFileId);
    const bytes = file && file.mime.startsWith('image/') ? await readFileBytes(file) : null;
    if (file && bytes && bytes.length <= MAX_IMAGE_BYTES) images.push({ id: file.id, filename: file.filename, mime: file.mime, data: bytes.toString('base64') });
    else notes.push(`${p.name}: the photo was not sent (it must be an image under 8 MB).`);
  }
  return { id: p.id, name: p.name, description: p.description ?? '', status: p.status, images };
}

export type SyncReport = { sent: number; created: number; failed: { name: string; error: string }[]; notes: string[]; remaining: number; summary: string };

export async function syncProductsToWebsite(tenantId: string): Promise<{ ok: true; report: SyncReport } | { ok: false; error: string }> {
  const creds = await getWebsiteCredentials(db, tenantId);
  if (!creds) return { ok: false, error: 'Connect your website first.' };
  const list = await productsForWebsite(db, tenantId);
  if (!list.length) return { ok: false, error: 'No products to send. Only rental products added after the website was connected are sent.' };

  const started = Date.now();
  const report: SyncReport = { sent: 0, created: 0, failed: [], notes: [], remaining: 0, summary: '' };
  for (const [i, p] of list.entries()) {
    if (Date.now() - started > TOTAL_MS) {
      report.remaining = list.length - i;
      break;
    }
    try {
      const { status, json } = await call(creds, { method: 'POST', body: await payload(tenantId, p, report.notes) });
      if (status === 200 && json?.ok === true) {
        report.sent++;
        if (json.created === true) report.created++;
      } else {
        report.failed.push({ name: p.name, error: reason(status, json) });
        if (status === 401 || status === 403 || status === 404) break; // the same answer for every product
      }
    } catch (e) {
      report.failed.push({ name: p.name, error: clip(e instanceof Error ? e.message : 'Failed.') });
      break; // the website is down or too slow: stop instead of waiting for each product
    }
  }
  const parts = [`${report.sent} sent`, report.created ? `${report.created} new` : '', report.failed.length ? `${report.failed.length} failed` : '', report.remaining ? `${report.remaining} left, press again` : ''].filter(Boolean);
  report.summary = parts.join(', ');
  await recordWebsiteSync(db, tenantId, report.summary);
  return { ok: true, report };
}
