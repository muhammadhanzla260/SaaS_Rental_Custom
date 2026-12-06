/**
 * Card payments with the business's own Stripe keys, in one step (the server has no Connect with Stripe settings):
 * a guided screen (open Stripe's API keys page, copy two keys, save), no webhook signing secret to copy, plain-English
 * errors, and the connected state with "Remove Stripe". Changes freedom-fun-demo's card account for the run and puts
 * it back. Use a test database only.
 *   node apps/web/scripts/e2e-stripe-keys.mjs        (E2E_BASE_URL, default http://localhost:3000; DATABASE_URL_OWNER)
 */
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import puppeteer from 'puppeteer-core';

const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:3000';
const ROOT = resolve(import.meta.dirname, '../../..');
const OUT = join(ROOT, '.screenshots/stripe-keys');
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
const pick = (page, re) => page.evaluate((src) => { const r = new RegExp(src); [...document.querySelectorAll('label, [role=radio], button')].find((x) => r.test(x.innerText.trim()))?.click(); }, re);
const fill = async (page, label, value) => {
  const id = await page.evaluate((l) => [...document.querySelectorAll('label')].find((x) => x.innerText.trim().startsWith(l))?.htmlFor, label);
  await page.type(`[id="${id}"]`, value);
};

const [tenant] = await sql`select id from tenants where slug = 'freedom-fun-demo'`;
const [saved] = await sql`select * from payment_accounts where tenant_id = ${tenant.id} and location_id is null`;
const setAccount = (v) => sql`update payment_accounts set ${sql(v)} where tenant_id = ${tenant.id} and location_id is null`;

try {
  const page = await (await browser.createBrowserContext()).newPage();
  await page.setViewport({ width: 1440, height: 1000 });
  page.on('pageerror', (e) => errors.push(`${page.url()} :: ${e.message}`));
  page.on('dialog', (d) => d.accept());
  await go(page, '/sign-in');
  await page.type('#si-email', 'jordan@demo.tentpole.test');
  await page.keyboard.press('Enter');
  await page.waitForSelector('#si-pass', { visible: true });
  await page.type('#si-pass', 'Tentpole-2026!');
  await page.keyboard.press('Enter');
  await page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 20000 }).catch(() => {});

  // A new workspace: the guided steps, two keys, nothing else.
  await setAccount({ provider: 'manual', connection_mode: 'keys', stripe_account_id: null, secret_enc: null, webhook_secret_enc: null, key_mode: null, publishable_key: null });
  await go(page, `${S}/settings/payments`);
  let t = await text(page);
  check(t.includes('Set up card payments') && !t.includes('Connect with Stripe'), 'Settings › Payments: "Set up card payments" (no Connect on this server)');
  await go(page, `${S}/settings/workspace?tab=payments`);
  await pick(page, '^Stripe');
  await new Promise((r) => setTimeout(r, 500));
  t = await text(page);
  check(t.includes('Stripe → Developers → API keys') && t.includes('Reveal') && t.includes('Nothing else to set up'), 'guided steps shown');
  check(t.includes('Publishable key') && t.includes('Secret key') && !t.includes('Signing secret') && !t.includes('Developers → Webhooks'), 'only two keys: no webhook or signing secret to copy');
  const hrefs = await page.evaluate(() => [...document.querySelectorAll('a[target=_blank]')].map((a) => a.href));
  check(hrefs.includes('https://dashboard.stripe.com/apikeys') && hrefs.includes('https://dashboard.stripe.com/test/apikeys'), 'links open Stripe’s API keys pages in a new tab');
  await page.screenshot({ path: join(OUT, '01-guided.png'), fullPage: true });

  // A test key with a live key: a plain-English error before anything reaches Stripe.
  await fill(page, 'Publishable key', 'pk_test_abc123');
  await fill(page, 'Secret key', 'sk_live_abc123');
  await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.innerText.trim() === 'Save changes')?.click());
  await page.waitForFunction(() => document.body.innerText.includes('test key and the other a live key'), { timeout: 15000 }).catch(() => {});
  check((await text(page)).includes('One key is a test key and the other a live key'), 'test/live mix-up: plain-English error on the field');
  const [still] = await sql`select provider, secret_enc from payment_accounts where tenant_id = ${tenant.id} and location_id is null`;
  check(still.provider === 'manual' && !still.secret_enc, 'nothing saved after the error');
  await page.screenshot({ path: join(OUT, '02-mismatch.png'), fullPage: true });

  // Connected (keys already saved, webhook made by Rent Hatch). Stand-in values, so nothing here reaches the real Stripe.
  // Connected: connected state, updates on, Remove Stripe.
  await setAccount({ provider: 'stripe', connection_mode: 'keys', secret_enc: 'not-a-real-key', webhook_secret_enc: 'not-a-real-secret', key_mode: 'test', webhook_token: saved?.webhook_token ?? 'e2e0000000000000000000000000abcd', publishable_key: 'pk_test_abc123' });
  await go(page, `${S}/settings/workspace?tab=payments`);
  t = await text(page);
  check(t.includes('Stripe is connected') && t.includes('Test mode') && t.includes('Stripe updates are on'), 'connected: test mode, Stripe updates on');
  check(t.includes('Remove Stripe') && !t.includes('Set up Stripe updates by hand'), 'connected: Remove Stripe; no by-hand webhook');
  await page.screenshot({ path: join(OUT, '03-connected.png'), fullPage: true });

  // Keys saved but the webhook could not be made: say so, offer the by-hand fallback.
  await setAccount({ webhook_secret_enc: null });
  await go(page, `${S}/settings/workspace?tab=payments`);
  t = await text(page);
  check(t.includes('Stripe updates are not on yet') && t.includes('Set up Stripe updates by hand instead'), 'no webhook yet: says so, by-hand fallback offered');

  // Remove Stripe: keys forgotten, card payments off.
  await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.innerText.trim() === 'Remove Stripe')?.click());
  await new Promise((r) => setTimeout(r, 300));
  await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.innerText.trim() === 'Yes, remove')?.click());
  await new Promise((r) => setTimeout(r, 3000));
  const [gone] = await sql`select provider, secret_enc, publishable_key, webhook_secret_enc from payment_accounts where tenant_id = ${tenant.id} and location_id is null`;
  check(gone.provider === 'manual' && !gone.secret_enc && !gone.publishable_key && !gone.webhook_secret_enc, 'Remove Stripe forgets the keys');

  check(errors.length === 0, `no browser errors${errors.length ? `: ${errors.join(' | ')}` : ''}`);
} catch (e) {
  console.error(e);
  failures++;
} finally {
  if (saved) {
    const { tenant_id, id, created_at, updated_at, ...rest } = saved; // eslint-disable-line no-unused-vars
    await setAccount(rest);
  }
  await browser.close();
  await sql.end();
}
console.log(failures ? `\n${failures} check(s) failed` : '\nAll Stripe key checks passed');
process.exit(failures ? 1 : 0);
