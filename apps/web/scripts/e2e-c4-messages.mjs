/**
 * Car email and text settings, in a real browser (seed-demo, then seed-c1-cars):
 *  - Settings › Email & SMS in a car workspace shows "Car emails", not event automations;
 *  - switching the receipt off saves and survives a reload (then it is switched back on);
 *  - the template editor lists car emails, offers car fields and previews a car booking.
 *
 *   node apps/web/scripts/e2e-c4-messages.mjs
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
await page.setExtraHTTPHeaders({ 'x-forwarded-for': `198.27.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` });
const errors = [];
page.on('pageerror', (e) => { errors.push(e.message); console.log('  [pageerror]', e.message, page.url()); });
const go = (p) => page.goto(BASE + p, { waitUntil: 'networkidle2', timeout: 60000 });
const text = (sel = 'body') => page.$eval(sel, (e) => e.innerText).catch(() => '');
const receiptOn = () => page.$eval('[data-testid=car-email-car_receipt] [role=switch]', (e) => e.getAttribute('aria-checked') === 'true').catch(() => null);

await go('/sign-in');
await page.type('#si-email', 'jordan@demo.tentpole.test');
await page.keyboard.press('Enter');
await page.waitForSelector('#si-pass', { visible: true });
await page.type('#si-pass', PASSWORD);
await page.keyboard.press('Enter');
await page.waitForFunction(() => !location.pathname.startsWith('/sign-in'), { timeout: 30000 });

await go(`/${SLUG}/settings/messaging?tab=cars`);
await page.waitForSelector('[data-testid=car-emails]', { timeout: 20000 });
let t = await text('main');
check(/Car emails/.test(t) && !/Automations & schedules/.test(t), 'Email & SMS: Car emails tab, no event automations');
check(/Car booking confirmed/.test(t) && /Car payment receipt/.test(t) && /Car booking changed/.test(t) && /Car booking cancelled/.test(t), 'all four car emails listed');
check(/Edit text/.test(await text('[data-testid=car-email-car_confirmed]')) && !/Edit text/.test(await text('[data-testid=car-email-car_receipt]')), 'confirmation has a text version; the receipt is email only');

// Switch the receipt off, save, reload.
check((await receiptOn()) === true, 'receipt is on by default');
await page.click('[data-testid=car-email-car_receipt] [role=switch]');
await page.waitForFunction(() => [...document.querySelectorAll('button')].some((b) => b.textContent?.trim() === 'Save changes' && !b.disabled), { timeout: 10000 });
await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Save changes')?.click());
// Wait for the confirmation: the button is disabled while saving, so its state says nothing about done.
await page.waitForFunction(() => /Saved\./.test(document.body.innerText), { timeout: 15000 }).catch(() => {});
console.log('  after save:', (await page.evaluate(() => [...document.querySelectorAll('[role=status],[role=alert]')].map((e) => e.textContent).join(' | '))).slice(0, 300));
page.on('dialog', (d) => d.accept());
await go(`/${SLUG}/settings/messaging?tab=cars`);
await page.waitForSelector('[data-testid=car-emails]');
check((await receiptOn()) === false, 'receipt stays off after a reload');
await page.click('[data-testid=car-email-car_receipt] [role=switch]');
await page.waitForFunction(() => [...document.querySelectorAll('button')].some((b) => b.textContent?.trim() === 'Save changes' && !b.disabled), { timeout: 10000 });
await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Save changes')?.click());
await page.waitForFunction(() => /Saved\./.test(document.body.innerText), { timeout: 15000 }).catch(() => {});

// Reminders: listed with their timing; a new time is kept.
await go(`/${SLUG}/settings/messaging?tab=cars`);
await page.waitForSelector('[data-testid=car-reminders]');
t = await text('[data-testid=car-reminders]');
check(/Pick-up reminder/.test(t) && /Return reminder/.test(t) && /Day before at/.test(t) && /before return/.test(t), 'reminders listed with their timing');
await page.evaluate(() => {
  const el = document.querySelector('input[aria-label="Pick-up reminder time"]');
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, '18:00');
  el.dispatchEvent(new Event('input', { bubbles: true }));
});
await page.waitForFunction(() => [...document.querySelectorAll('button')].some((b) => b.textContent?.trim() === 'Save changes' && !b.disabled), { timeout: 10000 });
await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Save changes')?.click());
await page.waitForFunction(() => /Saved\./.test(document.body.innerText), { timeout: 15000 }).catch(() => {});
await go(`/${SLUG}/settings/messaging?tab=cars`);
await page.waitForSelector('[data-testid=car-reminders]');
check((await page.$eval('input[aria-label="Pick-up reminder time"]', (e) => e.value)) === '18:00', 'pick-up reminder time kept after a reload');

// Template editor: car emails only, car fields, a car preview.
await go(`/${SLUG}/settings/messaging/templates?type=quote`);
t = await text('main');
check(/Preview · Omar’s booking/i.test(t), 'preview is labelled as a car booking');
check(/Car booking confirmed/.test(t) && !/^Quote$/m.test(t) && !/Pre-event reminder/.test(t), 'editor lists car emails only (a quote link opens the car confirmation)');
check(t.includes('{booking.number}') && t.includes('{booking.pickup}') && !t.includes('{event.address}') && !/Quote \/ invoice PDF/.test(t), 'insert palette has car fields, no event fields or event attachments');
const preview = await page.evaluate(() => [...document.querySelectorAll('iframe')].map((f) => f.contentDocument?.body?.innerText ?? '').join(' ') + document.querySelector('main')?.innerText);
check(/R-MAR-00042/.test(preview) && /Nissan Sunny/.test(preview), 'preview shows a sample car booking');
await go(`/${SLUG}/settings/messaging/templates?type=car_confirmed&channel=sms`);
check(/Send documents and sign/.test(await text('main')), 'the confirmation text template opens');
await page.screenshot({ path: 'scripts/shots/c4-car-messages.png', fullPage: true }).catch(() => {});

check(errors.length === 0, `page errors: ${errors.length}`);
await browser.close();
console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
