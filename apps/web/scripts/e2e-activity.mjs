/**
 * Platform activity log, end to end (production build): a workspace owner signs in (once wrong),
 * browses, saves a product (once invalid), hits a browser error; then the platform owner finds all of
 * it in Console › Activity, with the filters, people and problems panels. A member cannot open it.
 *   node apps/web/scripts/e2e-activity.mjs        (E2E_BASE_URL, default http://localhost:3000)
 */
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import puppeteer from 'puppeteer-core';

const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:3000';
const ROOT = resolve(import.meta.dirname, '../../..');
const OUT = join(ROOT, '.screenshots/activity');
mkdirSync(OUT, { recursive: true });
const S = '/freedom-fun-demo';
const run = Date.now().toString(36).slice(-5);

const browser = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true, protocolTimeout: 120000 });
let failures = 0;
const check = (cond, msg) => { console.log(`${cond ? 'PASS' : 'FAIL'} ${msg}`); if (!cond) failures++; };
const errors = [];

async function open(ctx) {
  const page = await ctx.newPage();
  await page.setViewport({ width: 1440, height: 1000 });
  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
  page.on('pageerror', (e) => { if (!/e2e (browser error|unhandled rejection)/.test(e.message)) errors.push(`${page.url()} :: ${e.message}`); });
  return page;
}
const go = (page, path) => page.goto(`${BASE}${path}`, { waitUntil: 'networkidle2' });
const text = (page) => page.evaluate(() => document.body.innerText);
async function click(page, label, selector = 'button, a, [role="radio"], [role="tab"]') {
  await page.waitForFunction((l, s) => [...document.querySelectorAll(s)].some((e) => e.innerText?.trim().startsWith(l) && e.offsetParent && !e.disabled), { timeout: 20000 }, label, selector);
  await page.evaluate((l, s) => {
    const el = [...document.querySelectorAll(s)].find((e) => e.innerText?.trim().startsWith(l) && e.offsetParent && !e.disabled);
    el.scrollIntoView({ block: 'center' });
    el.click();
  }, label, selector);
}
async function setValue(page, selector, value) {
  await page.waitForSelector(selector, { visible: true });
  await page.evaluate((s, v) => {
    const el = document.querySelector(s);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, String(v));
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }, selector, value);
}
async function signIn(page, email, password = 'Tentpole-2026!') {
  await go(page, '/sign-in');
  await page.type('#si-email', email);
  await page.keyboard.press('Enter');
  await page.waitForSelector('#si-pass', { visible: true });
  await page.type('#si-pass', password);
  await page.keyboard.press('Enter');
  await page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 20000 }).catch(() => {});
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

