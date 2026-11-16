/**
 * Setup wizard as a car rental business, in a real browser (seed-demo, then seed-c3-onboarding first):
 *  - the business step asks "What do you rent?"; Cars + QAR applies the Doha preset;
 *  - the branch step is "Main branch" with no travel fees or ZIP codes;
 *  - the workspace becomes cars-only (car nav, car Home with the "Finish setting up" banner).
 *
 *   node apps/web/scripts/e2e-c3-onboarding.mjs
 */
import puppeteer from 'puppeteer-core';

const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:3000';
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const SLUG = 'doha-drive-onboarding';
const PASSWORD = 'Tentpole-2026!';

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

await page.deleteCookie(...(await page.cookies()));
await go('/sign-in');
await page.type('#si-email', 'jordan@demo.tentpole.test');
await page.keyboard.press('Enter');
await page.waitForSelector('#si-pass', { visible: true });
await page.type('#si-pass', PASSWORD);
await page.keyboard.press('Enter');
await page.waitForFunction(() => !location.pathname.startsWith('/sign-in'), { timeout: 30000 });

// 1. Business step: Cars, QAR.
await go(`/onboarding/${SLUG}`);
await page.waitForSelector('[data-testid=rents-choice]', { timeout: 20000 });
check(/What do you rent\?/.test(await text()), 'business step asks "What do you rent?"');
await page.evaluate(() => [...document.querySelectorAll('[data-testid=rents-choice] [role=radio], [data-testid=rents-choice] button, [data-testid=rents-choice] label')].find((e) => e.textContent?.trim().startsWith('Cars'))?.click());
await page.waitForFunction(() => /We set up car classes/.test(document.body.innerText), { timeout: 10000 }).catch(() => {});
check(/We set up car classes/.test(await text()), 'choosing Cars explains the car setup');
// Currency: QAR (the select lists QAR now).
const currencySelect = await page.evaluateHandle(() => [...document.querySelectorAll('select')].find((s) => [...s.options].some((o) => o.value === 'QAR')));
check(!!(await currencySelect.evaluate((s) => !!s)), 'currency list includes QAR');
await currencySelect.evaluate((s) => {
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, 'QAR');
  s.dispatchEvent(new Event('change', { bubbles: true }));
});
// Business phone is required.
const phone = await page.$('#profile-phone');
if (phone) {
  await phone.click({ clickCount: 3 });
  await phone.type('+974 4412 3456');
}
await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Continue' && !b.disabled)?.click());
await page.waitForFunction(() => /Doha preset/.test(document.body.innerText) || /Brand|Logo/.test(document.querySelector('h1,h2')?.textContent ?? ''), { timeout: 30000 }).catch(() => {});
const afterProfile = await text();
check(/Doha preset/.test(afterProfile), 'saving the business step applies the Doha preset');
if (!/Doha preset/.test(afterProfile)) console.log('  page says:', afterProfile.slice(0, 600).replace(/\s+/g, ' '));

// 2. Branch step (step 3 in the URL), car wording.
await go(`/onboarding/${SLUG}?step=3`);
await page.waitForFunction(() => /Main branch|Warehouse/.test(document.body.innerText), { timeout: 20000 });
const t3 = await text();
check(/Main branch/.test(t3) && /Branch name/.test(t3), 'branch step: "Main branch" with car wording');
check(!/Free travel miles|ZIP codes you serve|Sales tax/.test(t3), 'branch step: no travel fees, ZIP codes or sales tax for cars');
await page.screenshot({ path: 'scripts/shots/c3-onboarding-branch.png', fullPage: true }).catch(() => {});

// 3. The workspace is now a car rental business.
await go(`/${SLUG}`);
const home = await text();
check(/Pick-ups today/.test(home) && /Finish setting up/.test(home), 'car Home with the "Finish setting up" banner');
const nav = await page.$$eval('nav a', (as) => as.map((a) => a.textContent?.trim()));
check(nav.includes('Bookings') && nav.includes('Fleet') && !nav.includes('Products'), 'nav: car items, no event Products');
await go(`/${SLUG}/fleet/rates`);
check(/QAR|Economy|ECON/i.test(await text()), 'rates come from the Doha preset (QAR)');

check(errors.length === 0, `page errors: ${errors.length}`);
await browser.close();
console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
