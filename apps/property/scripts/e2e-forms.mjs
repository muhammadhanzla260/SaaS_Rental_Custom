/**
 * Forms and e-signature in a real browser (QA PR-forms, QM-F-16): add a form and the TREC flood notice, check
 * their matches, answer the flood questions, send a lease packet, the tenant confirms the emailed code and signs
 * on a phone, the agent signs, the signed copy is checked at /sign/verify, and a changed copy is not.
 * Run it after e2e-property.mjs on the same database: it uses one of the leases that script makes.
 *
 *   E2E_BASE_URL=http://localhost:3002 node apps/property/scripts/e2e-forms.mjs
 */
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import puppeteer from 'puppeteer-core';

const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:3002';
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const SLUG = 'mg-property-demo';
const SHOTS = process.env.E2E_SHOTS;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const ownerUrl = () => process.env.DATABASE_URL_OWNER ?? /^DATABASE_URL_OWNER=["']?([^"'\r\n]+)/m.exec(readFileSync(new URL('../../../.env.property', import.meta.url), 'utf8'))[1];
const { PDFDocument } = createRequire(new URL('../../../packages/verticals/property/package.json', import.meta.url))('pdf-lib');
const sql = createRequire(new URL('../../../packages/platform-db/package.json', import.meta.url))('postgres')(ownerUrl(), { max: 1 });

let failures = 0;
const check = (ok, label) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`); if (!ok) failures++; };
const errors = [];

/** A fillable PDF like the ones TREC and zipForm make. */
async function makeForm(path, title, text, checks = []) {
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  page.drawText(title, { x: 50, y: 740, size: 16 });
  const form = doc.getForm();
  let y = 700;
  for (const name of text) { page.drawText(name, { x: 50, y: y + 4, size: 10 }); form.createTextField(name).addToPage(page, { x: 220, y, width: 300, height: 18 }); y -= 30; }
  for (const name of checks) { page.drawText(name, { x: 50, y: y + 2, size: 10 }); form.createCheckBox(name).addToPage(page, { x: 220, y, width: 12, height: 12 }); y -= 30; }
  writeFileSync(path, await doc.save());
  return path;
}
const dir = `${tmpdir()}/rh-e2e-forms-${Date.now()}`;
mkdirSync(dir, { recursive: true });
const FLOOD_BOXES = ['100yr Yes', '100yr No', '500yr Yes', '500yr No', 'Flooded Yes', 'Flooded No'];
const leasePdf = await makeForm(`${dir}/lease.pdf`, 'E2E Residential Lease', ['Tenant Name', 'Address of Property', 'Monthly Rent', 'Tenant Signature', 'Date']);
const floodPdf = await makeForm(`${dir}/flood.pdf`, "Landlord's Floodplain and Flood Notice", ['Tenant Name', 'Address of Property'], FLOOD_BOXES);

const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-first-run'], protocolTimeout: 60000 });

/** A browser of its own (a person). `phone`: 390 px wide, touch. */
async function person({ phone = false } = {}) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  await page.setViewport(phone ? { width: 390, height: 844, isMobile: true, hasTouch: true } : { width: 1440, height: 1100 });
  await page.setExtraHTTPHeaders({ 'x-forwarded-for': `198.51.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` });
  page.on('pageerror', (e) => errors.push(e.message));
  const go = async (p) => { await page.goto(BASE + p, { waitUntil: 'load', timeout: 60000 }); await page.waitForNetworkIdle({ idleTime: 400, timeout: 8000, concurrency: 2 }).catch(() => {}); };
  const has = (needle, timeout = 20000) => page.waitForFunction((n) => document.body.innerText.includes(n), { timeout }, needle).then(() => true, () => false);
  /** Click the button (anywhere, drawers too) with this text, inside `within` when given. */
  const press = async (label, within = 'body') => {
    await page.waitForFunction((l, w) => [...document.querySelectorAll(`${w} button`)].some((b) => b.textContent.trim() === l && !b.disabled), { timeout: 20000 }, label, within);
    await page.evaluate((l, w) => [...document.querySelectorAll(`${w} button`)].find((b) => b.textContent.trim() === l && !b.disabled).click(), label, within);
  };
  const fill = async (sel, value) => {
    await page.waitForSelector(sel);
    await page.$eval(sel, (el, v) => {
      const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set;
      set.call(el, v);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }, value);
  };
  const shot = (name) => (SHOTS ? page.screenshot({ path: `${SHOTS}/forms-${name}.png`, fullPage: true }) : null);
  return { page, go, has, press, fill, shot };
}

async function signIn(who, email) {
  await who.go('/sign-in');
  await who.page.type('#si-email', email);
  await who.page.keyboard.press('Enter');
  await who.page.waitForSelector('#si-pass', { visible: true });
  await who.page.type('#si-pass', /#si-pass', '([^']+)'/.exec(readFileSync(new URL('./e2e-property.mjs', import.meta.url), 'utf8'))[1]);
  await who.page.keyboard.press('Enter');
  await who.page.waitForFunction(() => !location.pathname.startsWith('/sign-in'), { timeout: 30000 });
}
const skipTour = async (who) => {
  if (await who.page.$('[data-testid=tour-buttons]')) await who.page.evaluate(() => [...document.querySelectorAll('[data-testid=tour-buttons] button')].find((b) => b.textContent.trim() === 'Skip tour')?.click());
};
const latest = async (type, to) => (await sql`select m.meta->'fields' as f from messages m join tenants t on t.id = m.tenant_id
  where t.slug = ${SLUG} and m.type = ${type} and lower(m.to_address) = lower(${to}) order by m.created_at desc limit 1`)[0]?.f ?? null;
/** The newest email of this type, waiting for one that differs from `before` (the action is still saving). */
async function next(type, to, before) {
  for (let i = 0; i < 40; i++) {
    const f = await latest(type, to);
    if (f && JSON.stringify(f) !== JSON.stringify(before)) return f;
    await new Promise((r) => setTimeout(r, 250));
  }
  return null;
}

try {
  // ---------------------------------------------------------------- the office: forms in the library
  const staff = await person();
  await signIn(staff, 'jordan@demo.tentpole.test');
  const [me] = await sql`select name, email::text as email from users where email = 'jordan@demo.tentpole.test'`;
  await staff.go(`/${SLUG}/forms`);
  await skipTour(staff);
  check(await staff.has('Texas Real Estate Commission (TREC) forms'), 'forms page opens with the TREC cards');

  await staff.press('Add a form');
  await (await staff.page.waitForSelector('[data-testid=add-form] input[type=file]')).uploadFile(leasePdf);
  await staff.fill('[data-testid=add-form] [name=name]', 'E2E Residential Lease');
  await staff.fill('[data-testid=add-form] [name=kind]', 'lease');
  await staff.page.click('[data-testid=add-form] [name=rightsConfirmed]');
  await staff.press('Add the form', '[data-testid=add-form]');
  check(await staff.has('Choose where the form comes from') && !!(await staff.page.$('[data-testid=add-form] [data-testid=form-error]')), 'where a form comes from is never defaulted, and the message shows in the panel (AM-R01, DR-R06)');
  await staff.page.select('[data-testid=add-form] [name=source]', 'broker');
  await staff.press('Add the form', '[data-testid=add-form]');
  check(await staff.has('Form added'), 'a lease form is added to the library');
  await staff.go(`/${SLUG}/forms`);
  check(await staff.has('Check the matches'), 'a new form is marked to have its matches checked');

  await staff.press('Upload it', '[data-testid=trec-trec_flood]');
  await (await staff.page.waitForSelector('[data-testid=upload-trec_flood] input[type=file]')).uploadFile(floodPdf);
  await staff.fill('[data-testid=upload-trec_flood] [name=formCode]', '54-0');
  await staff.press('Add', '[data-testid=upload-trec_flood]');
  check(await staff.has("current form is 54-1"), 'an older TREC flood notice is refused');
  await staff.fill('[data-testid=upload-trec_flood] [name=formCode]', '54-1');
  await staff.press('Add', '[data-testid=upload-trec_flood]');
  check(await staff.has('Form added'), 'the TREC flood notice is added');

  const forms = await sql`select f.id, f.name from property.form_templates f join tenants t on t.id = f.tenant_id where t.slug = ${SLUG} and f.active and f.name in ('E2E Residential Lease', 'Landlord''s Floodplain and Flood Notice')`;
  const leaseForm = forms.find((f) => f.name === 'E2E Residential Lease');
  const floodForm = forms.find((f) => f.name !== 'E2E Residential Lease');
  check(!!leaseForm && !!floodForm, 'both forms are in the library');

  // A form opens to look at; Edit opens its settings.
  await staff.go(`/${SLUG}/forms/${leaseForm.id}`);
  check(!!(await staff.page.$('[data-testid=form-view]')) && !(await staff.page.$('[data-testid=form-settings]')) && !!(await staff.page.$('[data-testid=form-edit]')), 'a form opens to look at, with an Edit button');
  check(await staff.page.waitForSelector('[data-testid=form-boxes] [data-page="0"]', { timeout: 30000 }).then(() => true, () => false), 'the form itself is shown on its page');
  await staff.page.click('[data-testid=form-edit]');
  await staff.page.waitForSelector('[data-testid=form-settings]', { timeout: 20000 });
  check(staff.page.url().includes('edit=1'), 'Edit opens the settings, matches and boxes');
  check(await staff.has('We guessed what each field fills with'), 'the form page asks for the matches to be checked');
  const sample = await staff.page.evaluate(async (u) => { const r = await fetch(u); return [r.status, r.headers.get('content-type')]; }, `/${SLUG}/forms/${leaseForm.id}/preview`);
  check(sample[0] === 200 && sample[1] === 'application/pdf', 'the sample copy opens as a PDF');
  await staff.press('Looks right, save');
  check(await staff.has('Saved.'), 'the lease form matches are saved');

  await staff.go(`/${SLUG}/forms/${floodForm.id}?edit=1`);
  const box = async (name, key) => staff.fill(`[data-testid=form-settings] [name="map:${name}"]`, key);
  await box('100yr Yes', 'flood.in100yr:yes'); await box('100yr No', 'flood.in100yr:no');
  await staff.press('Looks right, save');
  check(await staff.has('Saved.'), 'the flood notice is saved with only its first question matched');
  await staff.shot('form');

  // ---------------------------------------------------------------- a lease packet
  const [l] = await sql`select l.id, p.id as property_id, p.name as home, c.display_name as tenant, c.email::text as email from property.leases l
    join tenants t on t.id = l.tenant_id join property.properties p on p.id = l.property_id and p.tenant_id = l.tenant_id
    join customers c on c.id = l.tenant_party_id and c.tenant_id = l.tenant_id
    where t.slug = ${SLUG} and l.status in ('active', 'draft') and c.email is not null order by l.created_at limit 1`;
  check(!!l, 'a lease with a tenant email is there (from e2e-property)');
  await sql`update property.properties set flood = null where id = ${l.property_id}`; // a home not answered yet
  const send = async (ids = [leaseForm.id, floodForm.id], channel = 'email') => {
    await staff.go(`/${SLUG}/leasing/leases/${l.id}`);
    await staff.press('Send or print forms');
    await staff.page.waitForSelector('[data-testid=send-packet] input[name=template]');
    await staff.page.$$eval('[data-testid=send-packet] input[name=template]', (els, ids) => els.forEach((e) => { if (ids.includes(e.value) !== e.checked) e.click(); }), ids);
    await staff.page.click(`[data-testid=send-packet] input[name=channel][value=${channel}]`);
    await staff.press('Send', '[data-testid=send-packet]');
    await new Promise((r) => setTimeout(r, 1500));
    // What the page said, so a failed check below shows why.
    try {
      console.log('      said:', (await staff.page.$$eval('[data-testid=send-packet] [role=alert], [role=status], [data-testid=send-packet] .text-danger', (els) => els.map((e) => e.textContent.trim()).filter(Boolean).join(' | '))).slice(0, 300));
    } catch { console.log('      said: (page was reloading)'); }
  };
  // The lease disclosures get their final wording, as Mark's office does once counsel approves it.
  const finalWording = await sql`update property.disclosures d set version = d.version + 1, body = regexp_replace(d.body, ${String.raw`\s*\[Placeholder wording[^\]]*\]`}, '') from tenants t
    where t.id = d.tenant_id and t.slug = ${SLUG} and d.stage = 'lease' and d.active and d.body like '%[Placeholder wording%' returning d.id`;
  check(finalWording.length > 0, 'the lease disclosures get their final wording');
  await send();
  check(await staff.has('tick boxes'), 'a flood notice with only one question matched is not sent (it would go out half ticked)');
  await staff.go(`/${SLUG}/forms/${floodForm.id}?edit=1`);
  await box('500yr Yes', 'flood.in500yr:yes'); await box('500yr No', 'flood.in500yr:no');
  await box('Flooded Yes', 'flood.flooded5yrs:yes'); await box('Flooded No', 'flood.flooded5yrs:no');
  await staff.press('Save', '[data-testid=form-settings]');
  check(await staff.has('Saved.'), 'all six flood tick boxes are matched to the flood answers');

  // Before sending: the details the forms fill in, as on file, changeable; the filled copy to look at; no send without a channel.
  await staff.go(`/${SLUG}/leasing/leases/${l.id}`);
  await staff.press('Send or print forms');
  await staff.page.waitForSelector('[data-testid=send-packet] [data-testid=form-detail]');
  const details = await staff.page.$$eval('[data-testid=send-packet] [data-testid=form-detail]', (els) => els.map((e) => [e.dataset.key, e.value]));
  check(details.some(([k, v]) => k === 'tenant.name' && v === l.tenant), `the details are shown as on file (${details.length}, tenant ${details.find(([k]) => k === 'tenant.name')?.[1]})`);
  check(await staff.page.$$eval('[data-testid=send-packet] [data-testid=form-detail], [data-testid=send-packet] input[name=channel]', (els) => els.every((e) => e.closest('label').getBoundingClientRect().height >= 44)), 'the details and choices are big enough to tap on a phone');
  const preview = await staff.page.evaluate(async (slug, lease, ids) => {
    const f = new FormData();
    f.append('mode', 'preview'); f.append('subjectType', 'lease'); f.append('subjectId', lease);
    for (const id of ids) f.append('template', id);
    f.append('value:tenant.name', 'Preview Person');
    const r = await fetch(`/${slug}/forms/filled`, { method: 'POST', body: f });
    return [r.status, r.headers.get('content-type'), new TextDecoder().decode((await r.arrayBuffer()).slice(0, 5))];
  }, SLUG, l.id, [leaseForm.id, floodForm.id]);
  check(preview[0] === 200 && preview[1] === 'application/pdf' && preview[2] === '%PDF-', `the filled copy opens before sending (${preview[0]})`);
  await staff.press('Send', '[data-testid=send-packet]');
  check(await staff.has('Choose how to send it'), 'nothing is sent until email or WhatsApp is chosen');
  await send();
  check(await staff.has("needs the landlord's flood answers"), 'the flood notice is not sent before the home has its flood answers');

  await staff.go(`/${SLUG}/properties`);
  await staff.page.evaluate((home) => [...[...document.querySelectorAll('[data-testid=property-card]')].find((c) => c.innerText.includes(home)).querySelectorAll('button')].find((b) => /flood answers/i.test(b.textContent)).click(), l.home);
  await staff.page.waitForSelector('[data-testid=flood-form] [name=in100yr]');
  for (const k of ['in100yr', 'in500yr', 'flooded5yrs']) await staff.fill(`[data-testid=flood-form] [name=${k}]`, 'no');
  await staff.press('Save', '[data-testid=flood-form]');
  check(await staff.has('Flood answers saved'), 'the flood answers are saved for the home');

  await send();
  check(await staff.has('Sent. The tenant has an email'), 'the lease and flood notice are sent to sign');
  await send();
  check(await staff.has('already out for signing'), 'sending the same forms again while they are out is refused');

  // ---------------------------------------------------------------- the tenant signs on a phone
  const tmsg = await latest('prop_sign_packet', l.email);
  check(!!tmsg?.sign_link && /Floodplain/.test(tmsg['packet.documents'] ?? ''), 'the tenant is emailed their link, naming both documents');
  const tenant = await person({ phone: true });
  await tenant.page.goto(BASE + new URL(tmsg.sign_link).pathname, { waitUntil: 'networkidle2' });
  check(await tenant.has('Documents to sign'), 'the tenant opens the signing page');
  const wide = await tenant.page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  check(wide <= 1, 'the signing page fits a 390 px phone');
  const docHref = await tenant.page.$eval('[data-testid=packet-document]', (a) => a.getAttribute('href'));
  const doc = await tenant.page.evaluate(async (u) => { const r = await fetch(u); return [r.status, (await r.text()).slice(0, 5)]; }, docHref);
  check(doc[0] === 200 && doc[1] === '%PDF-', 'the tenant can open the filled copy to read');
  const before = await latest('prop_sign_code', l.email);
  await tenant.press('Email me a code');
  const codeMail = await next('prop_sign_code', l.email, before);
  check(!!codeMail, 'a code is emailed');
  const code = codeMail['sign.code'];
  await tenant.fill('[data-testid=verify-code] [name=code]', code === '000000' ? '111111' : '000000');
  await tenant.press('Confirm');
  check(await tenant.has('not right'), 'a wrong code is refused');
  await tenant.fill('[data-testid=verify-code] [name=code]', code);
  await tenant.press('Confirm');
  await tenant.page.waitForSelector('[data-testid=sign-packet] [name=name]', { timeout: 20000 });
  // The confirmed code holds in this browser only (QA DR-10): the same link elsewhere asks for a code again.
  const other = await person({ phone: true });
  await other.page.goto(BASE + new URL(tmsg.sign_link).pathname, { waitUntil: 'networkidle2' });
  check(!!(await other.page.$('[data-testid=verify-code]')) && !(await other.page.$('[data-testid=sign-packet]')), 'another browser with the same link must confirm a code too');
  await other.page.browserContext().close();
  check(await tenant.page.$$eval('[data-testid=sign-packet] button[type=submit], [data-testid=sign-packet] input[type=checkbox]', (els) => els.every((e) => e.type === 'checkbox' ? e.getBoundingClientRect().width >= 20 : e.getBoundingClientRect().height >= 44 && e.getBoundingClientRect().width >= 300)),
    'on a phone the Sign button is full width and 44 px tall, the ticks 20 px');
  await tenant.press('Sign');
  check(await tenant.has('Type your full name to sign'), 'an empty name gets our own message, not the browser\'s');
  await tenant.page.$$eval('[data-testid=sign-packet] input[type=checkbox]', (els) => els.forEach((e) => { if (!e.checked) e.click(); }));
  await tenant.fill('[data-testid=sign-packet] [name=name]', 'Someone Else');
  await tenant.press('Sign');
  check(await tenant.has('Type your full name as it is on the documents'), 'a name that is not the tenant\'s is refused');
  await tenant.fill('[data-testid=sign-packet] [name=name]', l.tenant);
  await tenant.press('Sign');
  check(await tenant.has('You signed'), 'the tenant signs on the phone');
  await tenant.shot('tenant-signed');

  // ---------------------------------------------------------------- the agent signs, the copies are made
  const amsg = await latest('prop_sign_packet', me.email);
  check(!!amsg?.sign_link, 'the agent is emailed their link after the tenant signs');
  const agentPage = await person();
  await agentPage.page.goto(BASE + new URL(amsg.sign_link).pathname, { waitUntil: 'networkidle2' });
  const agentBefore = await latest('prop_sign_code', me.email);
  await agentPage.press('Email me a code');
  await agentPage.fill('[data-testid=verify-code] [name=code]', (await next('prop_sign_code', me.email, agentBefore))['sign.code']);
  await agentPage.press('Confirm');
  await agentPage.page.waitForSelector('[data-testid=sign-packet] [name=name]', { timeout: 20000 });
  await agentPage.page.$$eval('[data-testid=sign-packet] input[type=checkbox]', (els) => els.forEach((e) => { if (!e.checked) e.click(); }));
  await agentPage.fill('[data-testid=sign-packet] [name=name]', me.name);
  await agentPage.press('Sign');
  check(await agentPage.has('Everyone has signed'), 'the agent signs and the packet is complete');

  await staff.go(`/${SLUG}/leasing/leases/${l.id}`);
  check(await staff.has('Signed by everyone'), 'the office sees the packet signed by everyone');
  check(await staff.page.evaluate(() => [...document.querySelectorAll('[data-testid=packet] a')].some((a) => a.textContent.includes('signed copy'))), 'the signed copies are on the lease');
  const done = await sql`select count(*)::int as n from messages m join tenants t on t.id = m.tenant_id where t.slug = ${SLUG} and m.type = 'prop_sign_completed' and lower(m.to_address) in (lower(${l.email}), lower(${me.email}))`;
  check(done[0].n >= 2, 'both signers are emailed the signed copies');

  // ---------------------------------------------------------------- anyone can check a signed copy
  await tenant.page.reload({ waitUntil: 'networkidle2' });
  const signedHref = await tenant.page.$$eval('[data-testid=packet-document]', (as) => as.find((a) => a.textContent.includes('signed copy'))?.getAttribute('href'));
  const bytes = Buffer.from(await tenant.page.evaluate(async (u) => Array.from(new Uint8Array(await (await fetch(u)).arrayBuffer())), signedHref));
  writeFileSync(`${dir}/signed.pdf`, bytes);
  writeFileSync(`${dir}/changed.pdf`, Buffer.concat([bytes, Buffer.from('\n% changed')]));
  const signed = await PDFDocument.load(bytes);
  check(signed.getPageCount() > 1 && signed.getForm().getFields().length === 0, 'the signed copy is locked and has the signature certificate');
  const visitor = await person({ phone: true });
  const verify = async (file) => {
    await visitor.go('/sign/verify');
    await (await visitor.page.waitForSelector('[data-testid=verify-form] input[type=file]')).uploadFile(file);
    await visitor.press('Check it');
  };
  await verify(`${dir}/signed.pdf`);
  check(await visitor.has('Not one byte has changed since'), '/sign/verify confirms the signed copy');
  await verify(`${dir}/changed.pdf`);
  check(await visitor.has('no signed copy that matches'), '/sign/verify does not confirm a changed copy');

  // ---------------------------------------------------------------- on WhatsApp, from the office's own phone
  const emailsBefore = await sql`select count(*)::int as n from messages m join tenants t on t.id = m.tenant_id where t.slug = ${SLUG} and m.type = 'prop_sign_packet' and lower(m.to_address) = lower(${l.email})`;
  await send([floodForm.id], 'whatsapp');
  check(await staff.has('Send on WhatsApp'), 'sending on WhatsApp says to press "Send on WhatsApp"');
  await staff.go(`/${SLUG}/leasing/leases/${l.id}`);
  const wa = await staff.page.$eval('[data-testid=send-whatsapp]', (a) => ({ href: a.href, h: a.getBoundingClientRect().height, text: a.textContent.trim() })).catch(() => null);
  const waText = wa ? decodeURIComponent(new URL(wa.href).searchParams.get('text') ?? '') : '';
  check(!!wa && wa.href.startsWith('https://wa.me/') && /\/sign\/p\/[A-Za-z0-9_-]{20,}/.test(waText) && wa.h >= 44 && wa.text === 'Send on WhatsApp', `the packet has a "Send on WhatsApp" button with the link written (${wa?.href.slice(0, 40)}…)`);
  const emailsAfter = await sql`select count(*)::int as n from messages m join tenants t on t.id = m.tenant_id where t.slug = ${SLUG} and m.type = 'prop_sign_packet' and lower(m.to_address) = lower(${l.email})`;
  check(emailsAfter[0].n === emailsBefore[0].n, 'on WhatsApp the tenant is not emailed the link too');
  const waLink = waText.match(/https?:\/\/\S+\/sign\/p\/[A-Za-z0-9_-]+/)?.[0];
  if (waLink) {
    const waTenant = await person({ phone: true });
    await waTenant.page.goto(BASE + new URL(waLink).pathname, { waitUntil: 'networkidle2' });
    check(await waTenant.has('Documents to sign'), 'the link shared on WhatsApp opens the signing page on a phone');
    await waTenant.page.browserContext().close();
  }
} catch (e) {
  console.log('FAIL  stopped:', e.message);
  failures++;
} finally {
  check(errors.length === 0, `no page errors${errors.length ? `: ${errors.slice(0, 3).join(' | ')}` : ''}`);
  await browser.close();
  await sql.end();
  console.log(failures ? `${failures} FAILED` : 'ALL PASS');
  process.exit(failures ? 1 : 0);
}
