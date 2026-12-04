/**
 * Driver documents at the counter, in a real browser (seed-demo, then seed-c1-cars first):
 *  - a resident's booking asks for Emirates ID and UAE driving licence;
 *  - staff add the Emirates ID with a photo, checked against the original (verified at once);
 *  - the photo opens only through the permission-checked route; the full number shows on request;
 *  - with the licence added the driver is verified and the hand-over checklist ticks both.
 *
 *   node apps/web/scripts/e2e-c4-kyc.mjs
 */
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import puppeteer from 'puppeteer-core';

const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:3000';
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const SLUG = 'marina-drive-demo';
const PASSWORD = 'Tentpole-2026!';
const PNG = join(tmpdir(), `rh-eid-${Date.now()}.png`);
writeFileSync(PNG, Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4a00000000049454e44ae426082', 'hex'));

let failures = 0;
const check = (ok, label) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`);
  if (!ok) failures++;
};

const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-first-run', ...(process.platform === 'linux' ? ['--no-sandbox'] : [])], protocolTimeout: 60000 });
const page = await browser.newPage();
await page.setViewport({ width: 1440, height: 1000 });
await page.setExtraHTTPHeaders({ 'x-forwarded-for': `198.25.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` });
const errors = [];
page.on('pageerror', (e) => { errors.push(e.message); console.log('  [pageerror]', e.message, page.url()); });
const go = (p) => page.goto(BASE + p, { waitUntil: 'networkidle2', timeout: 60000 });
const clickIn = (scope, label) => page.evaluate((scope, label) => [...document.querySelectorAll(`${scope} button`)].find((b) => b.textContent?.trim() === label && !b.disabled)?.click(), scope, label);
const waitButton = (scope, label) => page.waitForFunction((scope, label) => [...document.querySelectorAll(`${scope} button`)].some((b) => b.textContent?.trim() === label && !b.disabled), { timeout: 20000 }, scope, label);
const reqState = (key) => page.$eval(`[data-testid=req-${key}]`, (e) => e.textContent ?? '').catch(() => '');

await page.deleteCookie(...(await page.cookies()));
await go('/sign-in');
await page.type('#si-email', 'jordan@demo.tentpole.test');
await page.keyboard.press('Enter');
await page.waitForSelector('#si-pass', { visible: true });
await page.type('#si-pass', PASSWORD);
await page.keyboard.press('Enter');
await page.waitForFunction(() => !location.pathname.startsWith('/sign-in'), { timeout: 30000 });

// A resident's counter booking.
await go(`/${SLUG}/reservations/new`);
// A new customer each run: nothing on file, whatever other tests did before.
const last = `Kyc${Date.now().toString(36)}`;
await page.type('#cust-q', `Sami ${last}`);
await page.waitForFunction(() => [...document.querySelectorAll('button')].some((b) => b.textContent?.trim() === 'New customer'), { timeout: 15000 });
await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'New customer')?.click());
await page.waitForSelector('#nc-phone', { visible: true });
await page.type('#nc-phone', `+97150${String(Date.now()).slice(-7)}`);
await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Add customer' && !b.disabled)?.click());
await page.waitForFunction((last) => document.querySelector('main')?.innerText.includes(last) && !document.querySelector('#nc-phone'), { timeout: 15000 }, last);
await page.waitForFunction(() => document.querySelector('[data-testid=counter-total]')?.textContent?.includes('AED'), { timeout: 20000 });
await waitButton('main', 'Hold car');
await clickIn('main', 'Hold car');
await waitButton('main', 'Confirm');
await clickIn('main', 'Confirm');
await page.waitForSelector('[data-testid=counter-outcome]', { timeout: 20000 });
await new Promise((r) => setTimeout(r, 500));
await clickIn('main', 'Open booking');
await page.waitForSelector('[data-testid=drivers-kyc]', { timeout: 20000 });
const bookingUrl = page.url();
check(/Missing/.test(await reqState('emirates_id')) && /Missing|Verified/.test(await reqState('uae_licence')), 'booking asks for Emirates ID and UAE licence');

async function addDoc(key, number, expiry, withPhoto) {
  await page.evaluate((key) => [...document.querySelectorAll(`[data-testid=req-${key}] button`)].find((b) => /Add|Replace/.test(b.textContent ?? ''))?.click(), key);
  await page.waitForSelector('#kyc-number', { visible: true });
  await page.type('#kyc-number', number);
  await page.evaluate((v) => {
    const el = document.querySelector('#kyc-expiry');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }, expiry);
  if (withPhoto) await (await page.$('#kyc-front')).uploadFile(PNG);
  await waitButton('dialog[open]', 'Save and verify');
  await clickIn('dialog[open]', 'Save and verify');
  await page.waitForFunction((key) => /Verified/.test(document.querySelector(`[data-testid=req-${key}]`)?.textContent ?? ''), { timeout: 20000 }, key).catch(() => {});
}

// Emirates ID with a photo, checked against the original.
await addDoc('emirates_id', '784-1988-7654321-2', '2030-01-01', true);
let eid = await reqState('emirates_id');
check(/Verified/.test(eid) && /4321|3212/.test(eid.replace(/\s/g, '')), `Emirates ID verified, number masked (${eid.replace(/\s+/g, ' ').slice(0, 80)})`);

// The photo: through the KYC route only.
const front = await page.$eval('[data-testid=req-emirates_id] a', (a) => a.getAttribute('href')).catch(() => null);
const res = front ? await page.evaluate(async (u) => { const r = await fetch(u); return { status: r.status, type: r.headers.get('content-type'), cache: r.headers.get('cache-control') }; }, front) : null;
check(res?.status === 200 && res.type === 'image/png' && /no-store/.test(res.cache ?? ''), `photo opens through ${front} (no-store)`);
const anon = await browser.createBrowserContext();
const p2 = await anon.newPage();
const anonStatus = front ? (await p2.goto(BASE + front)).status() : 0;
check(anonStatus === 404, 'signed out: the photo is not found');
await anon.close();

// Full number on request.
await page.evaluate(() => [...document.querySelectorAll('[data-testid=req-emirates_id] button')].find((b) => b.textContent?.trim() === 'Show number')?.click());
await page.waitForFunction(() => /784-1988-7654321-2/.test(document.querySelector('[data-testid=req-emirates_id]')?.textContent ?? ''), { timeout: 10000 }).catch(() => {});
check(/784-1988-7654321-2/.test(await reqState('emirates_id')), 'Show number reveals the full number');

// Licence: then the driver is verified and the checklist ticks both.
if (!/Verified/.test(await reqState('uae_licence'))) await addDoc('uae_licence', 'DL 1234567', '2031-05-31', false);
await page.goto(bookingUrl, { waitUntil: 'networkidle2' });
const card = await page.$eval('[data-testid=driver-primary]', (e) => e.textContent ?? '');
check(/Verified/.test(await reqState('uae_licence')) && /Verified(?!.*Not verified)/.test(card) && !/Not verified yet/.test(card), 'driver verified once both documents are');
const checklist = await page.$eval('[data-testid=checklist]', (e) => e.innerText);
check(/✓\s*Emirates ID/.test(checklist) && /✓\s*UAE driving licence/.test(checklist) && /✓\s*Every driver verified/.test(checklist), 'hand-over checklist: Emirates ID, licence and drivers ticked');
await page.screenshot({ path: 'scripts/shots/c4-kyc.png', fullPage: true }).catch(() => {});

// Clean up.
await clickIn('main', 'Cancel booking');
await page.waitForSelector('#cx-reason', { visible: true });
await page.type('#cx-reason', 'E2E clean-up');
await clickIn('dialog[open]', 'Cancel booking');
await page.waitForFunction(() => /Cancelled/.test(document.body.innerText), { timeout: 20000 }).catch(() => {});

check(errors.length === 0, `page errors: ${errors.length}`);
await browser.close();
console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
