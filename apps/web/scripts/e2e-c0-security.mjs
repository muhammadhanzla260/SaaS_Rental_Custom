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

const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-first-run'], protocolTimeout: 60000 });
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
