/**
 * Hand-over at the car, in a real browser (seed-demo, then seed-c1-cars):
 *  - a booking made ready through the UI (documents verified, signed, paid, deposit taken);
 *  - the hand-over screen: car, km, fuel, photos by angle, a damage mark; the rental goes on;
 *  - the booking page shows what was recorded; a booking that is not ready goes out on a manager's
 *    override with a reason.
 *
 *   node apps/web/scripts/e2e-c5-handover.mjs
 */
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import puppeteer from 'puppeteer-core';

const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:3000';
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const SLUG = 'marina-drive-demo';
const PASSWORD = 'Tentpole-2026!';
const PNG = join(tmpdir(), `rh-car-${Date.now()}.png`);
writeFileSync(PNG, Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4a00000000049454e44ae426082', 'hex'));

let failures = 0;
const check = (ok, label) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`);
  if (!ok) failures++;
};

const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-first-run', ...(process.platform === 'linux' ? ['--no-sandbox'] : [])], protocolTimeout: 60000 });
const page = await browser.newPage();
await page.setViewport({ width: 430, height: 930, isMobile: true, hasTouch: true }); // a phone at the car
await page.setExtraHTTPHeaders({ 'x-forwarded-for': `198.29.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` });
const errors = [];
page.on('pageerror', (e) => { errors.push(e.message); console.log('  [pageerror]', e.message, page.url()); });
page.on('dialog', (d) => d.accept());
const go = (p) => page.goto(p.startsWith('http') ? p : BASE + p, { waitUntil: 'networkidle2', timeout: 60000 });
const text = (sel = 'body') => page.$eval(sel, (e) => e.innerText).catch(() => '');
const clickIn = (scope, label) => page.evaluate((scope, label) => [...document.querySelectorAll(`${scope} button`)].find((b) => b.textContent?.trim() === label && !b.disabled)?.click(), scope, label);
const waitButton = (scope, label, timeout = 20000) => page.waitForFunction((scope, label) => [...document.querySelectorAll(`${scope} button`)].some((b) => b.textContent?.trim() === label && !b.disabled), { timeout }, scope, label);
const setDate = (sel, v) => page.evaluate((sel, v) => { const el = document.querySelector(sel); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); }, sel, v);

await go('/sign-in');
await page.type('#si-email', 'jordan@demo.tentpole.test');
await page.keyboard.press('Enter');
await page.waitForSelector('#si-pass', { visible: true });
await page.type('#si-pass', PASSWORD);
await page.keyboard.press('Enter');
await page.waitForFunction(() => !location.pathname.startsWith('/sign-in'), { timeout: 30000 });

async function counterBooking(name) {
  await go(`/${SLUG}/reservations/new`);
  await page.type('#cust-q', name.split(' ')[0]);
  await page.waitForSelector('[role=listbox] [role=option]', { timeout: 15000 });
  await page.evaluate((n) => [...document.querySelectorAll('[role=listbox] [role=option]')].find((o) => o.textContent?.includes(n))?.click(), name);
  // A walk-in collecting now: pick-up in an hour, Dubai time (a hand-over long before the pick-up needs a manager: QA AM-15).
  const soon = new Date(Date.now() + 60 * 60_000 + 4 * 3_600_000).toISOString();
  await setDate('#cb-pd', soon.slice(0, 10));
  await setDate('input[aria-label="Pickup time"]', soon.slice(11, 16));
  await new Promise((r) => setTimeout(r, 800));
  await page.waitForFunction(() => document.querySelector('[data-testid=counter-total]')?.textContent?.includes('AED'), { timeout: 20000 });
  await waitButton('main', 'Hold car');
  await clickIn('main', 'Hold car');
  await waitButton('main', 'Confirm');
  await clickIn('main', 'Confirm');
  await page.waitForSelector('[data-testid=counter-outcome]', { timeout: 20000 });
  await new Promise((r) => setTimeout(r, 500));
  await clickIn('main', 'Open booking');
  await page.waitForSelector('[data-testid=booking-money]', { timeout: 20000 });
  return page.url();
}

async function addDoc(key, number, expiry) {
  await page.evaluate((key) => [...document.querySelectorAll(`[data-testid=req-${key}] button`)].find((b) => /Add|Replace/.test(b.textContent ?? ''))?.click(), key);
  await page.waitForSelector('#kyc-number', { visible: true });
  await page.type('#kyc-number', number);
  await setDate('#kyc-expiry', expiry);
  await waitButton('dialog[open]', 'Save and verify');
  await clickIn('dialog[open]', 'Save and verify');
  await page.waitForFunction((key) => /Verified/.test(document.querySelector(`[data-testid=req-${key}]`)?.textContent ?? ''), { timeout: 20000 }, key).catch(() => {});
}

async function draw() {
  const pad = await page.$('dialog[open] [data-testid=signature-pad], [data-testid=signature-pad]');
  await pad.scrollIntoView();
  const box = await pad.boundingBox();
  await page.mouse.move(box.x + 20, box.y + 90);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) await page.mouse.move(box.x + 20 + i * 15, box.y + 90 - (i % 2 ? 25 : 0));
  await page.mouse.up();
}

// 1. Make a booking ready through the UI.
const url = await counterBooking('Omar Khalid');
for (const [key, num, exp] of [['emirates_id', '784-1980-1234567-8', '2030-06-30'], ['uae_licence', 'DL 7788990', '2031-06-30']]) {
  if (!/Verified/.test(await text(`[data-testid=req-${key}]`))) await addDoc(key, num, exp);
}
await clickIn('[data-testid=agreement-card]', 'Sign at the counter');
await page.waitForSelector('dialog[open] [data-testid=signature-pad]', { visible: true });
await draw();
await waitButton('dialog[open]', 'Sign agreement');
await clickIn('dialog[open]', 'Sign agreement');
await page.waitForFunction(() => /Signed/.test(document.querySelector('[data-testid=agreement-card]')?.textContent ?? ''), { timeout: 20000 }).catch(() => {});
await clickIn('[data-testid=booking-money]', 'Take payment');
await page.waitForSelector('#pay-amount', { visible: true });
await page.evaluate(() => [...document.querySelectorAll('dialog[open] [role=radio], dialog[open] button')].find((b) => b.textContent?.trim() === 'Cash')?.click());
await clickIn('dialog[open]', 'Record payment');
await page.waitForFunction(() => /AED\s?0\.00/.test(document.querySelector('[data-testid=balance]')?.textContent ?? ''), { timeout: 20000 }).catch(() => {});
await clickIn('[data-testid=booking-money]', 'Take deposit');
await page.waitForSelector('dialog[open]', { visible: true });
await page.evaluate(() => [...document.querySelectorAll('dialog[open] [role=radio], dialog[open] button')].find((b) => b.textContent?.trim() === 'Cash')?.click());
await clickIn('dialog[open]', 'Record cash deposit');
await page.waitForFunction(() => /taken|held/.test(document.querySelector('[data-testid=deposit]')?.textContent ?? ''), { timeout: 20000 }).catch(() => {});
await go(url);
const cl = await text('[data-testid=checklist]');
check(['Paid in full', 'Emirates ID', 'UAE driving licence', 'Every driver verified', 'Agreement signed', 'Deposit secured'].every((l) => new RegExp(`✓\\s*${l}`).test(cl)), 'booking ready: paid, documents, signature, deposit');

// 2. Hand over at the car.
await page.evaluate(() => [...document.querySelectorAll('main a')].find((a) => a.textContent?.trim() === 'Hand over')?.click());
await page.waitForSelector('[data-testid=handover-form]', { timeout: 20000 });
let t = await text('main');
check(!/Not ready/.test(t), 'hand-over screen: nothing missing');
check(/Nissan Sunny|Toyota Yaris/.test(t) && /km/.test(t), 'hand-over screen lists the class cars with their km');
await page.evaluate(() => [...document.querySelectorAll('[data-testid=fuel] button')].find((b) => b.textContent === 'F')?.click());
for (const angle of ['front', 'back', 'dashboard']) await (await page.$(`input[data-angle=${angle}]`)).uploadFile(PNG);
await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Add damage')?.click());
await page.waitForSelector('[data-testid=damage-row]');
await page.type('[data-testid=damage-row] input[aria-label=Note]', 'small scratch, 2 cm');
await waitButton('main', 'Hand over · start rental');
await clickIn('main', 'Hand over · start rental');
await page.waitForSelector('[data-testid=inspection-handover]', { timeout: 30000 }).catch(() => {});
t = await text('main');
check(/On rent/.test(t), 'booking is on rent');
const card = await text('[data-testid=inspection-handover]');
check(/full/.test(card) && /km/.test(card) && /1 noted/.test(card) && /small scratch/.test(card), 'booking page shows the hand-over: fuel, km, damage');
check((await page.$$eval('[data-testid=inspection-handover] img', (i) => i.length)) === 3, 'three photos shown');
await page.screenshot({ path: 'scripts/shots/c5-handover.png', fullPage: true }).catch(() => {});

// 3. Not ready: a manager lets it go with a reason.
const url2 = await counterBooking('Raj Patel');
await go(`${url2}/handover`);
await page.waitForSelector('[data-testid=handover-form]', { timeout: 20000 });
check(/Not ready: .*Paid in full/.test(await text('main')), 'not-ready booking lists what is missing');
await page.evaluate(() => [...document.querySelectorAll('[data-testid=fuel] button')].find((b) => b.textContent === '3/4')?.click());
await page.type('#ho-override', 'Corporate account, invoiced monthly');
await waitButton('main', 'Hand over · start rental');
await clickIn('main', 'Hand over · start rental');
await page.waitForSelector('[data-testid=inspection-handover]', { timeout: 30000 }).catch(() => {});
check(/Override/.test(await text('[data-testid=inspection-handover]')) && /Corporate account/.test(await text('[data-testid=inspection-handover]')), 'override and its reason recorded');

// 4. While on rent: extend by a day (same car), from the booking page.
await page.evaluate(() => [...document.querySelectorAll('main button')].find((b) => b.textContent?.trim() === 'Extend')?.click());
await page.waitForSelector('#ch-rd', { visible: true });
const drawer = await text('dialog[open]');
check(/Extend the rental/.test(drawer) && !(await page.$('#ch-pd')) && !(await page.$('#ch-class')), 'on rent: Extend shows only the return');
const rd = await page.$eval('#ch-rd', (e) => e.value);
const later = new Date(`${rd}T12:00:00Z`);
later.setUTCDate(later.getUTCDate() + 1);
await setDate('#ch-rd', later.toISOString().slice(0, 10));
await page.waitForSelector('[data-testid=change-preview]', { timeout: 20000 }).catch(() => {});
check(/Changing: return time/.test(await text('[data-testid=change-preview]')) && /more to pay/.test(await text('[data-testid=change-preview]')), 'extension preview: return time, extra to pay');
await waitButton('dialog[open]', 'Save change');
await clickIn('dialog[open]', 'Save change');
await page.waitForFunction(() => !document.querySelector('dialog[open]'), { timeout: 20000 }).catch(() => {});
await page.waitForFunction(() => (document.querySelector('main')?.innerText.match(/Tax invoice\s+INV-\d{6}/g) ?? []).length >= 2, { timeout: 20000 }).catch(() => {});
const t2 = await text('main');
check(/On rent/.test(t2) && (t2.match(/Tax invoice\s+INV-\d{6}/g) ?? []).length >= 2, 'extended: still on rent, re-invoiced');

check(errors.length === 0, `page errors: ${errors.length}`);
await browser.close();
console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
