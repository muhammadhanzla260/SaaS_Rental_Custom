/**
 * A car rental business signs up, in a real browser:
 *  - /register?vertical=cars shows the normal sign-up (no early-access wall), with Cars picked;
 *  - the new workspace is a car rental business with its country's setup (UAE → Dubai standard);
 *  - the setup wizard opens with "Cars" chosen.
 *
 *   node apps/web/scripts/e2e-c5-signup.mjs
 */
import puppeteer from 'puppeteer-core';

const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:3000';
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const run = Date.now().toString(36);

let failures = 0;
const check = (ok, label) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`);
  if (!ok) failures++;
};

const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-first-run', ...(process.platform === 'linux' ? ['--no-sandbox'] : [])], protocolTimeout: 60000 });
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 1000 });
await page.setExtraHTTPHeaders({ 'x-forwarded-for': `198.31.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` });
const errors = [];
page.on('pageerror', (e) => { errors.push(e.message); console.log('  [pageerror]', e.message, page.url()); });
const text = (sel = 'body') => page.$eval(sel, (e) => e.innerText).catch(() => '');

await page.goto(`${BASE}/register?vertical=cars`, { waitUntil: 'networkidle2' });
let t = await text();
check(!/early access/i.test(t) && /Create your workspace/.test(t), 'car sign-up: the normal form, no early-access wall');
check(/car classes, rates and rental rules for your country/.test(t), 'car sign-up explains the car setup');
await page.type('#r-biz', `Desert Wheels ${run}`);
await page.type('#r-name', 'Hamad Saeed');
await page.select('#r-country', 'AE');
await page.type('#r-email', `hamad-${run}@example.test`);
await page.type('#r-pass', 'Desert-Wheels-2026!');
await page.evaluate(() => [...document.querySelectorAll('label')].find((l) => /I agree to the/.test(l.textContent ?? ''))?.click());
await page.waitForFunction(() => /Available/.test(document.body.innerText), { timeout: 10000 }).catch(() => {});
await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => /Create my workspace/.test(b.textContent ?? ''))?.click());
await page.waitForFunction(() => location.pathname.startsWith('/onboarding/'), { timeout: 30000 }).catch(() => {});
check(page.url().includes('/onboarding/'), 'signed up and sent to setup');
await page.waitForSelector('[data-testid=rents-choice]', { timeout: 20000 }).catch(() => {});
const carsChecked = await page.evaluate(() => [...document.querySelectorAll('[data-testid=rents-choice] [role=radio]')].find((r) => /Cars/.test(r.textContent ?? ''))?.getAttribute('aria-checked'));
check(carsChecked === 'true', 'setup opens with "Cars" chosen');
check(/AED/.test(await text()), 'currency is AED for a UAE business');

// The workspace already has the Dubai car setup.
const slug = page.url().split('/onboarding/')[1]?.split(/[?#]/)[0];
await page.goto(`${BASE}/${slug}/fleet/rates`, { waitUntil: 'networkidle2' });
t = await text('main');
check(/Economy/.test(t) && /AED/.test(t), 'rates and classes come from the Dubai preset');
const nav = await page.$$eval('nav a', (as) => as.map((a) => a.textContent?.trim()));
check(nav.includes('Bookings') && nav.includes('Fleet') && !nav.includes('Products'), 'a car rental workspace: car menu, no event products');

check(errors.length === 0, `page errors: ${errors.length}`);
await browser.close();
console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
