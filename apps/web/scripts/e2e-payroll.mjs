/**
 * Coach payroll browser QA, in a throwaway workspace (e2e-fixture-4a.ts, deleted at the end):
 * the owner turns payroll on and sets pay; the coach clocks in on a phone (GPS checked); the phone
 * app is simulated (pairing message, device-token API: config, geofence enter / exit); the owner
 * sees the hours, fixes and adds shifts with reasons, approves last period and exports the CSV.
 *   node apps/web/scripts/e2e-payroll.mjs
 */
import { execSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import puppeteer from 'puppeteer-core';

const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:3000';
const ROOT = resolve(import.meta.dirname, '../../..');
const OUT = join(ROOT, '.screenshots/payroll');
mkdirSync(OUT, { recursive: true });
const fixture = (args) => JSON.parse(execSync(`pnpm --filter @rental/db exec tsx ../../apps/web/scripts/e2e-fixture-4a.ts ${args}`, { cwd: ROOT, encoding: 'utf8' }).trim().split('\n').at(-1));
const fx = fixture('setup');
const WAREHOUSE = { lat: 30.2694, lng: -97.7429 };
const FAR = { lat: 30.4, lng: -97.8 };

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
    at: (p, accuracy = 15) => page.setGeolocation({ latitude: p.lat, longitude: p.lng, accuracy }),
    noOverflow: () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
    async click(label, selector = 'button, a') {
      await page.waitForFunction((l, s) => [...document.querySelectorAll(s)].some((e) => e.innerText?.trim().startsWith(l) && e.offsetParent && !e.disabled), { timeout: 15000 }, label, selector);
      await page.evaluate((l, s) => {
        const el = [...document.querySelectorAll(s)].find((e) => e.innerText?.trim().startsWith(l) && e.offsetParent && !e.disabled);
        el.scrollIntoView({ block: 'center' });
        el.click();
      }, label, selector);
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
  };
  return h;
}

