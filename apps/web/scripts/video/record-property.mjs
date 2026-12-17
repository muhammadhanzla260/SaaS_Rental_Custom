/**
 * Records the property management video's screen (property-script.md) in the property app (:3002), one
 * step per sentence, each held for as long as its sentence takes to say (speak it first: tts.mjs property ava).
 * Filmed in the fictional Hatchville Property Co. (seed:property:flows, then rebrand-demo.ts with
 * REBRAND_ENV=.env.property). Staff: Jordan Reyes. Portals: Terry Walsh (tenant, on a phone), Olivia Martinez (owner).
 * It only looks and opens dialogs; the one change it makes is connecting the test processor (moves no money).
 *   node apps/web/scripts/video/record-property.mjs          all chapters
 *   node apps/web/scripts/video/record-property.mjs 5 6      some chapters
 * Output: .data/video/property/clips/chNN*.mp4 + chNN.json
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import puppeteer from 'puppeteer-core';
import { find, newPage, opts, point, recorder, sleep, tap, typeIn } from './kit.mjs';
import { PROJECTS, VIDEO } from './script.mjs';

const BASE = 'http://localhost:3002';
const S = `${BASE}/hatchville-homes`;
const P = PROJECTS.property;
const PASSWORD = 'Tentpole-2026!';
const W = 1440;
const H = 810;
const SCALE = 4 / 3;
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const speech = JSON.parse(readFileSync(join(VIDEO, P.tts, 'ava', 'manifest.json'), 'utf8'));
const chapter = recorder({ clips: join(VIDEO, P.clips), frames: join(VIDEO, P.frames), speech });
opts.timeout = 8000;

const soft = async (p) => { try { return await p; } catch (e) { console.log(`  (skipped: ${e.message.split('\n')[0].slice(0, 120)})`); return null; } };
const go = async (page, url) => {
  await page.goto(url.startsWith('http') ? url : `${S}${url}`, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
  await page.waitForSelector('main h1, main h2', { visible: true, timeout: 60000 });
  await page.waitForNetworkIdle({ idleTime: 500, timeout: 8000 }).catch(() => {});
  await sleep(900);
};
const scrollTo = (page, y) => page.evaluate((v) => window.scrollTo({ top: v, behavior: 'smooth' }), y).then(() => sleep(1000));
/** Scroll so the element with this text sits near the top of the screen. */
const scrollToText = async (page, text, tags = 'h2, h3, p, strong, span, a, button') => {
  const y = await page.evaluate((t, s) => { const e = [...document.querySelectorAll(s)].find((x) => x.offsetParent && x.textContent.trim().toLowerCase().startsWith(t.toLowerCase())); return e ? e.getBoundingClientRect().top + window.scrollY - 120 : null; }, text, tags);
  if (y != null) await scrollTo(page, Math.max(0, y));
};
const pointAll = async (page, texts, within = 'main', tags) => { for (const t of texts) { await soft(point(page, t, within, tags)); await sleep(350); } };
const closeDialog = async (page) => { await page.keyboard.press('Escape'); await sleep(600); };

async function signIn(page, email, filmed = null) {
  await page.goto(`${BASE}/sign-in`, { waitUntil: 'networkidle2' });
  if (filmed) await filmed.shot('desk', 'full');
  await typeIn(page, '#si-email', email, filmed ? 40 : 0);
  await page.keyboard.press('Enter');
  await page.waitForSelector('#si-pass', { visible: true });
  await sleep(filmed ? 500 : 100);
  if (filmed) await filmed.shot('desk', ['#si-email', '#si-pass'], { min: 1000 });
  await typeIn(page, '#si-pass', PASSWORD, filmed ? 60 : 0);
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => !location.pathname.startsWith('/sign-in'), { timeout: 30000 });
  await page.waitForNetworkIdle({ idleTime: 600 }).catch(() => {});
}

