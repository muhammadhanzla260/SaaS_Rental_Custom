/**
 * QuickBooks full sync, end to end on the production build: Settings › Accounting shows what Rent Hatch set up, the
 * health summary (in sync / waiting / needs attention with QuickBooks' reason and a Fix link) and Advanced pre-filled;
 * orders and customers carry the QuickBooks badge; the platform owner sees the sync in Console › Activity.
 * Needs a workspace with a QuickBooks connection that has synced (packages/payments/scripts/e2e-fixture-qbo.ts does that
 * against a stand-in QuickBooks for freedom-fun-demo).
 *   node apps/web/scripts/e2e-quickbooks.mjs        (E2E_BASE_URL, default http://localhost:3000; DATABASE_URL_OWNER)
 */
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import puppeteer from 'puppeteer-core';

const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:3000';
const ROOT = resolve(import.meta.dirname, '../../..');
const OUT = join(ROOT, '.screenshots/quickbooks');
mkdirSync(OUT, { recursive: true });
const S = '/freedom-fun-demo';
const postgres = createRequire(join(ROOT, 'packages/db/package.json'))('postgres');
const sql = postgres(process.env.DATABASE_URL_OWNER, { max: 1 });

const browser = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true, protocolTimeout: 120000 });
let failures = 0;
const check = (cond, msg) => { console.log(`${cond ? 'PASS' : 'FAIL'} ${msg}`); if (!cond) failures++; };
const errors = [];
const go = (page, path) => page.goto(`${BASE}${path}`, { waitUntil: 'networkidle2' });
const text = (page) => page.evaluate(() => document.body.innerText);
async function open(ctx) {
  const page = await ctx.newPage();
  await page.setViewport({ width: 1440, height: 1000 });
  page.on('pageerror', (e) => errors.push(`${page.url()} :: ${e.message}`));
  return page;
}
async function signIn(page, email, password = 'Tentpole-2026!') {
  await go(page, '/sign-in');
  await page.type('#si-email', email);
  await page.keyboard.press('Enter');
  await page.waitForSelector('#si-pass', { visible: true });
  await page.type('#si-pass', password);
  await page.keyboard.press('Enter');
  await page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 20000 }).catch(() => {});
}

try {
  const [tenant] = await sql`select id from tenants where slug = 'freedom-fun-demo'`;
  const [linked] = await sql`select l.local_id from accounting_links l join orders o on o.id::text = l.local_id where l.tenant_id = ${tenant.id} and l.entity = 'invoice' and o.status in ('booked','completed') limit 1`;
  const [cust] = await sql`select local_id from accounting_links where tenant_id = ${tenant.id} and entity = 'customer' limit 1`;
  const [stuck] = await sql`select local_id from accounting_outbox where tenant_id = ${tenant.id} and entity = 'order' and attempts > 0 limit 1`;

  const ctx = await browser.createBrowserContext();
  const page = await open(ctx);
  await signIn(page, 'jordan@demo.tentpole.test');
  await go(page, `${S}/settings/accounting`);
  let t = await text(page);
  check(t.includes('Freedom Fun (sandbox)') && t.includes('Connected'), 'settings: connected company shown');
  check(t.includes('Rent Hatch set up QuickBooks for you'), 'settings: setup list');
  for (const n of ['Rental Income (Rent Hatch)', 'Sales Tax Collected (Rent Hatch)', 'Tips Payable (Rent Hatch)', 'Gift card (Rent Hatch)', 'Undeposited Funds']) check(t.includes(n), `settings: setup lists ${n}`);
  check(/In sync\s*\d+/.test(t) && /Needs attention\s*[1-9]/.test(t), 'settings: health summary with counts');
  check(t.includes('Invalid Reference Id'), "settings: QuickBooks' own reason on the stuck record");
  check(await page.$(`a[href="${S}/orders/${stuck.local_id}"]`) !== null, 'settings: Fix links to the order');
  check(t.includes('Send past records') && t.includes('Retry now'), 'settings: backfill and retry');
  check(!t.includes('Choose the income account'), 'settings: no "choose the income account first" blocker');
  await page.screenshot({ path: join(OUT, '01-settings.png'), fullPage: true });
  await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.innerText.startsWith('Advanced'))?.click());
  await new Promise((r) => setTimeout(r, 800));
  t = await text(page);
  check(t.includes('Where refunds come from') && t.includes('Tips owed to crew'), 'advanced: every account choice is there');

  await go(page, `${S}/orders/${linked.local_id}`);
  await page.waitForFunction(() => document.body.innerText.includes('QuickBooks:'), { timeout: 15000 }).catch(() => {});
  t = await text(page);
  check(/QuickBooks: Invoice Q-[A-Z]+-\d+ · synced/.test(t), 'order: badge "QuickBooks: Invoice … · synced …"');
  const href = await page.evaluate(() => [...document.querySelectorAll('a')].find((a) => a.innerText.startsWith('QuickBooks: Invoice'))?.href);
  check(/^https:\/\/app\.sandbox\.qbo\.intuit\.com\/app\/invoice\?txnId=\d+$/.test(href ?? ''), 'order: badge links to the invoice in QuickBooks');
  await page.screenshot({ path: join(OUT, '02-order-badge.png') });
  await go(page, `${S}/orders/${stuck.local_id}`);
  await page.waitForFunction(() => document.body.innerText.includes('QuickBooks:'), { timeout: 15000 }).catch(() => {});
  check((await text(page)).includes('QuickBooks: not sent yet'), 'order: a stuck order says so');
  await go(page, `${S}/customers?id=${cust.local_id}`);
  check((await text(page)).includes('QuickBooks: customer · synced'), 'customer: badge');
  await page.screenshot({ path: join(OUT, '03-customer-badge.png') });

  const admin = await open(await browser.createBrowserContext());
  await signIn(admin, 'owner@demo.tentpole.test');
  await go(admin, `/console/activity/${tenant.id}`);
  t = await text(admin);
  check(t.includes('QuickBooks: Invoice create'), 'console: sync results are in the owner activity log');
  check(t.includes('Invalid Reference Id'), 'console: QuickBooks failures with the reason');
  await admin.screenshot({ path: join(OUT, '04-console.png') });
  check(errors.length === 0, `no browser errors${errors.length ? `: ${errors.join(' | ')}` : ''}`);
} catch (e) {
  console.error(e);
  failures++;
} finally {
  await browser.close();
  await sql.end();
}
console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
