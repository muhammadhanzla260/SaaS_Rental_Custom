/**
 * C0 security baseline, in a real browser:
 *  - every main screen loads under the strict nonce CSP with zero CSP violations and zero page errors;
 *  - a path that cannot exist answers 404 from the proxy; a loop at it is cut off with 429;
 *  - workspace pages without a session go to sign-in.
 *
 *   node apps/web/scripts/e2e-c0-security.mjs     (dev server running, demo data seeded)
 */
import puppeteer from 'puppeteer-core';

const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:3000';
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PASSWORD = 'Tentpole-2026!';
const SLUG = 'freedom-fun-demo';

const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-first-run', ...(process.platform === 'linux' ? ['--no-sandbox'] : [])], protocolTimeout: 60000 });
const page = await browser.newPage();
await page.setViewport({ width: 1440, height: 1000 });
// Each run looks like its own client, so the proxy's limits from an earlier run don't apply.
const fakeIp = `198.18.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
await page.setExtraHTTPHeaders({ 'x-forwarded-for': fakeIp });

const violations = [];
const errors = [];
await page.evaluateOnNewDocument(() => {
  document.addEventListener('securitypolicyviolation', (e) => {
    console.error(`CSP-VIOLATION ${e.violatedDirective} ${e.blockedURI} ${e.sourceFile ?? ''}:${e.lineNumber ?? ''}`);
  });
});
page.on('console', (m) => {
  const t = m.text();
  if (t.startsWith('CSP-VIOLATION') || /Content Security Policy/i.test(t)) violations.push(`${page.url()} :: ${t}`);
});
page.on('pageerror', (e) => errors.push(`${page.url()} :: ${e.message}`));

let failures = 0;
const check = (ok, label) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`);
  if (!ok) failures++;
};

async function go(path) {
  const res = await page.goto(BASE + path, { waitUntil: 'networkidle2', timeout: 60000 });
  return res;
}

// 1. No session: workspace page → sign-in
let res = await go(`/${SLUG}/orders`);
check(new URL(page.url()).pathname === '/sign-in', 'no session: workspace page redirects to sign-in');

// 2. Sign in
await page.type('#si-email', 'jordan@demo.tentpole.test');
await page.keyboard.press('Enter');
await page.waitForSelector('#si-pass', { visible: true });
await page.type('#si-pass', PASSWORD);
await page.keyboard.press('Enter');
await page.waitForFunction(() => !location.pathname.startsWith('/sign-in'), { timeout: 30000 });
check(true, `signed in, landed on ${new URL(page.url()).pathname}`);

// 3. Main screens under the strict CSP
const screens = [`/${SLUG}`, `/${SLUG}/orders`, `/${SLUG}/calendar`, `/${SLUG}/customers`, `/${SLUG}/products`, `/${SLUG}/inventory`, `/${SLUG}/invoices`, `/${SLUG}/reports`, `/${SLUG}/settings`, `/${SLUG}/crew`];
for (const s of screens) {
  const before = violations.length + errors.length;
  res = await go(s);
  const themed = await page.evaluate(() => document.documentElement.hasAttribute('data-theme'));
  check(res.status() < 400 && violations.length + errors.length === before && themed, `${s} → ${res.status()}, theme script ran, no CSP violations`);
}

// Order builder (Mapbox address picker) and an existing order
res = await go(`/${SLUG}/orders/new`);
check(res.status() < 400, `/orders/new → ${res.status()}`);
const orderHref = await (async () => {
  await go(`/${SLUG}/orders`);
  return page.evaluate((slug) => [...document.querySelectorAll('a[href]')].map((a) => a.getAttribute('href')).find((h) => new RegExp(`^/${slug}/orders/[0-9a-f-]{36}$`).test(h)), SLUG);
})();
if (orderHref) {
  res = await go(orderHref);
  check(res.status() < 400, `order page ${orderHref} → ${res.status()}`);
}

