/**
 * Public online booking (QA DR-29), in a real browser (seed-demo + seed-c1-cars first):
 *  - closed by default: /book/<workspace> says online booking is not open
 *  - the owner sets Online booking to "instant" in Settings › Car rental and sees the booking page link
 *  - a customer (signed out) picks dates, sees cars with prices and pictures, adds an extra, enters the driver, books
 *  - the booking is confirmed, the customer gets the documents-and-signature link, and staff see it in Bookings
 *  - phone width: no sideways scroll
 *
 *   node apps/web/scripts/e2e-c6-online.mjs
 */
import puppeteer from 'puppeteer-core';

const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:3000';
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const SLUG = 'marina-drive-demo';
const run = Date.now().toString(36);

let failures = 0;
const check = (ok, label) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`);
  if (!ok) failures++;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-first-run', ...(process.platform === 'linux' ? ['--no-sandbox'] : [])], protocolTimeout: 120000 });
const errors = [];
async function fresh(width = 1280) {
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  await page.setViewport({ width, height: 1000 });
  await page.setExtraHTTPHeaders({ 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` });
  page.on('pageerror', (e) => { errors.push(e.message); console.log('  [pageerror]', e.message, page.url()); });
  return page;
}
const text = (p, sel = 'body') => p.$eval(sel, (e) => e.innerText).catch(() => '');
const go = (p, path) => p.goto(BASE + path, { waitUntil: 'networkidle2', timeout: 120000 });

// Owner: switch online booking to "instant" (and back to off first, so the run starts closed).
const owner = await fresh();
await go(owner, '/sign-in');
await owner.type('#si-email', 'jordan@demo.tentpole.test');
await owner.keyboard.press('Enter');
await owner.waitForSelector('#si-pass', { visible: true });
await owner.type('#si-pass', 'Tentpole-2026!');
await owner.keyboard.press('Enter');
await owner.waitForFunction(() => !location.pathname.startsWith('/sign-in'), { timeout: 60000 });

async function setOnline(value) {
  await go(owner, `/${SLUG}/settings/cars`);
  await owner.click('[aria-label="Change Online booking"]');
  await owner.waitForSelector('select[aria-label="Online booking"]', { visible: true });
  await owner.select('select[aria-label="Online booking"]', value);
  await owner.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Save' && !b.disabled)?.click());
  await sleep(2500);
}
await setOnline('off');
const closed = await fresh();
await go(closed, `/book/${SLUG}`);
check(/not open yet/i.test(await text(closed)), 'closed by default: the page says online booking is not open');

await setOnline('instant');
await go(owner, `/${SLUG}/settings/cars`);
const card = await text(owner, '[data-testid=booking-page-card]');
check(/instant/.test(card) && (await owner.$('[data-testid=booking-page-card] [data-testid=customer-link]')) !== null, 'owner sees the booking page link with QR and WhatsApp');

// Customer, signed out.
const c = await fresh();
await go(c, `/book/${SLUG}`);
check(/Find a car/.test(await text(c)), 'customer opens the booking page without signing in');
await c.click('[data-testid=book-find]');
await c.waitForSelector('[data-testid=book-offers]', { timeout: 60000 }).catch(() => {});
const offersText = await text(c, '[data-testid=book-offers]');
check(/Economy/.test(offersText) && /AED/.test(offersText), 'available classes with prices in AED');
check((await c.$$('[data-testid=book-offers] svg, [data-testid=book-offers] img')).length > 0, 'each car shows a picture');
await c.click('[data-testid=book-pick-ECON]');
await c.waitForFunction(() => /Extras and protection|Driver details/.test(document.body.innerText), { timeout: 30000 });
if (/Extras and protection/.test(await text(c))) {
  await c.evaluate(() => [...document.querySelectorAll('label')].find((l) => /Child seat/.test(l.textContent ?? ''))?.click());
  await sleep(1500);
  await c.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.textContent?.trim().startsWith('Continue'))?.click());
}
await c.waitForSelector('#bk-first', { visible: true });
await c.type('#bk-first', 'Omar');
await c.type('#bk-last', `Online ${run}`);
await c.type('#bk-email', `omar-${run}@example.test`);
await c.type('#bk-phone', '+971 50 765 4321');
await c.evaluate(() => [...document.querySelectorAll('label')].find((l) => /rental terms/.test(l.textContent ?? ''))?.click());
await c.click('[data-testid=book-submit]');
await c.waitForSelector('[data-testid=book-done]', { timeout: 60000 }).catch(() => {});
const done = await text(c);
const number = done.match(/R-[A-Z0-9]+-\d+/)?.[0];
check(/Your car is booked/.test(done) && !!number, `booked and confirmed: ${number}`);
const link = await c.$eval('[data-testid=book-link]', (a) => a.getAttribute('href')).catch(() => null);
check(!!link && /\/q\/[^/]+\/booking$/.test(new URL(link, BASE).pathname), 'the customer gets the documents-and-signature link');
await go(c, new URL(link, BASE).pathname);
check(/Sign|Documents|document/i.test(await text(c)), 'the link opens the customer booking page');

// Staff see it.
await go(owner, `/${SLUG}/reservations?q=${encodeURIComponent(number ?? '')}`);
check((await text(owner, 'main')).includes(number ?? '???'), 'the booking is in Bookings for staff');

// Phone width.
const phone = await fresh(390);
await go(phone, `/book/${SLUG}`);
check(!(await phone.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)), 'no sideways scroll on a phone');

await setOnline('off');
check(errors.length === 0, `page errors: ${errors.length}`);
await browser.close();
console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
