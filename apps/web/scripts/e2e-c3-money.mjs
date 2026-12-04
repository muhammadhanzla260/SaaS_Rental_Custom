/**
 * C3 booking money in a real browser (seed-demo, then seed-c1-cars first):
 *  - confirming a counter booking issues the tax invoice; the printed invoice is bilingual and matches;
 *  - card payment with a 3-D Secure bank check (test), receipt issued, balance reaches zero;
 *  - deposit taken by the workspace's deposit method;
 *  - a refund asks for the password (step-up) first, then goes through;
 *  - the webhook endpoint refuses a bad signature and treats a replay as already processed.
 *
 *   node apps/web/scripts/e2e-c3-money.mjs
 */
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import puppeteer from 'puppeteer-core';

const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:3000';
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const SLUG = 'marina-drive-demo';
const PASSWORD = 'Tentpole-2026!';
const SECRET = process.env.WEBHOOK_SECRET_TEST ?? (() => {
  try {
    return /^WEBHOOK_SECRET_TEST=(.+)$/m.exec(readFileSync(new URL('../../../.env', import.meta.url), 'utf8'))?.[1]?.trim();
  } catch {
    return undefined;
  }
})();

let failures = 0;
const check = (ok, label) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`);
  if (!ok) failures++;
};

const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-first-run', ...(process.platform === 'linux' ? ['--no-sandbox'] : [])], protocolTimeout: 60000 });
const page = await browser.newPage();
await page.setViewport({ width: 1440, height: 1000 });
await page.setExtraHTTPHeaders({ 'x-forwarded-for': `198.22.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` });
const errors = [];
page.on('pageerror', (e) => { errors.push(e.message); console.log('  [pageerror]', e.message, page.url()); });
page.on('response', (r) => { if (r.request().method() === 'POST' && r.status() >= 300) console.log('  [POST]', r.status(), r.url(), r.headers()['content-type']); });
const go = (p) => page.goto(BASE + p, { waitUntil: 'networkidle2', timeout: 60000 });
const text = () => page.evaluate(() => document.body.innerText);
const clickIn = (scope, label) => page.evaluate((scope, label) => [...document.querySelectorAll(`${scope} button`)].find((b) => b.textContent?.trim() === label && !b.disabled)?.click(), scope, label);
const click = (label) => clickIn('main', label);
const clickDialog = (label) => clickIn('dialog[open]', label);
const waitButton = (scope, label) => page.waitForFunction((scope, label) => [...document.querySelectorAll(`${scope} button`)].some((b) => b.textContent?.trim() === label && !b.disabled), { timeout: 20000 }, scope, label);
const waitText = (s, timeout = 20000) => page.waitForFunction((s) => document.body.innerText.includes(s), { timeout }, s);
const money = (sel) => page.$eval(sel, (e) => e.textContent?.trim() ?? '');

async function signIn(email) {
  await page.deleteCookie(...(await page.cookies()));
  await go('/sign-in');
  await page.type('#si-email', email);
  await page.keyboard.press('Enter');
  await page.waitForSelector('#si-pass', { visible: true });
  await page.type('#si-pass', PASSWORD);
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => !location.pathname.startsWith('/sign-in'), { timeout: 30000 });
}

await signIn('jordan@demo.tentpole.test');

// 1. Counter booking, confirmed → tax invoice issued with the confirmation.
await go(`/${SLUG}/reservations/new`);
await page.type('#cust-q', 'Omar');
await page.waitForSelector('[role=listbox] [role=option]', { timeout: 15000 });
await page.evaluate(() => [...document.querySelectorAll('[role=listbox] [role=option]')].find((o) => o.textContent?.includes('Omar Khalid'))?.click());
await page.waitForFunction(() => document.querySelector('[data-testid=counter-total]')?.textContent?.includes('AED'), { timeout: 20000 });
await waitButton('main', 'Hold car');
await click('Hold car');
await waitButton('main', 'Confirm');
await click('Confirm');
await page.waitForSelector('[data-testid=counter-outcome]', { timeout: 20000 });
// Let the confirmation's own requests settle (navigating mid-request aborts them, which Next reports as a page error).
await new Promise((r) => setTimeout(r, 500));
await page.evaluate(() => [...document.querySelectorAll('main button')].find((b) => b.textContent?.trim() === 'Open booking')?.click());
await page.waitForSelector('[data-testid=booking-money]', { timeout: 20000 });
const bookingUrl = page.url();
let t = await text();
check(/Tax invoice\s+INV-\d{6}/.test(t), 'booking page: tax invoice issued with the confirmation');
const total = await page.$eval('[data-testid=booking-money] dd', (e) => e.textContent?.trim());
check((await money('[data-testid=balance]')) === total, `left to pay equals the total (${total})`);

// 2. The printed invoice: bilingual, same total, fingerprint intact.
const invHref = await page.evaluate(() => [...document.querySelectorAll('[data-testid=documents] a')].find((a) => a.textContent?.includes('Tax invoice'))?.getAttribute('href'));
await go(invHref);
t = await text();
check(t.includes('Tax invoice') && t.includes('فاتورة ضريبية') && t.includes('ضريبة القيمة المضافة'), 'printed invoice: English and Arabic headings');
check((await money('[data-testid=doc-total]')) === total, 'printed invoice total matches the booking');
check(t.includes('unchanged since issue'), 'printed invoice: fingerprint verified');
await page.screenshot({ path: 'scripts/shots/c3-invoice.png', fullPage: true }).catch(() => {});

// 3. Card payment that asks for a bank check (3-D Secure, test).
await page.goto(bookingUrl, { waitUntil: 'networkidle2' });
await page.waitForSelector('[data-testid=booking-money]');
await click('Take payment');
await page.waitForSelector('#pay-card', { visible: true });
await page.select('#pay-card', 'tok_3ds');
await clickDialog('Charge card');
await waitText('Bank check (test)');
await waitButton('dialog[open]', 'Pass the check');
await clickDialog('Pass the check');
await page.waitForFunction(() => document.querySelector('[data-testid=balance]')?.textContent?.match(/0\.00/), { timeout: 20000 }).catch(() => {});
check(/AED\s?0\.00/.test(await money('[data-testid=balance]')), 'paid by card after the bank check: nothing left to pay');
t = await text();
check(/RCT-\d{6}/.test(t) && t.includes('Receipt'), 'receipt issued for the payment');

// 4. Deposit by the workspace's method.
await click('Take deposit');
await page.waitForSelector('#dep-card', { visible: true });
await clickDialog('Take deposit');
await page.waitForFunction(() => /taken|held/.test(document.querySelector('[data-testid=deposit]')?.textContent ?? ''), { timeout: 20000 }).catch(() => {});
if (!/taken|held/.test(await money('[data-testid=deposit]'))) console.log('  toast:', await page.evaluate(() => [...document.querySelectorAll('[role=status],[role=alert]')].map((e) => e.textContent).join(' | ')));
check(/taken|held/.test(await money('[data-testid=deposit]')), `deposit secured (${await money('[data-testid=deposit]')})`);
await page.screenshot({ path: 'scripts/shots/c3-booking-money.png', fullPage: true }).catch(() => {});

// 5. Refund needs a fresh step-up.
await page.evaluate(() => [...document.querySelectorAll('[data-testid=payment-rental] button')].find((b) => b.textContent?.trim() === 'Refund')?.click());
await page.waitForSelector('#rf-amount', { visible: true });
await page.evaluate(() => { const i = document.querySelector('#rf-amount'); i.focus(); i.select(); });
await page.type('#rf-amount', '10');
await page.type('#rf-reason', 'Goodwill: late handover');
await clickDialog('Refund');
await waitText('Confirm it is you');
check(true, 'refund asks for the password first');
await page.type('#su-password', PASSWORD);
await clickDialog('Confirm');
await page.waitForFunction(() => /AED\s?10\.00 refunded/.test(document.body.innerText), { timeout: 20000 }).catch(() => {});
if (!/AED\s?10\.00 refunded/.test(await text())) console.log('  toast:', await page.evaluate(() => [...document.querySelectorAll('[role=status],[role=alert]')].map((e) => e.textContent).join(' | ')));
check(/AED\s?10\.00 refunded/.test(await text()), 'refund of AED 10 went through after the step-up');

// 6. Cancel: the invoice is credited (and the car is free again for the next run).
await page.goto(bookingUrl, { waitUntil: 'networkidle2' });
await click('Cancel booking');
await page.waitForSelector('#cx-reason', { visible: true });
await page.type('#cx-reason', 'E2E clean-up');
await clickDialog('Cancel booking');
await waitText('Credit note', 20000).catch(() => {});
check(/Credit note\s+CN-\d{6}/.test(await text()), 'cancelled booking: credit note issued against the invoice');

// 7. Webhook endpoint: bad signature refused, replay recognised.
const body = JSON.stringify({ id: `evt_e2e_${Date.now()}`, type: 'payment.disputed', gatewayRef: 'tg_unknown', amount: 1, currency: 'AED', occurredAt: new Date().toISOString() });
const sign = (b, s) => { const ts = Math.floor(Date.now() / 1000); return `t=${ts},v1=${createHmac('sha256', s).update(`${ts}.${b}`).digest('hex')}`; };
const post = (sig) => fetch(`${BASE}/api/webhooks/test`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-rh-signature': sig }, body });
check((await post(sign(body, 'wrong'))).status === 400, 'webhook with a bad signature is refused (400)');
if (SECRET) {
  const a = await (await post(sign(body, SECRET))).json();
  const b = await (await post(sign(body, SECRET))).json();
  check(a.duplicate === false && b.duplicate === true, 'webhook replay is recognised and changes nothing');
} else check(false, 'WEBHOOK_SECRET_TEST not found in .env');

check(errors.length === 0, `page errors: ${errors.length}${errors.length ? ` — ${errors.join(' | ')}` : ''}`);
await browser.close();
console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
