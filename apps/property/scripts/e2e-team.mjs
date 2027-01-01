/**
 * The property Team screen (QA AM-R-01): an owner invites staff, resends and revokes invitations, changes roles and
 * turns access off; invited people create a login or sign in and land in the workspace with the right access.
 *   E2E_BASE_URL=http://localhost:3002 node scripts/e2e-team.mjs   (PLATFORM_SMTP_URL empty: the screen shows the link)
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

const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-first-run', ...(process.platform === 'linux' ? ['--no-sandbox'] : [])], protocolTimeout: 60000 });
const errors = [];
async function fresh() {
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  await page.setViewport({ width: 1280, height: 1000 });
  await page.setExtraHTTPHeaders({ 'x-forwarded-for': `198.33.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` });
  page.on('pageerror', (e) => { errors.push(e.message); console.log('  [pageerror]', e.message, page.url()); });
  page.on('dialog', (d) => d.accept());
  return page;
}
/** Close the first-visit tour, which covers the page (once per person). */
async function skipTour(page) {
  const on = await page.waitForSelector('[data-testid=tour-buttons]', { visible: true, timeout: 6000 }).then(() => true).catch(() => false);
  if (on) { await page.evaluate(() => [...document.querySelectorAll('[data-testid=tour-buttons] button')].find((b) => b.textContent.trim() === 'Skip tour')?.click()); await sleep(500); }
}
const text = (page) => page.$eval('body', (e) => e.innerText).catch(() => '');
const waitText = (page, re, ms = 15000) => page.waitForFunction((src) => new RegExp(src).test(document.body.innerText), { timeout: ms }, re.source).then(() => true).catch(() => false);

// --- 0. a new property owner and workspace (the sign-up flow) -------------------------------
const owner = await fresh();
const ownerEmail = `owner-${run}@example.test`;
const slug = `team-${run}`;
await owner.goto(`${BASE}/register`, { waitUntil: 'networkidle2' });
await owner.type('#r-email', ownerEmail);
await owner.type('#r-pass', STRONG);
await owner.evaluate(() => [...document.querySelectorAll('label')].find((l) => /I agree to the/.test(l.textContent ?? ''))?.click());
let since = Date.now() - 1000;
await owner.click('[data-testid=register-continue]');
await owner.waitForFunction(() => location.pathname === '/verify-email', { timeout: 20000 }).catch(() => {});
const code = (await mailTo(ownerEmail, /is your .* code/, since)).match(/Subject: (\d{6}) is your [^|]* code/)?.[1] ?? '';
await owner.type('[data-testid=verify-code]', code);
await owner.waitForSelector('#ws-name', { timeout: 20000 });
await owner.type('#ws-name', `Team ${run}`);
await owner.$eval('#ws-slug', (e) => { e.value = ''; });
await owner.click('#ws-slug', { clickCount: 3 });
await owner.keyboard.press('Backspace');
await owner.type('#ws-slug', slug);
await owner.select('#ws-country', 'US');
await owner.click('button[type=submit]');
await owner.waitForFunction((s) => location.pathname === `/${s}`, { timeout: 20000 }, slug).catch(() => {});
check(owner.url().endsWith(`/${slug}`), 'setup: the owner has a new property workspace');
await skipTour(owner);
if (!owner.url().endsWith(`/${slug}`)) { console.log('  at', owner.url(), (await text(owner)).slice(0, 600)); }

// --- 1. the Team screen --------------------------------------------------------------------
let t = await text(owner);
check(/\bTeam\b/.test(t), 'the side nav shows Team to the owner');
await owner.goto(`${BASE}/${slug}/settings`, { waitUntil: 'networkidle2' });
check(!!(await owner.$('[data-testid=team-link]')), 'Property settings links to Team');
await owner.goto(`${BASE}/${slug}/settings/team`, { waitUntil: 'networkidle2' });
t = await text(owner);
check(t.includes(ownerEmail) && t.includes('(you)') && /Owner/.test(t) && /Active/.test(t), 'Team lists the owner as "(you)", Owner, Active');
check(t.includes('What each role can do') && t.includes('Accountant') && !/\b(Sales|Coach|Crew)\b/.test(t), 'the role table shows property roles only (no sales, coach or crew)');
check(!(await owner.$$eval('[data-testid=team-member] button', (b) => b.map((x) => x.textContent))).some((x) => /Disable/.test(x ?? '')), 'you cannot disable yourself (no button on your own row)');

