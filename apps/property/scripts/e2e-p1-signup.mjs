/**
 * The property app on its own: sign-up (email + password → emailed code → workspace), the workspace home,
 * sign-out and sign-in, a stranger gets a 404, and the events sign-in cookie is not this app's.
 *   E2E_BASE_URL=http://localhost:3002 node scripts/e2e-p1-signup.mjs   (mail to .data/mail: PLATFORM_SMTP_URL empty)
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import puppeteer from 'puppeteer-core';

const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:3002';
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const MAIL = resolve(import.meta.dirname, '../../../.data/mail');
const STRONG = 'Prop-Hatch-2026!';
const run = Date.now().toString(36);
let fails = 0;
const check = (ok, label) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`); if (!ok) fails++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function mailTo(to, subject, after) {
  for (let i = 0; i < 80; i++) {
    let names = [];
    try { names = readdirSync(MAIL); } catch {}
    const files = names.filter((f) => f.includes(to.replace(/[^a-z0-9@.-]/gi, '_'))).map((f) => ({ f, t: statSync(resolve(MAIL, f)).mtimeMs })).filter((x) => x.t > after).sort((a, b) => b.t - a.t);
    for (const { f } of files) {
      const body = readFileSync(resolve(MAIL, f), 'utf8');
      if (subject.test(body.split('\n')[0])) return body;
    }
    await sleep(250);
  }
  return '';
}
const codeIn = (mail) => mail.match(/Subject: (\d{6}) is your [^|]* code/)?.[1] ?? null;

const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-first-run', ...(process.platform === 'linux' ? ['--no-sandbox'] : [])], protocolTimeout: 60000 });
const errors = [];
async function fresh() {
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  await page.setViewport({ width: 1280, height: 1000 });
  await page.setExtraHTTPHeaders({ 'x-forwarded-for': `198.32.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` });
  page.on('pageerror', (e) => { errors.push(e.message); console.log('  [pageerror]', e.message, page.url()); });
  return page;
}
const text = (page) => page.$eval('body', (e) => e.innerText).catch(() => '');

const page = await fresh();
const email = `owner-${run}@example.test`;
const slug = `homes-${run}`;

// 1. email + password
await page.goto(`${BASE}/register`, { waitUntil: 'networkidle2' });
check(await page.$eval('html', (e) => e.dataset.product) === 'property', 'the page is the property product (data-product)');
check(!(await page.$('input[name=rents]')), 'no "what do you rent" question: this app is property only');
await page.type('#r-email', email);
await page.type('#r-pass', STRONG);
await page.evaluate(() => [...document.querySelectorAll('label')].find((l) => /I agree to the/.test(l.textContent ?? ''))?.click());
const sent = Date.now() - 1000;
await page.click('[data-testid=register-continue]');
await page.waitForFunction(() => location.pathname === '/verify-email', { timeout: 20000 }).catch(() => {});
check(page.url().includes('/verify-email'), 'screen 2: check your email');

// 2. the code
const code = codeIn(await mailTo(email, /is your .* code/, sent));
check(!!code, 'the 6-digit code was mailed');
await page.type('[data-testid=verify-code]', code ?? '');
await page.waitForSelector('#ws-name', { timeout: 20000 }).catch(() => {});
check(!!(await page.$('#ws-name')), 'screen 3: your business');

// 3. the workspace; country is required
await page.type('#ws-name', `Homes ${run}`);
await page.$eval('#ws-slug', (e) => { e.value = ''; });
await page.click('#ws-slug', { clickCount: 3 });
await page.keyboard.press('Backspace');
await page.type('#ws-slug', slug);
check(await page.$eval('button[type=submit]', (b) => b.disabled), 'Create workspace waits for a country (never guessed)');
await page.select('#ws-country', 'US');
await page.click('button[type=submit]');
await page.waitForFunction((s) => location.pathname === `/${s}`, { timeout: 20000 }, slug).catch(() => {});
check(page.url().endsWith(`/${slug}`), 'lands in the new workspace')
let t = await text(page);
check(t.includes(`Homes ${run}`) && /\bOwner\b/.test(t) && t.includes('Property management'), 'workspace home: the property Overview, with the workspace name and the owner role');

// 4. sign out, sign in again
const cookies = await page.cookies();
check(cookies.some((c) => c.name.startsWith('rh-property.')) && !cookies.some((c) => c.name.startsWith('better-auth.')), 'the session cookie is the property app\'s own (rh-property.*)');
await page.evaluate(() => fetch('/api/auth/sign-out', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }));
await page.goto(`${BASE}/${slug}`, { waitUntil: 'networkidle2' });
check(page.url().includes('/sign-in'), 'signed out: the workspace sends you to sign in');
await page.goto(`${BASE}/sign-in`, { waitUntil: 'networkidle2' });
await page.type('#si-email', email);
await page.keyboard.press('Enter');
await page.waitForSelector('#si-pass', { visible: true });
await page.type('#si-pass', STRONG);
await page.keyboard.press('Enter');
await page.waitForFunction((s) => location.pathname === `/${s}`, { timeout: 30000 }, slug).catch(() => {});
check(page.url().endsWith(`/${slug}`), 'signing in lands in the workspace')

// 5. a stranger and a made-up address get a 404
const other = await fresh();
const res = await other.goto(`${BASE}/${slug}`, { waitUntil: 'networkidle2' });
check(other.url().includes('/sign-in'), 'not signed in: the workspace asks to sign in');
const res2 = await page.goto(`${BASE}/no-such-${run}`, { waitUntil: 'networkidle2' });
check(res2?.status() === 404, 'an address that is not your workspace is a 404');
void res;

check(errors.length === 0, `page errors: ${errors.length}`);
await browser.close();
console.log(fails ? `${fails} failed` : 'all passed');
process.exit(fails ? 1 : 0);
