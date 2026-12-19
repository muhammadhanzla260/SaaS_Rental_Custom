/**
 * Leads board, end to end (production build, demo seed): the menu opens it, the seven columns show with counts,
 * search narrows it, a card opens its order, and it works on a phone.
 *   E2E_BASE_URL=http://localhost:3000 node apps/web/scripts/e2e-leads.mjs
 */
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import puppeteer from 'puppeteer-core';

const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:3000';
const S = '/freedom-fun-demo';
const ROOT = resolve(import.meta.dirname, '../../..');
const OUT = join(ROOT, '.screenshots/leads');
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const go = async (page, path) => { await page.goto(`${BASE}${path}`, { waitUntil: 'domcontentloaded' }); await sleep(1500); };
const text = (page) => page.evaluate(() => document.body.innerText);
let failures = 0;
const check = (cond, msg) => { console.log(`${cond ? 'PASS' : 'FAIL'} ${msg}`); if (!cond) failures++; };
const errors = [];

const browser = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true, protocolTimeout: 120000 });
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 1000 });
  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
  // A browser in another time zone than the server and the workspace: dates must still match (no hydration error).
  await page.emulateTimezone('Asia/Karachi');
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('dialog', (d) => d.accept().catch(() => {}));
  await go(page, '/sign-in');
  await page.type('#si-email', 'jordan@demo.tentpole.test');
  await page.keyboard.press('Enter');
  await page.waitForSelector('#si-pass', { visible: true });
  await page.type('#si-pass', 'Tentpole-2026!');
  await page.keyboard.press('Enter');
  await page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => {});
  await sleep(1500);

  // The menu item is a real link now (no "P4" tag).
  await go(page, `${S}`);
  const nav = await page.evaluate(() => {
    const a = [...document.querySelectorAll('a')].find((x) => x.innerText.trim().startsWith('Leads'));
    return a ? { href: a.getAttribute('href'), text: a.innerText.trim() } : null;
  });
  check(nav?.href === `${S}/leads`, 'menu: Leads links to the board');
  check(!!nav && !/P4/.test(nav.text), 'menu: no phase tag');

  await go(page, `${S}/leads`);
  const cols = await page.$$eval('section[aria-label]', (s) => s.map((x) => x.getAttribute('aria-label')));
  console.log('  columns:', cols.join(' | '));
  check(cols.length === 7, 'board: seven columns');
  for (const label of ['New', 'Quote sent', 'Booked', 'Completed', 'Rain check', 'Refunded', 'Cancelled']) {
    check(cols.some((c) => c.startsWith(`${label}:`)), `board: ${label} column`);
  }
  const cards = await page.$$eval('section[aria-label] a', (a) => a.length);
  check(cards > 0, `board: shows cards (${cards})`);
  await page.screenshot({ path: join(OUT, '1-desktop.png'), fullPage: true });

  // Search narrows the board to one customer.
  const firstName = await page.$eval('section[aria-label] a p', (p) => p.innerText.trim());
  await page.type('input[aria-label="Search leads"]', firstName);
  await sleep(2500);
  const after = await page.$$eval('section[aria-label] a', (a) => a.length);
  check(after >= 1 && after < cards, `search: "${firstName}" narrows ${cards} -> ${after}`);
  check(page.url().includes('?q='), 'search: kept in the address');

  // A card opens its order (or the customer profile when there is no order).
  const href = await page.$eval('section[aria-label] a', (a) => a.getAttribute('href'));
  await page.click('section[aria-label] a');
  await sleep(2500);
  check(page.url().endsWith(href), `card: opens ${href}`);

  // Phone.
  await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
  await go(page, `${S}/leads`);
  const fits = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
  check(fits, 'phone: the page itself does not scroll sideways (only the board does)');
  await page.screenshot({ path: join(OUT, '2-phone.png') });
  check(!(await text(page)).includes('Application error'), 'phone: no error page');
} catch (e) {
  console.log('FAIL', e.message);
  failures++;
} finally {
  await browser.close();
}
check(errors.length === 0, `no browser errors${errors.length ? `: ${errors.join(' / ')}` : ''}`);
console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