async function invite(page, email, role, name) {
  await page.click('[data-testid=team-invite-open]');
  await page.waitForSelector('#tm-email', { visible: true });
  await page.type('#tm-email', email);
  if (name) await page.type('#tm-name', name);
  if (role) await page.select('#tm-role', role);
  await page.click('[data-testid=team-invite-send]');
  const ok = await page.waitForSelector('[data-testid=team-invite-link] input', { visible: true, timeout: 15000 }).then(() => true).catch(() => false);
  const url = ok ? await page.$eval('[data-testid=team-invite-link] input', (e) => e.value) : null;
  return url;
}
const closeDrawer = async (page) => { await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => /^(Done|Cancel)$/.test(b.textContent?.trim() ?? ''))?.click()); await sleep(400); };

// 2. no role chosen: refused, nothing created
await owner.click('[data-testid=team-invite-open]');
await owner.waitForSelector('#tm-email', { visible: true });
await owner.type('#tm-email', `norole-${run}@example.test`);
check(await owner.$eval('#tm-role', (s) => s.value) === '', 'the role starts empty (chosen on purpose, never defaulted)');
await owner.click('[data-testid=team-invite-send]');
check(await waitText(owner, /Choose a role\./), 'sending without a role says "Choose a role."');
// bad email
await owner.select('#tm-role', 'viewer');
await owner.$eval('#tm-email', (e) => { e.value = ''; });
await owner.click('#tm-email', { clickCount: 3 });
await owner.keyboard.press('Backspace');
await owner.type('#tm-email', 'not-an-email');
await owner.evaluate(() => document.querySelector('[data-testid=team-invite-form]')?.setAttribute('novalidate', ''));
await owner.click('[data-testid=team-invite-send]');
check(await waitText(owner, /Enter a valid email address\./), 'a bad email is refused');
await closeDrawer(owner);

// 3. invite a manager, an accountant (to revoke) and an admin
const mgrEmail = `manager-${run}@example.test`;
const link1 = await invite(owner, mgrEmail, 'manager', 'Maya Manager');
check(!!link1 && /\/invite\/[A-Za-z0-9_-]{20,}$/.test(link1), 'inviting a manager gives an invite link (email is off here)');
check(!!(await mailTo(mgrEmail, /invited you to Team/, Date.now() - 20000)), 'the invitation email was written (outbox)');
await closeDrawer(owner);
await owner.reload({ waitUntil: 'networkidle2' });
t = await text(owner);
check(t.includes(mgrEmail) && /Invited/.test(t) && /Manager/.test(t), 'the manager shows as Invited, Manager');

// inviting the same email again replaces the open invitation (one row, the old link dies)
const link1b = await invite(owner, mgrEmail, 'manager', 'Maya Manager');
await closeDrawer(owner);
await owner.reload({ waitUntil: 'networkidle2' });
check((await owner.$$(`[data-testid=team-invite][data-email="${mgrEmail}"]`)).length === 1 && !!link1b && link1b !== link1, 'inviting the same email again keeps one invitation with a new link');
const anon0 = await fresh();
await anon0.goto(link1 ?? `${BASE}/invite/x`, { waitUntil: 'networkidle2' });
check(/not valid/.test(await text(anon0)), 'the replaced link no longer works');
// the owner's own email: already on the team
await owner.click('[data-testid=team-invite-open]');
await owner.waitForSelector('#tm-email', { visible: true });
await owner.type('#tm-email', ownerEmail);
await owner.select('#tm-role', 'admin');
await owner.click('[data-testid=team-invite-send]');
check(await waitText(owner, /already on the team/), 'inviting someone already on the team is refused');
await closeDrawer(owner);

const accEmail = `acct-${run}@example.test`;
const linkAcc = await invite(owner, accEmail, 'accountant');
await closeDrawer(owner);
const adminEmail = `admin-${run}@example.test`;
const linkAdmin = await invite(owner, adminEmail, 'admin', 'Ada Admin');
await closeDrawer(owner);
await owner.reload({ waitUntil: 'networkidle2' });

