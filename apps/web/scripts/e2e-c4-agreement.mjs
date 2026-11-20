/**
 * Rental agreement and the customer's booking page, in a real browser (seed-demo, then seed-c1-cars):
 *  - staff copy the customer link; the customer (signed out) sees the booking and the documents needed;
 *  - the customer sends an Emirates ID photo and signs the agreement with a finger/mouse;
 *  - staff see the signature and the document waiting for a check, verify it;
 *  - changing the booking needs a new signature, taken at the counter (version 2).
 *
 *   node apps/web/scripts/e2e-c4-agreement.mjs
 */
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import puppeteer from 'puppeteer-core';

const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:3000';
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const SLUG = 'marina-drive-demo';
const PASSWORD = 'Tentpole-2026!';
const PNG = join(tmpdir(), `rh-doc-${Date.now()}.png`);
writeFileSync(PNG, Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4a00000000049454e44ae426082', 'hex'));

let failures = 0;
const check = (ok, label) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`);
  if (!ok) failures++;
};

const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-first-run', ...(process.platform === 'linux' ? ['--no-sandbox'] : [])], protocolTimeout: 60000 });
const errors = [];
const setup = async (p) => {
  await p.setViewport({ width: 1280, height: 1000 });
  await p.setExtraHTTPHeaders({ 'x-forwarded-for': `198.26.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` });
  p.on('pageerror', (e) => { errors.push(e.message); console.log('  [pageerror]', e.message, p.url()); });
  return p;
};
const page = await setup(await browser.newPage());
const go = (p, path) => p.goto(path.startsWith('http') ? path : BASE + path, { waitUntil: 'networkidle2', timeout: 60000 });
const clickIn = (p, scope, label) => p.evaluate((scope, label) => [...document.querySelectorAll(`${scope} button`)].find((b) => b.textContent?.trim() === label && !b.disabled)?.click(), scope, label);
const waitButton = (p, scope, label) => p.waitForFunction((scope, label) => [...document.querySelectorAll(`${scope} button`)].some((b) => b.textContent?.trim() === label && !b.disabled), { timeout: 20000 }, scope, label);
const text = (p, sel = 'body') => p.$eval(sel, (e) => e.innerText).catch(() => '');
async function draw(p) {
  const pad = await p.$('[data-testid=signature-pad]');
  await pad.scrollIntoView();
  const box = await pad.boundingBox();
  await p.mouse.move(box.x + 30, box.y + 100);
  await p.mouse.down();
  for (let i = 1; i <= 12; i++) await p.mouse.move(box.x + 30 + i * 18, box.y + 100 - (i % 2 ? 30 : 0));
  await p.mouse.up();
}

await go(page, '/sign-in');
await page.type('#si-email', 'jordan@demo.tentpole.test');
await page.keyboard.press('Enter');
await page.waitForSelector('#si-pass', { visible: true });
await page.type('#si-pass', PASSWORD);
await page.keyboard.press('Enter');
await page.waitForFunction(() => !location.pathname.startsWith('/sign-in'), { timeout: 30000 });

// Staff: a confirmed booking for Lina (resident).
await go(page, `/${SLUG}/reservations/new`);
await page.type('#cust-q', 'Lina');
await page.waitForSelector('[role=listbox] [role=option]', { timeout: 15000 });
await page.evaluate(() => [...document.querySelectorAll('[role=listbox] [role=option]')].find((o) => o.textContent?.includes('Lina'))?.click());
await page.waitForFunction(() => document.querySelector('[data-testid=counter-total]')?.textContent?.includes('AED'), { timeout: 20000 });
await waitButton(page, 'main', 'Hold car');
await clickIn(page, 'main', 'Hold car');
await waitButton(page, 'main', 'Confirm');
await clickIn(page, 'main', 'Confirm');
await page.waitForSelector('[data-testid=counter-outcome]', { timeout: 20000 });
await new Promise((r) => setTimeout(r, 500));
await clickIn(page, 'main', 'Open booking');
await page.waitForSelector('[data-testid=agreement-card]', { timeout: 20000 });
const bookingUrl = page.url();
check(/Not signed/.test(await text(page, '[data-testid=agreement-card]')), 'staff: agreement not signed yet');
await clickIn(page, '[data-testid=agreement-card]', 'Customer link');
await page.waitForSelector('[data-testid=customer-link]', { timeout: 15000 });
const link = (await page.$eval('[data-testid=customer-link]', (e) => e.value)).trim();
check(/\/q\/[A-Za-z0-9_-]+\/booking$/.test(link), `customer link: ${link.replace(/\/q\/.{6}/, '/q/…')}`);

// Customer, signed out.
const ctx2 = await browser.createBrowserContext();
const cust = await setup(await ctx2.newPage());
await go(cust, link.replace(/\/booking$/, '')); // the email link; it forwards car bookings to their page
await cust.waitForSelector('[data-testid=car-portal]', { timeout: 20000 });
check(new URL(cust.url()).pathname.endsWith('/booking'), 'the email link opens the car booking page');
let ct = await text(cust);
check(/Emirates ID/.test(ct) && /Missing/.test(ct) && /rental agreement/i.test(ct), 'customer sees the documents needed and the agreement');
await cust.evaluate(() => [...document.querySelectorAll('[data-testid=portal-need-emirates_id] button')].find((b) => /Send photo/.test(b.textContent ?? ''))?.click());
await cust.waitForSelector('#pf-front', { visible: true });
await (await cust.$('#pf-front')).uploadFile(PNG);
await cust.type('#pf-number', '784-1992-5550001-3');
await clickIn(cust, '[data-testid=portal-upload]', 'Send');
await cust.waitForFunction(() => /Received, being checked/.test(document.querySelector('[data-testid=portal-need-emirates_id]')?.textContent ?? ''), { timeout: 20000 }).catch(() => {});
check(/Received, being checked/.test(await text(cust, '[data-testid=portal-need-emirates_id]')), 'customer sent the Emirates ID photo; it waits for a check');
await draw(cust);
await cust.evaluate(() => { const c = [...document.querySelectorAll('[data-testid=portal-agreement] input[type=checkbox]')][0]; c?.click(); });
await waitButton(cust, '[data-testid=portal-agreement]', 'Sign agreement');
await clickIn(cust, '[data-testid=portal-agreement]', 'Sign agreement');
await cust.waitForFunction(() => /Signed by/.test(document.querySelector('[data-testid=portal-agreement]')?.textContent ?? ''), { timeout: 20000 }).catch(() => {});
check(/Signed by/.test(await text(cust, '[data-testid=portal-agreement]')), 'customer signed the agreement on their page');
await cust.screenshot({ path: 'scripts/shots/c4-portal.png', fullPage: true }).catch(() => {});
// Someone else's guess at a link gets nothing.
const bad = await ctx2.newPage();
const badStatus = (await bad.goto(`${BASE}/q/${'x'.repeat(32)}/booking`)).status();
check(badStatus === 404, 'a wrong link shows nothing');
await ctx2.close();

// Staff see it; verify the document.
await go(page, bookingUrl);
check(/Signed/.test(await text(page, '[data-testid=agreement-card]')) && /from the customer link/.test(await text(page, '[data-testid=agreement-card]')), 'staff: signed from the customer link');
check(/Waiting for a check/.test(await text(page, '[data-testid=req-emirates_id]')), 'staff: the Emirates ID waits for a check');
await clickIn(page, '[data-testid=req-emirates_id]', 'Verify');
await page.waitForFunction(() => /Verified/.test(document.querySelector('[data-testid=req-emirates_id]')?.textContent ?? ''), { timeout: 20000 }).catch(() => {});
check(/Verified/.test(await text(page, '[data-testid=req-emirates_id]')), 'staff verified the Emirates ID');
let cl = await text(page, '[data-testid=checklist]');
check(/✓\s*Agreement signed/.test(cl), 'checklist: agreement signed');

// Change the booking: a new signature is needed; take it at the counter.
await clickIn(page, 'main', 'Change booking');
await page.waitForSelector('#ch-rd', { visible: true });
const rd = await page.$eval('#ch-rd', (e) => e.value);
const later = new Date(`${rd}T12:00:00Z`);
later.setUTCDate(later.getUTCDate() + 1);
await page.evaluate((v) => { const el = document.querySelector('#ch-rd'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); }, later.toISOString().slice(0, 10));
await page.waitForSelector('[data-testid=change-preview]', { timeout: 20000 });
await waitButton(page, 'dialog[open]', 'Save change');
await clickIn(page, 'dialog[open]', 'Save change');
await page.waitForFunction(() => /needs a new signature/.test(document.querySelector('[data-testid=agreement-card]')?.textContent ?? ''), { timeout: 20000 }).catch(() => {});
check(/needs a new signature/.test(await text(page, '[data-testid=agreement-card]')), 'after the change the agreement needs a new signature');
await clickIn(page, '[data-testid=agreement-card]', 'Sign at the counter');
await page.waitForSelector('dialog[open] [data-testid=signature-pad]', { visible: true });
await draw(page);
await waitButton(page, 'dialog[open]', 'Sign agreement');
await clickIn(page, 'dialog[open]', 'Sign agreement');
await page.waitForFunction(() => /version 2/.test(document.querySelector('[data-testid=agreement-card]')?.textContent ?? ''), { timeout: 20000 }).catch(() => {});
const v2 = await text(page, '[data-testid=agreement-card]');
if (!/at the counter · version 2/.test(v2)) console.log('  card:', v2.replace(/\s+/g, ' ').slice(0, 300), '| dialog:', (await text(page, 'dialog[open]')).replace(/\s+/g, ' ').slice(-200));
check(/at the counter · version 2/.test(v2), 'signed again at the counter: version 2');
await page.screenshot({ path: 'scripts/shots/c4-agreement.png', fullPage: true }).catch(() => {});

// Clean up.
await clickIn(page, 'main', 'Cancel booking');
await page.waitForSelector('#cx-reason', { visible: true });
await page.type('#cx-reason', 'E2E clean-up');
await clickIn(page, 'dialog[open]', 'Cancel booking');
await page.waitForFunction(() => /Cancelled/.test(document.body.innerText), { timeout: 20000 }).catch(() => {});

check(errors.length === 0, `page errors: ${errors.length}`);
await browser.close();
console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
