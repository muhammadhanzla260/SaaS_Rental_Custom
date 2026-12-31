/**
 * Texas REALTORS forms in a real browser: a member brokerage adds a flat PDF from zipForm, draws boxes on its
 * pages (a text box, a tick box, initials copied to every page), saves them, and prints a copy filled from a
 * lease; the owner and lease pages offer "Print to sign on paper". Run after e2e-property.mjs, with the
 * workspace switched on (association-access.mjs grant mg-property-demo ...).
 *
 *   E2E_BASE_URL=http://localhost:3022 E2E_FORM_PDF=<a flat PDF> node apps/property/scripts/e2e-association-forms.mjs
 */
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import puppeteer from 'puppeteer-core';

const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:3002';
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const SLUG = 'mg-property-demo';
const OUT = process.env.E2E_SHOTS ?? `${tmpdir()}/rh-e2e-assoc-${Date.now()}`;
mkdirSync(OUT, { recursive: true });
const ownerUrl = () => process.env.DATABASE_URL_OWNER ?? /^DATABASE_URL_OWNER=["']?([^"'\r\n]+)/m.exec(readFileSync(new URL('../../../.env.property', import.meta.url), 'utf8'))[1];
const { PDFDocument } = createRequire(new URL('../../../packages/verticals/property/package.json', import.meta.url))('pdf-lib');
const sql = createRequire(new URL('../../../packages/platform-db/package.json', import.meta.url))('postgres')(ownerUrl(), { max: 1 });

let failures = 0;
const check = (ok, label) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`); if (!ok) failures++; };
const errors = [];

let formPdf = process.env.E2E_FORM_PDF;
if (!formPdf) {
  const doc = await PDFDocument.create();
  for (let i = 0; i < 3; i++) doc.addPage([612, 792]).drawText(`E2E RESIDENTIAL LEASE page ${i + 1}`, { x: 50, y: 740, size: 14 });
  formPdf = `${OUT}/flat.pdf`;
  writeFileSync(formPdf, await doc.save());
}
const pageCount = (await PDFDocument.load(readFileSync(formPdf), { ignoreEncryption: true })).getPageCount();

const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-first-run'], protocolTimeout: 60000 });
try {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  await page.setViewport({ width: 1440, height: 1000 });
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  const go = async (p) => { await page.goto(BASE + p, { waitUntil: 'load', timeout: 60000 }); await page.waitForNetworkIdle({ idleTime: 400, timeout: 8000, concurrency: 2 }).catch(() => {}); };
  const has = (needle, timeout = 20000) => page.waitForFunction((n) => document.body.innerText.includes(n), { timeout }, needle).then(() => true, () => false);
  const press = async (label, within = 'body') => {
    await page.waitForFunction((l, w) => [...document.querySelectorAll(`${w} button`)].some((b) => b.textContent.trim() === l && !b.disabled), { timeout: 20000 }, label, within);
    await page.evaluate((l, w) => [...document.querySelectorAll(`${w} button`)].find((b) => b.textContent.trim() === l && !b.disabled).click(), label, within);
  };

  await go('/sign-in');
  await page.type('#si-email', 'jordan@demo.tentpole.test');
  await page.keyboard.press('Enter');
  await page.waitForSelector('#si-pass', { visible: true });
  await page.type('#si-pass', /#si-pass', '([^']+)'/.exec(readFileSync(new URL('./e2e-property.mjs', import.meta.url), 'utf8'))[1]);
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => !location.pathname.startsWith('/sign-in'), { timeout: 30000 });

  // ---------------------------------------------------------------- the Texas REALTORS card
  await go(`/${SLUG}/forms`);
  if (await page.$('[data-testid=tour-buttons]')) await page.evaluate(() => [...document.querySelectorAll('[data-testid=tour-buttons] button')].find((b) => b.textContent.trim() === 'Skip tour')?.click());
  check(await has('Texas REALTORS forms'), 'forms page shows the Texas REALTORS card to a member brokerage');
  check((await page.$$('[data-testid^=txr-txr_], [data-testid^=txr-tar_]')).length === 8, 'all 8 forms are listed, residential and commercial');
  let formId = await sql`select t.id from property.form_templates t join tenants w on w.id = t.tenant_id where w.slug = ${SLUG} and t.catalog_key = 'txr_2001' and t.active`.then((r) => r[0]?.id);
  if (!formId) {
    await press('Upload it', '[data-testid=txr-txr_2001]');
    await (await page.waitForSelector('[data-testid=upload-txr_2001] input[type=file]')).uploadFile(formPdf);
    await press('Add', '[data-testid=upload-txr_2001]');
    for (let i = 0; i < 40 && !formId; i++) {
      await new Promise((r) => setTimeout(r, 300));
      formId = await sql`select t.id from property.form_templates t join tenants w on w.id = t.tenant_id where w.slug = ${SLUG} and t.catalog_key = 'txr_2001' and t.active`.then((r) => r[0]?.id);
    }
    // The app opens the new form by itself: let it land before going anywhere else.
    if (formId) await page.waitForFunction((id) => location.pathname.endsWith(`/forms/${id}`), { timeout: 15000 }, formId).catch(() => {});
    await page.waitForNetworkIdle({ idleTime: 400, timeout: 8000 }).catch(() => {});
  }
  check(!!formId, 'the Residential Lease PDF is added from its card');
  await go(`/${SLUG}/forms`);
  check(await page.$eval('[data-testid=txr-txr_2001]', (el) => el.innerText.includes('Draw the boxes') || el.innerText.includes('Ready')), 'its card says what is next');
  await page.screenshot({ path: `${OUT}/1-forms-page.png`, fullPage: true });

  // ---------------------------------------------------------------- drawing boxes
  await go(`/${SLUG}/forms/${formId}?edit=1`);
  check(await has('This PDF has no fill-in fields') || await has('Boxes on the pages'), 'the form page explains the boxes');
  await page.waitForSelector('[data-page="0"]', { timeout: 30000 });
  const drawn = await page.waitForFunction(() => {
    const c = document.querySelector('[data-page="0"] canvas');
    if (!c || !c.width) return false;
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    let dark = 0;
    for (let i = 0; i < d.length; i += 4 * 97) if (d[i] < 128) dark++;
    return dark > 50;
  }, { timeout: 30000 }).then(() => true, () => false);
  check(drawn, 'pdf.js shows the page');
  check(await page.$$eval('[data-page]', (els) => els.length) === pageCount, `all ${pageCount} pages are shown`);
  // Start clean, so the run can be repeated.
  for (let i = 0; i < 400 && await page.$('[data-testid=placed-box]'); i++) {
    await page.$eval('[data-testid=placed-box]', (el) => el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: el.getBoundingClientRect().left + 2, clientY: el.getBoundingClientRect().top + 2, pointerId: 1 })));
    await page.$eval('[data-testid=placed-box]', (el) => el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerId: 1 })));
    await press('Delete', '[data-testid=box-panel]');
  }

  /** A point on a page (px from its top left), scrolled into view below the bar, in window coordinates. */
  const at = async (n, fx, fy) => {
    let r = await (await page.$(`[data-page="${n}"]`)).boundingBox();
    if (r.y + fy < 250 || r.y + fy > 900) {
      await page.evaluate((dy) => window.scrollBy(0, dy), r.y + fy - 600);
      await new Promise((res) => setTimeout(res, 150));
      r = await (await page.$(`[data-page="${n}"]`)).boundingBox();
    }
    return { x: r.x + fx, y: r.y + fy, w: r.width, h: r.height };
  };
  // A text box, dragged.
  let p = await at(0, 150, 200);
  await page.mouse.move(p.x, p.y);
  await page.mouse.down();
  await page.mouse.move(p.x + 150, p.y + 10, { steps: 5 });
  await page.mouse.move(p.x + 270, p.y + 18, { steps: 5 });
  await page.mouse.up();
  await page.waitForSelector('[data-testid=box-fills]');
  await page.select('[data-testid=box-fills]', 'tenant.name');
  check(await page.$$eval('[data-testid=placed-box]', (b) => b.some((x) => x.innerText.includes('Tenant: name'))), 'a dragged text box shows what it fills with');
  // The same words every time.
  p = await at(0, 150, 260);
  await page.mouse.click(p.x, p.y);
  await page.select('[data-testid=box-fills]', '__fixed');
  await page.type('[data-testid=box-fixed]', 'No pets');
  // A tick box, clicked.
  await page.click('[data-testid=tool-check]');
  p = await at(0, 120, 320);
  await page.mouse.click(p.x, p.y);
  await page.select('[data-testid=box-fills]', 'fixed.check');
  // Initials, on every page.
  await page.click('[data-testid=tool-text]');
  const size = await at(0, 0, 0);
  p = await at(0, size.w - 160, size.h - 40);
  await page.mouse.click(p.x, p.y);
  await page.select('[data-testid=box-fills]', 'sign.tenant.initials');
  await page.click('[data-testid=box-every-page]');
  const count = await page.$$eval('[data-testid=placed-box]', (b) => b.length);
  check(count === 3 + pageCount, `boxes drawn: ${count} (3 on page 1 and initials on each of ${pageCount} pages)`);
  check(await page.$$eval('[data-testid=placed-box]', (b) => ['Tenant: name', 'No pets', 'Tenant: initials'].every((t) => b.some((x) => x.innerText.includes(t)))), 'each box shows what it fills with');
  p = await at(0, 0, 150);
  await page.screenshot({ path: `${OUT}/2-boxes.png` });
  await page.click('[data-testid=save-boxes]');
  check(await has('Saved'), 'the boxes are saved');

  await go(`/${SLUG}/forms/${formId}?edit=1`);
  await page.waitForSelector('[data-testid=placed-box]', { timeout: 30000 });
  check(await page.$$eval('[data-testid=placed-box]', (b) => b.length) === count, 'the boxes are there after a reload');
  const row = await sql`select reviewed_at is not null as reviewed, jsonb_array_length(fields) as n from property.form_templates where id = ${formId}`;
  check(row[0].reviewed && row[0].n === count, 'saving the boxes marks the form checked');

  // On a phone a finger scrolls the form; it draws only once "Finger draws" is on (QA QM-TXR-05).
  const tap = (fx, fy) => page.$eval('[data-page="0"]', (el, [x, y]) => {
    const r = el.getBoundingClientRect();
    const o = { bubbles: true, button: 0, pointerId: 7, pointerType: 'touch', clientX: r.left + x, clientY: r.top + y };
    el.dispatchEvent(new PointerEvent('pointerdown', o));
    el.dispatchEvent(new PointerEvent('pointerup', o));
  }, [fx, fy]);
  const touchAction = () => page.$eval('[data-page="0"]', (el) => getComputedStyle(el).touchAction);
  check(/pan-y|manipulation/.test(await touchAction()), `a finger scrolls the page (touch-action: ${await touchAction()})`);
  await tap(300, 420);
  check(await page.$$eval('[data-testid=placed-box]', (b) => b.length) === count, 'a finger on the page draws nothing while "Finger draws" is off');
  await page.click('[data-testid=tool-finger]');
  check((await touchAction()) === 'none', 'with "Finger draws" on, the page takes the finger');
  await tap(300, 420);
  check(await page.$$eval('[data-testid=placed-box]', (b) => b.length) === count + 1, 'a finger draws a box with "Finger draws" on');
  await page.click('[data-testid=tool-finger]');

  // Big enough to tap, zoom, and the keyboard (QA DR-01, Dr Robert's keyboard finding).
  check(await page.$$eval('[data-testid=box-bar] button', (b) => b.every((x) => x.getBoundingClientRect().height >= 44)), 'every button in the box bar is at least 44 px tall');
  const pageWidth = () => page.$eval('[data-page="0"]', (el) => el.getBoundingClientRect().width);
  const w0 = await pageWidth();
  await page.click('[data-testid=zoom-in]');
  await page.waitForFunction((w) => document.querySelector('[data-page="0"]').getBoundingClientRect().width > w * 1.2, { timeout: 15000 }, w0).catch(() => {});
  check((await pageWidth()) > w0 * 1.2, `zoom in makes the page bigger (${Math.round(w0)} → ${Math.round(await pageWidth())} px)`);
  await page.click('[data-testid=zoom-out]');
  await page.waitForFunction((w) => Math.abs(document.querySelector('[data-page="0"]').getBoundingClientRect().width - w) < 2, { timeout: 15000 }, w0).catch(() => {});
  const before = await page.$$eval('[data-testid=placed-box]', (b) => b.length);
  await page.click('[data-testid=tool-text]');
  await page.click('[data-testid=box-add]');
  await page.waitForFunction((n) => document.querySelectorAll('[data-testid=placed-box]').length === n + 1, { timeout: 5000 }, before).catch(() => {});
  await new Promise((r) => setTimeout(r, 100));
  const focused = () => page.evaluate(() => { const el = document.activeElement; if (el?.dataset.testid !== 'placed-box') return null; const r = el.getBoundingClientRect(); return { l: r.left, w: r.width, label: el.getAttribute('aria-label') }; });
  const f0 = await focused();
  check(!!f0 && /Text box on page 1: no content yet/.test(f0.label), `"Add a box" adds a box and puts the keyboard on it (${f0?.label})`);
  check(await page.$eval('[data-testid=box-count]', (el, n) => el.innerText.startsWith(`${n + 1} boxes`), before), 'the box count changes as boxes are added');
  await page.keyboard.down('Shift'); await page.keyboard.press('ArrowRight'); await page.keyboard.up('Shift');
  const f1 = await focused();
  check(!!f1 && f1.l > f0.l + 5, 'Shift+arrow moves the box');
  await page.keyboard.down('Alt'); await page.keyboard.press('ArrowRight'); await page.keyboard.press('ArrowRight'); await page.keyboard.up('Alt');
  const f2 = await focused();
  check(!!f2 && f2.w > f1.w + 1, 'Alt+arrow makes the box wider');
  await page.keyboard.press('Delete');
  check(await page.$$eval('[data-testid=placed-box]', (b) => b.length) === before, 'Delete removes the box');
  check(await page.$$eval('[data-testid=placed-box]', (b) => b.every((x) => x.tabIndex === 0 && x.getAttribute('role') === 'button')), 'every box can be reached with Tab');

  // On a phone: the page at full width, the advice to use a computer, and the chosen box in a sheet at the bottom.
  await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  await go(`/${SLUG}/forms/${formId}?edit=1`);
  await page.waitForSelector('[data-page="0"]', { timeout: 30000 });
  check(await page.$eval('[data-testid=box-phone-note]', (el) => el.offsetParent !== null), 'a phone is told boxes are easiest to place on a computer');
  const phone = await page.$eval('[data-page="0"]', (el) => el.getBoundingClientRect().width);
  check(phone >= 330 && phone <= 390, `the page fills the phone's width (${Math.round(phone)} of 390 px)`);
  const barH = await page.$eval('[data-testid=box-bar]', (el) => el.getBoundingClientRect().height);
  await page.$eval('[data-testid=placed-box]', (el) => { el.focus(); el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
  await page.waitForSelector('[data-testid=box-panel]');
  const sheet = await page.$eval('[data-testid=box-panel]', (el) => ({ pos: getComputedStyle(el).position, bottom: Math.round(el.getBoundingClientRect().bottom) }));
  const barH2 = await page.$eval('[data-testid=box-bar]', (el) => el.getBoundingClientRect().height);
  check(sheet.pos === 'fixed' && sheet.bottom === 844, `the chosen box opens in a sheet at the bottom (${sheet.pos}, bottom ${sheet.bottom})`);
  check(barH2 <= barH + 1, `choosing a box does not grow the bar at the top (${Math.round(barH)} → ${Math.round(barH2)} px)`);
  await page.screenshot({ path: `${OUT}/2b-phone-editor.png` });
  await page.setViewport({ width: 1440, height: 1000 });

  // ---------------------------------------------------------------- print, from a lease and an owner
  const [lease] = await sql`select l.id, c.display_name as tenant from property.leases l join tenants w on w.id = l.tenant_id join customers c on c.id = l.tenant_party_id where w.slug = ${SLUG} and l.status = 'active' order by l.number limit 1`;
  await go(`/${SLUG}/leasing/leases/${lease.id}`);
  check(await page.$('[data-testid=print-forms]') !== null, 'the lease page offers "Print to sign on paper"');
  const printHref = await page.$eval('[data-testid=print-forms]', (d, id) => [...d.querySelectorAll('a[data-testid=print-form]')].map((a) => a.getAttribute('href')).find((h) => h.includes(`/forms/${id}/print?lease=`)) ?? null, formId);
  check(!!printHref, 'the Residential Lease can be printed from the lease');
  const printed = await page.evaluate(async (h) => {
    const r = await fetch(h);
    const b = new Uint8Array(await r.arrayBuffer());
    return { status: r.status, type: r.headers.get('content-type'), bytes: Array.from(b) };
  }, printHref);
  check(printed.status === 200 && printed.type === 'application/pdf', `the print copy is a PDF (${printed.status})`);
  writeFileSync(`${OUT}/printed-lease.pdf`, Buffer.from(printed.bytes));
  const out = await PDFDocument.load(Buffer.from(printed.bytes), { ignoreEncryption: true });
  check(out.getPageCount() === pageCount && out.getForm().getFields().length === 0, `the print copy has all ${pageCount} pages and nothing left to edit`);

  const [lead] = await sql`select o.id from property.owner_leads o join tenants w on w.id = o.tenant_id where w.slug = ${SLUG} limit 1`;
  if (lead) {
    await go(`/${SLUG}/owner-leads/${lead.id}`);
    check(await has('Send or print forms'), 'the owner page sends or prints forms');
    check(await page.$('[data-testid=print-forms]') !== null, 'the owner page offers "Print to sign on paper"');
    await page.screenshot({ path: `${OUT}/3-owner.png`, fullPage: true });
  }
  // ---------------------------------------------------------------- the rest of the flow (forms at every step)
  // A home's form details: residential or commercial, county, ZIP.
  await go(`/${SLUG}/properties`);
  await press('Form details');
  await page.waitForSelector('[data-testid=form-details] [name=county]');
  await page.$eval('[data-testid=form-details] [name=county]', (el) => { el.value = ''; });
  await page.type('[data-testid=form-details] [name=county]', 'Bexar');
  await page.$eval('[data-testid=form-details] [name=postalCode]', (el) => { el.value = ''; });
  await page.type('[data-testid=form-details] [name=postalCode]', '78201');
  await press('Save', '[data-testid=form-details]');
  check(await has('The forms offered for this home follow'), 'a home\'s form details are saved from Properties');

  // The condition form at move-in, from its card.
  let tarId = await sql`select t.id from property.form_templates t join tenants w on w.id = t.tenant_id where w.slug = ${SLUG} and t.catalog_key = 'tar_2006' and t.active`.then((r) => r[0]?.id);
  const tarPdf = process.env.E2E_TAR_PDF ?? formPdf;
  if (!tarId) {
    await go(`/${SLUG}/forms`);
    await press('Upload it', '[data-testid=txr-tar_2006]');
    await (await page.waitForSelector('[data-testid=upload-tar_2006] input[type=file]')).uploadFile(tarPdf);
    await press('Add', '[data-testid=upload-tar_2006]');
    for (let i = 0; i < 40 && !tarId; i++) {
      await new Promise((r) => setTimeout(r, 300));
      tarId = await sql`select t.id from property.form_templates t join tenants w on w.id = t.tenant_id where w.slug = ${SLUG} and t.catalog_key = 'tar_2006' and t.active`.then((r) => r[0]?.id);
    }    if (tarId) await page.waitForFunction((id) => location.pathname.endsWith(`/forms/${id}`), { timeout: 15000 }, tarId).catch(() => {});
    await page.waitForNetworkIdle({ idleTime: 400, timeout: 8000 }).catch(() => {});
  }
  check(!!tarId, 'the condition form is added from its card');

  // A form bigger than one request (Mark's listing agreement is 5 MB) goes up in parts (QA AM-02).
  const bigPdf = process.env.E2E_BIG_PDF;
  if (bigPdf) {
    const size = readFileSync(bigPdf).length;
    let bigId = await sql`select t.id from property.form_templates t join tenants w on w.id = t.tenant_id where w.slug = ${SLUG} and t.catalog_key = 'txr_1102' and t.active`.then((r) => r[0]?.id);
    if (!bigId) {
      await go(`/${SLUG}/forms`);
      await press('Upload it', '[data-testid=txr-txr_1102]');
      await (await page.waitForSelector('[data-testid=upload-txr_1102] input[type=file]')).uploadFile(bigPdf);
      await page.evaluate(() => { window.__progress = []; new MutationObserver(() => { const t = document.querySelector('[data-testid=upload-progress]')?.textContent; if (t && !window.__progress.includes(t)) window.__progress.push(t); }).observe(document.body, { subtree: true, childList: true, characterData: true }); });
      await press('Add', '[data-testid=upload-txr_1102]');
      for (let i = 0; i < 100 && !bigId; i++) {
        await new Promise((r) => setTimeout(r, 300));
        bigId = await sql`select t.id from property.form_templates t join tenants w on w.id = t.tenant_id where w.slug = ${SLUG} and t.catalog_key = 'txr_1102' and t.active`.then((r) => r[0]?.id);
      }
      const progress = await page.evaluate(() => window.__progress ?? []).catch(() => []);
      check(progress.some((t) => /^Sending part 1 of \d+\. Keep this page open\.$/.test(t)), `the upload says how far it is (${progress[0] ?? 'nothing shown'})`);
      await page.waitForFunction((id) => location.pathname.endsWith(`/forms/${id}`), { timeout: 15000 }, bigId).catch(() => {});
      check(page.url().includes(`/forms/${bigId}?edit=1#boxes`), 'once added, the form opens on its boxes, ready to edit: the next step');
    }
    const [stored] = bigId ? await sql`select f.size_bytes from property.form_templates t join files f on f.id = t.file_id and f.tenant_id = t.tenant_id where t.id = ${bigId}` : [];
    check(!!bigId && stored?.size_bytes === size, `a ${(size / 1048576).toFixed(1)} MB form is added whole (sent in parts)`);
    const parts = await sql`select count(*)::int as n from files where purpose = 'upload_part'`;
    check(parts[0].n === 0, 'the parts are removed once joined');
    if (bigId) {
      await go(`/${SLUG}/forms/${bigId}`);
      check(await page.waitForSelector('[data-page="0"] canvas', { timeout: 30000 }).then(() => true, () => false), 'the big form opens in the box editor (a streamed download)');
    }
  }
  await go(`/${SLUG}/forms/${tarId}?edit=1`);
  await page.waitForSelector('[data-page="0"]', { timeout: 30000 });
  if (!(await page.$('[data-testid=placed-box]'))) {
    p = await at(0, 150, 200);
    await page.mouse.click(p.x, p.y);
    await page.select('[data-testid=box-fills]', 'tenant.name');
    await page.click('[data-testid=save-boxes]');
    check(await has('Saved'), 'its boxes are saved');
  }
  await go(`/${SLUG}/leasing/leases/${lease.id}`);
  check(await page.$$eval('[data-testid=required-form]', (rows) => rows.some((r) => r.innerText.includes('Inventory and Condition') && r.innerText.includes('Move-in'))), 'the lease page lists the condition form for move-in');

  // An application: its forms, filled from what the applicant wrote.
  const [application] = await sql`select a.id from property.applications a join tenants w on w.id = a.tenant_id where w.slug = ${SLUG} and a.status not in ('withdrawn','denied') order by a.created_at limit 1`;
  if (application) {
    await go(`/${SLUG}/leasing/applications/${application.id}`);
    check(await page.$('[data-testid=application-forms]') !== null, 'the application page has its forms');
    // Only forms that belong to an application are offered there (QA DR-11): not the lease, not the move-in condition form.
    check(await page.$$eval('[data-testid=application-forms] a[data-testid=print-form]', (as, ids) => as.every((a) => !ids.some((id) => a.getAttribute('href').includes(`/forms/${id}/`))), [formId, tarId]), 'the application page does not offer the lease or the condition form');
  } else console.log('SKIP  no open application in this database');

  // An owner already on the books: forms for each of their homes.
  const [client] = await sql`select distinct x.owner_party_id as id from property.ownership_shares x join tenants w on w.id = x.tenant_id where w.slug = ${SLUG} limit 1`;
  await go(`/${SLUG}/clients/${client.id}`);
  check(await page.$('[data-testid=client-forms]') !== null, 'an owner\'s client page has forms for their home');
  check(await page.$$eval('[data-testid=client-forms] [data-testid=print-form]', (a) => a.some((x) => x.getAttribute('href').includes('?property='))), 'the owner forms print for the home');
  await page.screenshot({ path: `${OUT}/4-client.png`, fullPage: true });

  const audit = await sql`select count(*)::int as n from audit_log a join tenants w on w.id = a.tenant_id where w.slug = ${SLUG} and a.action = 'form.printed'`.catch(() => [{ n: -1 }]);
  check(audit[0].n !== 0, 'printing is recorded');
} finally {
  check(errors.filter((e) => !/favicon|ResizeObserver/.test(e)).length === 0, `no browser errors${errors.length ? `: ${errors.slice(0, 3).join(' / ')}` : ''}`);
  await browser.close();
  await sql.end();
  console.log(`Screenshots and the printed copy: ${OUT}`);
  console.log(failures ? `${failures} FAILED` : 'All passed.');
  process.exitCode = failures ? 1 : 0;
}