// 4. revoke the accountant: the link stops working
const revoke = await owner.$(`[data-testid=team-invite][data-email="${accEmail}"] [data-testid=team-revoke]`);
await revoke?.click();
await sleep(2000);
await owner.reload({ waitUntil: 'networkidle2' });
check(!(await text(owner)).includes(accEmail), 'a revoked invitation leaves the list');
const stranger = await fresh();
await stranger.goto(linkAcc ?? `${BASE}/invite/x`, { waitUntil: 'networkidle2' });
check(/not valid/.test(await text(stranger)), 'the revoked link says it is not valid');

// 5. resend the manager: the old link dies, the new one works
const resend = await owner.$(`[data-testid=team-invite][data-email="${mgrEmail}"] [data-testid=team-resend]`);
await resend?.click();
await owner.waitForSelector('[data-testid=team-invite-link] input', { visible: true, timeout: 15000 }).catch(() => {});
const link2 = await owner.$eval('[data-testid=team-invite-link] input', (e) => e.value).catch(() => null);
check(!!link2 && link2 !== link1b, 'Resend makes a new link');
await stranger.goto(link1b ?? `${BASE}/invite/x`, { waitUntil: 'networkidle2' });
check(/not valid/.test(await text(stranger)), 'the old link no longer works');
await stranger.goto(`${BASE}/invite/made-up-${run}`, { waitUntil: 'networkidle2' });
check(/Invitation unavailable/.test(await text(stranger)), 'a made-up token shows "Invitation unavailable"');

// 6. the manager creates a login from the link
const mgr = await fresh();
await mgr.goto(link2 ?? `${BASE}/invite/x`, { waitUntil: 'networkidle2' });
t = await text(mgr);
check(t.includes(`Join Team ${run}`) && t.includes(mgrEmail) && /Manager/.test(t), 'the invite page names the workspace, the email and the role');
check(await mgr.$eval('#name', (e) => e.value) === 'Maya Manager', 'the name from the invitation is filled in');
await mgr.type('#password', 'short');
await mgr.click('[data-testid=team-accept] button[type=submit]');
check(await waitText(mgr, /at least \d+ characters/), 'a short password is refused');
await mgr.click('#password', { clickCount: 3 });
await mgr.keyboard.press('Backspace');
await mgr.type('#password', STRONG);
await mgr.click('[data-testid=team-accept] button[type=submit]');
check(await waitText(mgr, /agree to the Terms/), 'the Terms and Privacy agreement is required');
await mgr.click('[data-testid=team-accept] input[type=checkbox]');
await mgr.click('[data-testid=team-accept] button[type=submit]');
await mgr.waitForFunction((s) => location.pathname === `/${s}`, { timeout: 30000 }, slug).catch(() => {});
check(mgr.url().endsWith(`/${slug}`), 'the manager lands in the workspace');
await skipTour(mgr);
t = await text(mgr);
check(/Property management/.test(t) && /Properties/.test(t), 'the manager sees the property screens');
check(!/\bTeam\b/.test(t.split('Settings').slice(1).join('')) && !t.includes('Property settings'), 'the manager does not see Settings or Team in the nav');
const r404 = await mgr.goto(`${BASE}/${slug}/settings/team`, { waitUntil: 'networkidle2' });
check(r404?.status() === 404, 'the manager gets a 404 on the Team screen');
await mgr.goto(link2 ?? `${BASE}/invite/x`, { waitUntil: 'networkidle2' });
check(/already been used/.test(await text(mgr)), 'the used link says it has been used');
// the manager cannot call the Team actions (server check, not only hidden buttons)
const probe = await mgr.goto(`${BASE}/${slug}/settings`, { waitUntil: 'networkidle2' });
check(probe?.status() === 404, 'the manager gets a 404 on Property settings too');

// 7. a signed-in person opening someone else's invitation
await mgr.goto(linkAdmin ?? `${BASE}/invite/x`, { waitUntil: 'networkidle2' });
check(/this invitation is for/.test(await text(mgr)) && !(await mgr.$('[data-testid=team-accept]')), 'signed in as someone else: told to sign out, no accept button');

