/**
 * Manual check of the Plaid bank connection in a real browser, against Plaid's SANDBOX only:
 * signs in as the demo staff user, opens Connections, presses Connect bank and goes through Plaid Link
 * with the sandbox bank (First Platypus Bank, user_good / pass_good), then ties Checking to the trust
 * account and syncs. Needs the property app started on the LOCAL property database (pnpm seed:property) with PLAID_ENV=sandbox.
 *
 *   E2E_BASE_URL=http://localhost:3002 node apps/property/scripts/plaid-browser-check.mjs
 */
import puppeteer from 'puppeteer-core';

const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:3002';
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const SLUG = 'mg-property-demo';
const SHOT = process.env.E2E_SHOT;
const log = (...a) => console.log(...a);

const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-first-run'], protocolTimeout: 60000 });
let ok = false;
try {
  const page = await (await browser.createBrowserContext()).newPage();
  await page.setViewport({ width: 1280, height: 1000 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(`${BASE}/sign-in`, { waitUntil: 'networkidle2' });
  await page.type('#si-email', 'jordan@demo.tentpole.test');
  await page.keyboard.press('Enter');
  await page.waitForSelector('#si-pass', { visible: true });
  await page.type('#si-pass', 'Tentpole-2026!');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => !location.pathname.startsWith('/sign-in'), { timeout: 30000 });
  await page.goto(`${BASE}/${SLUG}/connections`, { waitUntil: 'networkidle2' });
  await page.waitForSelector('[data-testid=bank-feed-connect]', { timeout: 20000 });
  await new Promise((r) => setTimeout(r, 1500));
  // Start clean: disconnect feeds left from an earlier run (also removes them at Plaid).
  page.on('dialog', (d) => d.accept());
  for (let i = 0; i < 5; i++) {
    const n = await page.$$eval('[data-testid=bank-feed-item]', (els) => els.length);
    if (!n) break;
    await page.evaluate(() => [...document.querySelectorAll('[data-testid=bank-feed-item] button')].find((b) => b.textContent.trim() === 'Disconnect').click());
    await page.waitForFunction((k) => document.querySelectorAll('[data-testid=bank-feed-item]').length < k, { timeout: 30000 }, n);
    log('disconnected an earlier feed');
  }
  // A first-visit dialog can cover the button in a fresh session; press it directly.
  await page.$eval('[data-testid=bank-feed-connect]', (b) => b.click());

  // Plaid Link opens in an iframe from cdn.plaid.com.
  let frame = null;
  for (let i = 0; i < 40 && !frame; i++) {
    frame = page.frames().find((f) => f.url().includes('cdn.plaid.com') && f.url().includes('link'));
    if (!frame) await new Promise((r) => setTimeout(r, 500));
  }
  if (!frame) throw new Error(`Plaid Link did not open. Page says: ${(await page.evaluate(() => [...document.querySelectorAll('[role=status], [role=alert], li, [data-sonner-toast]')].map((e) => e.innerText).filter((t) => t && t.length < 300).slice(-6).join(' / ')))} · frames: ${page.frames().map((f) => f.url().slice(0, 60)).join(', ')} · errors: ${errors.join(' | ')}`);
  log('Plaid Link opened');

  const clickText = (labels) => frame.evaluate((ls) => {
    const els = [...document.querySelectorAll('button, [role=button], a, li[role=option], [role=listitem] button')];
    for (const l of ls) {
      const el = els.find((e) => e.offsetParent !== null && e.textContent.trim().toLowerCase().startsWith(l.toLowerCase()) && !e.disabled);
      if (el) { el.click(); return l; }
    }
    return null;
  }, labels);

  for (let step = 0; step < 30; step++) {
    await new Promise((r) => setTimeout(r, 1800));
    const banner = await page.evaluate(() => document.body.innerText);
    if (/Bank connected/.test(banner)) { ok = true; break; }
    const frameNow = page.frames().find((f) => f.url().includes('cdn.plaid.com') && f.url().includes('link'));
    if (!frameNow) { log('Plaid closed'); await new Promise((r) => setTimeout(r, 3000)); ok = /Bank connected|Connected/.test(await page.evaluate(() => document.body.innerText)); break; }
    frame = frameNow;
    const text = (await frame.evaluate(() => document.body.innerText)).replace(/\s+/g, ' ').slice(0, 160);
    const inputs = await frame.evaluate(() => [...document.querySelectorAll('input')].filter((i) => i.offsetParent !== null).map((i) => ({ type: i.type, name: i.name, id: i.id, ph: i.placeholder })));
    log(`step ${step}: ${text}`);
    const user = inputs.find((i) => /user|login|text/i.test(`${i.name} ${i.id} ${i.type}`) && !/search/i.test(`${i.ph} ${i.name} ${i.id}`));
    const pass = inputs.find((i) => i.type === 'password');
    const search = inputs.find((i) => /search/i.test(`${i.ph} ${i.name} ${i.id} ${i.type}`));
    const phone = inputs.find((i) => i.type === 'tel');
    if (pass && user) {
      await frame.type('input:not([type=password]):not([type=hidden])', 'user_good');
      await frame.type('input[type=password]', 'pass_good');
      await clickText(['Submit', 'Continue', 'Sign in', 'Log in']);
      continue;
    }
    if (phone) {
      if (await clickText(['Continue without phone', 'Continue as guest', 'Skip', 'Not now', 'without phone'])) continue;
    }
    if (/Select your institution/i.test(text)) {
      const empty = await frame.evaluate(() => { const i = [...document.querySelectorAll('input')].find((x) => x.offsetParent !== null); return i ? !i.value : false; });
      if (empty) { await frame.type('input', 'Platypus'); await new Promise((r) => setTimeout(r, 2000)); }
      const hit = await frame.evaluate(() => {
        const els = [...document.querySelectorAll('button, [role=button], li, [role=option]')].filter((e) => e.offsetParent !== null && /First Platypus Bank/.test(e.textContent) && e.textContent.length < 120);
        const el = els.find((e) => e.tagName === 'BUTTON' || e.getAttribute('role')) ?? els[0];
        if (el) { el.click(); return el.textContent.trim().slice(0, 60); }
        return null;
      });
      log('  institution click:', hit);
      if (hit) continue;
    }
    if (search && !/platypus/i.test(text)) {
      await frame.type('input[type=search], input[placeholder*="earch"]', 'First Platypus');
      await new Promise((r) => setTimeout(r, 1500));
      if (await clickText(['First Platypus Bank'])) continue;
    }
    if (await clickText(['First Platypus Bank'])) continue;
    const clicked = await clickText(['Continue', 'Agree', 'I agree', 'Allow', 'Connect account information', 'Submit', 'Save', 'Done', 'Finish', 'Get started']);
    if (!clicked) log('  (nothing to click yet)');
  }
  if (SHOT) await page.screenshot({ path: SHOT, fullPage: true });
  if (!ok) throw new Error('Did not reach "Bank connected"');
  log('PASS  bank connected through Plaid Link');

  // Tie Checking to the trust account and sync.
  await page.goto(`${BASE}/${SLUG}/connections`, { waitUntil: 'networkidle2' });
  const accounts = await page.$$eval('[data-testid=bank-feed-account]', (els) => els.map((e) => e.innerText.split('\n')[0]));
  log('accounts:', accounts.join(' | '));
  const idx = accounts.findIndex((a) => /checking/i.test(a));
  const forms = await page.$$('[data-testid=bank-feed-account] form');
  const select = await forms[idx].$('select');
  const trust = await select.evaluate((s) => [...s.options].find((o) => /Trust/.test(o.textContent))?.value);
  await select.select(trust);
  await (await forms[idx].$('button[type=submit]')).evaluate((b) => b.click());
  await page.waitForFunction(() => /Saved/.test(document.body.innerText), { timeout: 20000 });
  log('PASS  checking tied to the trust account');
  await page.evaluate(() => [...document.querySelectorAll('[data-testid=bank-feed-sync] button')][0]?.click());
  await page.waitForFunction(() => /Synced:/.test(document.body.innerText), { timeout: 60000 });
  log('PASS ', await page.evaluate(() => (document.body.innerText.match(/Synced:[^\n]*/) ?? [''])[0]));
  if (errors.length) log('page errors:', errors.slice(0, 5));
} catch (e) {
  log('FAIL ', e.message);
  process.exitCode = 1;
} finally {
  await browser.close();
}
