/**
 * C2 counter booking in a real browser (seed-demo, then seed-c1-cars first):
 *  - returning customer, economy, hold + confirm, timed (plan target: ≤ 90 s at the counter);
 *  - the booking page shows the gate checklist;
 *  - a 24-year-old in a luxury car goes to the approvals inbox; a manager approves; the booking is confirmed.
 *
 *   node apps/web/scripts/e2e-c2-booking.mjs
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
await page.setExtraHTTPHeaders({ 'x-forwarded-for': `198.21.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
const go = (p) => page.goto(BASE + p, { waitUntil: 'networkidle2', timeout: 60000 });
const text = () => page.evaluate(() => document.body.innerText);
const click = (label) => page.evaluate((label) => [...document.querySelectorAll('main button')].find((b) => b.textContent?.trim() === label && !b.disabled)?.click(), label);
const waitEnabled = (label) => page.waitForFunction((label) => [...document.querySelectorAll('main button')].some((b) => b.textContent?.trim() === label && !b.disabled), { timeout: 20000 }, label);
const setValue = async (sel, value) => {
  await page.waitForSelector(sel, { visible: true });
  await page.focus(sel);
  await page.keyboard.down('Control');
  await page.keyboard.press('KeyA');
  await page.keyboard.up('Control');
  await page.keyboard.press('Backspace');
  await page.type(sel, value);
};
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
async function pickCustomer(name) {
  await setValue('#cust-q', name.split(' ')[0]);
  await page.waitForSelector('[role=listbox] [role=option]', { timeout: 15000 });
  await page.evaluate((name) => [...document.querySelectorAll('[role=listbox] [role=option]')].find((o) => o.textContent?.includes(name))?.click(), name);
}

await signIn('jordan@demo.tentpole.test');

// 1. Returning resident, economy, 3 days: hold + confirm, timed.
const t0 = Date.now();
await go(`/${SLUG}/reservations/new`);
await pickCustomer('Omar Khalid');
await page.waitForFunction(() => document.querySelector('[data-testid=counter-total]')?.textContent?.includes('AED'), { timeout: 20000 });
const total = await page.$eval('[data-testid=counter-total]', (e) => e.textContent);
check(/AED\s?297\.00/.test(total ?? ''), `live quote: economy 3 days → ${total?.trim()}`);
await waitEnabled('Hold car');
await click('Hold car');
await waitEnabled('Confirm');
await click('Confirm');
await page.waitForSelector('[data-testid=counter-outcome]', { timeout: 20000 });
const secs = Math.round((Date.now() - t0) / 1000);
const out = await page.$eval('[data-testid=counter-outcome]', (e) => e.textContent);
check(/confirmed/i.test(out ?? ''), `counter booking confirmed: ${out?.match(/R-[A-Z]+-\d+/)?.[0]}`);
check(secs <= 90, `counter booking took ${secs} s (target ≤ 90 s for a returning customer)`);
await page.screenshot({ path: 'scripts/shots/c2-counter.png', fullPage: true }).catch(() => {});

// 2. Booking page with the gate checklist.
await page.evaluate(() => [...document.querySelectorAll('main button')].find((b) => b.textContent?.trim() === 'Open booking')?.click());
await page.waitForSelector('[data-testid=checklist]', { timeout: 20000 });
let t = await text();
check(t.includes('Confirmed') && /gate c · hand-over/i.test(t) && t.includes('Emirates ID') && t.includes('Terms locked at confirm'), 'booking page: confirmed, terms locked, hand-over checklist lists Emirates ID');
await page.screenshot({ path: 'scripts/shots/c2-booking.png', fullPage: true }).catch(() => {});

// 3. Young driver in a luxury car → approvals inbox.
await go(`/${SLUG}/reservations/new`);
await pickCustomer('Lina Haddad');
const luxId = await page.$$eval('#cb-class option', (os) => os.find((o) => o.textContent?.startsWith('Luxury'))?.value);
await page.select('#cb-class', luxId);
await setValue('input[aria-label="Driver 1 age"]', '24');
await page.waitForFunction(() => document.querySelector('[data-testid=counter-quote]')?.textContent?.includes('Needs approval'), { timeout: 20000 }).catch(() => {});
check((await text()).includes('Needs approval'), 'quote warns: needs approval (under 25 in a luxury car)');
await waitEnabled('Hold car');
await click('Hold car');
await waitEnabled('Confirm');
await click('Confirm');
await page.waitForSelector('[data-testid=counter-outcome]', { timeout: 20000 });
const pendingText = await page.$eval('[data-testid=counter-outcome]', (e) => e.textContent);
const number = pendingText?.match(/R-[A-Z]+-\d+/)?.[0];
check(/approval/i.test(pendingText ?? ''), `${number} waits for a manager’s approval`);

// 4. The manager approves; the booking is confirmed.
await signIn('priya@demo.tentpole.test');
await go(`/${SLUG}/approvals`);
t = await text();
check(t.includes(`Confirm ${number}`), `manager sees “Confirm ${number}” in the approvals inbox`);
await page.evaluate((number) => {
  const li = [...document.querySelectorAll('main li')].find((e) => e.textContent?.includes(`Confirm ${number}`));
  [...(li?.querySelectorAll('button') ?? [])].find((b) => b.textContent?.trim() === 'Approve')?.click();
}, number);
await page.waitForFunction((number) => ![...document.querySelectorAll('main li h2')].some((h) => h.textContent?.includes(`Confirm ${number}`)), { timeout: 20000 }, number).catch(() => {});
await go(`/${SLUG}/reservations?show=confirmed`);
t = await text();
check(t.includes(number ?? '???'), `${number} is confirmed after approval`);

// 5. Fleet calendar, booking search and impact preview (as the owner again).
await signIn('jordan@demo.tentpole.test');
await go(`/${SLUG}/fleet/calendar`);
const cal = await page.$eval('[data-testid=fleet-calendar]', (e) => e.innerText).catch(() => '');
check(/Economy[\s\S]*?[1-9]\/\d/.test(cal) && /Luxury/.test(cal), 'fleet calendar: classes by day with held cars counted');
await page.screenshot({ path: 'scripts/shots/c2-calendar.png', fullPage: true }).catch(() => {});
await go(`/${SLUG}/reservations?q=Omar`);
const found = await page.$eval('[data-testid=search-results]', (e) => e.innerText).catch(() => '');
check(/R-MAR-\d+/.test(found) && found.includes('Omar Khalid'), 'search: “Omar” finds his booking');
await go(`/${SLUG}/settings/cars`);
await page.evaluate(() => document.querySelector('button[aria-label="Change Young driver fee per day"]')?.click());
await setValue('input[aria-label="Young driver fee per day"]', '40');
await click('Preview impact');
await page.waitForSelector('[data-testid=impact]', { timeout: 30000 }).catch(() => {});
const impact = await page.$eval('[data-testid=impact]', (e) => e.textContent).catch(() => '');
check(/Would change .* ([1-9]\d*) of \d+ bookings/.test(impact ?? ''), `impact preview: ${impact?.trim()}`);

// 6. Car businesses see car words everywhere: customers count bookings; event settings are gone.
await go(`/${SLUG}/customers`);
let ct = await text();
check(/bookings/i.test(ct) && /last booking/i.test(ct) && !/last event/i.test(ct), 'customers: columns say Bookings and Last booking');
await page.evaluate(() => [...document.querySelectorAll('main button, main a')].find((b) => b.textContent?.includes('Omar Khalid'))?.click());
await page.waitForFunction(() => [...document.querySelectorAll('a')].some((a) => a.textContent?.includes('New booking for Omar')), { timeout: 15000 }).catch(() => {});
const nb = await page.evaluate(() => [...document.querySelectorAll('a')].find((a) => a.textContent?.includes('New booking for Omar'))?.getAttribute('href'));
check(!!nb && nb.includes('/reservations/new?customer='), 'customer profile: “New booking for Omar” opens the car counter');
if (nb) {
  await go(nb);
  check((await text()).includes('Omar Khalid') && !(await page.$('#cust-q')), 'counter booking opens with Omar already picked');
}
await go(`/${SLUG}/settings/workspace`);
ct = await text();
check(!ct.includes('Rental rules') && !ct.includes('Warehouses') && ct.includes('Business profile'), 'workspace settings: no event Rental rules or Warehouses tabs');
const navNow = await page.$$eval('nav a', (as) => as.map((a) => a.textContent?.trim()));
check(navNow.includes('Email & SMS'), 'car workspace: Email & SMS in settings (car emails)');
await go(`/${SLUG}/settings/messaging?tab=auto`);
ct = await text();
check(/Car emails/.test(ct) && /Car booking confirmed/.test(ct) && !/Automations & schedules/.test(ct), 'car workspace: Email & SMS shows Car emails, not event automations');

check(errors.length === 0, `page errors: ${errors.length}${errors.length ? ` — ${errors.join(' | ')}` : ''}`);
await browser.close();
console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
