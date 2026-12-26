/**
 * Leads board, dragging (production build, demo seed). A drag does the real step on the order:
 * Quote sent -> Booked opens Payment options on the order; Booked -> Refunded opens Cancel with Refund picked;
 * Booked -> Completed asks, then completes and the card moves; New -> Quote sent is refused (quotes are sent from
 * the order page). The "Move to" picker offers the same moves and never Quote sent.
 *   E2E_BASE_URL=http://localhost:3000 node apps/web/scripts/e2e-leads-drag.mjs
 */
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import puppeteer from 'puppeteer-core';

const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:3000';
const S = '/freedom-fun-demo';
const OUT = join(resolve(import.meta.dirname, '../../..'), '.screenshots/leads');
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const check = (cond, msg) => { console.log(`${cond ? 'PASS' : 'FAIL'} ${msg}`); if (!cond) failures++; };
const errors = [];

const browser = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true, protocolTimeout: 120000 });
const page = await browser.newPage();
await page.setViewport({ width: 1600, height: 1000 });
await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
page.on('pageerror', (e) => errors.push(e.message));
page.on('dialog', (d) => d.accept().catch(() => {}));
const go = async (path) => { await page.goto(`${BASE}${path}`, { waitUntil: 'domcontentloaded' }); await sleep(1800); };
const text = () => page.evaluate(() => document.body.innerText);

/** The board as { stage: [names] }. */
const board = () => page.$$eval('section[data-stage]', (s) => Object.fromEntries(s.map((x) => [x.dataset.stage, [...x.querySelectorAll('[data-lead] a > div:first-child > p > span:last-child')].map((p) => p.innerText.trim())])));
/** Drag the card of `name` onto column `stage` with the browser's own drag events. */
const drag = (name, stage) => page.evaluate((n, st) => {
  const card = [...document.querySelectorAll('[data-lead]')].find((c) => c.querySelector('a > div:first-child > p > span:last-child')?.innerText.trim() === n);
  const col = document.querySelector(`section[data-stage="${st}"]`);
  if (!card || !col) return false;
  const dt = new DataTransfer();
  card.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
  col.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
  col.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
  card.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: dt }));
  return true;
}, name, stage);

try {
  await go('/sign-in');
  await page.type('#si-email', 'jordan@demo.tentpole.test');
  await page.keyboard.press('Enter');
  await page.waitForSelector('#si-pass', { visible: true });
  await page.type('#si-pass', 'Tentpole-2026!');
  await page.keyboard.press('Enter');
  await sleep(3500);

  await go(`${S}/leads`);
  let b = await board();
  console.log('  start:', JSON.stringify(b));
  const quoteName = b.quote_sent[0];
  const draftName = b.new[0];
  const [bookedA, bookedB] = b.booked;
  check(!!quoteName && !!draftName && !!bookedA && !!bookedB, 'demo data has a quote, a draft and two bookings');

  // New -> Quote sent: refused, nothing moves.
  check(await drag(draftName, 'quote_sent'), 'drag draft to Quote sent');
  await sleep(800);
  check(/Send the quote from the order page/.test(await text()), 'New -> Quote sent is refused with a message');
  check((await board()).new.includes(draftName), 'the draft stays in New');

  // Quote sent -> Booked: the order opens with Payment options.
  await drag(quoteName, 'booked');
  await page.waitForFunction(() => location.pathname.includes('/orders/'), { timeout: 20000 });
  await sleep(2500);
  check(/Payment options ·/.test(await text()), 'Quote sent -> Booked opens Payment options on the order');
  check(!page.url().includes('do='), 'the instruction is dropped from the address');
  await page.screenshot({ path: join(OUT, '3-drag-book.png') });

  // Booked -> Refunded: Cancel opens with Refund picked.
  await go(`${S}/leads`);
  await drag(bookedA, 'refunded');
  await page.waitForFunction(() => location.pathname.includes('/orders/'), { timeout: 20000 });
  await sleep(2500);
  const picked = await page.$$eval('[role="radio"][aria-checked="true"]', (r) => r.map((x) => x.innerText.split('\n')[0].trim()));
  check(/Cancel .*\?/.test(await text()), 'Booked -> Refunded opens Cancel');
  check(picked.includes('Refund'), `Refund is already picked (${picked.join(', ')})`);
  await page.screenshot({ path: join(OUT, '4-drag-refund.png') });

  // Booked -> Completed: asks, then completes; the card moves by itself.
  await go(`${S}/leads`);
  await drag(bookedB, 'completed');
  await sleep(800);
  check(/Mark completed/.test(await text()), 'Booked -> Completed asks first');
  await page.evaluate(() => [...document.querySelectorAll('button')].find((x) => x.innerText.trim() === 'Mark completed').click());
  await sleep(3000);
  b = await board();
  check(b.completed.includes(bookedB) && !b.booked.includes(bookedB), `${bookedB} moved to Completed`);
  check(/is completed\./.test(await text()), 'confirmation shown');

  // A completed order is closed: no more moves.
  await drag(bookedB, 'cancelled');
  await sleep(800);
  check(/This order is closed/.test(await text()), 'a completed card cannot be moved');

  // Move to (phones and keyboards): same moves, never Quote sent.
  const opts = await page.evaluate((n) => {
    const card = [...document.querySelectorAll('[data-lead]')].find((c) => c.querySelector('a > div:first-child > p > span:last-child')?.innerText.trim() === n);
    return [...(card?.querySelectorAll('select option') ?? [])].map((o) => o.textContent);
  }, draftName);
  check(opts.length > 1 && !opts.includes('Quote sent'), `Move to on a draft: ${opts.slice(1).join(', ')}`);
  await page.screenshot({ path: join(OUT, '5-after.png'), fullPage: true });
} catch (e) {
  console.log('FAIL', e.message);
  failures++;
} finally {
  await browser.close();
}
check(errors.length === 0, `no browser errors${errors.length ? `: ${errors.join(' / ')}` : ''}`);
console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