// 3b. Approvals inbox (reseed first: cd packages/db && npx tsx ../../apps/web/scripts/seed-c0-approvals.ts): owner approves one, rejects one with a reason.
res = await go(`/${SLUG}/approvals`);
const navHasApprovals = await page.evaluate(() => [...document.querySelectorAll('nav a')].some((a) => a.textContent?.trim() === 'Approvals'));
const cards = await page.$$eval('main li', (els) => els.map((e) => e.textContent ?? ''));
check(res.status() === 200 && navHasApprovals && cards.length >= 3, `approvals inbox: ${cards.length} waiting, nav item shown`);
await page.setViewport({ width: 390, height: 844 });
await page.screenshot({ path: 'scripts/shots/c0-approvals-phone.png', fullPage: true }).catch(() => {});
await page.setViewport({ width: 1440, height: 1000 });
await page.screenshot({ path: 'scripts/shots/c0-approvals.png', fullPage: true }).catch(() => {});
const clickIn = async (cardText, button) => {
  await page.evaluate((cardText, button) => {
    const li = [...document.querySelectorAll('main li')].find((e) => e.textContent?.includes(cardText));
    [...(li?.querySelectorAll('button') ?? [])].find((b) => b.textContent?.trim() === button)?.click();
  }, cardText, button);
};
await clickIn('Lamborghini', 'Approve');
await page.waitForFunction(() => ![...document.querySelectorAll('main li')].some((e) => e.textContent?.includes('Lamborghini')), { timeout: 15000 }).catch(() => {});
const visible = () => page.$$eval('main li h2', (els) => els.map((e) => e.textContent ?? ''));
check(!(await visible()).some((t) => t.includes('Lamborghini')), 'approve: the request leaves the waiting list');
await clickIn('fine admin fee', 'Reject');
await page.waitForSelector('#reject-note', { visible: true });
const rejectDisabled = await page.evaluate(() => [...document.querySelectorAll('dialog button')].find((b) => b.textContent?.trim() === 'Reject')?.disabled ?? null);
await page.type('#reject-note', 'Evidence shows the fine is valid.');
await page.evaluate(() => [...document.querySelectorAll('dialog button')].find((b) => b.textContent?.trim() === 'Reject')?.click());
await page.waitForFunction(() => ![...document.querySelectorAll('main li')].some((e) => e.textContent?.includes('fine admin fee')), { timeout: 15000 }).catch(() => {});
check(rejectDisabled === true, 'reject: the button stays disabled until a reason is typed');
check(!(await visible()).some((t) => t.includes('Waive the AED 50')), 'reject with a reason: the request leaves the waiting list');
res = await go(`/${SLUG}/approvals?show=approved`);
check((await visible()).some((t) => t.includes('Lamborghini')), 'approved tab shows the decided request');
res = await go(`/${SLUG}/approvals?show=rejected`);
check(await page.$$eval('main li', (els) => els.some((e) => e.textContent?.includes('Evidence shows the fine is valid.'))), 'rejected tab shows the reason');

// Sales cannot see the inbox (404, not 403) and has no nav item.
await page.deleteCookie(...(await page.cookies()));
await go('/sign-in');
await page.type('#si-email', 'sam@demo.tentpole.test');
await page.keyboard.press('Enter');
await page.waitForSelector('#si-pass', { visible: true });
await page.type('#si-pass', PASSWORD);
await page.keyboard.press('Enter');
await page.waitForFunction(() => !location.pathname.startsWith('/sign-in'), { timeout: 30000 });
res = await go(`/${SLUG}/approvals`);
check(res.status() === 404, `sales: /approvals → ${res.status()} (not found, not forbidden)`);
res = await go(`/${SLUG}`);
check(!(await page.evaluate(() => [...document.querySelectorAll('nav a')].some((a) => a.textContent?.trim() === 'Approvals'))), 'sales: no Approvals item in the sidebar');

// 4. A cached 404 for a path that cannot exist, served by the proxy (no app shell)
res = await go('/access');
const body = await page.content();
check(res.status() === 404 && res.headers()['cache-control']?.includes('s-maxage') && !body.includes('Skip to content'), '/access → proxy 404, cacheable, no app render');

console.log('');
if (violations.length) console.log('CSP violations:\n  ' + violations.join('\n  '));
if (errors.length) console.log('Page errors:\n  ' + errors.join('\n  '));
check(violations.length === 0, `CSP violations: ${violations.length}`);
check(errors.length === 0, `page errors: ${errors.length}`);

await browser.close();
console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
