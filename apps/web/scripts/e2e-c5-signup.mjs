/**
 * Sign-up and sign-in, in a real browser (QA 2026-11-19: DR-01..DR-30, JG-02, JG-12, AC-02, AC-03):
 *  1 email + password (live rules) → 2 the emailed 6-digit code → 3 your business → Quick start → Home checklist
 *  - nobody is signed in before the code; a wrong code is refused
 *  - pre-registration takeover: an address registered (unconfirmed) by someone else is taken over by the
 *    real owner, and the first password stops working
 *  - registering an email that already has an account looks the same on screen (no enumeration) and
 *    mails "you already have an account"
 *  - 6 wrong passwords lock the account for a while (before hashing)
 *  - Arabic switch mirrors the page; a bad reset link says "expired" when the page opens
 *
 * Mail is read from the local outbox (.data/mail): run the server WITHOUT PLATFORM_SMTP_URL, and with
 * TRUSTED_PROXY_HOPS=2 so each test page's x-forwarded-for counts as its own client.
 *
 *   node apps/web/scripts/e2e-c5-signup.mjs
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import puppeteer from 'puppeteer-core';

const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:3000';
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const MAIL = resolve(import.meta.dirname, '../../../.data/mail');
const run = Date.now().toString(36);
const STRONG = 'Desert-Wheels-2026!';

let failures = 0;
const check = (ok, label) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`);
  if (!ok) failures++;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Newest mail to an address (optionally with a subject), waiting up to 10 s. */
async function mailTo(to, subject = /./, after = 0) {
  for (let i = 0; i < 40; i++) {
    const files = (() => { try { return readdirSync(MAIL); } catch { return []; } })()
      .filter((f) => f.includes(to.replace(/[^a-z0-9@.-]/gi, '_')))
      .map((f) => ({ f, t: statSync(resolve(MAIL, f)).mtimeMs }))
      .filter((x) => x.t > after)
      .sort((a, b) => b.t - a.t);
    for (const { f } of files) {
      const body = readFileSync(resolve(MAIL, f), 'utf8');
      if (subject.test(body.split('\n')[0])) return body;
    }
    await sleep(250);
  }
  return '';
}
const codeIn = (mail) => mail.match(/Subject: (\d{6}) is your Rent Hatch code/)?.[1] ?? null;

const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-first-run', ...(process.platform === 'linux' ? ['--no-sandbox'] : [])], protocolTimeout: 60000 });
const errors = [];
async function fresh(width = 1280) {
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  await page.setViewport({ width, height: 1000 });
  await page.setExtraHTTPHeaders({ 'x-forwarded-for': `198.31.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` });
  page.on('pageerror', (e) => { errors.push(e.message); console.log('  [pageerror]', e.message, page.url()); });
  return page;
}
const text = (page, sel = 'body') => page.$eval(sel, (e) => e.innerText).catch(() => '');
const clickText = (page, re, sel = 'button') => page.evaluate((src, s) => { const r = new RegExp(src); const b = [...document.querySelectorAll(s)].find((x) => r.test(x.textContent ?? '')); b?.click(); return !!b; }, re.source, sel);

async function startSignup(page, email, password) {
  await page.goto(`${BASE}/register`, { waitUntil: 'networkidle2' });
  await page.type('#r-email', email);
  await page.type('#r-pass', password);
  await page.click('input[name=rents][value=cars]'); // what they rent is required: nothing is preselected
  await page.evaluate(() => [...document.querySelectorAll('label')].find((l) => /I agree to the/.test(l.textContent ?? ''))?.click());
  const sent = Date.now() - 1000;
  await page.click('[data-testid=register-continue]');
  await page.waitForFunction(() => location.pathname === '/verify-email', { timeout: 20000 }).catch(() => {});
  return sent;
}
async function signInPassword(page, email, password) {
  await page.goto(`${BASE}/sign-in`, { waitUntil: 'networkidle2' });
  await page.$eval('#si-email', (e) => { e.value = ''; });
  await page.type('#si-email', email);
  await page.keyboard.press('Enter');
  await page.waitForSelector('#si-pass', { visible: true });
  await page.type('#si-pass', password);
  await page.keyboard.press('Enter');
  await sleep(2500);
}

