/**
 * A booking change that needs a manager, in a real browser (seed-demo, then seed-c1-cars):
 *  - a 23-year-old's confirmed Economy booking; staff change it to Luxury;
 *  - the change drawer says it needs a manager and why; "Send for approval" leaves the booking as it was;
 *  - the manager approves in the inbox; the booking is then Luxury, with a new tax invoice.
 *
 *   node apps/web/scripts/e2e-c4-change-approval.mjs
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
await page.setExtraHTTPHeaders({ 'x-forwarded-for': `198.28.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` });
const errors = [];
page.on('pageerror', (e) => { errors.push(e.message); console.log('  [pageerror]', e.message, page.url()); });
page.on('dialog', (d) => d.accept());
const go = (p) => page.goto(p.startsWith('http') ? p : BASE + p, { waitUntil: 'networkidle2', timeout: 60000 });
const text = (sel = 'body') => page.$eval(sel, (e) => e.innerText).catch(() => '');
const clickIn = (scope, label) => page.evaluate((scope, label) => [...document.querySelectorAll(`${scope} button`)].find((b) => b.textContent?.trim() === label && !b.disabled)?.click(), scope, label);
const waitButton = (scope, label) => page.waitForFunction((scope, label) => [...document.querySelectorAll(`${scope} button`)].some((b) => b.textContent?.trim() === label && !b.disabled), { timeout: 20000 }, scope, label);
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

// A 23-year-old in Economy, confirmed at the counter.
await go(`/${SLUG}/reservations/new`);
await page.type('#cust-q', 'Raj');
await page.waitForSelector('[role=listbox] [role=option]', { timeout: 15000 });
await page.evaluate(() => [...document.querySelectorAll('[role=listbox] [role=option]')].find((o) => o.textContent?.includes('Raj'))?.click());
await page.focus('input[aria-label="Driver 1 age"]');
await page.keyboard.down('Control');
await page.keyboard.press('KeyA');
await page.keyboard.up('Control');
await page.keyboard.type('23');
await page.waitForFunction(() => document.querySelector('[data-testid=counter-total]')?.textContent?.includes('AED'), { timeout: 20000 });
await new Promise((r) => setTimeout(r, 600));
await waitButton('main', 'Hold car').catch(async (e) => { console.log('  counter says:', (await text('main')).replace(/\s+/g, ' ').slice(0, 900)); throw e; });
await clickIn('main', 'Hold car');
await waitButton('main', 'Confirm');
await clickIn('main', 'Confirm');
await page.waitForSelector('[data-testid=counter-outcome]', { timeout: 20000 });
check(/confirmed/i.test(await text('[data-testid=counter-outcome]')), 'Economy booking confirmed for a 23-year-old');
await new Promise((r) => setTimeout(r, 500));
await clickIn('main', 'Open booking');
await page.waitForSelector('[data-testid=booking-money]', { timeout: 20000 });
const bookingUrl = page.url();
const number = (await text('h1')).trim();

// Change to Luxury: needs a manager.
await clickIn('main', 'Change booking');
await page.waitForSelector('#ch-class', { visible: true });
await page.evaluate(() => {
  const s = document.querySelector('#ch-class');
  const lux = [...s.options].find((o) => /Luxury/.test(o.textContent ?? ''));
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, lux.value);
  s.dispatchEvent(new Event('change', { bubbles: true }));
});
await page.waitForFunction(() => /Needs a manager/.test(document.querySelector('[data-testid=change-preview]')?.textContent ?? ''), { timeout: 20000 }).catch(() => {});
check(/Needs a manager’s approval/.test(await text('[data-testid=change-preview]')), 'the drawer says the change needs a manager, and why');
await waitButton('dialog[open]', 'Send for approval');
await clickIn('dialog[open]', 'Send for approval');
await page.waitForSelector('[data-testid=pending-change]', { timeout: 20000 }).catch(() => {});
let t = await text('main');
const sub = await page.evaluate(() => document.querySelector('main h1')?.parentElement?.parentElement?.innerText ?? '');
if (!/A change is waiting for approval/.test(t) || !/Economy/.test(sub)) console.log('  page:', t.replace(/\s+/g, ' ').slice(0, 500));
check(/A change is waiting for approval/.test(t) && /Economy/.test(sub), 'booking page: change waiting; still Economy');

// The manager approves.
await signIn('priya@demo.tentpole.test');
await go(`/${SLUG}/approvals`);
t = await text('main');
check(t.includes(`Change ${number}`), `manager sees "Change ${number}" in the inbox`);
await page.evaluate((number) => {
  const li = [...document.querySelectorAll('main li')].find((e) => e.textContent?.includes(`Change ${number}`));
  [...(li?.querySelectorAll('button') ?? [])].find((b) => b.textContent?.trim() === 'Approve')?.click();
}, number);
await page.waitForFunction((number) => ![...document.querySelectorAll('main li h2')].some((h) => h.textContent?.includes(`Change ${number}`)), { timeout: 20000 }, number).catch(() => {});
const toast = await page.evaluate(() => [...document.querySelectorAll('[role=status],[role=alert]')].map((e) => e.textContent).join(' | '));
check(!/could not be updated/.test(toast), 'approval applied without a follow-up error');

// Back as the owner: the booking is Luxury, re-invoiced.
await signIn('jordan@demo.tentpole.test');
await go(bookingUrl);
t = await text('main');
check(/^Luxury/m.test(await text('main p')) || /Luxury ·/.test(t), 'booking is now Luxury');
check(!/A change is waiting for approval/.test(t) && (t.match(/Tax invoice\s+INV-\d{6}/g) ?? []).length === 2, 'no pending change; credit note and a new tax invoice');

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
