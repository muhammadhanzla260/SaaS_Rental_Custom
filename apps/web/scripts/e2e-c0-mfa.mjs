/**
 * C0 two-step verification, in a real browser (dev server running, demo data seeded):
 * banner for an admin without 2FA → set up (scan key → TOTP code → backup codes) → sign out →
 * password then code → in; a wrong code is refused; a backup code works once; turn it off again.
 *
 *   node apps/web/scripts/e2e-c0-mfa.mjs
 */
import { createHmac } from 'node:crypto';
import puppeteer from 'puppeteer-core';

const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:3000';
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const EMAIL = 'alex@demo.tentpole.test';
const PASSWORD = 'Tentpole-2026!';
const SLUG = 'freedom-fun-demo';

/** RFC 6238 TOTP (SHA-1, 6 digits, 30 s), as authenticator apps compute it. */
function totp(secretB32, at = Date.now()) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const c of secretB32.replace(/=+$/, '').toUpperCase()) bits += alphabet.indexOf(c).toString(2).padStart(5, '0');
  const key = Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 1000 / 30)));
  const h = createHmac('sha1', key).update(counter).digest();
  const o = h[h.length - 1] & 0xf;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

let failures = 0;
const check = (ok, label) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`);
  if (!ok) failures++;
};

const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-first-run', ...(process.platform === 'linux' ? ['--no-sandbox'] : [])], protocolTimeout: 60000 });
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 900 });
await page.setExtraHTTPHeaders({ 'x-forwarded-for': `198.19.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
const go = (p) => page.goto(BASE + p, { waitUntil: 'networkidle2', timeout: 60000 });
const typeInto = async (sel, text) => {
  await page.waitForSelector(sel, { visible: true });
  await page.focus(sel);
  await page.keyboard.down('Control');
  await page.keyboard.press('KeyA');
  await page.keyboard.up('Control');
  await page.keyboard.press('Backspace');
  await page.type(sel, text);
};
const clickText = (text) =>
  page.evaluate((t) => [...document.querySelectorAll('button')].find((b) => b.textContent?.trim().startsWith(t) && !b.disabled)?.click(), text);

async function passwordStep() {
  await page.deleteCookie(...(await page.cookies()));
  await go('/sign-in');
  await typeInto('#si-email', EMAIL);
  await page.keyboard.press('Enter');
  await typeInto('#si-pass', PASSWORD);
  await page.keyboard.press('Enter');
}

// 1. Admin without 2FA: development suggests it with a banner (production would require it).
await passwordStep();
await page.waitForFunction(() => !location.pathname.startsWith('/sign-in'), { timeout: 30000 });
await go(`/${SLUG}`);
check(await page.evaluate(() => document.body.innerText.includes('turn on two-step verification')), 'admin without 2FA sees the suggestion banner');

// 2. Set it up.
await go(`/account/security?next=/${SLUG}`);
await clickText('Set up two-step verification');
await typeInto('#sec-pass', PASSWORD);
await clickText('Continue');
await page.waitForSelector('[data-testid=totp-secret]', { visible: true, timeout: 20000 });
const secret = await page.$eval('[data-testid=totp-secret]', (e) => e.textContent.trim());
const qrOk = await page.$eval('[role=img][aria-label^="QR"] svg', (e) => e.getBoundingClientRect().width > 100).catch(() => false);
check(secret.length >= 16 && qrOk, `QR code and manual key shown (${secret.length}-character key)`);
await typeInto('#sec-code', '000000');
await clickText('Confirm and switch on');
await page.waitForFunction(() => document.body.innerText.includes('That code is not right'), { timeout: 15000 }).catch(() => {});
check(await page.evaluate(() => document.body.innerText.includes('That code is not right')), 'a wrong code is refused during setup');
await typeInto('#sec-code', totp(secret));
await clickText('Confirm and switch on');
await page.waitForSelector('[data-testid=backup-codes] li', { visible: true, timeout: 20000 });
const backups = await page.$$eval('[data-testid=backup-codes] li', (els) => els.map((e) => e.textContent.trim()));
check(backups.length === 10, `10 backup codes shown once (${backups.length})`);
await page.screenshot({ path: 'scripts/shots/c0-mfa-codes.png' }).catch(() => {});

