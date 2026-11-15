/**
 * C2 exit: a change shows on another screen within 2 s. Two tabs: B watches the held bookings,
 * A holds a car at the counter; B must show it without a reload.
 *
 *   node apps/web/scripts/e2e-c2-live.mjs      (seed-demo + seed-c1-cars first)
 */
import puppeteer from 'puppeteer-core';

const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:3000';
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const SLUG = 'marina-drive-demo';
let failures = 0;
const check = (ok, label) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`);
  if (!ok) failures++;
};

const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-first-run', ...(process.platform === 'linux' ? ['--no-sandbox'] : [])], protocolTimeout: 60000 });
const ip = `198.22.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
const a = await browser.newPage();
await a.setViewport({ width: 1440, height: 1000 });
await a.setExtraHTTPHeaders({ 'x-forwarded-for': ip });
await a.goto(`${BASE}/sign-in`, { waitUntil: 'networkidle2' });
await a.type('#si-email', 'jordan@demo.tentpole.test');
await a.keyboard.press('Enter');
await a.waitForSelector('#si-pass', { visible: true });
await a.type('#si-pass', 'Tentpole-2026!');
await a.keyboard.press('Enter');
await a.waitForFunction(() => !location.pathname.startsWith('/sign-in'), { timeout: 30000 });

// Screen B is a second browser (its own window, both visible at once), signed in as the same user.
const browserB = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-first-run', ...(process.platform === 'linux' ? ['--no-sandbox'] : [])], protocolTimeout: 60000 });
const b = await browserB.newPage();
await b.setCookie(...(await a.cookies()));
await b.setViewport({ width: 1280, height: 900 });
await b.setExtraHTTPHeaders({ 'x-forwarded-for': ip });
await b.goto(`${BASE}/${SLUG}/reservations?show=held`, { waitUntil: 'domcontentloaded' });
await b.waitForSelector('main', { timeout: 30000 });
// Give the stream a moment to connect.
await b.waitForFunction(() => performance.getEntriesByType('resource').some((r) => r.name.includes('/api/live')), { timeout: 20000 }).catch(() => {});
await new Promise((r) => setTimeout(r, 1000));
const before = await b.evaluate(() => document.querySelector('main')?.innerText ?? '');

// Tab A holds a car.
await a.goto(`${BASE}/${SLUG}/reservations/new`, { waitUntil: 'networkidle2' });
await a.type('#cust-q', 'Raj');
await a.waitForSelector('[role=listbox] [role=option]', { timeout: 15000 });
await a.evaluate(() => [...document.querySelectorAll('[role=listbox] [role=option]')].find((o) => o.textContent?.includes('Raj'))?.click());
await a.waitForFunction(() => document.querySelector('[data-testid=counter-total]')?.textContent?.includes('AED'), { timeout: 20000 });
await a.waitForFunction(() => [...document.querySelectorAll('main button')].some((x) => x.textContent?.trim() === 'Hold car' && !x.disabled), { timeout: 20000 });
await a.evaluate(() => [...document.querySelectorAll('main button')].find((x) => x.textContent?.trim() === 'Hold car')?.click());
await a.waitForFunction(() => /R-[A-Z]+-\d+ is held/.test(document.body.innerText), { timeout: 20000 }).catch(async (e) => {
  await a.screenshot({ path: 'scripts/shots/c2-live-fail.png' });
  console.log('tab A text:', (await a.evaluate(() => document.querySelector('[role=status]:last-of-type')?.textContent + ' | ' + document.querySelector('[data-testid=counter-quote]')?.textContent)).slice(0, 400));
  throw e;
});
const heldAt = Date.now();
const number = (await a.evaluate(() => document.body.innerText.match(/(R-[A-Z]+-\d+) is held/)?.[1])) ?? '???';
check(!before.includes(number), `tab B did not show ${number} before the hold`);

const seen = await b
  .waitForFunction((n) => document.querySelector('main')?.innerText.includes(n), { timeout: 10000, polling: 50 }, number)
  .then(() => Date.now() - heldAt)
  .catch(() => null);
check(seen !== null && seen <= 2000, `tab B showed ${number} ${seen === null ? 'not within 10 s' : `after ${seen} ms`} (target ≤ 2,000 ms, no reload)`);

// Clean up: release the hold.
await a.evaluate(() => [...document.querySelectorAll('main button')].find((x) => x.textContent?.trim() === 'Release')?.click());
await new Promise((r) => setTimeout(r, 1500));
await browser.close();
await browserB.close();
console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