// 8. the admin signs up, sees Team, cannot change the owner
const adm = await fresh();
await adm.goto(linkAdmin ?? `${BASE}/invite/x`, { waitUntil: 'networkidle2' });
await adm.type('#password', STRONG);
await adm.click('[data-testid=team-accept] input[type=checkbox]');
await adm.click('[data-testid=team-accept] button[type=submit]');
await adm.waitForFunction((s) => location.pathname === `/${s}`, { timeout: 30000 }, slug).catch(() => {});
check(adm.url().endsWith(`/${slug}`), 'the admin lands in the workspace');
await skipTour(adm);
await adm.goto(`${BASE}/${slug}/settings/team`, { waitUntil: 'networkidle2' });
t = await text(adm);
check(t.includes(ownerEmail) && t.includes(mgrEmail) && t.includes(adminEmail), 'the admin sees the whole team');
const ownerRow = await adm.$(`[data-testid=team-member][data-email="${ownerEmail}"]`);
await (await ownerRow?.$('[data-testid=team-edit-open]'))?.click();
await adm.waitForSelector('[data-testid=team-edit]', { visible: true, timeout: 10000 }).catch(() => {});
check(await adm.$eval('#tm-edit-role', (s) => s.disabled).catch(() => false) && /Only an owner can change an owner/.test(await text(adm)), 'an admin cannot change the owner');
check(!(await adm.$$eval('#tm-edit-role option', (o) => o.map((x) => x.value)).catch(() => [])).includes('sales'), 'no events roles in the role list');
await closeDrawer(adm);
// an admin cannot make an owner: the option is not offered for others
const mgrRowA = await adm.$(`[data-testid=team-member][data-email="${mgrEmail}"]`);
await (await mgrRowA?.$('[data-testid=team-edit-open]'))?.click();
await adm.waitForSelector('#tm-edit-role', { visible: true });
check(!(await adm.$$eval('#tm-edit-role option', (o) => o.map((x) => x.value))).includes('owner'), 'an admin is not offered "Owner" for someone else');
await closeDrawer(adm);

// 9. the owner changes the manager to viewer, then turns access off and on
await owner.reload({ waitUntil: 'networkidle2' });
const mgrRow = await owner.$(`[data-testid=team-member][data-email="${mgrEmail}"]`);
await (await mgrRow?.$('[data-testid=team-edit-open]'))?.click();
await owner.waitForSelector('#tm-edit-role', { visible: true });
check((await owner.$$eval('#tm-edit-role option', (o) => o.map((x) => x.value))).includes('owner'), 'an owner may make someone an owner');
await owner.select('#tm-edit-role', 'viewer');
await owner.click('[data-testid=team-edit-save]');
check(await waitText(owner, /Team member updated\./), 'changing a role says "Team member updated."');
await owner.reload({ waitUntil: 'networkidle2' });
check(/Viewer/.test(await owner.$eval(`[data-testid=team-member][data-email="${mgrEmail}"]`, (e) => e.textContent ?? '')), 'the row now says Viewer');
await mgr.goto(`${BASE}/${slug}/properties`, { waitUntil: 'networkidle2' });
check(!(await text(mgr)).match(/Add a property/), 'as a viewer they can no longer add a property');

await (await owner.$(`[data-testid=team-member][data-email="${mgrEmail}"] [data-testid=team-toggle]`))?.click();
check(await waitText(owner, /Team member updated\./), 'Disable asks, then turns access off');
await owner.reload({ waitUntil: 'networkidle2' });
check(/Disabled/.test(await owner.$eval(`[data-testid=team-member][data-email="${mgrEmail}"]`, (e) => e.textContent ?? '')), 'the row says Disabled');
const off = await mgr.goto(`${BASE}/${slug}`, { waitUntil: 'networkidle2' });
check(off?.status() === 404 || !mgr.url().endsWith(`/${slug}`), 'a disabled person cannot open the workspace');
await (await owner.$(`[data-testid=team-member][data-email="${mgrEmail}"] [data-testid=team-toggle]`))?.click();
await waitText(owner, /Team member updated\./);
await mgr.goto(`${BASE}/${slug}`, { waitUntil: 'networkidle2' });
check(mgr.url().endsWith(`/${slug}`) && /Property management/.test(await text(mgr)), 'enabled again: they are back in');