// 3. Sign out, sign in: password then code.
await passwordStep();
await page.waitForSelector('#si-code', { visible: true, timeout: 20000 });
check(true, 'after the password, sign-in asks for the code');
const cookiesBefore = (await page.cookies()).map((c) => c.name);
check(!cookiesBefore.some((n) => /session_token$/.test(n)), 'no session exists before the code is entered');
await page.screenshot({ path: 'scripts/shots/c0-mfa-signin.png' }).catch(() => {});
await typeInto('#si-code', '123456');
await page.keyboard.press('Enter');
await page.waitForFunction(() => document.body.innerText.includes('That code is not right'), { timeout: 15000 }).catch(() => {});
check(await page.evaluate(() => document.body.innerText.includes('That code is not right')), 'a wrong code is refused at sign-in');
// A fresh code (the setup code may be the same window; wait for the next one if so). Authenticator
// codes roll every 30 s, so a code typed at a window edge can expire in flight: one retry with the next
// window, exactly what a person would do, and the on-screen message is printed if it still fails.
for (let attempt = 1; attempt <= 2; attempt++) {
  await new Promise((r) => setTimeout(r, 31000 - (Date.now() % 30000)));
  await typeInto('#si-code', totp(secret));
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => !location.pathname.startsWith('/sign-in'), { timeout: 15000 }).catch(() => {});
  if (!new URL(page.url()).pathname.startsWith('/sign-in')) break;
  console.log(`  (attempt ${attempt} refused: ${await page.evaluate(() => document.querySelector('[role=alert], .text-danger-fg')?.textContent ?? 'no message')})`);
}
check(!new URL(page.url()).pathname.startsWith('/sign-in'), `the right code signs in (→ ${new URL(page.url()).pathname})`);
await go(`/${SLUG}`);
check(!(await page.evaluate(() => document.body.innerText.includes('turn on two-step verification'))), 'banner gone once 2FA is on');

// 4. Backup code works once.
await passwordStep();
await page.waitForSelector('#si-code', { visible: true, timeout: 20000 });
await clickText('Lost your phone?');
await typeInto('#si-code', backups[0]);
await page.keyboard.press('Enter');
await page.waitForFunction(() => !location.pathname.startsWith('/sign-in'), { timeout: 30000 }).catch(() => {});
check(!new URL(page.url()).pathname.startsWith('/sign-in'), 'a backup code signs in');
await passwordStep();
await page.waitForSelector('#si-code', { visible: true, timeout: 20000 });
await clickText('Lost your phone?');
await typeInto('#si-code', backups[0]);
await page.keyboard.press('Enter');
await page.waitForFunction(() => document.body.innerText.includes('already used'), { timeout: 15000 }).catch(() => {});
check(await page.evaluate(() => document.body.innerText.includes('already used')), 'the same backup code is refused the second time');

// 5. Clean up: sign in with another backup code and turn 2FA off (keeps the demo login simple).
await typeInto('#si-code', backups[1]);
await page.keyboard.press('Enter');
await page.waitForFunction(() => !location.pathname.startsWith('/sign-in'), { timeout: 30000 });
await go('/account/security');
await clickText('Turn off');
await typeInto('#sec-pass', PASSWORD);
await clickText('Turn off two-step verification');
await page.waitForFunction(() => document.body.innerText.includes('Set up two-step verification'), { timeout: 20000 }).catch(() => {});
check(await page.evaluate(() => document.body.innerText.includes('Set up two-step verification')), 'turned off again with the password');

check(errors.length === 0, `page errors: ${errors.length}${errors.length ? ' — ' + errors.join(' | ') : ''}`);
await browser.close();
console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