const CHAPTERS = {
  async 1({ desk }) {
    await chapter(1, 'Getting around', { desk }, async (c) => {
      await c.step('Sign in · owners and tenants have their own logins', async () => { await signIn(desk, 'jordan@hatchville.test', c); });
      await c.step('The menu: properties, rent, payouts, month end, repairs, leasing', async () => {
        await go(desk, '/properties');
        await c.shot('desk', 'nav', { min: 1000 });
        await pointAll(desk, ['Properties', 'Rent', 'Owner payouts', 'Month end', 'Maintenance', 'Leasing', 'Reports'], 'nav', 'a');
      });
      await c.step('The operating dashboard', async () => {
        await go(desk, '/dashboard');
        await c.shot('desk', 'full');
        await sleep(800);
        await c.shot('desk', 'main', { min: 1200 });
        await pointAll(desk, ['Homes under management', 'Rent collected against due', 'Repair acknowledgment'], 'main', 'p, span, div, h3');
      });
      await c.step('Every number explained in plain words', async () => {
        const h = await soft(find(desk, 'Homes under management', 'main', 'p, span, div, h3'));
        await c.shot('desk', h ? [h] : 'main', { min: 960 });
        await sleep(600);
        await soft(point(desk, 'With an active management agreement', 'main', 'p, span, div'));
      });
    });
  },

  async 2({ desk }) {
    await go(desk, '/properties');
    await chapter(2, 'Properties and owners', { desk }, async (c) => {
      await c.step('Every home, its owner and its tenant', async () => {
        await c.shot('desk', 'main', { min: 1300 });
        await pointAll(desk, ['Cedar Duplex', 'Elm House', 'Oak Cottage', 'Pecan Place'], 'main', 'h2, h3, h4, p, strong, a, span, div');
      });
      await c.step('Owner, your fee and the repair reserve', async () => {
        const elm = await soft(find(desk, 'Elm House', 'main', 'h2, h3, h4, p, strong, a, span, div'));
        await c.shot('desk', elm ? [elm, 'Repair reserve'] : 'main', { min: 1100 });
        await pointAll(desk, ['Olivia Martinez', 'Your fee', 'Repair reserve', 'Change fee'], 'main', 'p, span, div, dd, dt, button, a');
      });
      await c.step('Rented: tenant, rent, move-out, documents · vacant: add a tenant', async () => {
        await pointAll(desk, ['Rented to Terry Walsh', 'Rent', 'Move out', 'Documents'], 'main', 'p, span, a, button');
        await c.shot('desk', 'main', { min: 1300 });
        await soft(point(desk, 'Add tenant', 'main', 'a, button'));
      });
    });
  },

  async 3({ desk }) {
    await go(desk, '/owner-leads');
    await chapter(3, 'Winning new owners', { desk }, async (c) => {
      await c.step('Every owner who asks, from first call to signed agreement', async () => {
        await c.shot('desk', 'main', { min: 1300 });
        await pointAll(desk, ['Signed', 'Time to ask for a referral'], 'main', 'p, span, h2, h3, strong');
      });
      await c.step('Your public inquiry form · meeting, proposal, signing', async () => {
        await soft(point(desk, 'Public inquiry form', 'main', 'p, span, a'));
        await scrollToText(desk, 'New inquiry');
        await c.shot('desk', 'main', { min: 1300 });
        await soft(point(desk, 'Ivan Lopez', 'main', 'p, span, strong, h3, a'));
      });
      await c.step('Onboarding: every step for a new home', async () => {
        await go(desk, '/onboarding');
        await c.shot('desk', 'main', { min: 1300 });
        await pointAll(desk, ['Comparable rents', 'Pecan Place', '6/12'], 'main', 'p, span, strong, a, div');
      });
      await c.step('A second person approves it for marketing', async () => {
        await pointAll(desk, ['Approved for marketing', 'Turnover'], 'main', 'p, span, strong, h2, h3, div');
        await c.shot('desk', 'main', { min: 1300 });
      });
    });
  },

  async 4({ desk }) {
    await go(desk, '/leasing');
    await chapter(4, 'Leasing', { desk }, async (c) => {
      await c.step('From listing to move-in · your public rentals page', async () => {
        await c.shot('desk', 'main', { min: 1300 });
        await pointAll(desk, ['New listing', 'Your public rentals page'], 'main', 'a, button, p, span');
      });
      await c.step('Applications, open ones first, income against rent', async () => {
        await scrollToText(desk, 'Applications');
        await c.shot('desk', 'main', { min: 1300 });
        await pointAll(desk, ['Alice Foster', '3.0× rent', 'Decide by 2026-12-21'], 'main', 'p, span, a, td, strong');
      });
      await c.step('Review screening, then approve, add conditions or decline', async () => {
        await tap(desk, 'Alice Foster', 'main', 'a, td, strong, span');
        await desk.waitForFunction(() => location.pathname.includes('/applications/'), { timeout: 20000 });
        await sleep(1200);
        await c.shot('desk', 'main', { min: 1300 });
        await pointAll(desk, ['Income', 'What they agreed to', 'Screening'], 'main', 'h2, h3, dt, p, span, strong');
        await scrollToText(desk, 'Decision');
        await soft(point(desk, 'Decline', 'main', 'button'));
      });
      await c.step('The lease is signed online · renewals offered in time', async () => {
        await go(desk, '/leases');
        await c.shot('desk', 'main', { min: 1300 });
        await pointAll(desk, ['Renewals to handle', 'L-00001'], 'main', 'h2, h3, td, span, a');
      });
    });
  },

  async 5({ desk }) {
    await go(desk, '/rent');
    await chapter(5, 'Rent', { desk }, async (c) => {
      await c.step('Who owes what, and every payment received', async () => {
        await c.shot('desk', 'main', { min: 1300 });
        await pointAll(desk, ['Terry Walsh', 'Owes now', 'Payments received'], 'main', 'p, span, strong, h2, h3, a');
      });
      await c.step('Bill rent · record checks and transfers', async () => {
        await soft(point(desk, 'Bill rent', 'main', 'button, a'));
        await tap(desk, 'Record payment', 'main', 'button, a');
        await sleep(1200);
        await c.shot('desk', 'full');
        await sleep(2500);
        await closeDialog(desk);
      });
      await c.step('Mark a check cleared or bounced', async () => {
        await scrollToText(desk, 'Payments received');
        await c.shot('desk', 'main', { min: 1300 });
        await pointAll(desk, ['Clearing', 'Mark cleared', 'Mark bounced', 'Bounced'], 'main', 'button, span, td, a');
      });
      await c.step('The deposit check: every payment banked in time', async () => {
        await go(desk, '/rent/deposits');
        await c.shot('desk', 'main', { min: 1300 });
        await pointAll(desk, ['Overdue', 'Record deposit'], 'main', 'span, button, p');
      });
      await c.step('Tenants pay online or by autopay', async () => {
        await go(desk, '/rent/online');
        await c.shot('desk', 'main', { min: 1300 });
        // The test processor moves no money; once connected, the tenant portal offers online payment.
        const connect = await soft(find(desk, 'Connect the test processor', 'main', 'button'));
        if (connect) { await tap(desk, connect); await desk.waitForNetworkIdle({ idleTime: 600 }).catch(() => {}); await sleep(1200); }
        await pointAll(desk, ['Online payments', 'Autopay'], 'main', 'h2, h3, p');
      });
    });
  },

  async 6({ desk }) {
    await go(desk, '/maintenance');
    await chapter(6, 'Repairs and vendors', { desk }, async (c) => {
      await c.step('Every repair from report to done · emergencies around the clock', async () => {
        await c.shot('desk', 'main', { min: 1300 });
        await pointAll(desk, ['Emergency', 'Late', 'On call'], 'main', 'span, p, h2, h3, strong');
      });
      await c.step('A work order: history, vendor and job link', async () => {
        await tap(desk, 'WO-00001', 'main', 'a');
        await desk.waitForFunction(() => /\/maintenance\/[\w-]+$/.test(location.pathname), { timeout: 20000 });
        await sleep(1200);
        await c.shot('desk', 'main', { min: 1300 });
        await pointAll(desk, ['Service targets', 'Send to Mission Handyman', 'History'], 'main', 'h2, h3, button, p');
      });
      await c.step('Above the owner\'s limit the owner approves; above the company limit, a second person', async () => {
        await go(desk, '/maintenance');
        await soft(point(desk, 'Costs above the owner', 'main', 'p'));
        await c.shot('desk', 'main', { min: 1300 });
        await sleep(800);
      });
      await c.step('Vendors: insurance for a job, a W-9 before payment', async () => {
        await go(desk, '/vendors');
        await c.shot('desk', 'main', { min: 1300 });
        await pointAll(desk, ['Insured', 'Expires soon', 'W-9 on file'], 'main', 'span, td, p');
      });
      await c.step('Bills paid from the owner\'s money in trust, by two people', async () => {
        await go(desk, '/bills');
        await c.shot('desk', 'main', { min: 1300 });
        await pointAll(desk, ['Enter bill', 'Prepare vendor payments', 'Money asked of owners'], 'main', 'a, button, h2, h3');
      });
    });
  },

  async 7({ desk }) {
    await go(desk, '/month-end');
    await chapter(7, 'Month end', { desk }, async (c) => {
      await c.step('Check the trust account against your bank', async () => {
        await c.shot('desk', 'main', { min: 1300 });
        await pointAll(desk, ['Import the trust bank statement', 'Match anything left over'], 'main', 'h2, h3, p, strong');
      });
      await c.step('Paste the statement; most lines match by themselves', async () => {
        const b = await soft(find(desk, 'Import bank statement', 'main', 'button, a'));
        if (b) { await tap(desk, b); await sleep(1300); await c.shot('desk', 'full'); await sleep(2600); await closeDialog(desk); }
      });
      await c.step('Bank, books and client balances agree; a second person approves', async () => {
        await scrollToText(desk, 'Months');
        await c.shot('desk', 'main', { min: 1300 });
        await pointAll(desk, ['$1,500.00', 'Closed'], 'main', 'td, span');
      });
      await c.step('Owner statements, one per owner, never changed', async () => {
        await scrollToText(desk, 'Owner statements');
        await c.shot('desk', 'main', { min: 1300 });
        await soft(point(desk, 'Olivia Martinez', 'main', 'td, span'));
      });
    });
  },

  async 8({ desk }) {
    await go(desk, '/payouts');
    await chapter(8, 'Owner payouts', { desk }, async (c) => {
      await c.step('Cleared money only, once last month is closed', async () => {
        await c.shot('desk', 'main', { min: 1300 });
        await sleep(700);
      });
      await c.step('Move your fees, then prepare the payout batch', async () => {
        await pointAll(desk, ['Move cleared fees to operating', 'Prepare payout batch'], 'main', 'button, a');
      });
      await c.step('A second person approves', async () => {
        await soft(point(desk, 'A second person approves', 'main', 'h2, h3, p, strong'));
        await sleep(800);
      });
      await c.step('Bank accounts confirmed by phone', async () => {
        await scrollToText(desk, 'Owners');
        await c.shot('desk', 'main', { min: 1300 });
        await pointAll(desk, ['Trusted phone', 'Add trusted phone', 'Add bank account'], 'main', 'span, button, p, dt');
      });
    });
  },

  async 9({ desk }) {
    await go(desk, '/move-out');
    await chapter(9, 'Move-out and deposits', { desk }, async (c) => {
      await c.step('Deductions, approved by a second person', async () => {
        await c.shot('desk', 'main', { min: 1300 });
        await pointAll(desk, ['Dana Price', 'Waiting for approval', 'Repair two holes in hallway wall'], 'main', 'p, span, strong, h3');
      });
      await c.step('Move-in and move-out, side by side', async () => {
        const cmp = await soft(find(desk, 'Move-in vs move-out', 'main', 'a, button'));
        if (cmp) { await tap(desk, cmp); await desk.waitForFunction(() => location.pathname.includes('/compare/'), { timeout: 20000 }).catch(() => {}); await sleep(1300); }
        await c.shot('desk', 'main', { min: 1300 });
        await pointAll(desk, ['Floors and carpet', 'Walls, paint and ceilings', 'Worse'], 'main', 'td, span');
      });
      await c.step('Held, kept, refunded, and the date it is due', async () => {
        await go(desk, '/move-out');
        await soft(point(desk, 'Refund due by', 'main', 'dt, span, p'));
        const h = await soft(find(desk, 'Held $1,400.00', 'main', 'p, span, strong, div'));
        await c.shot('desk', h ? [h] : 'main', { min: 1100 });
        await sleep(800);
      });
    });
  },

  async 10({ browser }) {
    const ownerCtx = await browser.createBrowserContext();
    const owner = await ownerCtx.newPage();
    await owner.setViewport({ width: W, height: H, deviceScaleFactor: SCALE });
    await signIn(owner, 'olivia@example.test');
    const tenantCtx = await browser.createBrowserContext();
    const tenant = await tenantCtx.newPage();
    await tenant.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    await signIn(tenant, 'terry@example.test');
    await chapter(10, 'Owner and tenant portals', { owner, tenant }, async (c) => {
      await c.step('The owner portal: homes, statements, money held', async () => {
        await c.shot('owner', 'full');
        await pointAll(owner, ['Held for you', 'Still clearing', 'Monthly statements'], 'main', 'p, span, h2, h3, dt');
        await scrollToText(owner, 'Repairs');
        await c.shot('owner', 'main', { min: 1300 });
      });
      await c.step('Tenants: balance, pay online, report a repair, documents', async () => {
        await c.shot('tenant', 'full');
        await pointAll(tenant, ['You owe', 'Pay rent'], 'main', 'p, span, h2, h3, button, a');
        await scrollToText(tenant, 'Repairs');
        await soft(point(tenant, 'Report a repair', 'main', 'button, a'));
        await scrollToText(tenant, 'Documents');
      });
    });
    await ownerCtx.close();
    await tenantCtx.close();
  },

  async 11({ desk }) {
    await go(desk, '/reports');
    await chapter(11, 'Reports, documents and compliance', { desk }, async (c) => {
      await c.step('Reports, ready as a spreadsheet or PDF', async () => {
        await c.shot('desk', 'main', { min: 1300 });
        await pointAll(desk, ['Rent roll', 'Who owes rent (aged)', 'Owner balances', 'Trust account check (three-way)'], 'main', 'a, h3, strong, span');
      });
      await c.step('Documents, shared as you choose', async () => {
        await go(desk, '/documents');
        await c.shot('desk', 'main', { min: 1300 });
        await pointAll(desk, ['Team only', 'Owner', 'Tenant'], 'main', 'span, td');
      });
      await c.step('Notices: every email and text, and why any were not sent', async () => {
        await go(desk, '/notices');
        await c.shot('desk', 'main', { min: 1300 });
        await sleep(800);
      });
      await c.step('The compliance calendar keeps reviews on time', async () => {
        await go(desk, '/compliance');
        await c.shot('desk', 'main', { min: 1300 });
        await pointAll(desk, ['For the weekly review', 'To do'], 'main', 'h2, h3, p');
      });
    });
  },

  async 12({ desk }) {
    await go(desk, '/settings');
    await chapter(12, 'Settings', { desk }, async (c) => {
      await c.step('Your business rules: payments, billing, fees, limits', async () => {
        await c.shot('desk', 'main', { min: 1300 });
        await pointAll(desk, ['Payment methods you accept', 'Bill rent automatically', 'Leasing fees'], 'main', 'h2, h3, p, legend, label, span');
      });
      await c.step('Two approvers and no overdraft, always on', async () => {
        await scrollTo(desk, 0);
        await soft(point(desk, 'A second approver for money going out', 'main', 'p'));
        await c.shot('desk', 'main', { min: 1300 });
        await sleep(800);
      });
    });
  },
};

// --- run -------------------------------------------------------------------------------------------
const want = process.argv.slice(2).filter((a) => /^\d+$/.test(a)).map(Number);
const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: [`--force-device-scale-factor=${SCALE}`], protocolTimeout: 180000 });
const desk = await newPage(browser, { width: W, height: H, deviceScaleFactor: SCALE });
// The first-visit tour is not filmed: it would sit over every screen (it is remembered per browser).
await desk.evaluateOnNewDocument(() => { const get = Storage.prototype.getItem; Storage.prototype.getItem = function (k) { return String(k).startsWith('rh-property-tour:') ? 'seen' : get.call(this, k); }; });
try {
  if (want.length && !want.includes(1)) await signIn(desk, 'jordan@hatchville.test');
  for (const id of Object.keys(CHAPTERS).map(Number)) {
    if (want.length && !want.includes(id)) continue;
    await desk.bringToFront();
    await CHAPTERS[id]({ desk, browser });
  }
} catch (e) {
  console.log(`FAILED: ${e.message}`);
  await desk.screenshot({ path: join(VIDEO, P.clips, 'zz-failure.png') }).catch(() => {});
  process.exitCode = 1;
} finally {
  await browser.close();
}
