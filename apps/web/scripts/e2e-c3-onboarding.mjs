/**
 * Car Quick start, in a real browser (seed-demo, then seed-c3-onboarding first):
 *  - a car business that has not launched gets the two-question Quick start, not the event wizard
 *    (no Warehouse, SMTP, Phase 6, plan picker: QA DR-17..DR-26);
 *  - adding the first car and going to the dashboard launches the workspace;
 *  - Home shows "Get ready to take bookings"; car menu, no event pages; rates from the Doha preset (QAR);
 *  - event pages answer "not found" in this cars-only workspace (QA AM-05).
 *
 *   node apps/web/scripts/e2e-c3-onboarding.mjs
 */
import puppeteer from 'puppeteer-core';

const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:3000';
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const SLUG = 'doha-drive-onboarding';
const PASSWORD = 'Tentpole-2026!';
const run = Date.now().toString(36).slice(-4).toUpperCase();

let failures = 0;
const check = (ok, label) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`);
  if (!ok) failures++;
};

const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-first-run', ...(process.platform === 'linux' ? ['--no-sandbox'] : [])], protocolTimeout: 60000 });
const page = await browser.newPage();
await page.setViewport({ width: 1440, height: 1000 });
await page.setExtraHTTPHeaders({ 'x-forwarded-for': `198.24.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` });
const errors = [];
page.on('pageerror', (e) => { errors.push(e.message); console.log('  [pageerror]', e.message, page.url()); });
const go = (p) => page.goto(BASE + p, { waitUntil: 'networkidle2', timeout: 60000 });
const text = () => page.evaluate(() => document.body.innerText);

await go('/sign-in');
await page.type('#si-email', 'jordan@demo.tentpole.test');
await page.keyboard.press('Enter');
await page.waitForSelector('#si-pass', { visible: true });
await page.type('#si-pass', PASSWORD);
await page.keyboard.press('Enter');
await page.waitForFunction(() => !location.pathname.startsWith('/sign-in'), { timeout: 30000 });

// 1. Quick start, not the event wizard.
await go(`/onboarding/${SLUG}`);
await page.waitForSelector('[data-testid=quick-start-go]', { timeout: 20000 }).catch(() => {});
const qs = await text();
check(/Quick start/.test(qs) && /Add your first car/.test(qs) && /How will customers pay/.test(qs), 'Quick start: first car and how customers pay');
check(!/Warehouse|SMTP|Phase 6|Starter|Bounce|EIN/.test(qs), 'no event or technical words (Warehouse, SMTP, plan picker, EIN)');
check(/Free for 30 days/.test(qs), 'says "Free for 30 days. No card needed."');
await page.type('#qs-make', 'Toyota');
await page.type('#qs-model', 'Corolla');
await page.type('#qs-plate', `Q ${run}`);
await page.evaluate(() => [...document.querySelectorAll('label')].find((l) => /At the counter/.test(l.textContent ?? ''))?.click());
await page.click('[data-testid=quick-start-go]');
await page.waitForFunction((s) => location.pathname === `/${s}`, { timeout: 30000 }, SLUG).catch(() => {});
check(page.url().endsWith(`/${SLUG}`), 'Go to my dashboard → Home');

// 2. Home and menu.
const home = await text();
check(/Get ready to take bookings/.test(home) && /Pick-ups today/.test(home), 'car Home with the "Get ready" checklist');
const nav = await page.$$eval('nav a', (as) => as.map((a) => a.textContent?.trim()));
check(nav.includes('Bookings') && nav.includes('Fleet') && !nav.includes('Products'), 'nav: car items, no event Products');
await go(`/${SLUG}/fleet`);
check(new RegExp(`Q ${run}`).test(await text()), 'the first car is in the fleet');
await go(`/${SLUG}/fleet/rates`);
check(/QAR/.test(await text()), 'rates come from the Doha preset (QAR)');

// 3. Event pages are not part of a cars-only workspace.
for (const p of ['orders', 'products', 'invoices', 'crew']) {
  const r = await page.goto(`${BASE}/${SLUG}/${p}`, { waitUntil: 'networkidle2' });
  check(r?.status() === 404, `/${p} is "not found" in a cars-only workspace`);
}
// Setup is done: the onboarding address goes to Home.
await go(`/onboarding/${SLUG}`);
check(page.url().endsWith(`/${SLUG}`), 'after launch, the setup address goes to Home');

check(errors.length === 0, `page errors: ${errors.length}`);
await browser.close();
console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
