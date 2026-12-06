/**
 * Card payments, plug and play: where the platform has Connect with Stripe set up, an owner never sees API key fields.
 * Onboarding, Workspace › Payments and Settings › Payments offer one "Connect with Stripe" button that opens Stripe's own
 * page in a new tab; a linked account shows as connected and survives the settings forms being saved around it. A
 * workspace still on pasted keys (from before Connect) keeps its key fields.
 * Needs the server to have STRIPE_PLATFORM_SECRET_KEY, STRIPE_PLATFORM_PUBLISHABLE_KEY and STRIPE_CONNECT_CLIENT_ID.
 * Changes freedom-fun-demo's card account for the run and puts it back at the end. Use a test database only.
 *   node apps/web/scripts/e2e-stripe-connect.mjs        (E2E_BASE_URL, default http://localhost:3000; DATABASE_URL_OWNER)
 */
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import puppeteer from 'puppeteer-core';

const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:3000';
const ROOT = resolve(import.meta.dirname, '../../..');
const OUT = join(ROOT, '.screenshots/stripe-connect');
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
const clickText = (page, t) => page.evaluate((t) => { const b = [...document.querySelectorAll('button')].find((x) => x.innerText.trim() === t); b?.click(); return !!b; }, t);

const [tenant] = await sql`select id from tenants where slug = 'freedom-fun-demo'`;
const [saved] = await sql`select * from payment_accounts where tenant_id = ${tenant.id} and location_id is null`;
const setAccount = (v) => sql`update payment_accounts set ${sql(v)} where tenant_id = ${tenant.id} and location_id is null`;

try {
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  await page.setViewport({ width: 1440, height: 1000 });
  page.on('pageerror', (e) => errors.push(`${page.url()} :: ${e.message}`));
  page.on('dialog', (d) => d.accept()); // "Leave with unsaved changes?" after picking Stripe on the form
  await go(page, '/sign-in');
  await page.type('#si-email', 'jordan@demo.tentpole.test');
  await page.keyboard.press('Enter');
  await page.waitForSelector('#si-pass', { visible: true });
  await page.type('#si-pass', 'Tentpole-2026!');
  await page.keyboard.press('Enter');
  await page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 20000 }).catch(() => {});

  // 1. Still on pasted keys: the key fields stay.
  await setAccount({ provider: 'stripe', connection_mode: 'keys', stripe_account_id: null, secret_enc: saved?.secret_enc ?? 'x', key_mode: 'test' });
  await go(page, `${S}/settings/workspace?tab=payments`);
  check((await text(page)).includes('Secret key'), 'pasted keys: Workspace › Payments keeps the key fields');

  // 2. A new workspace (no card account yet): one button, no keys anywhere.
  await setAccount({ provider: 'manual', connection_mode: 'keys', stripe_account_id: null, secret_enc: null, key_mode: null, publishable_key: null });
  await go(page, `${S}/settings/payments`);
  let t = await text(page);
  check(t.includes('Connect with Stripe') && !t.includes('API keys'), 'Settings › Payments: Connect with Stripe, no "API keys" link');
  check(t.includes('press Connect with Stripe above'), 'Settings › Payments: the quick check points at the button');
  await page.screenshot({ path: join(OUT, '01-payments.png'), fullPage: true });

  const tab = new Promise((r) => browser.once('targetcreated', async (tg) => r(await tg.page())));
  await clickText(page, 'Connect with Stripe');
  const stripe = await Promise.race([tab, new Promise((r) => setTimeout(() => r(null), 15000))]);
  await new Promise((r) => setTimeout(r, 2500));
  // The address the tab was sent to (Stripe may move on from it, e.g. to sign in).
  const sent = stripe ? await stripe.evaluate(() => performance.getEntriesByType('navigation')[0]?.name ?? location.href).catch(() => stripe.url()) : null;
  const url = sent ? new URL(sent) : null;
  check(url?.host === 'connect.stripe.com', `Connect opens Stripe's page in a new tab (${url?.host ?? 'no tab'})`);
  check(url?.searchParams.get('scope') === 'read_write' && /^ca_/.test(url?.searchParams.get('client_id') ?? ''), 'Connect: platform client id, read_write');
  check(url?.searchParams.get('redirect_uri') === `${BASE}/api/stripe/connect/callback`, 'Connect: comes back to Rent Hatch');
  await stripe?.close();

  await go(page, `${S}/settings/workspace?tab=payments`);
  await page.evaluate(() => [...document.querySelectorAll('label, [role=radio], button')].find((x) => /^Stripe/.test(x.innerText.trim()))?.click());
  await new Promise((r) => setTimeout(r, 500));
  t = await text(page);
  check(t.includes('Connect your Stripe account') && !t.includes('Secret key') && !t.includes('Publishable key'), 'Workspace › Payments: Stripe is one button, no key fields');
  await page.screenshot({ path: join(OUT, '02-workspace.png'), fullPage: true });

  await page.goto(`${BASE}/onboarding${S}?step=4`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.body.innerText.includes('Card payments'), { timeout: 20000 }).catch(() => {});
  await page.evaluate(() => [...document.querySelectorAll('label, [role=radio], button')].find((x) => /^Stripe/.test(x.innerText.trim()))?.click());
  await new Promise((r) => setTimeout(r, 500));
  t = await text(page);
  check(t.includes('Connect with Stripe') && !t.includes('Secret key'), 'Onboarding: Connect with Stripe, no key fields');
  await page.screenshot({ path: join(OUT, '03-onboarding.png'), fullPage: true });

  // 3. Linked: shown as connected, and the settings form saved around it leaves it linked.
  await setAccount({ provider: 'stripe', connection_mode: 'connect', stripe_account_id: 'acct_e2etest', secret_enc: null, key_mode: 'live' });
  await go(page, `${S}/settings/payments`);
  t = await text(page);
  check(t.includes('Connected') && t.includes('acct_e2etest') && t.includes('Cards are connected and live'), 'Settings › Payments: connected and live');
  await go(page, `${S}/settings/workspace?tab=payments`);
  t = await text(page);
  check(t.includes('Stripe is connected') && t.includes('Disconnect Stripe'), 'Workspace › Payments: connected, with Disconnect');
  await page.screenshot({ path: join(OUT, '04-connected.png'), fullPage: true });
  await page.evaluate(() => [...document.querySelectorAll('label, [role=radio], button')].find((x) => /^No card/.test(x.innerText.trim()) || /^Manual/.test(x.innerText.trim()))?.click());
  await new Promise((r) => setTimeout(r, 400));
  await clickText(page, 'Save changes');
  await new Promise((r) => setTimeout(r, 2500));
  const [after] = await sql`select provider, connection_mode, stripe_account_id from payment_accounts where tenant_id = ${tenant.id} and location_id is null`;
  check(after.connection_mode === 'connect' && after.stripe_account_id === 'acct_e2etest' && after.provider === 'stripe', 'saving the form around a linked account keeps it linked');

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
console.log(failures ? `\n${failures} check(s) failed` : '\nAll Stripe Connect checks passed');
process.exit(failures ? 1 : 0);
