/**
 * Car rental Home, changing a booking, and the documents list, in a real browser
 * (seed-demo, then seed-c1-cars first):
 *  - a cars-only workspace opens on the car Home (KPIs, pick-ups and returns);
 *  - "Change booking" previews the new price, then saves: credit note + new tax invoice;
 *  - Invoices & receipts lists them and filters by type.
 *
 *   node apps/web/scripts/e2e-c3-changes.mjs
 */
import puppeteer from 'puppeteer-core';

const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:3000';
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const SLUG = 'marina-drive-demo';
const PASSWORD = 'Tentpole-2026!';

let failures = 0;
const check = (ok, label) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`);
  if (!ok) failures++;
};

const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-first-run', ...(process.platform === 'linux' ? ['--no-sandbox'] : [])], protocolTimeout: 60000 });
const page = await browser.newPage();
await page.setViewport({ width: 1440, height: 1000 });
await page.setExtraHTTPHeaders({ 'x-forwarded-for': `198.23.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` });
const errors = [];
page.on('pageerror', (e) => { errors.push(e.message); console.log('  [pageerror]', e.message, page.url()); });
const go = (p) => page.goto(BASE + p, { waitUntil: 'networkidle2', timeout: 60000 });
const text = () => page.evaluate(() => document.body.innerText);
const clickIn = (scope, label) => page.evaluate((scope, label) => [...document.querySelectorAll(`${scope} button`)].find((b) => b.textContent?.trim() === label && !b.disabled)?.click(), scope, label);
const waitButton = (scope, label) => page.waitForFunction((scope, label) => [...document.querySelectorAll(`${scope} button`)].some((b) => b.textContent?.trim() === label && !b.disabled), { timeout: 20000 }, scope, label);
const setInput = async (sel, value) => {
  await page.waitForSelector(sel, { visible: true });
  // Native date inputs: set through the React value setter so onChange fires.
  await page.evaluate((sel, value) => {
    const el = document.querySelector(sel);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }, sel, value);
};

await page.deleteCookie(...(await page.cookies()));
await go('/sign-in');
await page.type('#si-email', 'jordan@demo.tentpole.test');
await page.keyboard.press('Enter');
await page.waitForSelector('#si-pass', { visible: true });
await page.type('#si-pass', PASSWORD);
await page.keyboard.press('Enter');
await page.waitForFunction(() => !location.pathname.startsWith('/sign-in'), { timeout: 30000 });

// 1. Car Home.
await go(`/${SLUG}`);
check(new URL(page.url()).pathname === `/${SLUG}`, 'cars-only workspace opens on Home (no redirect to Bookings)');
await page.waitForSelector('[data-testid=car-kpis]', { timeout: 20000 }).catch(() => {});
let t = await text();
check(/Pick-ups today/.test(t) && /Returns today/.test(t) && /Fleet in use now/.test(t), 'car Home shows pick-ups, returns and fleet use');
check(!/Get .* ready to take bookings|New order/.test(t), 'car Home has no event setup checklist or "New order"');
await page.screenshot({ path: 'scripts/shots/c3-car-home.png', fullPage: true }).catch(() => {});

// 2. Counter booking, confirmed.
await go(`/${SLUG}/reservations/new`);
await page.type('#cust-q', 'Omar');
await page.waitForSelector('[role=listbox] [role=option]', { timeout: 15000 });
await page.evaluate(() => [...document.querySelectorAll('[role=listbox] [role=option]')].find((o) => o.textContent?.includes('Omar Khalid'))?.click());
await page.waitForFunction(() => document.querySelector('[data-testid=counter-total]')?.textContent?.includes('AED'), { timeout: 20000 });
await waitButton('main', 'Hold car');
await clickIn('main', 'Hold car');
await waitButton('main', 'Confirm');
await clickIn('main', 'Confirm');
await page.waitForSelector('[data-testid=counter-outcome]', { timeout: 20000 });
await new Promise((r) => setTimeout(r, 500));
await clickIn('main', 'Open booking');
await page.waitForSelector('[data-testid=booking-money]', { timeout: 20000 });
const bookingUrl = page.url();
const totalBefore = await page.$eval('[data-testid=booking-money] dd', (e) => e.textContent?.trim());

// 3. Change booking: two more days.
await clickIn('main', 'Change booking');
await page.waitForSelector('#ch-rd', { visible: true });
const rd = await page.$eval('#ch-rd', (e) => e.value);
const later = new Date(`${rd}T12:00:00Z`);
later.setUTCDate(later.getUTCDate() + 2);
await setInput('#ch-rd', later.toISOString().slice(0, 10));
await page.waitForSelector('[data-testid=change-preview]', { timeout: 20000 });
t = await text();
check(/Changing: return time/.test(t) && /more to pay/.test(t), 'change preview: return time, with the extra amount to pay');
const newTotal = await page.$eval('[data-testid=change-total]', (e) => e.textContent?.trim());
await waitButton('dialog[open]', 'Save change');
await clickIn('dialog[open]', 'Save change');
await page.waitForFunction((before) => document.querySelector('[data-testid=booking-money] dd')?.textContent?.trim() !== before, { timeout: 20000 }, totalBefore).catch(() => {});
const totalAfter = await page.$eval('[data-testid=booking-money] dd', (e) => e.textContent?.trim());
check(totalAfter === newTotal && totalAfter !== totalBefore, `booking total updated ${totalBefore} → ${totalAfter}`);
t = await text();
check((t.match(/Tax invoice\s+INV-\d{6}/g) ?? []).length === 2 && /Credit note\s+CN-\d{6}/.test(t), 'changed booking: credit note for the old invoice and a new tax invoice');
await page.screenshot({ path: 'scripts/shots/c3-changed-booking.png', fullPage: true }).catch(() => {});

// 4. Invoices & receipts.
await go(`/${SLUG}/documents`);
t = await text();
check(/Invoices & receipts/.test(t) && /INV-\d{6}/.test(t) && /CN-\d{6}/.test(t), 'documents list shows tax invoices and credit notes');
await go(`/${SLUG}/documents?kind=credit_note`);
const kinds = await page.$$eval('[data-testid=documents-table] tbody tr', (rows) => rows.map((r) => r.textContent ?? ''));
check(kinds.length > 0 && kinds.every((k) => k.includes('Credit note')), 'filter: credit notes only');
const navItems = await page.$$eval('nav a', (as) => as.map((a) => a.textContent?.trim()));
check(navItems.includes('Invoices & receipts'), 'nav: Invoices & receipts in the car rental group');

// 5. Clean up: cancel the booking.
await page.goto(bookingUrl, { waitUntil: 'networkidle2' });
await clickIn('main', 'Cancel booking');
await page.waitForSelector('#cx-reason', { visible: true });
await page.type('#cx-reason', 'E2E clean-up');
await clickIn('dialog[open]', 'Cancel booking');
await page.waitForFunction(() => /Cancelled/.test(document.body.innerText), { timeout: 20000 }).catch(() => {});

check(errors.length === 0, `page errors: ${errors.length}`);
await browser.close();
console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
