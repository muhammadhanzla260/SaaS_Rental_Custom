/**
 * Payment plan, release 1, in a real browser on freedom-fun-demo (seed-demo first; run against a test DB with
 * MESSAGING_DELIVERY=outbox so office alerts never leave the machine):
 *  - the owner opens Settings › Payments, picks "Everything", fills in Zelle and switches it on
 *  - the quick check reports what customers can use
 *  - a customer on a phone signs the quote and sees "Or pay another way", picks Zelle and gets the instructions
 *    with the real amount and order number; the choice survives a reload
 *  - staff see "The customer chose to pay … by Zelle" on the order; recording the money clears it
 *
 *   E2E_BASE_URL=http://localhost:3020 node apps/web/scripts/e2e-r1-payments.mjs
 */
import { execSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import puppeteer from 'puppeteer-core';

const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:3000';
const ROOT = resolve(import.meta.dirname, '../../..');
const OUT = join(ROOT, '.screenshots/r1-payments');
mkdirSync(OUT, { recursive: true });
const S = '/freedom-fun-demo';
const fx = (file, args) => execSync(`pnpm --filter @rental/db exec tsx ../../apps/web/scripts/${file} ${args}`, { cwd: ROOT, encoding: 'utf8', env: process.env }).trim().split('\n').at(-1);

let failures = 0;
const check = (ok, label) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`); if (!ok) failures++; };
const errors = [];

fx('e2e-fixture-r1.ts', 'reset');
const quote = JSON.parse(fx('e2e-fixture-r1.ts', 'quote'));

const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true, protocolTimeout: 120000 });
async function tab(viewport) {
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  await page.setViewport(viewport);
  await page.setExtraHTTPHeaders({ 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` });
  page.on('pageerror', (e) => errors.push(`${page.url()} :: ${e.message}`));
  const h = {
    page,
    shot: (name) => page.screenshot({ path: join(OUT, `${name}.png`), fullPage: true }).catch(() => {}),
    text: () => page.evaluate(() => document.body.innerText),
    has: async (t) => (await h.text()).toLowerCase().includes(t.toLowerCase()),
    waitText: (t, timeout = 30000) => page.waitForFunction((x) => document.body.innerText.toLowerCase().includes(x), { timeout }, t.toLowerCase()),
    go: (path) => page.goto(path.startsWith('http') ? path : `${BASE}${path}`, { waitUntil: 'networkidle2', timeout: 120000 }),
    async click(label, selector = 'button, a, [role="radio"], [role="switch"], label') {
      await page.waitForFunction((l, s) => [...document.querySelectorAll(s)].some((e) => (e.innerText?.includes(l) || e.getAttribute('aria-label')?.includes(l)) && e.offsetParent && !e.disabled), { timeout: 20000 }, label, selector);
      await page.evaluate((l, s) => {
        const el = [...document.querySelectorAll(s)].find((e) => (e.innerText?.includes(l) || e.getAttribute('aria-label')?.includes(l)) && e.offsetParent && !e.disabled);
        el.scrollIntoView({ block: 'center' });
        el.click();
      }, label, selector);
    },
    async setValue(selector, value) {
      await page.waitForSelector(selector, { visible: true });
      await page.evaluate((s, v) => {
        const el = document.querySelector(s);
        const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, String(v));
        el.dispatchEvent(new Event('input', { bubbles: true }));
      }, selector, value);
    },
  };
  return h;
}
const POLICIES = ['Weather & payment', 'Setup & electricity', 'Adult supervision & safety', 'Drop-off & pickup charges', 'No silly string'];