// --- 1. the new flow, end to end -----------------------------------------------------------------
{
  const page = await fresh();
  const email = `hamad-${run}@example.test`;
  await page.goto(`${BASE}/register`, { waitUntil: 'networkidle2' });
  let t = await text(page);
  check(/Start your free trial/.test(t) && /30 days free/.test(t), 'screen 1: "Start your free trial", no card');
  check(!(await page.$('#r-biz')) && !(await page.$('#r-slug')), 'screen 1 asks no business name and no web address');
  const picked = await page.$$eval('input[name=rents]', (es) => es.filter((e) => e.checked).length);
  check(picked === 0, 'nothing is preselected: what you rent decides the app, so it is never guessed');
  await page.click('[data-testid=register-continue]');
  await page.waitForFunction(() => /Choose what you rent out/.test(document.body.innerText), { timeout: 5000 }).catch(() => {});
  check(/Choose what you rent out/.test(await text(page)) && page.url().endsWith('/register'), 'Continue is refused until event rentals or cars is chosen');
  await page.goto(`${BASE}/register?vertical=events`, { waitUntil: 'networkidle2' });
  check(await page.$eval('input[name=rents][value=events]', (e) => e.checked), 'a link that names events preselects events');
  await page.goto(`${BASE}/register`, { waitUntil: 'networkidle2' });
  await page.type('#r-pass', 'short');
  t = await text(page);
  check(/At least 8 characters/.test(t) && /\(not yet\)/.test(await page.$eval('#r-pass', (e) => e.closest('div').parentElement.innerText)), 'password rules show live, unticked for a weak password');
  await page.click('[aria-label=Show]');
  check((await page.$eval('#r-pass', (e) => e.type)) === 'text', 'Show reveals the password');
  await page.$eval('#r-pass', (e) => { e.value = ''; });
  const sent = await startSignup(page, email, STRONG);
  check(page.url().includes('/verify-email'), 'screen 2: check your email');
  t = await text(page);
  check(t.includes(email), 'the code screen names the email');

  // Not signed in before the code.
  const probe = await fresh();
  await signInPassword(probe, email, STRONG);
  check(probe.url().includes('/verify-email'), 'signing in before confirming goes to the code screen, not into the app');

  const code = codeIn(await mailTo(email, /is your Rent Hatch code/, sent));
  check(!!code, 'the 6-digit code was mailed');
  await page.type('[data-testid=verify-code]', code === '000000' ? '111111' : '000000');
  await page.waitForFunction(() => /not right/.test(document.body.innerText), { timeout: 10000 }).catch(() => {});
  check(/not right/.test(await text(page)), 'a wrong code is refused');
  // The sign-in attempt above mailed a newer code: use the newest.
  const newest = codeIn(await mailTo(email, /is your Rent Hatch code/, sent));
  await page.$eval('[data-testid=verify-code]', (e) => { e.value = ''; });
  await page.click('[data-testid=verify-code]', { clickCount: 3 });
  await page.keyboard.press('Backspace');
  await page.type('[data-testid=verify-code]', newest);
  await page.waitForFunction(() => location.pathname === '/register' && document.querySelector('#b-name'), { timeout: 20000 }).catch(() => {});
  check(!!(await page.$('#b-name')), 'screen 3: your business');
  t = await text(page);
  check(/car classes, prices and rental rules/.test(t) && /\.renthatch\.org|\.localhost/.test(t), 'business screen explains the car setup and previews the page address');
  check(await page.$eval('#b-phone', (e) => e.placeholder.startsWith('+971')), 'phone placeholder is UAE (+971)');
  await page.type('#b-name', `Desert Wheels ${run}`);
  await page.type('#b-owner', 'Hamad Saeed');
  await page.type('#b-phone', '050 123 4567');
  await page.click('[data-testid=create-workspace]');
  await page.waitForFunction(() => location.pathname.startsWith('/onboarding/'), { timeout: 30000 }).catch(() => {});
  check(page.url().includes('/onboarding/'), 'workspace created → Quick start');
  t = await text(page);
  check(/Quick start/.test(t) && !/Warehouse|Bounce|SMTP|Phase 6|EIN/.test(t), 'Quick start has no event words or technical setup');
  const slug = page.url().split('/onboarding/')[1]?.split(/[?#]/)[0];
  await page.type('#qs-make', 'Nissan');
  await page.type('#qs-model', 'Sunny');
  await page.type('#qs-plate', 'D 48213');
  await page.click('[data-testid=quick-start-go]');
  await page.waitForFunction((s) => location.pathname === `/${s}`, { timeout: 30000 }, slug).catch(() => {});
  check(page.url().endsWith(`/${slug}`), 'Go to my dashboard → Home');
  await page.waitForSelector('[data-testid=car-checklist]', { timeout: 15000 }).catch(() => {});
  t = await text(page);
  check(/Get ready to take bookings/.test(t), 'Home shows the "Get ready" checklist');
  check(/1 of 8 done|2 of 8 done/.test(t), 'first car ticks "Add your cars"');
  check(!/turn on two-step verification for your account/i.test(await text(page, 'body > div')), 'no two-step banner on every page for a new workspace');
  await page.goto(`${BASE}/${slug}/fleet`, { waitUntil: 'networkidle2' });
  check(/D 48213/.test(await text(page, 'main')), 'the first car is in the fleet');
  await page.goto(`${BASE}/orgs`, { waitUntil: 'networkidle2' });
  t = await text(page, 'main');
  check(/Cars/.test(t) && /Sign out/.test(t), 'workspace picker: Cars badge and Sign out');
  await clickText(page, /Sign out/);
  await page.waitForFunction(() => location.pathname === '/sign-in', { timeout: 15000 }).catch(() => {});
  await signInPassword(page, email, STRONG);
  check(page.url().endsWith(`/${slug}`), 'returning owner signs in with the password and lands on Home');
}

// --- 2. pre-registration takeover is impossible ----------------------------------------------------
{
  const victim = `owner-${run}@example.test`;
  const attacker = await fresh();
  await startSignup(attacker, victim, 'Attacker-Pass-99');
  await signInPassword(attacker, victim, 'Attacker-Pass-99');
  check(attacker.url().includes('/verify-email'), 'an unconfirmed account (registered by someone else) cannot sign in');
  const owner = await fresh();
  const sent = await startSignup(owner, victim, 'Real-Owner-Pass-1');
  const code = codeIn(await mailTo(victim, /is your Rent Hatch code/, sent));
  await owner.type('[data-testid=verify-code]', code ?? '');
  await owner.waitForFunction(() => document.querySelector('#b-name'), { timeout: 20000 }).catch(() => {});
  check(!!(await owner.$('#b-name')), 'the real owner registers again, confirms the code and gets in');
  const later = await fresh();
  await signInPassword(later, victim, 'Attacker-Pass-99');
  check(/do not match/.test(await text(later)), "the first registrant's password no longer works");
}

// --- 3. no enumeration on sign-up ------------------------------------------------------------------
{
  const page = await fresh();
  const sent = await startSignup(page, 'jordan@demo.tentpole.test', 'Some-Other-Pass-1');
  check(page.url().includes('/verify-email'), 'registering an existing email shows the same "check your email" screen');
  check(/already have an account/i.test(await mailTo('jordan@demo.tentpole.test', /already have a Rent Hatch account/, sent)), 'and mails "you already have an account" instead of a code');
}

// --- 4. password guessing is locked per account ------------------------------------------------------
{
  const email = `locked-${run}@example.test`;
  const page = await fresh();
  const sent = await startSignup(page, email, STRONG);
  const code = codeIn(await mailTo(email, /is your Rent Hatch code/, sent));
  await page.type('[data-testid=verify-code]', code ?? '');
  await page.waitForFunction(() => document.querySelector('#b-name'), { timeout: 20000 }).catch(() => {});
  let last = '';
  for (let i = 0; i < 6; i++) {
    const p = await fresh();
    await signInPassword(p, email, `Wrong-guess-${i}`);
    last = await text(p);
    await p.browserContext().close();
  }
  check(/Too many attempts/.test(last), '6 wrong passwords: the account is locked for a while');
  const p = await fresh();
  await signInPassword(p, email, STRONG);
  check(/Too many attempts/.test(await text(p)), 'even the right password waits until the lock ends');
}

// --- 5. Arabic, reset links, mobile ------------------------------------------------------------------
{
  const page = await fresh(390);
  await page.goto(`${BASE}/sign-in`, { waitUntil: 'networkidle2' });
  check(!(await page.$('[aria-hidden="true"].grid-cols-3')), 'no empty progress bar on the email step (DR-08)');
  await page.click('[data-testid=lang-switch]');
  await page.waitForFunction(() => document.querySelector('[dir=rtl]'), { timeout: 10000 }).catch(() => {});
  check(!!(await page.$('[dir=rtl]')) && /تسجيل الدخول/.test(await text(page)), 'Arabic: the page mirrors and the words change');
  await page.click('[data-testid=lang-switch]');
  await page.goto(`${BASE}/reset-password?token=not-a-real-token-123`, { waitUntil: 'networkidle2' });
  check(/This link has expired/.test(await text(page)), 'a bad reset link says "expired" as soon as the page opens');
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  check(!overflow, 'no sideways scroll on a phone');
}

check(errors.length === 0, `page errors: ${errors.length}`);
await browser.close();
console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
