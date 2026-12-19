/**
 * Support sessions, end to end (production build): the platform owner opens a workspace they are not a member of.
 * Read-only: the banner says so and nothing can be saved. Open to fix: they work as an Admin, a settings change
 * saves, and the workspace's own activity log shows it as Platform support.
 *   E2E_BASE_URL=http://localhost:3311 E2E_ORG_NAME="Act B" E2E_ORG_SLUG=act-b-xxxx node apps/web/scripts/e2e-support-fix.mjs
 */
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import puppeteer from 'puppeteer-core';

const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:3000';
const NAME = process.env.E2E_ORG_NAME;
const SLUG = process.env.E2E_ORG_SLUG;
if (!NAME || !SLUG) throw new Error('Set E2E_ORG_NAME and E2E_ORG_SLUG to a workspace the platform owner is not a member of.');
const ROOT = resolve(import.meta.dirname, '../../..');
const OUT = join(ROOT, '.screenshots/support-fix');
mkdirSync(OUT, { recursive: true });
const run = Date.now().toString(36).slice(-5);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true, protocolTimeout: 120000 });
let failures = 0;
const check = (cond, msg) => { console.log(`${cond ? 'PASS' : 'FAIL'} ${msg}`); if (!cond) failures++; };
const go = async (page, path) => { await page.goto(`${BASE}${path}`, { waitUntil: 'domcontentloaded' }); await sleep(1500); };
const text = (page) => page.evaluate(() => document.body.innerText);

async function click(page, label, selector = 'button, a') {
  await page.waitForFunction((l, s) => [...document.querySelectorAll(s)].some((e) => e.innerText?.trim().startsWith(l) && e.offsetParent && !e.disabled), { timeout: 20000 }, label, selector);
  await page.evaluate((l, s) => {
    const el = [...document.querySelectorAll(s)].find((e) => e.innerText?.trim().startsWith(l) && e.offsetParent && !e.disabled);
    el.scrollIntoView({ block: 'center' });
    el.click();
  }, label, selector);
}
async function setText(page, selector, value) {
  await page.waitForSelector(selector, { visible: true });
  await page.evaluate((s, v) => {
    const el = document.querySelector(s);
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, v);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }, selector, value);
}
async function openSupport(page, mode) {
  await go(page, '/console');
  const btn = `button[aria-label="Open ${NAME} for support"]`;
  await page.waitForSelector(btn, { timeout: 20000 });
  await page.click(btn);
  await setText(page, '#sup-reason', `e2e ${mode} ${run}`);
  await click(page, mode === 'fix' ? 'Open to fix' : 'Open read-only');
  await page.waitForFunction((s) => location.pathname.startsWith(`/${s}`), { timeout: 20000 }, SLUG);
  await page.waitForNetworkIdle({ idleTime: 500 }).catch(() => {});
}

try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 1000 });
  page.on('dialog', (d) => d.accept().catch(() => {}));
  await go(page, '/sign-in');
  await page.type('#si-email', 'owner@demo.tentpole.test');
  await page.keyboard.press('Enter');
  await page.waitForSelector('#si-pass', { visible: true });
  await page.type('#si-pass', 'Tentpole-2026!');
  await page.keyboard.press('Enter');
  await page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 20000 }).catch(() => {});

  // --- Read-only ----------------------------------------------------------------------------------------------
  await openSupport(page, 'view');
  check(/Support session · read-only/.test(await text(page)), 'view: banner says read-only');
  await go(page, `/${SLUG}/settings/workspace`);
  await setText(page, '#ws-footer', `view try ${run}`);
  await sleep(400);
  const canSave = await page.evaluate(() => [...document.querySelectorAll('button')].some((b) => b.innerText.trim().startsWith('Save changes') && b.offsetParent && !b.disabled));
  if (canSave) {
    await click(page, 'Save changes');
    await sleep(1500);
  }
  await go(page, `/${SLUG}/settings/workspace`);
  check(!(await page.$eval('#ws-footer', (e) => e.value)).includes(`view try ${run}`), 'view: the change was not saved');
  await page.screenshot({ path: join(OUT, '1-view.png') });

  // --- Open to fix --------------------------------------------------------------------------------------------
  await openSupport(page, 'fix');
  check(/fix mode: you work as an Admin/.test(await text(page)), 'fix: banner says fix mode');
  await go(page, `/${SLUG}/settings/workspace`);
  await setText(page, '#ws-footer', `fixed by support ${run}`);
  await click(page, 'Save changes');
  await sleep(2000);
  await go(page, `/${SLUG}/settings/workspace`);
  check((await page.$eval('#ws-footer', (e) => e.value)).includes(`fixed by support ${run}`), 'fix: the change saved');
  await page.screenshot({ path: join(OUT, '2-fix-saved.png') });

  await go(page, `/${SLUG}/settings/activity`);
  const log = await text(page);
  check(/Platform support/.test(log), "fix: the workspace's activity log shows Platform support");
  check(/opened a support session to make changes/.test(log), 'fix: the log shows the fix session was opened');
  await page.screenshot({ path: join(OUT, '3-activity.png'), fullPage: true });

  await click(page, 'End');
  await sleep(1500);
  await go(page, `/${SLUG}/settings/workspace`);
  check(!/Support session/.test(await text(page)), 'after End: the workspace is no longer open');
} catch (e) {
  console.log('FAIL', e.message);
  failures++;
} finally {
  await browser.close();
}
console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
