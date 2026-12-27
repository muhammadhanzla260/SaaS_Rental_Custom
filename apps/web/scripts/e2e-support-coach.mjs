/**
 * Support sessions in the coach portal (production build), in a throwaway workspace (e2e-fixture-4a.ts, deleted at
 * the end): a platform admin opens the workspace, opens the coach portal, picks a coach and sees exactly their
 * portal. Fix mode saves a checklist for the coach (audited as platform support for that coach); en route, arrival,
 * payments on site, clocking in and account changes stay with the coach. Read-only mode saves nothing.
 *   E2E_BASE_URL=http://localhost:3311 node apps/web/scripts/e2e-support-coach.mjs
 */
import { execSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import puppeteer from 'puppeteer-core';

const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:3000';
const ROOT = resolve(import.meta.dirname, '../../..');
const OUT = join(ROOT, '.screenshots/support-coach');
mkdirSync(OUT, { recursive: true });
const fixtureRaw = (args) => execSync(`pnpm --filter @rental/db exec tsx ../../apps/web/scripts/e2e-fixture-4a.ts ${args}`, { cwd: ROOT, encoding: 'utf8' }).trim().split('\n').at(-1);
const fixture = (args) => JSON.parse(fixtureRaw(args));
const fx = fixture('setup');
const ALL_PRE = ['Vehicle fueled', 'Route planned', 'Event details reviewed', 'Uniform clean', 'Tools & supplies', 'Customer special requests', 'Marketing materials'];

const browser = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true, protocolTimeout: 120000 });
let failures = 0;
const errors = [];
const check = (cond, msg) => { console.log(`${cond ? 'PASS' : 'FAIL'} ${msg}`); if (!cond) failures++; };

async function session(viewport) {
  const ctx = await browser.createBrowserContext();
  await ctx.overridePermissions(BASE, ['geolocation']);
  const page = await ctx.newPage();
  await page.setViewport(viewport);
  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
  page.on('pageerror', (e) => errors.push(`${page.url()} :: ${e.message}`));
  const h = {
    page, ctx,
    text: () => page.evaluate(() => document.body.innerText),
    go: (path) => page.goto(`${BASE}${path}`, { waitUntil: 'networkidle2' }),
    waitText: (t, timeout = 20000) => page.waitForFunction((x) => document.body.innerText.includes(x), { timeout }, t),
    shot: (name) => page.screenshot({ path: join(OUT, `${name}.png`), fullPage: true }).catch(() => {}),
    noOverflow: () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
    async click(label, selector = 'button, a') {
      await page.waitForFunction((l, s) => [...document.querySelectorAll(s)].some((e) => e.innerText?.trim().startsWith(l) && e.offsetParent && !e.disabled), { timeout: 15000 }, label, selector);
      await page.evaluate((l, s) => {
        const el = [...document.querySelectorAll(s)].find((e) => e.innerText?.trim().startsWith(l) && e.offsetParent && !e.disabled);
        el.scrollIntoView({ block: 'center' });
        el.click();
      }, label, selector);
    },
    /** A picker row: its text has the avatar initials first, so match by "contains". */
    async pick(name) {
      await page.waitForFunction((n) => [...document.querySelectorAll('main button')].some((e) => e.innerText.includes(n) && !e.disabled), { timeout: 15000 }, name);
      await page.evaluate((n) => [...document.querySelectorAll('main button')].find((e) => e.innerText.includes(n) && !e.disabled).click(), name);
    },
    disabled: (label) => page.evaluate((l) => [...document.querySelectorAll('button')].find((e) => e.innerText?.trim().startsWith(l))?.disabled ?? null, label),
    async signIn(email) {
      await h.go('/sign-in');
      await page.type('#si-email', email);
      await page.keyboard.press('Enter');
      await page.waitForSelector('#si-pass', { visible: true });
      await page.type('#si-pass', fx.password);
      await page.keyboard.press('Enter');
      await page.waitForFunction(() => !location.pathname.startsWith('/sign-in'), { timeout: 20000 });
    },
    token: async () => decodeURIComponent((await page.cookies()).find((c) => /session_token$/.test(c.name))?.value ?? '').split('.')[0],
  };
  return h;
}
const audit = (action) => fixture(`audit ${fx.tenantId} ${action}`);

