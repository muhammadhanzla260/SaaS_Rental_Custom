/**
 * Payment plan, release 4: gift cards in a real browser on freedom-fun-demo (test DB, outbox delivery): the owner
 * issues a $500 card, a customer pays the deposit with it on the quote page (the order books), staff see the
 * Gift card payment, and the card keeps the rest.
 *
 *   E2E_BASE_URL=http://localhost:3020 node apps/web/scripts/e2e-r4-gift-cards.mjs
 */
import { execSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import puppeteer from 'puppeteer-core';

const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:3000';
const ROOT = resolve(import.meta.dirname, '../../..');
const OUT = join(ROOT, '.screenshots/r4-gift-cards');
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
  const o = await tab({ width: 1280, height: 1000 });
  await o.go('/sign-in');
  await o.page.type('#si-email', 'jordan@demo.tentpole.test');
  await o.page.keyboard.press('Enter');
  await o.page.waitForSelector('#si-pass', { visible: true });
  await o.page.type('#si-pass', 'Tentpole-2026!');
  await o.page.keyboard.press('Enter');
  await o.page.waitForFunction(() => !location.pathname.startsWith('/sign-in'), { timeout: 60000 });

  await o.go(`${S}/gift-cards`);
  await o.waitText('Issue a gift card');
  await o.setValue('#gc-amount', '500');
  await o.setValue('#gc-name', 'Quinn Tester');
  await o.click('Issue gift card', 'button');
  await o.waitText('Give it to the customer');
  const code = (await o.text()).match(/Code (GC-[A-Z0-9]{4}-[A-Z0-9]{4})/)?.[1];
  check(!!code, `issued a readable code: ${code}`);
  await o.shot('01-issued');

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
  await c.click('Have a gift card?');
  await c.setValue('#q-gift', code.toLowerCase());
  await c.click('Use gift card');
  await c.waitText('Your gift card paid');
  check(await c.has('left on it for next time'), 'the customer is told what is left on the card');
  check(await c.page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'fits a 390 px phone');
  await c.shot('02-customer-gift');

  await o.go(`${S}/orders/${quote.id}`);
  await o.waitText(quote.number);
  const t = await o.text();
  check(/Booked/i.test(t), 'the order is booked once the gift card covers the deposit');
  check(/Gift card/i.test(t), 'staff see the Gift card payment on the order');
  await o.shot('03-order');
  await o.go(`${S}/gift-cards`);
  await o.waitText(code);
  const row = await o.page.evaluate((cd) => [...document.querySelectorAll('tr')].find((r) => r.innerText.includes(cd))?.innerText ?? '', code);
  check(/Active/.test(row) && /\$500\.00/.test(row) && !/\$500\.00[\s\S]*\$500\.00/.test(row), `the card is still active with a lower balance (${row.replace(/\s+/g, ' ')})`);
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