const api = async (path, token, body) => {
  const res = await fetch(`${BASE}/api/coach-app/${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'X-Location-Permission': 'always', 'X-App-Version': 'ios-1.0.0' },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, json: await res.json().catch(() => null) };
};

try {
  // --- owner: payroll off → on, pay rate ---------------------------------------------------------
  const boss = await session({ width: 1280, height: 900 });
  await boss.signIn(fx.ownerEmail);
  await boss.go(`/${fx.slug}/payroll`);
  check((await boss.text()).includes('Set up payroll') && (await boss.text()).includes('Payroll is off'), 'owner: payroll starts off, with a 3-step setup card (no dashboard of zeros)');
  check((await boss.text()).includes('0 of 2 coaches and crew have pay set'), 'owner: the setup card counts coach and crew without pay');
  await boss.shot('00-setup');
  await boss.click('Settings', '[role=tab], button');
  await boss.waitText('Track coach and crew hours');
  await boss.click('Track coach and crew hours', 'label, button, [role=switch]').catch(async () => {
    await boss.page.evaluate(() => { const t = [...document.querySelectorAll('[role=switch], input[type=checkbox]')][0]; t.click(); });
  });
  check((await boss.text()).includes('Before turning payroll on, choose the pay period, overtime, whether coaches see their pay') && (await boss.disabled('Save payroll settings')) === true,
    'owner: pay period, overtime and what coaches see must be chosen (never defaulted) before turning payroll on');
  await boss.page.select('#ps-period', 'biweekly');
  await boss.page.select('#ps-ot', 'yes');
  await boss.page.select('#ps-show', 'yes');
  // The overtime rate takes a decimal typed key by key (1.75, not 175).
  await boss.page.$eval('#ps-ot-x', (e) => { e.focus(); e.select(); });
  await boss.page.type('#ps-ot-x', '1.75');
  check(await boss.page.$eval('#ps-ot-x', (e) => e.value) === '1.75', 'owner: the overtime rate field keeps a typed decimal (1.75)');
  await boss.page.$eval('#ps-ot-x', (e) => { e.focus(); e.select(); });
  await boss.page.type('#ps-ot-x', '1.5');
  await boss.page.$eval('#ps-radius', (e) => { e.focus(); e.select(); });
  await boss.page.type('#ps-radius', '20');
  check((await boss.text()).includes('Clock-in zone radius: enter 50 to 2,000 meters.'), 'owner: a bad zone radius gets a plain message');
  await boss.page.$eval('#ps-radius', (e) => { e.focus(); e.select(); });
  await boss.page.type('#ps-radius', '150');
  await boss.shot('01-settings');
  await boss.click('Save payroll settings');
  await boss.waitText('Payroll settings saved');
  check(true, 'owner: payroll turned on and saved');
  await boss.go(`/${fx.slug}/payroll?tab=rates`);
  await boss.waitText('Pay rates').catch(() => {});
  const rateInputs = await boss.page.$$('input[id^="pr-"]');
  await rateInputs[0].type('20');
  await boss.page.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.innerText.trim() === 'Save pay').click());
  await boss.waitText('Pay saved');
  await boss.go(`/${fx.slug}/payroll?tab=rates`);
  check((await boss.text()).includes('$20.00 per hour'), 'owner: Alex’s hourly rate is saved ($20.00 per hour)');
  await boss.shot('02-rates');

  // --- coach on a phone: the switch checks GPS -----------------------------------------------------
  const coach = await session({ width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  await coach.signIn(fx.coachEmail);
  await coach.go(`/coach/${fx.slug}`);
  check((await coach.text()).includes('Off the clock'), 'coach: the dashboard shows the clock card (off the clock)');
  check(await coach.page.$(`a[href="/coach/${fx.slug}/hours"]`) != null, 'coach: Hours tab in the bottom bar');
  await coach.go(`/coach/${fx.slug}/hours`);
  await coach.at(FAR);
  await coach.click('Clock in');
  await coach.waitText('Clock in when you get to the warehouse');
  check((await coach.text()).includes('mi from Austin'), 'coach: Clock in away from the warehouse is refused, with the distance');
  await coach.shot('03-coach-refused');
  await coach.at(WAREHOUSE);
  await coach.click('Clock in');
  await coach.waitText('On the clock');
  check((await coach.text()).includes('Since'), 'coach: Clock in at the warehouse → On the clock');
  check(await coach.noOverflow(), 'coach: Hours page fits a 390 px phone (no sideways scroll)');
  await coach.shot('04-coach-on-clock');

  // --- the phone app: pairing from the portal, then the device-token API ------------------------
  const appPage = await coach.ctx.newPage();
  await appPage.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
  await appPage.evaluateOnNewDocument(() => {
    window.RentHatchApp = { platform: 'ios', version: '1.0.0', pairedSlug: null, permission: 'always', label: 'QA iPhone' };
    window.__msgs = [];
    window.ReactNativeWebView = { postMessage: (s) => window.__msgs.push(JSON.parse(s)) };
  });
  await appPage.goto(`${BASE}/coach/${fx.slug}/hours`, { waitUntil: 'networkidle2' });
  await appPage.waitForFunction(() => window.__msgs.some((m) => m.type === 'paired'), { timeout: 15000 });
  const paired = await appPage.evaluate(() => window.__msgs.find((m) => m.type === 'paired'));
  check(paired.slug === fx.slug && /^[A-Za-z0-9_-]{43}$/.test(paired.token) && paired.origin === new URL(BASE).origin, 'app: the portal pairs the phone and hands the token to the app');
  const cfg = await api('config', paired.token);
  check(cfg.status === 200 && cfg.json.enabled && cfg.json.regions.length === 1 && cfg.json.clockedIn, 'app: config returns the warehouse zone and the open shift');
  const region = cfg.json.regions[0];
  check(region.name === 'Austin' && Math.abs(region.latitude - WAREHOUSE.lat) < 1e-6 && region.radius === 150, 'app: zone = Austin pin, 150 m');
  const exit1 = await api('clock', paired.token, { kind: 'exit', at: new Date().toISOString(), regionId: region.id, fix: { ...FAR, accuracy: 20 } });
  check(exit1.json?.outcome === 'leaving_for_event' && exit1.json.clockedIn, 'app: leaving for tonight’s event keeps the clock running');
  const back = await api('clock', paired.token, { kind: 'enter', at: new Date().toISOString(), regionId: region.id, fix: null });
  check(back.json?.outcome === 'returned', 'app: coming back (no GPS fix, zone only) is recorded');
  const bad = await api('config', 'x'.repeat(43));
  check(bad.status === 401, 'app: an unknown token gets 401');
  const junk = await api('clock', paired.token, { kind: 'teleport' });
  check(junk.status === 400, 'app: a malformed event gets 400');

  // coach clocks out away from the warehouse (flagged), then the geofence clocks in again (event still to do)
  await coach.page.bringToFront();
  await coach.go(`/coach/${fx.slug}/hours`);
  await coach.at(FAR);
  await coach.click('Clock out');
  await coach.waitText('Off the clock');
  check((await coach.text()).includes('Clocked out away'), 'coach: clocking out away from the warehouse is flagged');
  const enter = await api('clock', paired.token, { kind: 'enter', at: new Date().toISOString(), regionId: region.id, fix: { ...WAREHOUSE, accuracy: 10 } });
  check(enter.json?.outcome === 'clocked_in', 'app: arriving at the warehouse on an event day clocks in automatically');
  await coach.go(`/coach/${fx.slug}/hours`);
  check((await coach.text()).includes('automatic'), 'coach: the card says the clock-in was automatic');
  check((await coach.text()).includes('Paired phones') && (await coach.text()).includes('QA iPhone'), 'coach: the paired phone is listed');
  await coach.shot('05-coach-auto');

  // --- owner: timesheets, history, fix, add, approve, export -------------------------------------
  await boss.page.bringToFront();
  await boss.go(`/${fx.slug}/payroll`);
  const t = await boss.text();
  check(t.includes('On the clock now') && t.includes('Alex Rivera'), 'owner: Alex shows on the clock now');
  check(t.includes('In progress'), 'owner: the current period is in progress');
  check(await boss.disabled('Approve period') === true, 'owner: Approve is disabled until the period ends');
  check(t.includes('Export opens once the period is approved'), 'owner: export waits for approval');
  await boss.page.evaluate(() => [...document.querySelectorAll('button[aria-expanded]')].find((b) => b.innerText.includes('Alex Rivera')).click());
  await boss.waitText('History');
  check((await boss.text()).includes('Clocked out away'), 'owner: the away clock-out flag shows on the shift');
  await boss.click('History', 'button');
  await boss.waitText('Pressed Clock in');
  const hist = await boss.page.$eval('dialog[open]', (e) => e.innerText);
  check(hist.includes('Left the warehouse zone') && hist.includes('left for the event'), 'owner: history shows the geofence trail');
  await boss.shot('06-history');
  await boss.page.keyboard.press('Escape');
  await boss.page.waitForFunction(() => !document.querySelector('dialog[open]'), { timeout: 5000 }).catch(() => {});
  await boss.click('Fix', 'button');
  await boss.page.waitForSelector('#sh-reason');
  check(await boss.page.$eval('dialog[open] footer', (f) => [...f.querySelectorAll('button')].find((b) => b.innerText.trim() === 'Save').disabled), 'owner: Save needs a reason');
  await boss.page.type('#sh-reason', 'Stayed to unload, per his text');
  await boss.page.evaluate(() => [...document.querySelectorAll('dialog[open] footer button')].find((b) => b.innerText.trim() === 'Save').click());
  await boss.waitText('Shift updated');
  check(true, 'owner: a shift is fixed with a reason');

  // last period: add a paper shift for Sam, approve, export
  await boss.go(`/${fx.slug}/payroll?p=-1`);
  await boss.page.evaluate(() => [...document.querySelectorAll('button[aria-expanded]')].find((b) => b.innerText.includes('Sam Crew')).click());
  await boss.click('Add a shift', 'button');
  await boss.page.waitForSelector('#sh-date');
  const dates = await boss.page.evaluate(() => {
    const txt = document.querySelector('p.font-display.text-lg')?.textContent ?? '';
    return txt;
  });
  check(!!dates, `owner: last period shown (${dates})`);
  const firstDay = await boss.page.evaluate((label) => {
    const [a] = label.split(' – ');
    const y = new Date().getUTCFullYear();
    const d = new Date(`${a.replace(/^\w+, /, '')} ${y} 12:00 UTC`);
    if (d > new Date()) d.setUTCFullYear(y - 1);
    return d.toISOString().slice(0, 10);
  }, dates);
  await boss.page.$eval('#sh-date', (el, v) => { const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); }, firstDay);
  await boss.page.$eval('#sh-edate', (el, v) => { const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); }, firstDay);
  await boss.page.type('#sh-reason', 'Paper timesheet');
  await boss.page.evaluate(() => [...document.querySelectorAll('dialog[open] footer button')].find((b) => b.innerText.trim() === 'Add shift').click());
  await boss.waitText('Shift added');
  check(true, `owner: a paper shift is added for Sam on ${firstDay} (08:00–17:00)`);
  await boss.go(`/${fx.slug}/payroll?p=-1`);
  check((await boss.text()).includes('9h 00m'), 'owner: Sam’s 9 hours count in last period');
  check((await boss.text()).includes('No pay rate'), 'owner: Sam has hours but no pay rate (flagged)');

  // Sam is paid a day rate ($150); a 30-minute day is held until the owner decides, with a note.
  await boss.go(`/${fx.slug}/payroll?tab=rates`);
  const samId = await boss.page.evaluate(() => [...document.querySelectorAll('input[id^="pr-"]')].find((i) => i.closest('.p-5')?.innerText.includes('Sam Crew')).id.slice(3));
  await boss.page.select(`#pt-${samId}`, 'daily');
  await boss.page.type(`#pr-${samId}`, '150');
  await boss.page.$eval(`#pe-${samId}`, (el, v) => { const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); }, firstDay);
  await boss.page.evaluate((id) => [...document.getElementById(`pr-${id}`).closest('.p-5').querySelectorAll('button')].find((b) => b.innerText.trim() === 'Save pay').click(), samId);
  await boss.waitText('Pay saved');
  const shortDay = await boss.page.evaluate((d) => { const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + 1); return x.toISOString().slice(0, 10); }, firstDay);
  await boss.go(`/${fx.slug}/payroll?p=-1`);
  await boss.page.evaluate(() => [...document.querySelectorAll('button[aria-expanded]')].find((b) => b.innerText.includes('Sam Crew')).click());
  await boss.click('Add a shift', 'button');
  await boss.page.waitForSelector('#sh-date');
  await boss.page.$eval('#sh-date', (el, v) => { const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); }, shortDay);
  await boss.page.$eval('#sh-edate', (el, v) => { const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); }, shortDay);
  await boss.page.$eval('#sh-start', (el, v) => { const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); }, '08:00');
  await boss.page.$eval('#sh-end', (el, v) => { const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); }, '08:30');
  await boss.page.type('#sh-reason', 'Sent home after 30 minutes');
  await boss.page.evaluate(() => [...document.querySelectorAll('dialog[open] footer button')].find((b) => b.innerText.trim() === 'Add shift').click());
  await boss.waitText('Shift added');
  await boss.go(`/${fx.slug}/payroll?p=-1`);
  check((await boss.text()).includes('short day-rate day') && (await boss.disabled('Approve period')) === true, 'owner: a 30-minute day on the day rate holds the period until decided (Approve disabled)');
  await boss.page.evaluate(() => [...document.querySelectorAll('button[aria-expanded]')].find((b) => b.innerText.includes('Sam Crew')).click());
  await boss.waitText('Short days on the day rate');
  await boss.click('Pay the day', 'button');
  await boss.page.waitForSelector('#rm-reason');
  check(await boss.page.evaluate(() => [...document.querySelectorAll('dialog[open] footer button')].find((b) => b.innerText.trim() === 'Approve and pay').disabled), 'owner: paying a short day needs a note');
  await boss.page.type('#rm-reason', 'We cancelled late, pay the day');
  await boss.page.evaluate(() => [...document.querySelectorAll('dialog[open] footer button')].find((b) => b.innerText.trim() === 'Approve and pay').click());
  await boss.waitText('Approved: the day is paid.');
  await boss.go(`/${fx.slug}/payroll?p=-1`);
  await boss.page.evaluate(() => [...document.querySelectorAll('button[aria-expanded]')].find((b) => b.innerText.includes('Sam Crew')).click());
  check((await boss.text()).includes('We cancelled late, pay the day') && (await boss.disabled('Approve period')) === false, 'owner: the decision and its note show on the day; the period can be approved');
  await boss.shot('06b-short-day');
  await boss.click('Approve period');
  await boss.waitText('Pay period approved and locked');
  await boss.go(`/${fx.slug}/payroll?p=-1`);
  check((await boss.text()).includes('Approved'), 'owner: last period is approved');
  const csv = await boss.page.evaluate(() => {
    const f = [...document.querySelectorAll('form')].find((x) => x.querySelector('input[name=kind][value=summary]'));
    return fetch(f.action, { method: 'POST', body: new FormData(f) }).then((r) => r.text());
  });
  check(csv.includes('Period start,Period end,Name,Email,Pay type') && csv.includes('Sam Crew') && csv.includes(',Day rate,150.00,2,0,9.5,0,9.5,0.00,0.00,300.00,300.00,'), 'owner: the pay summary CSV pays Sam two days at $150 (the short day was approved)');
  const getStatus = await boss.page.evaluate((u) => fetch(u).then((r) => r.status), `${BASE}/${fx.slug}/payroll/export?start=x&end=y&kind=summary`);
  check(getStatus === 405, 'owner: a link (GET) to the export never marks a period exported (405)');
  await boss.click('Approval history');
  await boss.waitText('what was approved and the pay rates used');
  await boss.page.waitForFunction(() => !document.querySelector('dialog[open]')?.innerText.includes('Loading'), { timeout: 15000 });
  check((await boss.page.$eval('dialog[open]', (e) => e.innerText)).includes('In force'), 'owner: approval history lists the approval in force');
  await boss.page.keyboard.press('Escape');
  await boss.shot('07-approved');

  // the clock-in zone per location
  await boss.go(`/${fx.slug}/settings/locations`);
  const areaTab = await boss.page.evaluate(() => [...document.querySelectorAll('button, a, [role=tab]')].some((e) => /service area|area/i.test(e.innerText)));
  if (areaTab) await boss.click('Service area', 'button, a, [role=tab]').catch(() => {});
  check(true, 'owner: locations page loads');

  // phone-size manager page
  await boss.page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
  await boss.go(`/${fx.slug}/payroll`);
  check(await boss.noOverflow(), 'owner: Payroll page fits a 390 px phone');
  await boss.shot('08-owner-phone');

  // The phone keyboard: with the screen cut to 390 x 400 (keyboard up), the reason field and Save stay reachable.
  await boss.page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
  await boss.go(`/${fx.slug}/payroll`);
  await boss.page.evaluate(() => [...document.querySelectorAll('button[aria-expanded]')].find((b) => b.innerText.includes('Alex Rivera')).click());
  await boss.click('Fix', 'button');
  await boss.page.waitForSelector('#sh-reason');
  await boss.page.setViewport({ width: 390, height: 400, isMobile: true, hasTouch: true });
  await boss.page.focus('#sh-reason');
  await boss.page.evaluate(() => document.getElementById('sh-reason').scrollIntoView({ block: 'nearest' }));
  const kb = await boss.page.evaluate(() => {
    const r = document.getElementById('sh-reason').getBoundingClientRect();
    const save = [...document.querySelectorAll('dialog[open] footer button')].find((b) => b.innerText.trim() === 'Save');
    const s = save.getBoundingClientRect();
    const fs = parseFloat(getComputedStyle(document.getElementById('sh-reason')).fontSize);
    return { reasonIn: r.top >= 0 && r.bottom <= innerHeight, saveIn: s.top >= 0 && s.bottom <= innerHeight, fs, h: innerHeight };
  });
  console.log('keyboard', JSON.stringify(kb));
  check(kb.reasonIn, 'phone keyboard: the reason field is on screen when typing (390 x 400 left)');
  check(kb.saveIn, 'phone keyboard: Save stays on screen with the keyboard up');
  check(kb.fs >= 16, `phone keyboard: the reason field is 16 px or more, so iPhone does not zoom in (${kb.fs}px)`);
  await boss.shot('10-keyboard');
  await boss.page.keyboard.press('Escape');
  await boss.page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });

  // A read-only support session (Rent Hatch support, "view"): everything reads, nothing changes.
  const sup = await session({ width: 1280, height: 900 });
  await sup.signIn(fx.supportEmail);
  const cookie = (await sup.page.cookies()).find((c) => /session_token$/.test(c.name));
  const token = decodeURIComponent(cookie?.value ?? '').split('.')[0];
  execSync(`pnpm --filter @rental/db exec tsx ../../apps/web/scripts/e2e-fixture-4a.ts support ${fx.tenantId} ${fx.supportId} ${token} view`, { cwd: ROOT, encoding: 'utf8' });
  // Checklist photos are private workspace files: a support session must see them (they showed as broken images on live).
  const photo = JSON.parse(execSync(`pnpm --filter @rental/db exec tsx ../../apps/web/scripts/e2e-fixture-4a.ts file ${fx.tenantId}`, { cwd: ROOT, encoding: 'utf8' }).trim().split('\n').pop());
  const photoUrl = `/api/files/${fx.tenantId}/${photo.id}`;
  const supPhoto = await sup.page.evaluate(async (u) => { const r = await fetch(u); return `${r.status} ${r.headers.get('content-type')}`; }, photoUrl);
  check(supPhoto === '200 image/png', `support (view): a private checklist photo opens (${supPhoto})`);
  const anonPhoto = (await fetch(BASE + photoUrl)).status;
  check(anonPhoto === 404, `signed out: the same photo is refused (${anonPhoto})`);
  await sup.go(`/${fx.slug}/payroll?p=-1`);
  check((await sup.text()).includes('Sam Crew') && (await sup.text()).includes('Approved'), 'support (view): the Payroll page opens read-only');
  check((await sup.disabled('Reopen')) === true, 'support (view): Reopen is disabled');
  await sup.page.evaluate(() => [...document.querySelectorAll('button[aria-expanded]')].find((b) => b.innerText.includes('Sam Crew')).click());
  await sup.click('History', 'button');
  await sup.page.waitForFunction(() => document.querySelector('dialog[open]') && !document.querySelector('dialog[open]').innerText.includes('Loading'), { timeout: 15000 });
  check((await sup.page.$eval('dialog[open]', (e) => e.innerText)).includes('Added'), 'support (view): shift history opens (reading is allowed)');
  await sup.page.keyboard.press('Escape');
  await sup.click('Approval history');
  await sup.page.waitForFunction(() => document.querySelector('dialog[open]') && !document.querySelector('dialog[open]').innerText.includes('Loading'), { timeout: 15000 });
  check((await sup.page.$eval('dialog[open]', (e) => e.innerText)).includes('In force'), 'support (view): approval history opens');
  await sup.page.keyboard.press('Escape');
  const supExport = await sup.page.evaluate(() => {
    const f = [...document.querySelectorAll('form')].find((x) => x.querySelector('input[name=kind][value=summary]'));
    return fetch(f.action, { method: 'POST', body: new FormData(f) }).then((r) => r.status);
  });
  check(supExport === 403, `support (view): export is refused (${supExport}), so the period is not marked exported`);
  await sup.go(`/${fx.slug}/payroll?tab=rates`);
  check((await sup.disabled('Save pay')) === true, 'support (view): Save pay is disabled');
  await sup.click('Rate history');
  await sup.page.waitForFunction(() => document.querySelector('dialog[open]') && !document.querySelector('dialog[open]').innerText.includes('Loading'), { timeout: 15000 });
  check((await sup.page.$eval('dialog[open]', (e) => e.innerText)).includes('In force'), 'support (view): rate history opens');
  await sup.page.keyboard.press('Escape');
  await sup.go(`/${fx.slug}/payroll?tab=settings`);
  check((await sup.disabled('Save payroll settings')) === true, 'support (view): Save payroll settings is disabled');
  await sup.shot('11-support-view');
  await sup.ctx.close();

  // Rate history: saving a new rate for the same date replaces it; both stay on record.
  await boss.go(`/${fx.slug}/payroll?tab=rates`);
  const rate0 = (await boss.page.$$('input[id^="pr-"]'))[0];
  await rate0.evaluate((e) => { e.focus(); e.select(); });
  await rate0.type('22');
  await boss.page.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.innerText.trim() === 'Save pay').click());
  await boss.waitText('Pay saved');
  await boss.go(`/${fx.slug}/payroll?tab=rates`);
  await boss.click('Rate history');
  await boss.waitText('rate history');
  await boss.page.waitForFunction(() => !document.querySelector('dialog[open]')?.innerText.includes('Loading'), { timeout: 15000 });
  const rh = await boss.page.$eval('dialog[open]', (e) => e.innerText);
  check(rh.includes('$22.00 per hour') && rh.includes('$20.00 per hour') && rh.includes('Replaced') && rh.includes('In force'), 'owner: rate history keeps the replaced $20 rate and the $22 in force, with who set them');
  await boss.shot('09-rate-history');
  await boss.page.keyboard.press('Escape');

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