try {
  // --- Owner sets up payments -------------------------------------------------------------------
  const o = await tab({ width: 1280, height: 1000 });
  await o.go('/sign-in');
  await o.page.type('#si-email', 'jordan@demo.tentpole.test');
  await o.page.keyboard.press('Enter');
  await o.page.waitForSelector('#si-pass', { visible: true });
  await o.page.type('#si-pass', 'Tentpole-2026!');
  await o.page.keyboard.press('Enter');
  await o.page.waitForFunction(() => !location.pathname.startsWith('/sign-in'), { timeout: 60000 });

  await o.go(`${S}/settings/payments`);
  await o.waitText('How do you get paid?');
  check(await o.has('Customers have no way to pay on the quote page yet') || await o.has('Cards are connected'), 'the quick check explains the starting point');
  await o.shot('01-payments-empty');
  await o.click('Everything');
  await o.waitText('Fill in your payment details below');
  await o.page.waitForFunction(() => [...document.querySelectorAll('textarea')].some((t) => t.value.includes('by Zelle')) && document.body.innerText.includes('Zelle is off'), { timeout: 30000 }).catch(() => {});
  check(await o.has('Zelle') && await o.has('Pay the driver') && await o.has('Venmo'), 'the "Everything" choice adds Zelle, Venmo, cash, check and pay the driver');
  check(await o.has('Zelle is off. Add your details'), 'Zelle starts switched off until the owner adds details');

  // Fill in Zelle and switch it on.
  const zelleText = await o.page.evaluate(() => [...document.querySelectorAll('textarea')].find((t) => t.value.includes('by Zelle'))?.id);
  await o.setValue(`#${zelleText}`, 'Send {amount} by Zelle to pay@freedomfun.test. Put {order} in the note.');
  await o.click('Offer Zelle', '[role="switch"], button, label');
  await o.waitText('Zelle is on.');
  await o.page.reload({ waitUntil: 'networkidle2' });
  check(await o.has('ways to pay besides cards') && await o.has('Zelle'), 'after saving, the quick check lists Zelle as a way to pay');
  await o.shot('02-payments-set');

  // --- Customer on a phone ----------------------------------------------------------------------
  const c = await tab({ width: 390, height: 844, isMobile: true, hasTouch: true });
  globalThis.lastTab = c;
  await c.go(new URL(quote.url).pathname);
  await c.waitText('Hi Quinn');
  await c.click('Looks good');
  await c.waitText('A few things to agree on');
  for (const p of POLICIES) await c.click(p, 'button[aria-pressed]');
  if (await c.has('No thanks')) await c.click('No thanks', 'button[aria-pressed]');
  else if (await c.has('Damage waiver')) await c.click('Damage waiver', 'button[aria-pressed]');
  await c.page.waitForFunction(() => [...document.querySelectorAll('button')].some((b) => b.innerText.includes('Continue to sign') && !b.disabled), { timeout: 20000 });
  await c.click('Continue to sign');
  await c.setValue('#q-name', 'Quinn Tester');
  await c.page.evaluate(() => document.querySelector('main input[type="checkbox"]').click());
  await c.click('Sign and continue');
  await c.waitText('Pay to book');
  check(await c.has('pay another way') || await c.has('How would you like to pay'), 'the pay step offers other ways to pay');
  check(await c.has('Zelle') && await c.has('Pay the driver'), 'Zelle and pay the driver are offered');
  check(!(await c.has('Venmo')), 'Venmo is not offered (still off, no details)');
  await c.click('Zelle', '[role="radio"]');
  await c.waitText('pay@freedomfun.test');
  const t = await c.text();
  check(t.includes(quote.number) && /\$\d/.test(t) && !t.includes('{amount}') && !t.includes('{order}'), 'instructions show the real amount and order number');
  check(await c.page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'fits a 390 px phone');
  await c.shot('03-customer-zelle');
  await c.click('I’ll pay by Zelle');
  await c.waitText('You chose to pay');
  await c.page.reload({ waitUntil: 'networkidle2' });
  await c.waitText('You chose to pay');
  check(await c.has('by Zelle') && await c.has('will confirm your booking'), 'the choice is kept after a reload');
  await c.shot('04-customer-promised');

  // --- Staff see it, then record the money ------------------------------------------------------
  await o.go(`${S}/orders/${quote.id}`);
  await o.waitText(quote.number);
  check(await o.has('The customer chose to pay') && await o.has('by Zelle'), 'staff see the customer\'s choice on the order');
  await o.shot('05-order-promise');
  const dep = (await c.text()).match(/pay (\$[\d,.]+) by Zelle/)?.[1]?.replace(/[$,]/g, '') ?? '0';
  fx('e2e-fixture-r1.ts', `pay ${quote.id} ${dep}`);
  await o.page.reload({ waitUntil: 'networkidle2' });
  await o.waitText(quote.number);
  check(!(await o.has('The customer chose to pay')), 'recording the payment clears the note');
} catch (e) {
  failures++;
  console.log('FAIL  stopped:', e.message);
  if (globalThis.lastTab) { await globalThis.lastTab.shot('zz-fail'); console.log('PAGE:', (await globalThis.lastTab.text()).slice(0, 900)); }
} finally {
  check(errors.length === 0, `page errors: ${errors.length}${errors.length ? ` (${errors.slice(0, 3).join(' | ')})` : ''}`);
  await browser.close();
  console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
  process.exit(failures ? 1 : 0);
}
