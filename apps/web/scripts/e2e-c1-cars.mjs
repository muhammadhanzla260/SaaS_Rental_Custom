/**
 * C1 car rental screens in a real browser (dev or production server running; seed-demo then
 * seed-c1-cars first). Fleet, rates, settings with provenance, and the rule test bench reproducing
 * reference cases R1, R2 and R5 from the published data.
 *
 *   node apps/web/scripts/e2e-c1-cars.mjs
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
const page = await browser.newPage();
await page.setViewport({ width: 1440, height: 1000 });
await page.setExtraHTTPHeaders({ 'x-forwarded-for': `198.20.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` });
const errors = [];
const csp = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => /Content Security Policy|CSP/.test(m.text()) && csp.push(m.text()));
const go = (p) => page.goto(BASE + p, { waitUntil: 'networkidle2', timeout: 60000 });
const text = () => page.evaluate(() => document.body.innerText);
const clickButton = (label, scope = 'main') =>
  page.evaluate((label, scope) => [...document.querySelectorAll(`${scope} button`)].find((b) => b.textContent?.trim() === label && !b.disabled)?.click(), label, scope);
const setValue = async (sel, value) => {
  await page.waitForSelector(sel, { visible: true });
  await page.focus(sel);
  await page.keyboard.down('Control');
  await page.keyboard.press('KeyA');
  await page.keyboard.up('Control');
  await page.keyboard.press('Backspace');
  await page.type(sel, value);
};

await go('/sign-in');
await page.type('#si-email', 'jordan@demo.tentpole.test');
await page.keyboard.press('Enter');
await page.waitForSelector('#si-pass', { visible: true });
await page.type('#si-pass', 'Tentpole-2026!');
await page.keyboard.press('Enter');
await page.waitForFunction(() => !location.pathname.startsWith('/sign-in'), { timeout: 30000 });

// The events workspace has no car rental items; the car workspace does.
await go('/freedom-fun-demo');
const navEvents = await page.$$eval('nav a', (as) => as.map((a) => a.textContent?.trim()));
check(!navEvents.includes('Fleet'), 'events workspace: no Fleet item');
await go(`/${SLUG}`);
const navCars = await page.$$eval('nav a', (as) => as.map((a) => a.textContent?.trim()));
check(navCars.includes('Fleet') && navCars.includes('Rates & extras') && navCars.includes('Car rental'), 'car workspace: Fleet, Rates & extras and Settings › Car rental in the sidebar');
check(!['Products', 'Inventory', 'Orders', 'New order', 'Coaches & crew', 'Action needed'].some((x) => navCars.includes(x)), 'car workspace: no event screens (products, inventory, event orders, crew)');

// Fleet
await go(`/${SLUG}/fleet`);
let t = await text();
check(/Economy/.test(t) && /Exotic/.test(t) && /11\s*available of 12|available of/.test(t), 'fleet: six classes with availability');
check(t.includes('D 14521') && t.includes('V 777'), 'fleet: cars listed by plate');
await setValue('input[type=search]', 'porsche');
await page.keyboard.press('Enter');
await page.waitForFunction(() => location.search.includes('q=porsche'), { timeout: 15000 });
await page.waitForNetworkIdle({ idleTime: 500 }).catch(() => {});
const rows = await page.$$eval('main tbody tr', (trs) => trs.map((tr) => tr.textContent));
check(rows.length === 1 && rows[0].includes('S 3'), `fleet search "porsche" → ${rows.length} car`);
await go(`/${SLUG}/fleet`);
await clickButton('Add car');
await setValue('#v-make', 'Toyota');
await setValue('#v-model', 'Camry');
await setValue('#v-plateCode', 'K');
await setValue('#v-plate', '99001');
await setValue('#v-vin', 'JTDBR32E720123456');
await setValue('#v-registrationExpiry', '01/02/2027');
await page.select('#v-ownership', 'investor');
await page.waitForSelector('#v-investorSharePct', { visible: true });
await page.evaluate(() => document.querySelector('dialog button[type=submit], [role=dialog] button[type=submit]')?.click());
await page.waitForFunction(() => document.body.innerText.includes('revenue share'), { timeout: 10000 }).catch(() => {});
check((await text()).includes('revenue share'), 'add car: investor car without a revenue share is refused with a clear message');
await setValue('#v-investorSharePct', '60');
// The submit button stays disabled while the first attempt is still finishing.
await page.waitForFunction(() => { const b = document.querySelector('dialog button[type=submit]'); return b && !b.disabled; }, { timeout: 10000 });
await page.evaluate(() => document.querySelector('dialog button[type=submit]')?.click());
await page.waitForFunction(() => [...document.querySelectorAll('main tbody tr')].some((r) => r.textContent?.includes('99001')), { timeout: 15000 }).catch(() => {});
check(await page.$$eval('main tbody tr', (trs) => trs.some((r) => r.textContent?.includes('99001') && r.textContent?.includes('Investor') && r.textContent?.includes('Toyota Camry'))), 'add car: Toyota Camry K 99001 appears as an investor car (model created from make + model)');
await page.evaluate(() => [...document.querySelectorAll('main tbody a')].find((a) => a.textContent?.includes('99001'))?.click());
await page.waitForFunction(() => location.pathname.includes('/fleet/vehicles/'), { timeout: 15000 }).catch(() => {});
await page.waitForSelector('#ve-vin', { timeout: 15000 }).catch(() => {});
const vin = await page.$eval('#ve-vin', (e) => e.value).catch(() => '');
check(vin === 'JTDBR32E720123456', 'car page: chassis number saved and editable');
await setValue('#ve-insuranceCompany', 'Oman Insurance');
await page.evaluate(() => [...document.querySelectorAll('main button')].find((b) => b.textContent?.trim() === 'Save car')?.click());
await page.waitForFunction(() => document.body.innerText.includes('Car saved'), { timeout: 15000 }).catch(() => {});
check((await text()).includes('Car saved'), 'car page: edits save');
await page.screenshot({ path: 'scripts/shots/c1-car-page.png', fullPage: true }).catch(() => {});
await go(`/${SLUG}/fleet`);
await page.screenshot({ path: 'scripts/shots/c1-fleet.png', fullPage: true }).catch(() => {});

// Rates
await go(`/${SLUG}/fleet/rates`);
t = await text();
check(t.includes('ECON-STD') && /AED\s?99\.00/.test(t) && /AED\s?599\.00/.test(t), 'rates: economy AED 99.00 a day, 599.00 a week');
await page.screenshot({ path: 'scripts/shots/c1-rates.png', fullPage: true }).catch(() => {});

// Settings with provenance and legal bounds
await go(`/${SLUG}/settings/cars`);
t = await text();
check(t.includes('Minimum driver age') && t.includes('At least 21 years by law'), 'settings: legal bound shown (minimum age at least 21 years)');
check(/Included km per day[\s\S]*?250 km/.test(t) && !/Included km per day[\s\S]{0,120}AED/.test(t), 'settings: km allowance shown as 250 km (not as money)');
check(t.includes('Charge, then refund') && /VAT[\s\S]*?5%/.test(t), 'settings: choices and VAT shown in words and percent');
check(/Release deposit after \(days\)[\s\S]*?\d+ days[\s\S]*?from business/.test(t) && t.includes('At most 30 days by law'), 'settings: deposit release set by the business, at most 30 days by law');
await page.evaluate(() => [...document.querySelectorAll('button[aria-label="Change Release deposit after (days)"]')][0]?.click());
await setValue('input[aria-label="Release deposit after (days)"]', '45');
await clickButton('Save');
await page.waitForFunction(() => document.body.innerText.includes('looser than the country rule'), { timeout: 10000 }).catch(() => {});
check((await text()).includes('looser than the country rule'), 'settings: 45 days refused (looser than the UAE 30-day cap)');
await setValue('input[aria-label="Release deposit after (days)"]', '14');
await clickButton('Save');
await page.waitForFunction(() => /Release deposit after \(days\)[\s\S]*?14/.test(document.body.innerText) && !document.querySelector('input[aria-label="Release deposit after (days)"]'), { timeout: 15000 }).catch(() => {});
check(/Release deposit after \(days\)[\s\S]*?14 days[\s\S]*?from business/.test(await text()), 'settings: 14 days saved and shown from the business');
await page.screenshot({ path: 'scripts/shots/c1-settings.png', fullPage: true }).catch(() => {});

// Rule test bench
await go(`/${SLUG}/settings/cars/test-bench`);
const bench = async ({ cls, age, resident, licence }) => {
  const id = await page.$$eval('#tb-class option', (os, cls) => os.find((o) => o.textContent?.includes(`(${cls})`))?.value, cls);
  await page.select('#tb-class', id);
  await setValue('input[aria-label="Driver 1 age"]', String(age));
  await page.select('select[aria-label="Driver 1 residency"]', resident ? 'yes' : 'no');
  await setValue('input[aria-label="Driver 1 licence country"]', licence);
  await page.evaluate(() => { const d = document.querySelector('#tb-pd'); });
  await clickButton('Check this booking');
  await page.waitForSelector('[data-testid=bench-result]', { timeout: 15000 }).catch(() => {});
  await page.waitForNetworkIdle({ idleTime: 400 }).catch(() => {});
  return page.evaluate(() => ({
    total: document.querySelector('[data-testid=bench-total]')?.textContent ?? '',
    text: document.querySelector('main')?.innerText ?? '',
  }));
};
// The bench defaults to a 3-day rental (pickup in 7 days, return in 10).
let r = await bench({ cls: 'ECON', age: 30, resident: true, licence: 'AE' });
check(/AED\s?297\.00/.test(r.total) && r.text.includes('Allowed') && r.text.includes('Emirates ID') && r.text.includes('UAE driving licence'), `bench R1: economy 3 days resident → ${r.total.trim()}, allowed, Emirates ID + UAE licence`);
check(/Security deposit[\s\S]*?AED\s?1,000\.00[\s\S]*?vehicle class Economy/.test(r.text), 'bench R1: deposit AED 1,000.00 from class Economy');
r = await bench({ cls: 'SUV', age: 28, resident: false, licence: 'IN' });
check(r.text.includes('International driving permit') && r.text.includes('Passport') && r.text.includes('Visa'), 'bench R2: visitor with an Indian licence needs IDP, passport, visa by hand-over');
r = await bench({ cls: 'PREM', age: 22, resident: true, licence: 'AE' });
check(r.text.includes('Not allowed') && r.text.includes('minimum age'), 'bench R5: 22-year-old in Premium is not allowed');
r = await bench({ cls: 'LUX', age: 24, resident: true, licence: 'AE' });
check(r.text.includes('Needs approval') && /AED\s?5,000\.00/.test(r.text), 'bench R6: 24-year-old in luxury needs approval; AED 5,000 deposit');
await page.screenshot({ path: 'scripts/shots/c1-bench.png', fullPage: true }).catch(() => {});
await page.setViewport({ width: 390, height: 844 });
await page.screenshot({ path: 'scripts/shots/c1-bench-phone.png', fullPage: true }).catch(() => {});

check(csp.length === 0, `CSP violations: ${csp.length}${csp.length ? ` — ${csp[0]}` : ''}`);
check(errors.length === 0, `page errors: ${errors.length}${errors.length ? ` — ${errors.join(' | ')}` : ''}`);
await browser.close();
console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