try {
  const base = `/coach/${fx.slug}`;
  // --- fix mode, on a phone-sized screen -------------------------------------------------------------
  const sup = await session({ width: 390, height: 844, isMobile: true, hasTouch: true });
  await sup.signIn(fx.supportEmail);
  fixture(`support ${fx.tenantId} ${fx.supportId} ${await sup.token()} fix`);
  await sup.go(`/${fx.slug}`);
  check((await sup.text()).includes('Open coach portal'), 'staff app: the support banner links to the coach portal');
  await sup.click('Open coach portal', 'a');
  await sup.page.waitForFunction((b) => location.pathname === b, { timeout: 20000 }, base);
  await sup.waitText("Open a coach's portal");
  let t = await sup.text();
  check(t.includes('Alex Rivera') && t.includes('Sam Crew') && !t.includes('QA Owner'), 'picker lists the coaches and crew only (not the owner)');
  check(t.includes('Support session') && t.includes('fix mode'), 'picker: the red support banner shows');
  check(await sup.noOverflow(), 'picker: no sideways scroll on a phone');
  await sup.shot('01-picker');

  await sup.pick('Alex Rivera');
  await sup.waitText('Alex', 20000);
  await sup.page.waitForFunction(() => /Good (morning|afternoon|evening), Alex/.test(document.body.innerText), { timeout: 20000 });
  t = await sup.text();
  check(t.includes('working as Alex Rivera'), 'banner: says who you are working as');
  check(t.includes('1 event today'), "dashboard: shows Alex's event today");
  await sup.shot('02-dashboard-as-alex');
  const opened = audit('platform.support_coach_opened');
  check(opened?.actor_type === 'platform' && opened?.changes?.coach === 'Alex Rivera', 'audit: "opened a coach\'s portal" names the coach, as platform support');

  await sup.go(`${base}/orders`);
  t = await sup.text();
  check(t.includes(fx.booked.number) && t.includes(fx.quote.number), "orders: Alex's booked order and quote are listed");

  await sup.go(`${base}/orders/${fx.booked.id}`);
  await sup.waitText(fx.booked.number);
  t = await sup.text();
  check(t.includes("stay with the coach's own phone"), 'order: says en route and arrival stay with the coach');
  check((await sup.disabled('Start En Route')) === true, 'order: Start En Route is disabled for support');
  check(!t.includes('Collect payment'), 'order: collecting a payment on site is hidden for support');
  // Save Pre-Departure for Alex.
  await sup.click('1. Pre-Departure', 'button');
  await sup.page.waitForSelector('dialog[open]', { visible: true });
  for (const x of ALL_PRE) await sup.click(x, 'dialog[open] button[aria-pressed]');
  const label = await sup.page.$eval('dialog[open] footer button', (b) => b.innerText.trim());
  await sup.click(label, 'dialog[open] footer button');
  await sup.page.waitForFunction(() => !document.querySelector('dialog[open]'), { timeout: 20000 });
  await sup.waitText('Saved · locked');
  check(true, 'fix mode: Pre-Departure saves for Alex (locked at 100%)');
  const saved = audit('coach.phase_saved');
  check(saved?.actor_type === 'platform' && saved?.actor_user_id === fx.supportId && saved?.changes?.onBehalfOfUserId, 'audit: the save is logged as platform support (the admin) on behalf of the coach');
  await sup.shot('03-order-as-alex');


  await sup.go(`${base}/account`);
  t = await sup.text();
  check(t.includes('Alex Rivera') && t.includes('Van 2'), "account: shows Alex's details");
  check(!t.includes('Change password') && !t.includes('Sign out'), 'account: password and sign out are hidden in support');
  await sup.shot('04-account-as-alex');

  // Switch coach → picker → Sam (crew can see but not tick).
  await sup.click('Switch coach', 'button');
  await sup.waitText("Open a coach's portal");
  check(audit('platform.support_coach_left')?.changes?.coach === 'Alex Rivera', 'audit: leaving Alex is logged');
  await sup.pick('Sam Crew');
  await sup.page.waitForFunction(() => /Good (morning|afternoon|evening), Sam/.test(document.body.innerText), { timeout: 20000 });
  check((await sup.text()).includes('working as Sam Crew'), 'switch coach: now working as Sam');

  // A forged cookie for another session does not count.
  await sup.page.setCookie({ name: 'rh-support-coach', value: `00000000-0000-0000-0000-000000000000.whoever`, url: BASE });
  await sup.go(base);
  check((await sup.text()).includes("Open a coach's portal"), 'a cookie from another support session is ignored (back to the picker)');

  await sup.click('End session', 'button');
  await sup.page.waitForFunction(() => location.pathname.startsWith('/console'), { timeout: 20000 });
  const after = await sup.page.goto(`${BASE}${base}`, { waitUntil: 'networkidle2' });
  check(after.status() === 404, `after End session the coach portal is closed again (${after.status()})`);
  await sup.ctx.close();

  // --- read-only mode --------------------------------------------------------------------------------
  const view = await session({ width: 390, height: 844, isMobile: true, hasTouch: true });
  await view.signIn(fx.supportEmail);
  fixture(`support ${fx.tenantId} ${fx.supportId} ${await view.token()} view`);
  await view.go(base);
  await view.pick('Alex Rivera');
  await view.page.waitForFunction(() => /Good (morning|afternoon|evening), Alex/.test(document.body.innerText), { timeout: 20000 });
  check((await view.text()).includes('read-only'), 'view mode: the banner says read-only');
  await view.go(`${base}/orders/${fx.booked.id}`);
  await view.waitText(fx.booked.number);
  await view.click('2. Load', 'button');
  await view.page.waitForSelector('dialog[open]', { visible: true });
  check(!(await view.page.$('dialog[open] footer button')) || (await view.disabled('Save')) !== false, 'view mode: the checklist cannot be saved');
  await view.shot('05-view-mode');
  await view.ctx.close();

  // --- the coach's own portal is unchanged ------------------------------------------------------------
  const coach = await session({ width: 390, height: 844, isMobile: true, hasTouch: true });
  await coach.signIn(fx.coachEmail);
  await coach.go(`${base}/orders/${fx.booked.id}`);
  await coach.waitText(fx.booked.number);
  t = await coach.text();
  check(!t.includes('Support session') && t.includes('Saved'), "the coach's own portal: no support banner, and the save support made is there");
  check(!t.includes("stay with the coach's own phone"), "the coach's own order page has no support note (en route stays theirs, once Load is saved)");
  await coach.go(`${base}/account`);
  check((await coach.text()).includes('Change password'), 'the coach still sees Change password');
  await coach.ctx.close();

  check(errors.length === 0, `no page errors${errors.length ? `: ${errors.join(' | ')}` : ''}`);
} catch (e) {
  failures++;
  console.log(`FAIL crashed: ${e.message}`);
} finally {
  await browser.close();
  fixture(`teardown ${fx.tenantId}`);
}
console.log(failures ? `\n${failures} FAILED` : '\nALL PASSED');
process.exit(failures ? 1 : 0);