try {
  // --- A workspace owner works (and stumbles) -------------------------------------------------------
  const ownerCtx = await browser.createBrowserContext();
  const page = await open(ownerCtx);
  await signIn(page, 'jordan@demo.tentpole.test', 'wrong-password-123');
  check((await text(page)).match(/invalid|incorrect|wrong|not match/i) != null, 'a wrong password is refused');
  await page.type('#si-pass', '');
  await page.evaluate(() => { const p = document.querySelector('#si-pass'); if (p) { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(p, ''); p.dispatchEvent(new Event('input', { bubbles: true })); } });
  await page.type('#si-pass', 'Tentpole-2026!');
  await page.keyboard.press('Enter');
  await page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 20000 }).catch(() => {});
  await go(page, S);
  check(page.url().includes(S), 'the owner is in the workspace');
  await go(page, `${S}/orders`);
  await go(page, `${S}/products/new`);
  // An invalid save first (no name), then a real one.
  await click(page, 'Add product');
  await sleep(1500);
  await setValue(page, '#p-name', `QA Activity House ${run}`);
  await setValue(page, '#p-sku', `QA-ACT-${run}`.toUpperCase());
  await click(page, 'Pricing', '[role="tab"]');
  await setValue(page, '[aria-label="Concierge base price"]', '149');
  await click(page, 'Add product');
  await page.waitForFunction(() => /\/products\/[0-9a-f-]{36}/.test(location.pathname), { timeout: 20000 });
  check(true, 'product saved');
  // Archive it again so the demo catalog stays clean (also a success toast).
  await click(page, 'Details', '[role="tab"]');
  await click(page, 'Archived', '[role="radio"]');
  await page.waitForFunction(() => [...document.querySelectorAll('[role="status"]')].some((e) => e.innerText.includes('Archived')), { timeout: 15000 }).catch(() => {});
  // A browser error the person never sees.
  // (An exception thrown from puppeteer's own script reaches the page as a cross-origin "Script error.",
  // which the tracker ignores on purpose; dispatch it as the app's own script would.)
  await page.evaluate(() => {
    window.dispatchEvent(new ErrorEvent('error', { message: 'e2e browser error: x is undefined', filename: `${location.origin}/_next/static/chunks/app.js`, lineno: 12, colno: 3 }));
    window.dispatchEvent(new PromiseRejectionEvent('unhandledrejection', { promise: Promise.resolve(), reason: new Error('e2e unhandled rejection') }));
  });
  // Someone actually using the page for a while.
  for (let i = 0; i < 9; i++) {
    await page.mouse.move(300 + i * 40, 300 + i * 20);
    await sleep(900);
  }
  // Things that happen by themselves: the connection drops and returns, the tab goes to the background.
  await page.evaluate(() => {
    window.dispatchEvent(new Event('offline'));
    window.dispatchEvent(new Event('online'));
  });
  const other = await ownerCtx.newPage();
  await other.bringToFront();
  await sleep(1500);
  await other.close();
  await page.bringToFront();
  await sleep(6500); // one flush interval
  await go(page, `${S}/customers`);
  await sleep(1000);
  // A member must not reach the console.
  const res = await page.goto(`${BASE}/console/activity`, { waitUntil: 'networkidle2' });
  check(res.status() === 404 || (await text(page)).includes('Page not found') || !page.url().includes('/console'), 'a workspace owner cannot open Console › Activity');
  await page.close(); // pagehide flushes the last events
  await sleep(2500);

  // --- The platform owner looks ---------------------------------------------------------------------
  const adminCtx = await browser.createBrowserContext();
  const admin = await open(adminCtx);
  await signIn(admin, 'owner@demo.tentpole.test');
  await go(admin, '/console/activity');
  let t = await text(admin);
  check(t.includes('Activity') && t.includes('Freedom Fun'), 'Console › Activity lists organizations');
  check(/Problems/.test(t), 'platform totals show problems');
  await admin.screenshot({ path: join(OUT, '01-orgs.png'), fullPage: false });
  await admin.evaluate(() => [...document.querySelectorAll('a[href^="/console/activity/"]')].find((a) => a.innerText.includes('Freedom Fun'))?.click());
  await admin.waitForFunction(() => /\/console\/activity\/[0-9a-f-]{36}/.test(location.pathname), { timeout: 20000 });
  t = await text(admin);
  check(t.includes('Signed in with password'), 'timeline: successful sign-in');
  check(t.includes('Sign-in failed'), 'timeline: failed sign-in is tied to the person');
  check(/Opened .*Orders|Opened Orders/.test(t), 'timeline: pages opened');
  check(t.includes('Clicked "Add product"'), 'timeline: clicks with their label');
  check(t.includes('Save product'), 'timeline: the server action by name');
  check(t.includes('Saw a success message') || t.includes('Saw a message'), 'timeline: messages shown on screen');
  check(t.includes('e2e browser error: x is undefined'), 'timeline: browser errors');
  check(t.includes('e2e unhandled rejection'), 'timeline: unhandled promise rejections');
  check(/Active on /.test(t), 'timeline: active time on a page');
  check(/Problems[\s\S]*Sign-in failed/.test(t), 'problems panel groups the failed sign-in');
  check(/People[\s\S]*Jordan/i.test(t), 'people panel lists the owner');
  await admin.screenshot({ path: join(OUT, '02-org.png'), fullPage: false });

  check(!/Went offline|Back online/.test(t), 'timeline: connection drops are not logged');
  check(!/Switched away from page|Left page/.test(t), 'timeline: tab switches are not logged');
  check(/Active time/i.test(t), 'the Active time total is shown');

  // Details open on click.
  await admin.evaluate(() => [...document.querySelectorAll('details summary')].find((s) => s.innerText.includes('Save product'))?.click());
  t = await text(admin);
  check(t.includes('Request id') && t.includes('Browser'), 'an event opens to its details (request id, browser)');
  await admin.screenshot({ path: join(OUT, '03-details.png'), fullPage: false });

  // Filters.
  await click(admin, 'Problems only', 'a');
  await admin.waitForFunction(() => location.search.includes('issues=1'), { timeout: 15000 });
  t = await text(admin);
  const problemRows = await admin.$$eval('details summary:has(time)', (s) => s.map((x) => x.innerText));
  check(problemRows.length > 0 && problemRows.every((r) => /Failed|Error/.test(r)), 'Problems only shows only failed and error rows');
  await click(admin, 'Everything', 'a');
  await admin.waitForFunction(() => !location.search.includes('issues=1'), { timeout: 15000 });
  await click(admin, 'Actions', 'a');
  await admin.waitForFunction(() => location.search.includes('kind=actions'), { timeout: 15000 });
  const actionRows = await admin.$$eval('details summary:has(time)', (s) => s.map((x) => x.innerText));
  check(actionRows.length > 0 && actionRows.every((r) => r.includes('Action')), 'the Actions filter shows only actions');
  await click(admin, 'Everything', 'a');
  await admin.goto(`${admin.url().split('?')[0]}?q=${encodeURIComponent('e2e browser error')}`, { waitUntil: 'networkidle2' });
  const found = await admin.$$eval('details summary:has(time)', (s) => s.map((x) => x.innerText));
  check(found.length >= 1 && found.every((r) => r.includes('e2e browser error')), 'search finds the browser error');
  await admin.goto(admin.url().split('?')[0], { waitUntil: 'networkidle2' });
  await admin.evaluate(() => [...document.querySelectorAll('aside a')].find((a) => /Jordan/i.test(a.innerText))?.click());
  await admin.waitForFunction(() => location.search.includes('user='), { timeout: 15000 });
  t = await text(admin);
  check(/Jordan.* in Freedom Fun/i.test(t), 'a person filter shows only what that person did');
  await admin.screenshot({ path: join(OUT, '04-person.png'), fullPage: false });

  // Phone width: no horizontal scroll.
  await admin.setViewport({ width: 390, height: 900 });
  await admin.reload({ waitUntil: 'networkidle2' });
  const overflow = await admin.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check(overflow <= 1, `no sideways scroll on a phone (${overflow}px)`);
  await admin.screenshot({ path: join(OUT, '05-phone.png'), fullPage: false });
} catch (e) {
  console.error(e);
  failures++;
} finally {
  check(errors.length === 0, `no unexpected browser errors${errors.length ? `: ${errors.join(' | ')}` : ''}`);
  await browser.close();
  console.log(failures ? `\n${failures} check(s) failed` : '\nAll activity checks passed');
  process.exit(failures ? 1 : 0);
}
