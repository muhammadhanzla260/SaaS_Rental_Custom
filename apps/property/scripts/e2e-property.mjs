/**
 * Property money flow in a real browser: bank accounts, a home, a tenant, rent billed and paid by check,
 * fee moved, owner bank account verified by a second person, payout prepared and approved by two people.
 * Needs the property app started and pnpm seed:property on the LOCAL property database. The owner database is used
 * once, to skip the 72-hour wait after verification.
 *
 *   E2E_BASE_URL=http://localhost:3002 node apps/property/scripts/e2e-property.mjs
 */
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import puppeteer from 'puppeteer-core';

const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:3002';
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const SLUG = 'mg-property-demo';
const SHOTS = process.env.E2E_SHOTS;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

/** The property database owner URL: from the environment (CI), else from .env.property (local). */
const ownerUrl = () => process.env.DATABASE_URL_OWNER ?? /^DATABASE_URL_OWNER=["']?([^"'\r\n]+)/m.exec(readFileSync(new URL('../../../.env.property', import.meta.url), 'utf8'))[1];

let failures = 0;
const check = (ok, label) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`);
  if (!ok) failures++;
};
const errors = [];
/** Console errors: only printed when a step stops, to say why (not a failure by themselves). */
const consoleErrors = [];

const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-first-run'], protocolTimeout: 60000 });

async function person(email) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  await page.setViewport({ width: 1440, height: 1100 });
  await page.setExtraHTTPHeaders({ 'x-forwarded-for': `198.21.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` });
  page.on('pageerror', (e) => errors.push(`${e.message} ${String(e.stack ?? '').split('\n').slice(1, 4).join(' ')}`.slice(0, 600)));
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(`${m.text()}`.slice(0, 600)); });
  const pending = new Map();
  page.on('request', (r) => pending.set(r, Date.now()));
  page.on('requestfinished', (r) => pending.delete(r));
  page.on('requestfailed', (r) => pending.delete(r));
  // Waits for the page, then for it to settle (capped: background link prefetches may stay open).
  const go = (p) => page.goto(BASE + p, { waitUntil: 'load', timeout: 60000 }).then(async (r) => { await page.waitForNetworkIdle({ idleTime: 400, timeout: 8000, concurrency: 2 }).catch(() => {}); return r; }).catch(async (e) => {
    console.log('STUCK on', p, [...pending.entries()].map(([r, t]) => `${r.method()} ${r.url().slice(0, 140)} ${Math.round((Date.now() - t) / 1000)}s`));
    const req = createRequire(new URL('../../../packages/platform-db/package.json', import.meta.url));
    const u = ownerUrl();
    const s = req('postgres')(u, { max: 1 });
    console.log(await s`select pid, state, wait_event_type, wait_event, now() - xact_start as age, left(query, 200) q from pg_stat_activity where datname = current_database() and pid <> pg_backend_pid() and state <> 'idle'`);
    await s.end();
    const t0 = Date.now();
    const probe = await fetch(BASE + '/sign-in', { signal: AbortSignal.timeout(15000) }).then((r) => r.status, (x) => String(x));
    console.log('fresh request from outside the browser:', probe, Date.now() - t0, 'ms');
    const t1 = Date.now();
    const inPage = await page.evaluate(() => fetch('/sign-in', { signal: AbortSignal.timeout(15000) }).then((r) => r.status, (x) => String(x))).catch((x) => String(x));
    console.log('fresh request from the stuck tab:', inPage, Date.now() - t1, 'ms');
    throw e;
  });
  await go('/sign-in');
  await page.type('#si-email', email);
  await page.keyboard.press('Enter');
  await page.waitForSelector('#si-pass', { visible: true });
  await page.type('#si-pass', 'Tentpole-2026!');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => !location.pathname.startsWith('/sign-in'), { timeout: 30000 });
  const text = () => page.evaluate(() => document.querySelector('main')?.innerText ?? '');
  const waitText = (needle) => page.waitForFunction((n) => document.body.innerText.includes(n), { timeout: 20000 }, needle).then(() => true, () => false);
  const fill = async (form, name, value) => {
    const sel = `${form} [name="${name}"]`;
    await page.waitForSelector(sel);
    // Works for date and select fields too.
    await page.$eval(sel, (el, v) => {
      const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set;
      set.call(el, v);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }, value);
  };
  const press = async (label) => {
    await page.waitForFunction((l) => [...document.querySelectorAll('main button')].some((b) => b.textContent.trim() === l && !b.disabled), { timeout: 20000 }, label).catch(async (e) => {
      // What the page showed instead, so a stop says why.
      console.log(`NO BUTTON "${label}" on ${page.url()}:`, (await page.evaluate(() => document.body.innerText).catch(() => '')).slice(0, 700));
      if (errors.length || consoleErrors.length) console.log('BROWSER ERRORS:', [...errors.slice(-3), ...consoleErrors.slice(-5)].join(' | '));
      throw e;
    });
    await page.evaluate((l) => [...document.querySelectorAll('main button')].find((b) => b.textContent.trim() === l && !b.disabled).click(), label);
  };
  const shot = (name) => (SHOTS ? page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true }) : null);
  return { page, go, text, waitText, fill, press, shot };
}

const jordan = await person('jordan@demo.tentpole.test');
const { go, fill, press, waitText, text } = jordan;
/** Close the first-visit tour, which covers the page. */
const skipTour = async (who) => {
  await who.page.waitForSelector('[data-testid=tour-buttons]', { visible: true, timeout: 20000 });
  await who.page.evaluate(() => [...document.querySelectorAll('[data-testid=tour-buttons] button')].find((b) => b.textContent.trim() === 'Skip tour').click());
};
await go(`/${SLUG}`);
check(await waitText('Welcome to property management'), 'first visit shows the tour');
await jordan.shot('tour');
await skipTour(jordan);
await go(`/${SLUG}`);
check(!(await jordan.page.$('[data-testid=tour-buttons]')) && (await text()) !== '', 'tour does not come back');
check(await waitText('NEXT STEP · 1 OF 8'), 'guide starts at step 1');
await jordan.shot('guide');

await go(`/${SLUG}`);
check(jordan.page.url().endsWith(`/${SLUG}`) && await waitText('Overview'), 'Home of a property workspace is the Overview');
const nav = await jordan.page.$$eval('nav a', (as) => as.map((a) => a.textContent?.trim()));
check(['Overview', 'Properties', 'Rent', 'Owner payouts', 'Move-out', 'Month end', 'Property settings'].every((x) => nav.includes(x)), 'property workspace shows its menu');

// Setup can be skipped, and every screen stays reachable, also on a narrow window.
await jordan.page.evaluate(() => [...document.querySelectorAll('main a')].find((a) => a.textContent.trim() === 'Skip for now').click());
check(await waitText('Bank accounts are not set up yet'), 'bank setup can be skipped');
for (const path of ['/rent', '/payouts', '/month-end', '/settings']) {
  await go(`/${SLUG}${path}`);
  check((await text()).length > 40, `${path} opens before bank setup`);
}
await jordan.page.setViewport({ width: 800, height: 900 });
await go(`/${SLUG}`);
check(await jordan.page.evaluate(() => [...document.querySelectorAll('button')].some((b) => /menu|navigation/i.test(b.getAttribute('aria-label') ?? '') && b.offsetParent !== null)), 'narrow window has a menu button');
await jordan.shot('0-narrow');
await jordan.page.setViewport({ width: 1440, height: 1100 });
await go(`/${SLUG}`);

await press('Set up accounts');
for (const k of ['trust', 'operating']) {
  await fill('[data-testid=trust-form]', `${k}Institution`, 'Test Bank');
  await fill('[data-testid=trust-form]', `${k}Title`, `M&G ${k}`);
  await fill('[data-testid=trust-form]', `${k}Routing`, '111000025');
  await fill('[data-testid=trust-form]', `${k}Account`, '000123456');
}
await press('Save accounts');
check(await waitText('Cash in the trust bank'), 'bank accounts set up');

await go(`/${SLUG}/properties`);
await press('Add property');
const p = '[data-testid=property-form]';
for (const [k, v] of Object.entries({ use: 'residential', code: 'ELM', name: 'Elm House', line1: '1 Elm St', ownerName: 'Olive Owner', ownerEmail: 'olive@example.test' })) await fill(p, k, v);
await fill(p, 'startsOn', '2026-01-01');
await press('Save property');
check(await waitText('Elm House'), 'property added with its owner');
check(await waitText('NEXT STEP · 3 OF 8'), 'guide moves on to the tenant');

await press('Add tenant');
const l = '[data-testid=lease-form]';
await fill(l, 'startsOn', '2026-01-01');
const leaseEnds = new Date(Date.now() + 60 * 86_400_000).toISOString().slice(0, 10);
await fill(l, 'termEndsOn', leaseEnds);
for (const [k, v] of Object.entries({ tenantName: 'Terry Tenant', tenantEmail: 'terry@example.test', rent: '1800' })) await fill(l, k, v);
await press('Save tenant');
check(await waitText('Rented to'), 'tenant added');
await jordan.shot('1-properties');

await go(`/${SLUG}/rent`);
await press('Bill rent');
await fill('[data-testid=bill-form]', 'amount', '1,800');
await press('Save bill');
check(await waitText('$1,800.00'), 'rent billed');
await press('Record payment');
await fill('[data-testid=payment-form]', 'amount', '1800');
await press('Save payment');
check(await waitText('Clearing'), 'check recorded and clearing');
await press('Mark cleared');
check(await jordan.page.waitForFunction(() => { const cells = [...document.querySelectorAll('main td')].map((td) => td.textContent.trim()); return cells.includes('Cleared') && !cells.includes('Clearing'); }, { timeout: 20000 }).then(() => true, () => false), 'check marked cleared');
await jordan.shot('2-rent');

await go(`/${SLUG}/payouts`);
const fees = await jordan.page.$eval('[data-testid=owner-fees]', (e) => e.innerText).catch(() => '');
check(/Placement/.test(fees) && fees.includes('$900.00') && /Paid/.test(fees), 'placement fee (half a month) taken when the rent cleared');
await press('Move cleared fees to operating');
check(await waitText('Fees recorded as moved'), 'fee moved');
await press('Add bank account');
await jordan.page.waitForSelector('[id^=routing-]');
await jordan.page.type('[id^=routing-]', '111000025');
await jordan.page.type('[id^=account-]', '55512345');
await press('Save account');
check(await waitText('waiting for verification'), 'bank account added');
check(!(await text()).includes('Verify account'), 'the person who entered it cannot verify it');

const alex = await person('alex@demo.tentpole.test');
await alex.go(`/${SLUG}/payouts`);
await skipTour(alex);
// The number to call comes from someone other than the person who entered the account.
await alex.press('Add trusted phone');
await alex.page.waitForSelector('[id^=phone-]');
await alex.page.type('[id^=phone-]', '+1 210 555 0100');
await alex.press('Save trusted phone');
check(await alex.waitText('Phone +1 210 555 0100'), 'trusted phone saved by the second person');
await alex.press('Verify account');
await alex.page.waitForSelector('[id^=note-]');
await alex.page.type('[id^=note-]', 'Spoke to Olive');
await alex.press('Confirm it is correct');
check(await alex.waitText('verified, usable from'), 'second person verified the account');

// Skip the waiting period (test only, local database).
const require = createRequire(new URL('../../../packages/platform-db/package.json', import.meta.url));
const postgres = require('postgres');
const url = ownerUrl();
if (!['localhost', '127.0.0.1'].includes(new URL(url).hostname)) throw new Error('Local databases only.');
const sql = postgres(url, { max: 1 });
await sql`update platform.party_bank_accounts set verified_at = now() - interval '4 days', usable_from = now() - interval '1 minute'
  where tenant_id = (select id from tenants where slug = ${SLUG})`;

await go(`/${SLUG}/payouts`);
await press('Prepare payout batch');
check(await waitText('Waiting for approval') && await waitText('$256.00'), 'batch prepared: $1,800 - $144 fee - $900 placement - $500 reserve = $256');
check(await jordan.page.evaluate(() => ![...document.querySelectorAll('main button')].some((b) => b.textContent.trim() === 'Approve')), 'preparer has no Approve button');
await alex.go(`/${SLUG}/payouts`);
await alex.press('Approve');
check(await alex.waitText('Mark sent'), 'second person approved');
await alex.press('Mark sent');
check(await alex.waitText('sent'), 'marked sent');
await alex.shot('3-payouts');

await go(`/${SLUG}`);
const summary = await jordan.page.$eval('[data-testid=trust-summary]', (e) => e.innerText);
check((summary.match(/\$500\.00/g) ?? []).length === 2, 'trust holds exactly the $500 reserve, all of it the owner\'s');

await go(`/${SLUG}/settings`);
await fill('[data-testid=settings-form]', 'payoutDay', '15');
await press('Save settings');
check(await waitText('Settings saved'), 'settings saved');
await go(`/${SLUG}/payouts`);
check((await text()).includes('day 15'), 'new payout day shown');
await go(`/${SLUG}/settings`);
await jordan.shot('4-settings');

// Month end for last month: nothing moved in it, so an empty statement at zero reconciles.
const last = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() - 1, 1)).toISOString().slice(0, 7);
await go(`/${SLUG}/month-end`);
await press('Import bank statement');
const s = '[data-testid=statement-form]';
for (const [k, v] of Object.entries({ period: last, opening: '0', closing: '5', csv: '' })) await fill(s, k, v);
await press('Import');
check(await waitText('does not equal the closing balance'), 'a statement that does not add up is refused');
await fill(s, 'closing', '0');
await press('Import');
check(await waitText('Imported'), 'bank statement imported');
await press('Prepare');
check(await waitText('A second person approves'), 'reconciliation prepared; preparer cannot approve');
await alex.go(`/${SLUG}/month-end`);
alex.page.on('dialog', (d) => d.accept());
await alex.press('Approve month');
check(await alex.waitText('Month approved'), 'second person approved the month');
await alex.shot('5-month-end');
await go(`/${SLUG}/month-end`);
await press('Issue owner statements');
check(await waitText('Statements were already issued') || await waitText('statement(s) issued'), 'issuing statements for a quiet month is harmless');

// A click that lands before the page is interactive does nothing: press again if no link appears.
const pressForLink = async (label) => {
  for (let i = 0; i < 3; i++) {
    await press(label);
    if (await jordan.page.waitForSelector('[data-testid=invite-link]', { timeout: 8000 }).then(() => true, () => false)) return;
  }
};
// The owner gets their own read-only account from a link.
await go(`/${SLUG}/payouts`);
await pressForLink('Invite owner');
await jordan.page.waitForSelector('[data-testid=invite-link]', { timeout: 20000 });
const link = await jordan.page.$eval('[data-testid=invite-link]', (e) => e.value);
const ownerContext = await browser.createBrowserContext();
const op = await ownerContext.newPage();
await op.setViewport({ width: 900, height: 1100 });
op.on('pageerror', (e) => errors.push(e.message));
await op.goto(BASE + new URL(link).pathname, { waitUntil: 'networkidle2', timeout: 60000 });
await op.type('#password', 'Owner-Pass-2026!x');
await op.evaluate(() => document.querySelector('[data-testid=owner-accept] button').click());
const sees = (n) => op.waitForFunction((x) => document.body.innerText.includes(x), { timeout: 30000 }, n).then(() => true, () => false);
check(await sees('Hello, Olive'), 'owner creates a login from the link');
check(await sees('Elm House') && await sees('$500.00') && await sees('$256.00'), 'owner sees their balance and payment');
check(!(await op.evaluate(() => document.body.innerText.includes('Terry'))), 'owner does not see the tenant');
if (SHOTS) await op.screenshot({ path: `${SHOTS}/6-owner.png`, fullPage: true });
await op.goto(`${BASE}/${SLUG}`, { waitUntil: 'networkidle2' });
check(await op.evaluate(() => !document.body.innerText.includes('Elm House')), 'owner cannot open the staff screens');

// The tenant gets theirs.
await go(`/${SLUG}/rent`);
await pressForLink('Invite tenant');
await jordan.page.waitForSelector('[data-testid=invite-link]', { timeout: 20000 });
const tlink = await jordan.page.$eval('[data-testid=invite-link]', (e) => e.value);
const tp = await (await browser.createBrowserContext()).newPage();
await tp.setViewport({ width: 420, height: 900 });
tp.on('pageerror', (e) => errors.push(e.message));
await tp.goto(BASE + new URL(tlink).pathname, { waitUntil: 'networkidle2', timeout: 60000 });
await tp.type('#password', 'Tenant-Pass-2026!x');
await tp.evaluate(() => document.querySelector('[data-testid=owner-accept] button').click());
const has = (n) => tp.waitForFunction((x) => document.body.innerText.includes(x), { timeout: 30000 }, n).then(() => true, () => false);
check(await has('Hello, Terry') && await has('$1,800.00'), 'tenant sees their rent and payment');
check(await tp.evaluate(() => [...document.querySelectorAll('table')].every((t) => t.getBoundingClientRect().right <= window.innerWidth + 1)), 'tenant tables fit a phone screen');
check(!(await tp.evaluate(() => /Olive|\$256\.00|\$144|\$900/.test(document.body.innerText))), 'tenant sees nothing of the owner');
if (SHOTS) await tp.screenshot({ path: `${SHOTS}/7-tenant.png`, fullPage: true });
// QA DR-14: a tenant sent to sign in from their portal sees the business, not the product's sales pitch.
{
  const sp = await (await browser.createBrowserContext()).newPage();
  await sp.setViewport({ width: 1280, height: 900 });
  sp.on('pageerror', (e) => errors.push(e.message));
  await sp.goto(`${BASE}/sign-in?next=${encodeURIComponent(`/tenant/${SLUG}`)}`, { waitUntil: 'networkidle2', timeout: 60000 });
  const txt = await sp.evaluate(() => document.body.innerText);
  check(/Tenant sign in/.test(txt) && /M ?(&|and) ?G/i.test(txt) && !/car rental|free trial/i.test(txt), 'portal sign-in shows the managing business, no car rental or trial pitch');
  await sp.close();
}

// Renewal: the lease ends within 90 days, so it is listed; an offer is made and accepted.
await go(`/${SLUG}/leases`);
check(await waitText('Terry Tenant') && await waitText('No offer made yet'), 'lease ending soon is listed for renewal');
await press('Offer renewal');
await fill('[data-testid=offer-form]', 'rent', '1900');
await press('Save offer');
check(await waitText('Offered: $1,900.00'), 'renewal offered');
jordan.page.on('dialog', (d) => d.accept());
await press('Tenant accepted');
check(await waitText('No leases are ending soon'), 'accepted renewal leaves the list');
check(await waitText('$1,900.00'), 'lease shows the new rent');
await go(`/${SLUG}/payouts`);
check(/Renewal/.test(await jordan.page.$eval('[data-testid=owner-fees]', (e) => e.innerText)), 'renewal fee recorded for the owner');

// Documents: Jordan uploads the lease and shares it with the tenant, who can open it in their portal.
const pdfPath = `${tmpdir()}/e2e-lease-${Date.now()}.pdf`;
writeFileSync(pdfPath, '%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n');
await go(`/${SLUG}/documents`);
check(await waitText('No documents yet'), 'documents page starts empty');
await press('Upload');
await jordan.page.waitForSelector('[data-testid=upload-document] input[type=file]');
await (await jordan.page.$('[data-testid=upload-document] input[type=file]')).uploadFile(pdfPath);
const leaseOption = await jordan.page.$eval('[data-testid=upload-document] select[name=subject]', (s) => [...s.options].find((o) => o.value.startsWith('lease:')).value);
await fill('[data-testid=upload-document]', 'subject', leaseOption);
await fill('[data-testid=upload-document]', 'kind', 'lease');
await fill('[data-testid=upload-document]', 'title', 'Signed lease');
await jordan.page.click('[data-testid=upload-document] [name=shareTenant]');
await press('Upload file');
check(await waitText('Signed lease') && /Tenant/.test(await jordan.page.$eval('[data-testid=documents]', (e) => e.innerText)), 'lease uploaded and shared with the tenant');
await jordan.shot('9-documents');
await tp.reload({ waitUntil: 'networkidle2' });
check(await has('Signed lease'), 'tenant sees the shared lease');
const docHref = await tp.$eval('[data-testid=portal-documents] a', (a) => a.getAttribute('href'));
const got = await tp.evaluate(async (h) => { const r = await fetch(h); return { status: r.status, type: r.headers.get('content-type'), head: (await r.text()).slice(0, 5) }; }, docHref);
check(got.status === 200 && got.type === 'application/pdf' && got.head === '%PDF-', 'tenant can open the lease file');
const other = await op.evaluate(async (h) => (await fetch(h)).status, docHref.replace('/tenant/', '/owner/'));
check(other === 404, 'the owner cannot open a document shared only with the tenant');

// Online payments: Jordan connects the test processor, the tenant pays and sets up autopay, Jordan plays the bank.
const tpress = async (label) => {
  await tp.waitForFunction((l) => [...document.querySelectorAll('button')].some((b) => b.textContent.trim() === l && !b.disabled), { timeout: 20000 }, label);
  await tp.evaluate((l) => [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === l && !b.disabled).click(), label);
};
const tfill = async (sel, value) => {
  await tp.waitForSelector(sel);
  await tp.$eval(sel, (el, v) => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set.call(el, v);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }, value);
};
check(await has('Online payment is not available yet'), 'tenant is told online payment is not open before a processor is connected');
await go(`/${SLUG}/rent`);
check(!!(await jordan.page.$('[data-testid=online-link]')), 'Rent links to online payments');
// Connections: doing it by hand is the default for all three; keys can be saved and are never shown back.
await go(`/${SLUG}/connections`);
check(await waitText('Record by hand (in use)') && await waitText('Tenant screening') && await waitText('1099 e-filing'), 'connections page: by hand is the default for payments, screening and 1099s');
await press('Connect Avalara 1099 & W-9 (formerly Track1099)');
await fill('[data-testid=connect-avalara]', 'apiToken', 'tok_e2e_secret_9876');
await fill('[data-testid=connect-avalara]', 'teamId', '12345');
await press('Save keys');
check(await waitText('Test keys') && await waitText('…9876') && !(await text()).includes('tok_e2e_secret'), 'avalara keys saved; only the last 4 characters are shown');
await press('Remove these keys');
check(await jordan.page.waitForFunction(() => !document.body.innerText.includes('…9876'), { timeout: 20000 }).then(() => true, () => false), 'saved keys can be removed');
// Owner leads: the public inquiry form lands in the pipeline; the team moves it to a signed agreement.
{
  const op = await jordan.page.browser().newPage();
  await op.goto(`${BASE}/rentals/${SLUG}/owners`, { waitUntil: 'load' });
  const set = (n, v) => op.$eval(`[data-testid=owner-inquiry] [name="${n}"]`, (el, x) => { Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set.call(el, x); el.dispatchEvent(new Event('input', { bubbles: true })); }, v);
  await set('name', 'Pat Investor');
  await set('email', 'pat.investor@example.test');
  await set('propertyAddress', '9 Oak St, San Antonio');
  await op.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Send').click());
  check(await op.waitForFunction(() => document.body.innerText.includes('We will be in touch'), { timeout: 20000 }).then(() => true, () => false), 'owner sends the public inquiry form');
  check(await op.waitForSelector('[data-testid=inquiry-sent]', { timeout: 20000 }).then(() => true, () => false) && !(await op.$('[data-testid=owner-inquiry]')), 'after sending, the form gives way to a lasting "We received your inquiry" (DR-R04)');
  await op.close();
}
await go(`/${SLUG}/owner-leads`);
check(await waitText('Pat Investor') && await waitText('Website form'), 'website inquiry shows in the owner lead pipeline');
await go(await jordan.page.evaluate(() => new URL([...document.querySelectorAll('[data-testid=lead] a')].find((a) => a.textContent.includes('Pat Investor')).href).pathname));
await press('I met or called them');
check(await waitText('Lead moved on'), 'lead moved to met');
// A website inquiry does not say residential or commercial: nothing is picked, and the team chooses it first.
check(await jordan.page.$eval('[data-testid=lead-contact] [name=use]', (e) => e.value) === '', 'a website lead has residential or commercial left to choose');
await fill('[data-testid=lead-contact]', 'use', 'residential');
await jordan.page.$eval('[data-testid=save-lead-contact] button[type=submit]', (b) => b.click());
check(await waitText('Contact details saved'), 'residential chosen for the lead');
await jordan.page.evaluate(() => { document.querySelector('[data-testid=by-hand]').open = true; });
await press('Agreement signed');
check(await waitText('This owner signed and is now a client'), 'signed lead becomes a client');
await go(`/${SLUG}/owner-leads`);
check(!(await text()).includes('Pat Investor'), 'a signed owner leaves the leads page');
await go(`/${SLUG}/clients`);
check(await waitText('Pat Investor'), 'a signed owner is on the clients page');

// Deposit check, the operating dashboard and the compliance calendar.
await go(`/${SLUG}/rent/deposits`);
check(await waitText('No payment is past its deposit deadline') && (await jordan.page.$$('[data-testid=deposit-row]')).length > 0, 'deposit check lists payments with their deadlines');
await go(`/${SLUG}/dashboard`);
await jordan.page.waitForSelector('[data-testid=m-contribution]', { timeout: 20000 }).catch(() => {});
check((await jordan.page.$$('[data-testid^=m-]')).length === 9, 'operating dashboard shows the nine plan metrics');
// Two: the home set up earlier, and the one signing Pat Investor's lead created by itself.
check(/^2\b/.test(await jordan.page.$eval('[data-testid=m-homes] p:nth-child(2)', (e) => e.textContent.trim())), 'dashboard counts both homes under management');
await go(`/${SLUG}/compliance`);
check(await waitText('Weekly review') && await waitText('Monthly review') && await waitText('Quarterly review'), 'compliance calendar makes the weekly, monthly and quarterly reviews');
await jordan.page.evaluate(() => [...document.querySelectorAll('[data-testid=review]')].find((d) => d.innerText.includes('Weekly review')).querySelector('button').click());
await jordan.page.waitForSelector('[data-testid=prepare-weekly] input[name=done]');
await jordan.page.$$eval('[data-testid=prepare-weekly] input[name=done]', (els) => els.forEach((e) => { if (!e.checked) e.click(); }));
await press('Save review');
check(await waitText('Review prepared'), 'weekly review prepared');
check(await waitText('Another person approves what you prepared'), 'the preparer cannot approve their own review');
await alex.go(`/${SLUG}/compliance`);
await alex.page.evaluate(() => [...document.querySelectorAll('[data-testid=review]')].find((d) => d.innerText.includes('Weekly review')).querySelector('[data-testid=approve-weekly] button').click());
check(await alex.waitText('Review approved'), 'the broker approves the weekly review');

await go(`/${SLUG}/rent/online`);
const noProc = await waitText('No processor is connected');
check(noProc, 'online payments page explains there is no processor');
if (!noProc) console.log((await text()).slice(0, 800));
await press('Connect the test processor');
check(await waitText('TEST processor: no real money moves'), 'test processor connected and clearly labelled');
await tp.reload({ waitUntil: 'networkidle2' });
await tpress('Pay now');
await tfill('[data-testid=pay-now] [name=amount]', '100');
await tpress('Continue to payment');
await tp.waitForFunction(() => location.pathname.includes('/pay/'), { timeout: 20000 });
check(await has('TEST MODE') && await has('Pay $100.00'), 'tenant reaches a checkout that says it is a test');
await tfill('[data-testid=checkout-form] [name=last4]', '6789');
await tp.click('[data-testid=checkout-form] [name=agree]');
await tpress('Pay $100.00');
check(await has('Payment sent'), 'tenant payment sent');
await go(`/${SLUG}/rent/online`);
check(await waitText('On its way'), 'staff see the online payment on its way');
await press('Bank settled it (test)');
check(await waitText('Settled'), 'test bank settles the payment');
await tp.goto(`${BASE}/tenant/${SLUG}`, { waitUntil: 'networkidle2' });
await tpress('Set up autopay');
await tfill('[data-testid=autopay-form] [name=last4]', '4321');
await tpress('Turn on autopay');
check(await has('Tick the box'), 'autopay needs the tenant to agree to the wording');
await tp.click('[data-testid=autopay-form] [name=agree]');
await tpress('Turn on autopay');
check(await has('Autopay is on'), 'tenant turns on autopay');
await go(`/${SLUG}/rent/online`);
check(/Terry/.test(await jordan.page.$eval('[data-testid=autopay]', (e) => e.innerText)), 'staff see the autopay and what was agreed');
await jordan.shot('9b-online');
await tp.goto(`${BASE}/tenant/${SLUG}`, { waitUntil: 'networkidle2' });
// The tenant's "Report a problem" page: a photo is required, and so is the urgent yes/no.
await tp.click('[data-testid=report-problem]');
await tp.waitForSelector('[data-testid=repair-form]', { timeout: 60000 });
await tfill('[data-testid=repair-form] [name=title]', 'Garage door stuck');
await tpress('Send');
check(await has('Take a photo of the problem first'), 'a repair cannot be sent without a photo');
const photoPath = `${tmpdir()}/e2e-repair-${Date.now()}.png`;
writeFileSync(photoPath, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'));
await (await tp.$('[data-testid=repair-form] input[name=library]')).uploadFile(photoPath);
await tp.waitForSelector('[data-testid=photo-previews] img', { timeout: 20000 });
await tpress('Send');
check(await has('Tell us if it is urgent'), 'a repair cannot be sent without saying if it is urgent');
await tp.evaluate(() => [...document.querySelectorAll('[data-testid=repair-form] label')].find((l) => l.innerText.includes('it can wait')).click());
await tp.click('[data-testid=repair-form] [name=enter]');
await tpress('Send');
check(await tp.waitForSelector('[data-testid=repair-sent]', { timeout: 60000 }).then(() => true, () => false), 'tenant reports a repair with a photo from the portal');
check(await has('Garage door stuck') && await has('WO-'), 'tenant sees the repair, its number and its status');
await go(`/${SLUG}/maintenance`);
check(await waitText('Garage door stuck'), 'the office sees the tenant repair');

// Reports: the rent roll on screen, then as CSV and PDF; the trust check balances; the 1099 page opens.
await go(`/${SLUG}/reports`);
check(await waitText('Rent roll') && await waitText('1099s'), 'reports library lists the reports');
await go(`/${SLUG}/reports/rent_roll`);
check(/Terry/.test(await jordan.page.$eval('[data-testid=report-table]', (e) => e.innerText)), 'rent roll shows the tenant');
const csvHref = await jordan.page.$eval('[data-testid=download-csv]', (a) => a.getAttribute('href'));
const csv = await jordan.page.evaluate(async (h) => { const r = await fetch(h); return { status: r.status, type: r.headers.get('content-type'), body: await r.text() }; }, csvHref);
check(csv.status === 200 && csv.type.startsWith('text/csv') && /Terry/.test(csv.body) && /Property,Unit,Tenant/.test(csv.body), 'rent roll downloads as CSV');
const pdfHref = await jordan.page.$eval('[data-testid=download-pdf]', (a) => a.getAttribute('href'));
const pdf = await jordan.page.evaluate(async (h) => { const r = await fetch(h); return { status: r.status, type: r.headers.get('content-type'), head: (await r.text()).slice(0, 8) }; }, pdfHref);
check(pdf.status === 200 && pdf.type === 'application/pdf' && pdf.head === '%PDF-1.4', 'rent roll downloads as PDF');
await go(`/${SLUG}/reports/trust_three_way`);
check(await waitText('The books balance.'), 'trust three-way check balances');
{ const y = new Date().getFullYear(); await go(`/${SLUG}/reports/income_by_property?from=${y}-01-01&to=${y}-12-31`); }
check(await waitText('Elm House'), 'income by property for a date range');
await go(`/${SLUG}/reports/1099`);
check(await waitText('1099s for') && await waitText('e-file service'), '1099 page opens and says the e-file service is still to choose');
const tin = await op.evaluate(async (h) => { const r = await fetch(h); return `${r.status} ${r.headers.get('content-type')}`; }, `/${SLUG}/reports/1099/export?year=2026&tin=full`);
check(!tin.includes('text/csv'), 'an owner cannot download the 1099 file');
await jordan.shot('9c-reports');

// Vendors: a plumber with no insurance on file shows as a problem on the Overview.
await go(`/${SLUG}/vendors`);
await press('Add vendor');
await fill('[data-testid=add-vendor]', 'company', 'Rapid Plumbing');
await fill('[data-testid=add-vendor]', 'email', 'rapid@example.test');
await fill('[data-testid=add-vendor]', 'trade', 'Plumbing');
await press('Save vendor');
check(await waitText('Rapid Plumbing') && await waitText('Not on file') && await waitText('No W-9'), 'vendor added with insurance and W-9 missing');
await jordan.shot('10-vendors');
await go(`/${SLUG}`);
const flagged = await waitText('1 vendor has expired or missing insurance');
if (!flagged) console.log('overview said:', (await text()).slice(0, 600));
check(flagged, 'overview flags the uninsured vendor');

// Maintenance: a repair under the owner's limit goes to the (now insured) plumber, who works it through the
// job link and invoices; Jordan prepares the payment and Alex approves it.
await go(`/${SLUG}/vendors`);
await press('Edit');
const nextYear = new Date(Date.now() + 365 * 86_400_000).toISOString().slice(0, 10);
await fill('[data-testid=edit-vendor]', 'insuranceExpiresOn', nextYear);
await fill('[data-testid=edit-vendor]', 'w9Status', 'received');
await press('Save');
const saved = await waitText('Vendor saved');
if (!saved) console.log('vendor edit said:', await jordan.page.evaluate(() => [...document.querySelectorAll('[role=alert]')].map((e) => e.textContent).join(' | ')));
check(saved && await waitText('Insured') && await waitText('W-9 on file'), 'vendor insurance and W-9 recorded');
await go(`/${SLUG}/maintenance`);
await press('New work order');
// Pick Elm House by name: signing Pat Investor's lead added a second home, which may be listed first.
const elmId = await jordan.page.$eval('[data-testid=new-work-order] [name="propertyId"]', (s) => [...s.options].find((o) => o.textContent.includes('Elm House'))?.value);
await fill('[data-testid=new-work-order]', 'propertyId', elmId);
await fill('[data-testid=new-work-order]', 'title', 'Kitchen sink leaking');
await fill('[data-testid=new-work-order]', 'category', 'plumbing');
await fill('[data-testid=new-work-order]', 'estimate', '250');
await press('Create work order');
check(await waitText('Kitchen sink leaking'), 'work order created');
await jordan.page.evaluate(() => [...document.querySelectorAll('[data-testid=work-order-row] a')].find((a) => a.textContent.includes('Kitchen sink')).click());
await jordan.page.waitForSelector('[data-testid=wo-actions]', { timeout: 20000 });
const woUrl = jordan.page.url();
await press('Send to vendor');
await press('Send job');
check(await waitText('Sent to the vendor'), 'job sent to the vendor');
const [jobMsg] = await sql`select m.meta->'fields'->>'job_link' as link from messages m join tenants t on t.id = m.tenant_id where t.slug = ${SLUG} and m.type = 'prop_job_assigned' order by m.created_at desc limit 1`;
check(!!jobMsg?.link, 'vendor email carries the job link');
const vp = await (await browser.createBrowserContext()).newPage();
await vp.setViewport({ width: 420, height: 900 });
vp.on('pageerror', (e) => errors.push(e.message));
await vp.goto(BASE + new URL(jobMsg.link).pathname, { waitUntil: 'networkidle2', timeout: 60000 });
const vHas = (n) => vp.waitForFunction((x) => document.body.innerText.includes(x), { timeout: 20000 }, n).then(() => true, () => false);
check(await vHas('Kitchen sink leaking') && await vHas('Elm'), 'vendor opens the job without signing in');
const vClick = (label) => vp.evaluate((l) => [...document.querySelectorAll('main button')].find((b) => b.textContent.trim() === l).click(), label);
// QA DR-20: every field labelled, controls big enough to tap, the office one tap away.
check(await vp.evaluate(() => [...document.querySelectorAll('main input:not([type=hidden])')].every((i) => i.labels?.length > 0 || i.getAttribute('aria-label'))), 'every vendor field has a label (photo upload included)');
check(await vp.evaluate(() => { const d = document.querySelector('[data-testid=vendor-schedule] [name=scheduledOn]'); return d && d.getBoundingClientRect().height >= 44; }), 'vendor date field is at least 44px tall');
check(await vp.evaluate(() => [...document.querySelectorAll('main button[type=submit]')].every((b) => b.getBoundingClientRect().height >= 44)), 'vendor buttons are at least 44px tall');
await vClick("Yes, I'll take it");
check(await vHas('office knows you are taking the job'), 'vendor accepts the job');
await vp.type('[data-testid=vendor-estimate] [name=amount]', '230');
await vClick('Send estimate');
check(await vHas('Estimate sent'), 'vendor sends an estimate');
await vp.$eval('[data-testid=vendor-schedule] [name=scheduledOn]', (el, v) => { const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); }, new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10));
await vClick('Save date');
check(await vHas('Date saved'), 'vendor sets the date');
// A vendor must send a photo of the finished work with "Mark job done".
await (await vp.$('[data-testid=vendor-complete] input[type=file]')).uploadFile(photoPath);
await vClick('Mark job done');
check(await vHas('Marked done'), 'vendor marks the job done');
await vp.type('[data-testid=vendor-invoice] [name=amount]', '240');
await vp.type('[data-testid=vendor-invoice] [name=invoiceNumber]', 'RP-1001');
await vClick('Send invoice');
check(await vHas('Invoice sent'), 'vendor sends the invoice');
if (SHOTS) await vp.screenshot({ path: `${SHOTS}/11-vendor-job.png`, fullPage: true });
await jordan.page.goto(woUrl, { waitUntil: 'load', timeout: 60000 });
await jordan.page.waitForNetworkIdle({ idleTime: 400, timeout: 8000, concurrency: 2 }).catch(() => {});
check(await waitText('Vendor sent invoice RP-1001'), 'job history shows the invoice');
check(await waitText('Vendor accepted') && await waitText('$230.00'), "staff see the vendor's answer and estimate");
check(await jordan.page.$eval('[data-testid=job-link] input', (e) => e.value.includes('/job/')).catch(() => false), "staff can see and copy the vendor's job link");
await go(`/${SLUG}/bills`);
await press('Accept');
check(await waitText('Bill accepted'), 'bill accepted');
await press('Prepare vendor payments');
const prepared = await waitText('Prepared 1 payment');
check(prepared, 'vendor payment prepared');
await jordan.shot('12-bills');
await alex.go(`/${SLUG}/bills`);
await alex.press('Approve payments');
check(await alex.waitText('Approved. Write the checks'), 'second person approves the vendor payment');

await go(`/${SLUG}/month-end`);
await press('Minimum fees');
await press('Charge minimum fees');
check(await waitText('Nothing to top up'), 'minimum fee run is harmless for a quiet month');
await go(`/${SLUG}/settings`);
await fill('[data-testid=settings-form]', 'lateFee', '50');
await press('Save settings');
check(await waitText('Settings saved'), 'late fee set');

// Move-out: Jordan records and prepares, Alex approves, the tenant sees the itemisation.
await go(`/${SLUG}/move-out`);
const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
await press('Record a move-out');
await jordan.page.waitForSelector('[data-testid=moveout-form]');
await jordan.page.$eval('[data-testid=moveout-form] [name=surrenderedOn]', (el, v) => { el.value = v; }, yesterday);
await press('Record move-out');
const moved = await waitText('Move-out recorded') || await waitText('before the lease started');
check(moved, 'move-out form answers');
check(await jordan.page.waitForSelector('[data-testid=moveout]', { timeout: 20000 }).then(() => true, () => false), 'move-out listed');
await press('Keys and possession');
await fill('[data-testid=keys-possession]', 'keys', '2');
await fill('[data-testid=keys-possession]', 'returnedOn', yesterday);
await press('Save');
check(await waitText('Keys and possession recorded'), 'keys back and possession recorded');
await press('Prepare refund');
await fill('[data-testid=deductions-form]', 'desc_0', 'Broken window');
await fill('[data-testid=deductions-form]', 'amount_0', '300.00');
await fill('[data-testid=deductions-form]', 'cat_0', 'damage');
await press('Prepare');
check(await waitText('confirm it is beyond normal wear and tear'), 'a damage deduction must be marked beyond normal wear');
await jordan.page.$eval('[data-testid=deductions-form] [name=wear_0]', (el) => { if (!el.checked) el.click(); });
await press('Prepare');
check(await waitText('attach a photo or invoice'), 'a damage deduction needs evidence on the lease');
await fill('[data-testid=deductions-form]', 'cat_0', 'other');
await press('Prepare');
check(await waitText('attach a photo or invoice'), 'any deduction other than unpaid rent needs evidence (QA JG-G-01)');
const picked = await jordan.page.$eval('[data-testid=deductions-form] [name=doc_0]', (el) => { const o = [...el.options].find((x) => x.value); if (o) el.value = o.value; return !!o; });
check(picked, 'the lease has a document to attach as evidence');
await press('Prepare');
check(await waitText('A second person approves') && await waitText('Broken window'), 'deposit prepared with a deduction');
await jordan.shot('8-move-out');

// Leasing: a second home is listed, a stranger applies on the public page, Jordan screens and approves,
// makes the lease and sends it to sign; the tenant signs from the email link; move-in waits for the money.
await go(`/${SLUG}/properties`);
await press('Add property');
for (const [k, v] of Object.entries({ use: 'residential', code: 'OAK', name: 'Oak Cottage', line1: '7 Oak Ln', ownerName: 'Olive Owner', ownerEmail: 'olive@example.test' })) await fill(p, k, v);
await fill(p, 'startsOn', '2026-01-01');
await press('Save property');
check(await waitText('Oak Cottage'), 'second property added');
await go(`/${SLUG}/leasing`);
check(await waitText('No listings yet') && await waitText('No applications yet'), 'leasing page starts empty');
await press('New listing');
const nl = '[data-testid=new-listing]';
const vacant = await jordan.page.$eval(`${nl} select[name=unitId]`, (sel) => [...sel.options].find((o) => o.text.includes('Oak Cottage')).value);
await fill(nl, 'unitId', vacant);
for (const [k, v] of Object.entries({ headline: 'Cosy 2-bed cottage', rent: '1500', deposit: '1500', fee: '50', beds: '2', baths: '1', pets: 'Cats welcome' })) await fill(nl, k, v);
await press('Save listing');
check(await waitText('Listing saved') && await waitText('Cosy 2-bed cottage'), 'listing saved as a draft');
await press('Put live');
check(await waitText('not approved for marketing'), 'a listing cannot go live before the property is approved for marketing');
await go(`/${SLUG}/onboarding`);
check(await waitText('Owner onboarding') && await waitText('Turnover'), 'onboarding and turnover page opens');
await go(`/${SLUG}/settings`);
await jordan.page.$eval('[data-testid=settings-form] [name=requireOnboardingApproval]', (el) => { if (el.checked) el.click(); });
await press('Save settings');
check(await waitText('Settings saved'), 'marketing gate turned off in settings');
await go(`/${SLUG}/leasing`);
await press('Put live');
check(await waitText('Listing is live'), 'listing put live');
await jordan.shot('13-leasing');
const ap = await (await browser.createBrowserContext()).newPage();
await ap.setViewport({ width: 420, height: 900 });
await ap.setExtraHTTPHeaders({ 'x-forwarded-for': `203.0.113.${Math.floor(Math.random() * 250)}` });
ap.on('pageerror', (e) => errors.push(e.message));
const aHas = (n) => ap.waitForFunction((x) => document.body.innerText.includes(x), { timeout: 20000 }, n).then(() => true, () => false);
const aClick = async (label) => {
  await ap.waitForFunction((l) => [...document.querySelectorAll('main button')].some((b) => b.textContent.trim() === l && !b.disabled), { timeout: 20000 }, label);
  await ap.evaluate((l) => [...document.querySelectorAll('main button')].find((b) => b.textContent.trim() === l && !b.disabled).click(), label);
};
await ap.goto(`${BASE}/rentals/${SLUG}`, { waitUntil: 'networkidle2', timeout: 60000 });
check(await aHas('Cosy 2-bed cottage') && await aHas('$1,500.00'), 'public rentals page shows the live listing');
await ap.click('[data-testid=public-listing]');
await ap.waitForSelector('[data-testid=apply-link]', { timeout: 20000 });
check(await aHas('Cats welcome') && await aHas('$50.00 per adult'), 'listing page shows the details and the fee');
await ap.click('[data-testid=apply-link]');
await ap.waitForSelector('[data-testid=apply-form]', { timeout: 20000 });
const applicant = `pat-${Date.now()}@example.test`;
for (const [k, v] of Object.entries({ firstName: 'Pat', lastName: 'Rivera', email: applicant, phone: '210-555-0199', currentAddress: '12 Pine St, San Antonio', income: '5200', employer: 'HEB' })) {
  await ap.$eval(`[data-testid=apply-form] [name=${k}]`, (el, x) => { Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set.call(el, x); el.dispatchEvent(new Event('input', { bubbles: true })); }, v);
}
await ap.$$eval('[data-testid=apply-form] input[type=checkbox]', (els) => els.forEach((e) => { if (!e.checked) e.click(); }));
if (SHOTS) await ap.screenshot({ path: `${SHOTS}/14-apply.png`, fullPage: true });
// Online payments are on (test processor), so the fee is paid on the spot: the application is saved and the
// applicant lands on their status page with the pay box. Staff then use the manual backup ("Mark paid").
await aClick('Continue to payment');
const reached = await ap.waitForFunction(() => location.pathname.startsWith('/apply/status/'), { timeout: 30000 }).then(() => true, () => false);
check(reached && await aHas('not paid yet') && !!(await ap.$('[data-testid=fee-pay]')), 'applicant lands on their private status page with the fee to pay');
const statusUrl = ap.url();
await go(`/${SLUG}/leasing`);
await jordan.page.evaluate(() => [...document.querySelectorAll('[data-testid=application-row] a')].find((a) => a.textContent.includes('Pat Rivera')).click());
await jordan.page.waitForSelector('[data-testid=application-decision]', { timeout: 20000 });
check(await waitText('Screening waits until the fee is paid') && await waitText('Meets 3×'), 'screening waits for the fee; income checked against the rule');
await press('Mark paid');
check(await waitText('Fee marked paid'), 'fee marked paid');
check(await waitText('Enter a result from outside'), 'a result from an outside screening company can be entered');
await press('Run screening');
check(await waitText('Screening done: recommended'), 'test screening recommends the applicant');
await press('Approve');
check(await waitText('Approved. The applicant was told'), 'application approved');
await ap.goto(statusUrl, { waitUntil: 'networkidle2' });
check(await aHas('Approved'), 'applicant sees the approval on their status page');
await press('Make the lease');
await press('Make lease');
check(await waitText('Lease created'), 'lease made from the application');
const decided = await waitText('Open the lease');
if (!decided) console.log('decision card:', await jordan.page.$eval('[data-testid=application-decision]', (e) => e.innerText).catch(() => 'none'));
await go(`/${SLUG}/leasing`);
await jordan.page.evaluate(() => [...document.querySelectorAll('[data-testid=leasing-lease-row] a')].find((a) => a.textContent.includes('Pat Rivera')).click());
await jordan.page.waitForSelector('[data-testid=lease-signing]', { timeout: 20000 });
await press('Upload the lease');
await jordan.page.waitForSelector('[data-testid=upload-document] input[type=file]');
await (await jordan.page.$('[data-testid=upload-document] input[type=file]')).uploadFile(pdfPath);
await fill('[data-testid=upload-document]', 'title', 'Oak Cottage lease');
await press('Upload file');
check(await waitText('Uploaded') || await waitText('Send to sign'), 'lease document uploaded');
await press('Send to sign');
await press('Send');
check(await waitText('Sent. The tenant has an email'), 'lease sent to sign');
const [signMsg] = await sql`select m.meta->'fields'->>'sign_link' as link from messages m join tenants t on t.id = m.tenant_id where t.slug = ${SLUG} and m.type = 'prop_sign_request' order by m.created_at desc limit 1`;
check(!!signMsg?.link, 'signing email carries the link');
await ap.goto(BASE + new URL(signMsg.link).pathname, { waitUntil: 'networkidle2' });
check(await aHas('Sign your lease'), 'tenant opens the signing page');
const docStatus = await ap.evaluate(async () => (await fetch(location.pathname + '/document')).status);
check(docStatus === 200, 'tenant can open the lease being signed');
await ap.$eval('[data-testid=sign-form] [name=name]', (el) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, 'Someone Else'); el.dispatchEvent(new Event('input', { bubbles: true })); });
await ap.$$eval('[data-testid=sign-form] input[type=checkbox]', (els) => els.forEach((e) => { if (!e.checked) e.click(); }));
await aClick('Sign the lease');
check(await aHas('full name as it appears'), 'signing refuses a name that is not the tenant\'s');
await ap.$eval('[data-testid=sign-form] [name=name]', (el) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, 'Pat Rivera'); el.dispatchEvent(new Event('input', { bubbles: true })); });
await aClick('Sign the lease');
check(await aHas('Signed by Pat Rivera') || await aHas('Signed. A copy'), 'tenant signs the lease');
if (SHOTS) await ap.screenshot({ path: `${SHOTS}/15-signed.png`, fullPage: true });
await jordan.page.reload({ waitUntil: 'load' });
check(await waitText('Signature certificate') || await waitText('Signed'), 'staff see the lease signed');
const ticks = () => jordan.page.$$eval('[data-testid=movein-item] button', (bs) => bs.filter((b) => b.textContent.trim() === 'Tick').length);
for (let n = await ticks(), i = 0; n > 0 && i < 12; i++) {
  await jordan.page.evaluate(() => [...document.querySelectorAll('[data-testid=movein-item] button')].find((b) => b.textContent.trim() === 'Tick').click());
  await jordan.page.waitForFunction((k) => [...document.querySelectorAll('[data-testid=movein-item] button')].filter((b) => b.textContent.trim() === 'Tick').length < k, { timeout: 20000 }, n).catch(() => {});
  n = await ticks();
}
check((await ticks()) === 0, 'every move-in step ticked');
await press('Complete move-in');
check(await waitText('Still to do: Security deposit paid, First rent paid'), 'move-in waits for the deposit and first rent');
await jordan.shot('16-move-in');

// Admin: own fields, the fee menu, import, renewal assignee, a tenant repair request, and the books lock.
await go(`/${SLUG}/settings`);
await press('Add a field');
await fill('[data-testid=add-custom-field]', 'label', 'Gate code');
await press('Add');
check(await waitText('Field saved') && await waitText('Gate code'), 'custom field added');
await go(`/${SLUG}/properties`);
const cardButton = async (name, label) => jordan.page.evaluate((n, l) => [...[...document.querySelectorAll('[data-testid=property-card]')].find((c) => c.innerText.includes(n)).querySelectorAll('button')].find((b) => b.textContent.trim() === l).click(), name, label);
await cardButton('Elm House', 'Details');
await jordan.page.waitForSelector('[data-testid=custom-values-form] input[name^=cf_]', { timeout: 20000 });
await jordan.page.$eval('[data-testid=custom-values-form] input[name^=cf_]', (el) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, '#4512'); el.dispatchEvent(new Event('input', { bubbles: true })); });
await press('Save details');
check(await waitText('Details saved') && await waitText('#4512'), 'custom value shows on the property');
await cardButton('Elm House', 'Change fee');
await fill('[data-testid=fee-form]', 'mode', 'greater_of');
await fill('[data-testid=fee-form]', 'percent', '8');
await fill('[data-testid=fee-form]', 'flat', '150');
await press('Save fee');
check(await waitText('Fee changed') && await waitText('8% or $150.00, whichever is more'), 'fee menu: greater of a % or a flat amount');
await jordan.shot('17-fee-menu');
await go(`/${SLUG}/import`);
await jordan.page.type('[data-testid=import-form] textarea', [
  'code,name,address,city,state,owner_name,owner_email,fee_percent,tenant_name,tenant_email,rent,lease_start,lease_end',
  'IMP1,Pecan Place,3 Pecan,San Antonio,TX,Ivy Owner,ivy@example.test,9,Ian Tenant,ian@example.test,1650,2025-03-01,2026-02-28',
  'IMP2,Cedar Flat,9 Cedar,San Antonio,TX,Ivy Owner,ivy@example.test,9,,,,,',
  'IMP3,Broken,,San Antonio,TX,Ivy Owner,bad,9,,,,,',
].join('\n'));
await press('Check');
check(await waitText('2 of 3 lines are ready') && await waitText('line 4'), 'import check finds the bad line and changes nothing');
await press('Import');
check(await waitText('Added 2 of 3 properties'), 'import adds the good lines');
await go(`/${SLUG}/properties`);
check(await waitText('Pecan Place') && await waitText('Cedar Flat'), 'imported properties are listed');
await go(`/${SLUG}/leases`);
if (await jordan.page.$('[data-testid=assign-renewal]')) {
  const jordanId = await jordan.page.$eval('[data-testid=assign-renewal] select[name=userId]', (sel) => [...sel.options].find((o) => /jordan/i.test(o.text))?.value ?? sel.options[1].value);
  await fill('[data-testid=assign-renewal]', 'userId', jordanId);
  await press('Assign');
  check(await waitText('Assigned.') && await waitText('Handled by'), 'renewal assigned to a team member');
} else check(true, 'no renewals in the window to assign');
await go(`/${SLUG}/settings`);
await fill('[data-testid=book-lock-form]', 'lockedThrough', new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10));
await press('Lock');
check(await waitText('Books locked through'), 'books locked');
check(await waitText('Records are kept for at least four years'), 'settings explain the four-year rule');

// Gap screens open and show their parts.
await go(`/${SLUG}/maintenance`);
check(await waitText('Waiting to be acknowledged') && await waitText('On call'), 'maintenance shows the acknowledgement queue and on-call rota');
await go(`/${SLUG}/inspections`);
check(await waitText('Inspections ('), 'inspections page opens');
await go(`/${SLUG}/records`);
check(await waitText('Reasonable accommodation') && await waitText('Legal holds') && await waitText('Record destruction log'), 'brokerage records page opens');
await go(`/${SLUG}/settings`);
check(await waitText('Service targets') && await waitText('Onboarding and records deadlines'), 'new rules are in settings');
await go(`/${SLUG}/owner-leads`);
check(await waitText('Owner leads'), 'owner leads page opens');


// Property console: platform admins only; it shows this database's workspaces and what people did in them.
{
  const refused = await go('/console');
  check(refused?.status() === 404 && !(await jordan.page.evaluate(() => document.body.innerText.includes('Property console'))), 'the property console is a 404 for someone who is not a platform admin');
}
await sql`update public.users set is_platform_admin = true where email = 'jordan@demo.tentpole.test'`;
try {
  await go('/console');
  check(await waitText('Property console') && await jordan.page.evaluate(() => !!document.querySelector('[data-testid=console-orgs]')?.innerText.includes('mg-property-demo')), 'the property console lists the property workspaces');
  const orgId = (await sql`select id from public.tenants where slug = ${SLUG}`)[0].id;
  await go(`/console/activity/${orgId}`);
  check(await waitText('Pages opened') && await waitText('Opened'), 'workspace activity shows the pages people opened');
  await go(`/console/activity/${orgId}?kind=actions`);
  check(await waitText('Actions that worked') && await jordan.page.evaluate(() => /Import|Lock|Assign/i.test(document.body.innerText)), 'workspace activity shows the actions people ran');
  await go(`/console/activity/${orgId}?kind=auth`);
  check(await waitText('Sign'), 'workspace activity shows sign-ins');
  await go(`/console/audit?org=${orgId}`);
  check(await waitText('Audit log') && !(await jordan.page.evaluate(() => document.body.innerText.includes('Nothing logged yet'))), 'the audit log shows this workspace\'s changes');

  // Managing workspaces from the console: create for an existing account, support session, suspend, close, restore.
  const pg = jordan.page;
  const clickText = async (label) => {
    await pg.waitForFunction((l) => [...document.querySelectorAll('button')].some((b) => b.textContent.trim() === l && !b.disabled), { timeout: 20000 }, label);
    await pg.evaluate((l) => [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === l && !b.disabled).click(), label);
  };
  const clickLabel = async (label) => {
    await pg.waitForSelector(`[aria-label="${label}"]:not([disabled])`, { timeout: 20000 });
    await pg.click(`[aria-label="${label}"]`);
  };
  await sql`insert into public.users (id, name, email, email_verified) values ('e2e-console-owner', 'Casey Console', 'casey.console@demo.tentpole.test', true) on conflict (id) do nothing`;
  await go('/console');
  check(!!(await pg.$('[data-testid=console-export]')), 'console offers a CSV export of the list');
  const fillOrg = async (name, ownerName, email) => {
    await pg.waitForSelector('[data-testid=console-new-org]');
    await pg.click('[data-testid=console-new-org]');
    await pg.waitForSelector('#o-name');
    await pg.type('#o-name', name);
    await pg.select('#o-country', 'US');
    await pg.type('#o-owner', ownerName);
    await pg.type('#o-email', email);
    await pg.evaluate(() => [...document.querySelectorAll('[role=radio]')].find((b) => b.textContent.trim() === 'Growth').click());
    await pg.select('#o-status', 'trial');
    await clickText('Create organization');
  };
  // No login yet: the workspace is made with an owner invitation, and the link is shown once.
  await fillOrg('Invited Console Realty', 'Ivy Invited', 'ivy.invited@demo.tentpole.test');
  check(await waitText('Invited Console Realty is ready'), 'console creates a workspace for an owner with no login and shows the invitation');
  const inviteUrl = await pg.$eval('[data-testid=console-invite] input', (el) => el.value).catch(() => '');
  const invited = (await sql`select t.id, i.role from public.tenants t join public.invitations i on i.tenant_id = t.id where t.name = 'Invited Console Realty'`)[0];
  check(/\/invite\/[A-Za-z0-9_-]{20,}$/.test(inviteUrl) && invited?.role === 'owner', 'the invitation is an owner invitation with a one-time link');
  const invitePage = inviteUrl ? await fetch(BASE + new URL(inviteUrl).pathname).then((r) => r.text()).then((h) => h.replace(/<!-- -->/g, '')).catch(() => '') : '';
  check(invitePage.includes('Your workspace for Invited Console Realty is ready') && invitePage.includes('Choose a password') && invitePage.includes('Privacy Policy'), 'the invitation link opens and lets the new owner choose a password');
  await clickText('Copy link').catch(() => {});
  await clickText('Done');
  await go('/console');
  check(!!(await pg.$('[aria-label="Send Invited Console Realty\'s owner link again"]')), 'a workspace nobody has joined offers a new owner link');
  await fillOrg('Console Made Realty', 'Casey Console', 'casey.console@demo.tentpole.test');
  check(await waitText('Console Made Realty created') && await waitText('already had a login'), 'console creates a workspace owned by an existing account and says so');
  await clickText('Done');
  const made = (await sql`select id, slug, status from public.tenants where name = 'Console Made Realty'`)[0];
  check(!!made && (await sql`select 1 from public.memberships where tenant_id = ${made.id} and user_id = 'e2e-console-owner' and role = 'owner'`).length === 1, 'the new workspace has that person as its owner');
  await go('/console');
  await clickLabel('Open Console Made Realty for support');
  await pg.type('#sup-reason', 'E2E support check');
  await clickText('Open read-only');
  await pg.waitForFunction((slug) => location.pathname === `/${slug}`, { timeout: 30000 }, made.slug).catch(() => {});
  check(await waitText('Support session · read-only') && await waitText('End support session'), 'a read-only support session opens with its banner');
  await clickText('End support session');
  await pg.waitForFunction(() => location.pathname === '/console', { timeout: 30000 }).catch(() => {});
  check(pg.url().endsWith('/console'), 'ending the support session goes back to the console');
  await clickLabel('Suspend Console Made Realty');
  await pg.waitForSelector('#sus-slug');
  await pg.type('#sus-slug', made.slug);
  await clickText('Suspend');
  check(await waitText('Console Made Realty suspended'), 'console suspends a workspace');
  await go('/console');
  await clickLabel('Reactivate Console Made Realty');
  check(await waitText('Console Made Realty reactivated'), 'console reactivates it');
  await go('/console');
  await clickLabel('Close Console Made Realty');
  await pg.waitForSelector('#del-slug');
  await pg.type('#del-slug', made.slug);
  await clickText('Close organization');
  check(await waitText('Console Made Realty closed'), 'console closes a workspace after the address is typed');
  check((await pg.evaluate(async (u) => (await fetch(u)).status, `/rentals/${made.slug}`)) === 404, 'a closed workspace shows no public listings page');
  await go('/console');
  await clickLabel('Restore Console Made Realty');
  check(await waitText('Console Made Realty restored'), 'console restores it');
  check((await pg.evaluate(async (u) => (await fetch(u)).status, `/rentals/${made.slug}`)) === 200, 'its public listings page is back after the restore');
  const log = (await sql`select action from public.audit_log where tenant_id = ${made.id} and actor_type = 'platform'`).map((r) => r.action);
  check(['tenant.created', 'platform.impersonation_started', 'platform.impersonation_ended', 'platform.org_suspended', 'platform.org_reactivated', 'platform.org_closed', 'platform.org_restored'].every((a) => log.includes(a)), 'every console change is in that workspace\'s audit log as platform');
} finally {
  await sql`update public.users set is_platform_admin = false where email = 'jordan@demo.tentpole.test'`;
}

await go('/freedom-fun-demo');
check(await jordan.page.evaluate(() => /not found|404/i.test(document.body.innerText)), 'a workspace outside the property database is not found');

// Activity log: the owner and tenant portals are logged against their workspace, and link tokens never reach it.
await new Promise((r) => setTimeout(r, 6000));
{
  const portalRows = await sql`select meta->>'portal' as portal, count(*)::int as n from public.activity_events where meta->>'portal' in ('owner', 'tenant') and tenant_id is not null group by 1`;
  check(portalRows.some((r) => r.portal === 'tenant'), `tenant portal pages are in the activity log (${JSON.stringify(portalRows)})`);
  const leaked = await sql`select path from public.activity_events where path ~ '^/(sign/p|sign|owner-invite|tenant-invite|proposal|pay|job|apply/status)/[^…/]' limit 3`;
  check(leaked.length === 0, `no link token in any logged address${leaked.length ? `: ${leaked.map((r) => r.path).join(', ')}` : ''}`);
}

check(errors.length === 0, `no page errors${errors.length ? `: ${errors.slice(0, 3).join(' | ')}` : ''}`);
await sql.end();
await browser.close();
console.log(failures ? `${failures} FAILED` : 'ALL PASS');
process.exit(failures ? 1 : 0);