// 10. an email that already has a login is asked to sign in (no second login, no password overwrite)
const seeded = process.env.E2E_EXISTING_EMAIL ?? 'jordan@demo.tentpole.test';
const link3 = await invite(owner, seeded, 'viewer');
await closeDrawer(owner);
const anon = await fresh();
await anon.goto(link3 ?? `${BASE}/invite/x`, { waitUntil: 'networkidle2' });
t = await text(anon);
check(/already has a login/.test(t) && !!(await anon.$('a[href*="/sign-in?next="]')) && !(await anon.$('#password')), 'an existing login gets "Sign in to accept", not a password form');
await owner.reload({ waitUntil: 'networkidle2' });

// 10b. a login that never confirmed its email: sign in from the invitation, confirm the code, land back on it (QA AM-P-01, QM C1)
const unEmail = `unconfirmed-${run}@example.test`;
const un = await fresh();
await un.goto(`${BASE}/register`, { waitUntil: 'networkidle2' });
await un.type('#r-email', unEmail);
await un.type('#r-pass', STRONG);
await un.evaluate(() => [...document.querySelectorAll('label')].find((l) => /I agree to the/.test(l.textContent ?? ''))?.click());
await un.click('[data-testid=register-continue]');
await un.waitForFunction(() => location.pathname === '/verify-email', { timeout: 20000 }).catch(() => {});
await un.close();
const link4 = await invite(owner, unEmail, 'viewer');
await closeDrawer(owner);
const uv = await fresh();
await uv.goto(link4 ?? `${BASE}/invite/x`, { waitUntil: 'networkidle2' });
check(/already has a login/.test(await text(uv)), 'an unconfirmed login is asked to sign in to accept');
await uv.click('a[href*="/sign-in?next="]');
await uv.waitForSelector('#si-email', { timeout: 20000 });
check(!/signed out for safety/.test(await text(uv)), 'the sign-in page does not say "signed out for safety" for an invitation');
if (!(await uv.$eval('#si-email', (e) => e.value).catch(() => ''))) await uv.type('#si-email', unEmail);
await uv.click('form button[type=submit]');
await uv.waitForSelector('#si-pass', { timeout: 20000 });
await uv.type('#si-pass', STRONG);
since = Date.now() - 1000;
await uv.click('form button[type=submit]');
await uv.waitForFunction(() => location.pathname === '/verify-email', { timeout: 20000 }).catch(() => {});
check(/next=%2Finvite%2F/.test(uv.url()), 'the code screen keeps where to go next');
const code4 = (await mailTo(unEmail, /is your .* code/, since)).match(/Subject: (\d{6}) is your [^|]* code/)?.[1] ?? '';
await uv.type('[data-testid=verify-code]', code4);
const inviteToken = (link4 ?? '').split('/invite/')[1] ?? 'x';
await uv.waitForFunction((tk) => location.pathname === `/invite/${tk}`, { timeout: 20000 }, inviteToken).catch(() => {});
check(uv.url().includes(`/invite/${inviteToken}`), 'after the code, they are back on the invitation (not the new-workspace page)');
await uv.waitForSelector('[data-testid=team-accept] button[type=submit]', { timeout: 20000 }).catch(() => {});
await uv.click('[data-testid=team-accept] button[type=submit]').catch(() => {});
await uv.waitForFunction((s) => location.pathname === `/${s}`, { timeout: 30000 }, slug).catch(() => {});
check(uv.url().endsWith(`/${slug}`), 'they join the workspace');

// 11. phone width: nothing runs off the screen
await owner.setViewport({ width: 390, height: 844, isMobile: true });
await owner.reload({ waitUntil: 'networkidle2' });
const overflow = await owner.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
check(overflow <= 1, `phone width: no sideways scroll on the page (${overflow}px)`);
await owner.screenshot({ path: resolve(import.meta.dirname, `../../../.data/team-phone-${run}.png`), fullPage: true }).catch(() => {});

check(errors.length === 0, `page errors: ${errors.length}`);
await browser.close();
console.log(fails ? `${fails} failed` : 'all passed');
process.exit(fails ? 1 : 0);
