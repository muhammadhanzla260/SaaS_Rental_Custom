/**
 * Return at the branch, in a real browser (seed-demo, then seed-c1-cars):
 *  - a car handed over (manager override for speed), then returned with extra km, less fuel and a dent;
 *  - the charges preview shows each line before anything is saved;
 *  - after the return: closed, return record shown, return charges on a second tax invoice, balance due;
 *    paying it brings the balance to zero.
 *
 *   node apps/web/scripts/e2e-c5-return.mjs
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
await page.setViewport({ width: 430, height: 930, isMobile: true, hasTouch: true });
await page.setExtraHTTPHeaders({ 'x-forwarded-for': `198.30.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` });
const errors = [];
page.on('pageerror', (e) => { errors.push(e.message); console.log('  [pageerror]', e.message, page.url()); });
page.on('dialog', (d) => d.accept());
const go = (p) => page.goto(p.startsWith('http') ? p : BASE + p, { waitUntil: 'networkidle2', timeout: 60000 });
const text = (sel = 'body') => page.$eval(sel, (e) => e.innerText).catch(() => '');
const clickIn = (scope, label) => page.evaluate((scope, label) => [...document.querySelectorAll(`${scope} button`)].find((b) => b.textContent?.trim() === label && !b.disabled)?.click(), scope, label);
const waitButton = (scope, label, timeout = 20000) => page.waitForFunction((scope, label) => [...document.querySelectorAll(`${scope} button`)].some((b) => b.textContent?.trim() === label && !b.disabled), { timeout }, scope, label);

await go('/sign-in');
await page.type('#si-email', 'jordan@demo.tentpole.test');
await page.keyboard.press('Enter');
await page.waitForSelector('#si-pass', { visible: true });
await page.type('#si-pass', PASSWORD);
await page.keyboard.press('Enter');
await page.waitForFunction(() => !location.pathname.startsWith('/sign-in'), { timeout: 30000 });

// A booking for Lina, handed over on a manager's override.
await go(`/${SLUG}/reservations/new`);
await page.type('#cust-q', 'Lina');
await page.waitForSelector('[role=listbox] [role=option]', { timeout: 15000 });
await page.evaluate(() => [...document.querySelectorAll('[role=listbox] [role=option]')].find((o) => o.textContent?.includes('Lina'))?.click());
await page.waitForFunction(() => document.querySelector('[data-testid=counter-total]')?.textContent?.includes('AED'), { timeout: 20000 });
await waitButton('main', 'Hold car');
await clickIn('main', 'Hold car');
await waitButton('main', 'Confirm');
await clickIn('main', 'Confirm');
await page.waitForSelector('[data-testid=counter-outcome]', { timeout: 20000 });
await new Promise((r) => setTimeout(r, 500));
await clickIn('main', 'Open booking');
await page.waitForSelector('[data-testid=booking-money]', { timeout: 20000 });
const url = page.url();
await go(`${url}/handover`);
await page.waitForSelector('[data-testid=handover-form]', { timeout: 20000 });
const kmOut = Number((await page.$eval('#ho-km', (e) => e.value)) || 0);
await page.evaluate(() => [...document.querySelectorAll('[data-testid=fuel] button')].find((b) => b.textContent === 'F')?.click());
await page.type('#ho-override', 'Test: return flow');
await waitButton('main', 'Hand over · start rental');
await clickIn('main', 'Hand over · start rental');
await page.waitForSelector('[data-testid=inspection-handover]', { timeout: 30000 });
check(/Return car/.test(await text('main')), 'on rent: the booking offers Return car');

// Return: 150 km over a 750 km allowance, fuel 3/4, a dent at AED 350.
await page.evaluate(() => [...document.querySelectorAll('main a')].find((a) => a.textContent?.trim() === 'Return car')?.click());
await page.waitForSelector('[data-testid=return-form]', { timeout: 20000 });
await page.evaluate((v) => { const el = document.querySelector('#rt-km'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); }, String(kmOut + 900));
await page.evaluate(() => [...document.querySelectorAll('[data-testid=fuel] button')].find((b) => b.textContent === '3/4')?.click());
await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Add damage')?.click());
await page.waitForSelector('[data-testid=damage-row]');
await page.type('[data-testid=damage-row] input[aria-label=Charge]', '350');
await page.waitForFunction(() => /Damage/.test(document.querySelector('[data-testid=return-preview]')?.textContent ?? ''), { timeout: 20000 }).catch(() => {});
const prev = await text('[data-testid=return-preview]');
check(/900 km driven of 750 km included/.test(prev), 'preview: 900 km driven of 750 included');
check(/Extra distance · 150 km/.test(prev) && /Fuel · 2\/8/.test(prev) && /Damage/.test(prev), 'preview lists extra km, fuel and the dent');
const total = (await text('[data-testid=return-total]')).trim();
await waitButton('main', 'Return car · close rental');
await clickIn('main', 'Return car · close rental');
await page.waitForSelector('[data-testid=inspection-return]', { timeout: 30000 }).catch(() => {});
let t = await text('main');
check(/Closed/.test(t), 'booking is closed');
check(/1 noted/.test(await text('[data-testid=inspection-return]')) && /New/.test(await text('[data-testid=inspection-return]')), 'return record shows the new damage');
check((t.match(/Tax invoice\s+INV-\d{6}/g) ?? []).length === 2, 'return charges on a second tax invoice');
const docs = await text('[data-testid=documents]');
check(docs.includes(total), `the return invoice is for the previewed total (${total})`);
check(!/AED\s?0\.00/.test(await text('[data-testid=balance]')), 'something is left to pay (the unpaid rental plus the return charges)');
check(!/Take deposit/.test(await text('[data-testid=booking-money]')), 'no deposit offered once the car is back');
await page.screenshot({ path: 'scripts/shots/c5-return.png', fullPage: true }).catch(() => {});

// Pay what is left.
await clickIn('[data-testid=booking-money]', 'Take payment');
await page.waitForSelector('#pay-amount', { visible: true });
await page.evaluate(() => [...document.querySelectorAll('dialog[open] [role=radio], dialog[open] button')].find((b) => b.textContent?.trim() === 'Cash')?.click());
await clickIn('dialog[open]', 'Record payment');
await page.waitForFunction(() => /AED\s?0\.00/.test(document.querySelector('[data-testid=balance]')?.textContent ?? ''), { timeout: 20000 }).catch(() => {});
check(/AED\s?0\.00/.test(await text('[data-testid=balance]')), 'return charges paid: nothing left');

check(errors.length === 0, `page errors: ${errors.length}`);
await browser.close();
console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
