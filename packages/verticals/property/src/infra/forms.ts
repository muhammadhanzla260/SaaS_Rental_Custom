/**
 * The form library. A workspace uploads its forms once (TREC notices, Texas REALTORS forms exported from
 * zipForm, attorney forms, its own), each a PDF with fill-in fields. Every field is matched to a piece of
 * Rent Hatch data, so each copy fills itself from the lease or the owner. A form can be required for a
 * step (signing up an owner, a new lease): the step waits until it is signed in Rent Hatch, or until a
 * copy signed elsewhere (zipForm, Authentisign, paper) is uploaded for it.
 *
 * A form's file never changes: new wording is a new version in the same family, and the old one is kept
 * for every packet that used it.
 */
import { createHash } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { degrees, PDFCheckBox, PDFDocument, PDFDropdown, type PDFFont, type PDFPage, PDFRadioGroup, PDFSignature, PDFTextField, StandardFonts } from 'pdf-lib';
import { z } from 'zod';
import { type Actor, audit, getFile, OrgError, readFileBytes, storeFile, type UploadedFile } from '@rental/platform';
import type { Db, Tx } from '../db';
import {
  cleanFormEdits, ASSOCIATION_FORMS, type Association, associationForm, boxName, FORM_DATA_KEYS, FORM_KINDS, FORM_SOURCES, FORM_STAGES, type FloodAnswers, type FormKind, type FormStage, fixedText, formDataKey, formFits, guessMapping,
  parseBox, type PropertyUse, REGULATOR_FORMS, UPLOAD_PARTS_MAX_BYTES, regulatorForm, SIGNER_ROLES, type SignerRole,
} from '../domain/forms';
import { P } from '../domain/settings';
import { settingTx } from './config';
import { usdText } from './notices';
import { run, today } from './run';

const rows = async <T>(tx: Tx, q: ReturnType<typeof sql>) => Array.from(await tx.execute(q)) as T[];
const sha = (b: Buffer | Uint8Array) => createHash('sha256').update(b).digest('hex');
const member = (actor: Actor) => {
  if (actor.type !== 'user' || !actor.userId) throw new OrgError('A team member must do this.', 'forbidden');
  return actor.userId;
};

// ---------------------------------------------------------------- PDF fields

export type PdfField = { name: string; type: 'text' | 'check' | 'choice' | 'signature' };

/** The fill-in fields of a PDF. A radio group becomes one tick-box per choice ("field#choice"). */
export async function readPdfFields(bytes: Buffer): Promise<PdfField[]> {
  let doc: PDFDocument;
  try {
    doc = await PDFDocument.load(bytes, { updateMetadata: false });
  } catch (e) {
    if (String(e).includes('encrypted')) throw new OrgError('This PDF is locked (encrypted). Save an unlocked copy, for example by printing it to PDF from zipForm, and upload that.', 'invalid');
    throw new OrgError('This file could not be read as a PDF. Save it again as a PDF and retry.', 'invalid');
  }
  let all;
  try {
    all = doc.getForm().getFields();
  } catch {
    // Starts like a PDF but its insides are damaged (QA JG-R09).
    throw new OrgError('This file could not be read as a PDF. Save it again as a PDF and retry.', 'invalid');
  }
  const out: PdfField[] = [];
  for (const f of all) {
    const name = f.getName();
    if (f instanceof PDFTextField) out.push({ name, type: 'text' });
    else if (f instanceof PDFCheckBox) out.push({ name, type: 'check' });
    else if (f instanceof PDFRadioGroup) for (const o of f.getOptions()) out.push({ name: `${name}#${o}`, type: 'check' });
    else if (f instanceof PDFDropdown) out.push({ name, type: 'choice' });
    else if (f instanceof PDFSignature) out.push({ name, type: 'signature' });
  }
  return out;
}

/** Field name to data key. Only keys that exist, and tick-boxes only to yes/no data. */
export type FormMapping = Record<string, string>;

function cleanMapping(fields: PdfField[], mapping: Record<string, string>): FormMapping {
  const out: FormMapping = {};
  for (const f of fields) {
    const key = mapping[f.name];
    const k = key ? formDataKey(key) : null;
    if (!k) continue;
    if ((f.type === 'check') !== (k.type === 'check')) continue;
    out[f.name] = k.key;
  }
  return out;
}

/** The first letter the forms' font (Helvetica, Western European letters) cannot print, or null. Spaces and line breaks are fine. */
export function unprintableIn(font: PDFFont, text: string): string | null {
  for (const ch of text) {
    if (/\s/.test(ch)) continue;
    try { font.encodeText(ch); } catch { return ch; }
  }
  return null;
}

let standardFont: Promise<PDFFont> | null = null;
/** The same check without a form at hand (a typed signature, before it is put on the forms). */
export async function unprintable(text: string): Promise<string | null> {
  standardFont ??= PDFDocument.create().then((d) => d.embedFont(StandardFonts.Helvetica));
  return unprintableIn(await standardFont, text);
}

/**
 * Fill a form. Text fields get their value; tick-boxes are ticked when their value is "true". With
 * `flatten` the fields become part of the page, so the copy cannot be edited afterwards.
 *
 * Nothing fails quietly (QA QM-F-02): a value the font cannot print, a field that cannot be filled, or a
 * copy that cannot be locked stops with a message naming the form and the field, instead of a blank or
 * still-editable legal form.
 */
/**
 * Where to write in a drawn box on a page that may be turned (/Rotate, QA QM-TXR-07). Boxes are in the page's own
 * points; the words must read upright as the page is shown. `at(lx, ly)` turns a point measured from the box's
 * bottom-left as shown into page points; `w`/`h` are the box's width and height as shown.
 */
function shownBox(page: PDFPage, box: { x: number; y: number; w: number; h: number }) {
  const r = (((page.getRotation().angle % 360) + 360) % 360) as 0 | 90 | 180 | 270;
  const turned = r === 90 || r === 270;
  const corner = r === 90 ? [box.x + box.w, box.y] : r === 180 ? [box.x + box.w, box.y + box.h] : r === 270 ? [box.x, box.y + box.h] : [box.x, box.y];
  const at = (lx: number, ly: number) => {
    const [dx, dy] = r === 90 ? [-ly, lx] : r === 180 ? [-lx, -ly] : r === 270 ? [ly, -lx] : [lx, ly];
    return { x: corner[0]! + dx, y: corner[1]! + dy };
  };
  return { w: turned ? box.h : box.w, h: turned ? box.w : box.h, at, rotate: degrees(r) };
}

/** Cut a text to a width, ending in "…" (a sample copy only). */
function cutTo(font: PDFFont, text: string, size: number, width: number) {
  if (font.widthOfTextAtSize(text, size) <= width) return text;
  let t = text;
  while (t.length > 1 && font.widthOfTextAtSize(`${t}…`, size) > width) t = t.slice(0, -1);
  return `${t}…`;
}

/** Letters the font cannot draw become "?" (a sample copy only). */
function plainFor(font: PDFFont, text: string) {
  let out = '';
  for (const ch of text) out += unprintableIn(font, ch) ? '?' : ch;
  return out;
}

/** `lenient`: a sample copy, where a value that does not fit is cut short and an unprintable letter shown as "?", instead of refused. */
export async function fillPdf(bytes: Buffer, mapping: FormMapping, values: Record<string, string>, opts: { flatten: boolean; title?: string; lenient?: boolean }): Promise<Buffer> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const form = doc.getForm();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const of = opts.title ? ` of ${opts.title}` : '';
  const valueOf = (key: string) => (key === 'fixed.check' ? 'true' : fixedText(key) ?? values[key])?.normalize('NFC');
  const pages = doc.getPages();
  for (const [field, key] of Object.entries(mapping)) {
    const raw = valueOf(key);
    const value = raw && opts.lenient ? plainFor(font, raw) : raw;
    const box = parseBox(field);
    if (box) {
      // A box drawn on a flat PDF: the value is written on the page (QA: never cut short, never off the page).
      const page = pages[box.page];
      if (!page) throw new OrgError(`A box${of} is on page ${box.page + 1}, but the form has ${pages.length} pages. Open the form and place it again.`, 'invalid');
      if (!value) continue;
      const label = formDataKey(key)?.label ?? key;
      const shown = shownBox(page, box);
      if (formDataKey(key)?.type === 'check') {
        if (value !== 'true') continue;
        const size = Math.min(shown.w, shown.h) * 0.9;
        page.drawText('X', { ...shown.at((shown.w - font.widthOfTextAtSize('X', size)) / 2, (shown.h - size * 0.72) / 2), size, font, rotate: shown.rotate });
        continue;
      }
      const ch = unprintableIn(font, value);
      if (ch) throw new OrgError(`“${value}” (${label}) has “${ch}”, a letter Rent Hatch cannot print on PDF forms yet. Write it with plain letters where it is recorded (for example L for Ł), or have the form${of} signed elsewhere and upload the signed copy.`, 'invalid');
      let text = value.replace(/\s+/g, ' ');
      let size = Math.min(11, shown.h * 0.8);
      while (size > 6 && font.widthOfTextAtSize(text, size) > shown.w - 2) size -= 0.5;
      if (font.widthOfTextAtSize(text, size) > shown.w - 2) {
        if (!opts.lenient) throw new OrgError(`“${value}” (${label}) does not fit in its box on page ${box.page + 1}${of}. Make the box wider on the form's page.`, 'invalid');
        text = cutTo(font, text, size, shown.w - 2);
      }
      // On the line: a box is drawn over a form's blank line, so the words sit at its bottom.
      page.drawText(text, { ...shown.at(1, Math.min(3, shown.h * 0.2)), size, font, rotate: shown.rotate });
      continue;
    }
    const [name, option] = field.split('#') as [string, string | undefined];
    const f = form.getFieldMaybe(name);
    if (!f) continue;
    if (f instanceof PDFTextField && value) {
      const ch = unprintableIn(font, value);
      if (ch) {
        throw new OrgError(`“${value}” (${formDataKey(key)?.label ?? key}) has “${ch}”, a letter Rent Hatch cannot print on PDF forms yet. Write it with plain letters where it is recorded (for example L for Ł), or have the form${of} signed elsewhere and upload the signed copy.`, 'invalid');
      }
    }
    try {
      if (f instanceof PDFTextField) {
        // A box limited to a few characters must not cut a name or an amount short (QA JG-F-06).
        const max = f.getMaxLength();
        if (value && max && value.length > max && opts.lenient) { f.setText(value.slice(0, max)); continue; }
        if (value && max && value.length > max) throw new OrgError(`“${value}” (${formDataKey(key)?.label ?? key}) is longer than the field “${name}”${of} allows (${max} characters). Match that field to something shorter, or leave it blank.`, 'invalid');
        f.setText(value ?? '');
      } else if (f instanceof PDFCheckBox) {
        if (value === 'true') f.check(); else f.uncheck();
      } else if (f instanceof PDFRadioGroup && option) {
        if (value === 'true') f.select(option);
      } else if (f instanceof PDFDropdown && value && f.getOptions().includes(value)) {
        f.select(value);
      }
    } catch (e) {
      if (e instanceof OrgError) throw e;
      throw new OrgError(`The field “${name}”${of} could not be filled. Set it to “Leave blank” on the form's page, or upload a fresh copy of the form.`, 'invalid');
    }
  }
  try {
    form.updateFieldAppearances(font);
  } catch {
    // The PDF's own text (typed into it before it was uploaded) may use letters the font cannot draw.
    if (opts.flatten) throw new OrgError(`The form${of} has text in its fields that cannot be drawn. Upload a blank copy of the form.`, 'invalid');
  }
  if (opts.flatten) {
    try { form.flatten(); } catch { throw new OrgError(`The form${of} could not be locked against changes, so it cannot be sent to sign. Upload a fresh copy of the form (zipForm: save it again as a PDF).`, 'invalid'); }
    if (doc.getForm().getFields().length) throw new OrgError(`The form${of} could not be locked against changes. Upload a fresh copy of the form.`, 'invalid');
  }
  return Buffer.from(await doc.save({ updateFieldAppearances: false }));
}

// ---------------------------------------------------------------- the data a form fills from

const usDate = (iso: string | null | undefined) => (iso && /^\d{4}-\d{2}-\d{2}/.test(iso) ? `${iso.slice(5, 7)}/${iso.slice(8, 10)}/${iso.slice(0, 4)}` : '');
const yesNo = (out: Record<string, string>, key: string, v: 'yes' | 'no' | undefined) => {
  out[`${key}:yes`] = String(v === 'yes');
  out[`${key}:no`] = String(v === 'no');
};

/**
 * What a form is filled from and sent about: a lease (its tenants), an owner lead (an owner being signed up),
 * an application (the applicant), or a home (its owner, already on the books).
 */
export type FormSubject = { type: 'lease' | 'owner_lead' | 'application' | 'property'; id: string };
export const FORM_SUBJECTS = ['lease', 'owner_lead', 'application', 'property'] as const;

const address = (...parts: (string | null | undefined)[]) => parts.map((x) => x?.trim()).filter(Boolean).join(', ');

/** Every data key's value for one lease, owner, application or home. Signatures are added when people sign. */
export async function formValuesTx(tx: Tx, tenantId: string, actor: Actor, subject: FormSubject): Promise<{ values: Record<string, string>; propertyId: string | null; use: PropertyUse }> {
  const [t] = await rows<{ name: string; phone: string | null; email: string | null }>(tx, sql`select name, phone, email::text as email from public.tenants where id = ${tenantId}`);
  const [agent] = actor.userId && actor.type === 'user' ? await rows<{ name: string }>(tx, sql`select name from public.users where id = ${actor.userId}`) : [];
  const v: Record<string, string> = {
    'broker.name': t?.name ?? '', 'broker.phone': t?.phone ?? '', 'broker.email': t?.email ?? '', 'broker.license': await settingTx(tx, P.brokerLicense),
    'agent.name': agent?.name ?? '', today: usDate(await today(tx)),
  };
  // The money terms of a lease and of the owner's agreement, as set for the home (or the whole business).
  const terms = async (pid?: string) => {
    const placementBasisPoints = await settingTx(tx, P.placementFeeBp, pid);
    const placementPercent = placementBasisPoints / 100; // a percent, not money
    Object.assign(v, {
      'lease.rent_due_day': String(await settingTx(tx, P.rentDueDay, pid)), 'lease.late_fee': usdText(await settingTx(tx, P.lateFeeMinor, pid)),
      'lease.late_fee_grace_days': String(await settingTx(tx, P.lateFeeGraceDays, pid)), 'lease.returned_fee': usdText(await settingTx(tx, P.returnedFeeMinor, pid)),
      'lease.notice_days': String(await settingTx(tx, P.renewalNoticeDays, pid)), 'owner.renewal_fee': usdText(await settingTx(tx, P.renewalFeeMinor, pid)),
      'owner.leasing_fee': (await settingTx(tx, P.placementFeeMode, pid)) === 'flat' ? usdText(await settingTx(tx, P.placementFeeMinor, pid))
        : `${placementPercent.toFixed(Number.isInteger(placementPercent) ? 0 : 2)}% of one month's rent`,
    });
  };
  let propertyId: string | null = null;
  let use: PropertyUse = 'residential';
  const home = async (id: string) => {
    const [p] = await rows<{ line1: string; city: string; region: string; year_built: number | null; flood: FloodAnswers | null; owner: string | null; owner_email: string | null; owner_phone: string | null;
      county: string | null; zip: string | null; use: PropertyUse; owner_address: string | null }>(tx, sql`
      select p.line1, p.city, p.region, p.year_built, p.flood, c.display_name as owner, c.email::text as owner_email, c.phone as owner_phone,
        p.county, p.postal_code as zip, p.use, concat_ws(', ', nullif(c.line1, ''), nullif(c.line2, ''), nullif(c.city, ''), nullif(trim(concat_ws(' ', c.region, c.postal_code)), '')) as owner_address
      from property.properties p
      left join property.ownership_sets s on s.property_id = p.id and s.tenant_id = p.tenant_id and s.effective @> current_date
      left join lateral (select x.owner_party_id from property.ownership_shares x where x.ownership_set_id = s.id and x.tenant_id = s.tenant_id order by x.share_bp desc limit 1) o on true
      left join public.customers c on c.id = o.owner_party_id and c.tenant_id = p.tenant_id
      where p.id = ${id}`);
    if (!p) return;
    propertyId = id;
    use = p.use;
    await terms(id);
    Object.assign(v, {
      'property.address': p.line1, 'property.city': p.city, 'property.state': p.region, 'property.full_address': `${address(p.line1, p.city, p.region)}${p.zip ? ` ${p.zip}` : ''}`,
      'property.county': p.county ?? '', 'property.zip': p.zip ?? '', 'owner.mailing_address': v['owner.mailing_address'] || (p.owner_address ?? ''),
      'property.year_built': p.year_built ? String(p.year_built) : '',
      'owner.name': v['owner.name'] || (p.owner ?? ''), 'owner.email': v['owner.email'] || (p.owner_email ?? ''), 'owner.phone': v['owner.phone'] || (p.owner_phone ?? ''),
    });
    yesNo(v, 'flood.in100yr', p.flood?.in100yr);
    yesNo(v, 'flood.in500yr', p.flood?.in500yr);
    yesNo(v, 'flood.flooded5yrs', p.flood?.flooded5yrs);
    v['flood.note'] = p.flood?.note ?? '';
  };
  if (subject.type === 'lease') {
    const [l] = await rows<{ number: string; property_id: string; unit: string; starts: string; ends: string | null; rent: string; deposit: string | null; tenant: string; email: string | null; phone: string | null }>(tx, sql`
      select l.number, l.property_id, u.label as unit, lower(l.occupancy)::text as starts,
        coalesce(l.term_ends_on, case when upper_inf(l.occupancy) then null else upper(l.occupancy) - 1 end)::text as ends, l.rent_minor::text as rent,
        (select sum(c.amount_minor)::text from property.charges c where c.lease_id = l.id and c.code = 'deposit') as deposit,
        c.display_name as tenant, c.email::text as email, c.phone
      from property.leases l join property.units u on u.id = l.unit_id and u.tenant_id = l.tenant_id
      join public.customers c on c.id = l.tenant_party_id and c.tenant_id = l.tenant_id where l.id = ${subject.id}`);
    if (!l) throw new OrgError('Lease not found.', 'not_found');
    const [app] = await rows<{ occupants: string | null; pets: string | null }>(tx, sql`select details->>'occupants' as occupants, details->>'pets' as pets from property.applications where lease_id = ${subject.id} order by created_at desc limit 1`);
    v['tenant.occupants'] = app?.occupants ?? '';
    v['tenant.pets'] = app?.pets ?? '';
    const months = l.ends ? Math.round((Date.parse(l.ends) - Date.parse(l.starts)) / (1000 * 60 * 60 * 24 * 30.4375)) : null;
    Object.assign(v, {
      'lease.term_months': months && months > 0 ? String(months) : '',
      'lease.number': l.number, 'lease.start': usDate(l.starts), 'lease.end': l.ends ? usDate(l.ends) : 'Month to month', 'lease.rent': usdText(Number(l.rent)),
      'lease.deposit': l.deposit ? usdText(Number(l.deposit)) : '', 'tenant.name': l.tenant, 'tenant.email': l.email ?? '', 'tenant.phone': l.phone ?? '', 'property.unit': l.unit,
    });
    await home(l.property_id);
  } else if (subject.type === 'application') {
    const [a] = await rows<{ property_id: string; name: string; email: string | null; phone: string | null; d: { currentAddress?: string; employer?: string | null; occupants?: number; pets?: string | null };
      income: string | null; move_in: string | null; rent: string | null; fee: string }>(tx, sql`
      select a.property_id, c.display_name as name, c.email::text as email, c.phone, a.details as d, a.monthly_income_minor::text as income, a.move_in_on::text as move_in,
        l.rent_minor::text as rent, a.fee_minor::text as fee
      from property.applications a join public.customers c on c.id = a.party_id and c.tenant_id = a.tenant_id
      left join property.listings l on l.id = a.listing_id and l.tenant_id = a.tenant_id where a.id = ${subject.id}`);
    if (!a) throw new OrgError('Application not found.', 'not_found');
    Object.assign(v, {
      'applicant.name': a.name, 'applicant.email': a.email ?? '', 'applicant.phone': a.phone ?? '', 'applicant.current_address': a.d.currentAddress ?? '',
      'applicant.employer': a.d.employer ?? '', 'applicant.monthly_income': a.income ? usdText(Number(a.income)) : '', 'applicant.occupants': String(a.d.occupants ?? ''),
      'applicant.pets': a.d.pets ?? '', 'applicant.move_in': usDate(a.move_in), 'applicant.fee': usdText(Number(a.fee)),
      // The same person is the tenant to be: a form matched to the tenant fills too.
      'tenant.name': a.name, 'tenant.email': a.email ?? '', 'tenant.phone': a.phone ?? '', 'tenant.occupants': String(a.d.occupants ?? ''), 'tenant.pets': a.d.pets ?? '',
      'lease.rent': a.rent ? usdText(Number(a.rent)) : '', 'lease.start': usDate(a.move_in),
    });
    await home(a.property_id);
  } else if (subject.type === 'property') {
    await home(z.uuid().parse(subject.id));
    if (!propertyId) throw new OrgError('Home not found.', 'not_found');
  } else {
    const [o] = await rows<{ name: string; email: string | null; phone: string | null; address: string | null; setup: { city?: string; region?: string; feeBp?: number; minimumMinor?: number; reserveMinor?: number; propertyId?: string; use?: PropertyUse } | null; rent: string | null;
      mailing: string | null }>(tx, sql`
      select o.name, o.email, o.phone, o.property_address as address, o.property_setup as setup, coalesce(o.recommended_rent_minor, o.rent_estimate_minor)::text as rent,
        concat_ws(', ', nullif(c.line1, ''), nullif(c.line2, ''), nullif(c.city, ''), nullif(trim(concat_ws(' ', c.region, c.postal_code)), '')) as mailing
      from property.owner_leads o left join public.customers c on c.id = o.owner_party_id and c.tenant_id = o.tenant_id where o.id = ${subject.id}`);
    if (!o) throw new OrgError('Owner not found.', 'not_found');
    const s = o.setup ?? {};
    const feeBasisPoints = s.feeBp ?? (await settingTx(tx, P.managementBp));
    const feePercent = feeBasisPoints / 100; // a percent, not money
    use = s.use ?? 'residential';
    Object.assign(v, {
      'owner.name': o.name, 'owner.email': o.email ?? '', 'owner.phone': o.phone ?? '', 'owner.mailing_address': o.mailing ?? '',
      'owner.fee_percent': `${feePercent.toFixed(Number.isInteger(feePercent) ? 0 : 2)}%`, 'owner.minimum_fee': usdText(s.minimumMinor ?? (await settingTx(tx, P.minimumFeeMinor))),
      'owner.reserve': usdText(s.reserveMinor ?? (await settingTx(tx, P.reserveMinor))), 'owner.recommended_rent': o.rent ? usdText(Number(o.rent)) : '',
      'property.address': o.address ?? '', 'property.city': s.city ?? '', 'property.state': s.region ?? '',
      'property.full_address': [o.address, s.city, s.region].filter(Boolean).join(', '),
    });
    if (s.propertyId) await home(s.propertyId); else await terms();
  }
  return { values: v, propertyId, use };
}

/** Whether the subject is a residential or a commercial home (an owner lead says so in its setup). */
/** Residential or commercial; null for an owner lead the team has not chosen it for yet (never assumed). */
export async function subjectUseTx(tx: Tx, subject: FormSubject): Promise<PropertyUse | null> {
  const q = subject.type === 'lease' ? sql`select p.use from property.leases l join property.properties p on p.id = l.property_id and p.tenant_id = l.tenant_id where l.id = ${subject.id}`
    : subject.type === 'application' ? sql`select p.use from property.applications a join property.properties p on p.id = a.property_id and p.tenant_id = a.tenant_id where a.id = ${subject.id}`
    : subject.type === 'property' ? sql`select use from property.properties where id = ${subject.id}`
    : sql`select coalesce(p.use, o.property_setup->>'use') as use from property.owner_leads o
        left join property.properties p on p.id = (o.property_setup->>'propertyId')::uuid and p.tenant_id = o.tenant_id where o.id = ${subject.id}`;
  const [r] = await rows<{ use: PropertyUse | null }>(tx, q);
  return subject.type === 'owner_lead' ? (r?.use ?? null) : (r?.use ?? 'residential');
}
export function subjectUse(db: Db, tenantId: string, subject: FormSubject) {
  return run(db, tenantId, (tx) => subjectUseTx(tx, subject));
}

// ---------------------------------------------------------------- the library

export type FormTemplate = {
  id: string; familyId: string; name: string; kind: FormKind; source: (typeof FORM_SOURCES)[number]; catalogKey: string | null; formCode: string | null; effectiveOn: string | null;
  requiredFor: FormStage | null; signerRoles: SignerRole[]; fileId: string; fields: PdfField[]; mapping: FormMapping; active: boolean; createdAt: string; versions: number;
  /** A person checked and saved what each field fills with. Only a checked form is sent. */
  reviewed: boolean;
  /** A TREC form whose newer version is out. */
  outdated: boolean;
};

const TEMPLATE_SELECT = sql`select t.id, t.family_id as "familyId", t.name, t.kind, t.source, t.catalog_key as "catalogKey", t.form_code as "formCode", t.effective_on::text as "effectiveOn",
  t.required_for as "requiredFor", t.signer_roles as "signerRoles", t.file_id as "fileId", t.fields, t.mapping, t.reviewed_at is not null as reviewed, t.active, t.created_at::date::text as "createdAt",
  (select count(*)::int from property.form_templates x where x.family_id = t.family_id) as versions from property.form_templates t`;

const withOutdated = (t: Omit<FormTemplate, 'outdated'>): FormTemplate => {
  const reg = regulatorForm(t.catalogKey);
  return { ...t, outdated: !!reg && (!t.effectiveOn || t.effectiveOn < reg.effectiveOn) };
};

export function listFormTemplates(db: Db, tenantId: string, opts: { includeOld?: boolean } = {}) {
  return run(db, tenantId, async (tx) => (await rows<Omit<FormTemplate, 'outdated'>>(tx, sql`${TEMPLATE_SELECT} where ${!!opts.includeOld} or t.active order by t.kind, t.name, t.created_at desc`)).map(withOutdated));
}

export function formTemplate(db: Db, tenantId: string, id: string) {
  return run(db, tenantId, async (tx) => {
    const [t] = await rows<Omit<FormTemplate, 'outdated'>>(tx, sql`${TEMPLATE_SELECT} where t.id = ${z.uuid().parse(id)}`);
    if (!t) throw new OrgError('Form not found.', 'not_found');
    const history = await rows<{ id: string; formCode: string | null; effectiveOn: string | null; createdAt: string; active: boolean; used: number }>(tx, sql`
      select t.id, t.form_code as "formCode", t.effective_on::text as "effectiveOn", t.created_at::date::text as "createdAt", t.active,
        (select count(*)::int from property.packet_documents d where d.template_id = t.id) as used
      from property.form_templates t where t.family_id = ${t.familyId} order by t.created_at desc`);
    return { ...withOutdated(t), history };
  });
}

const uploadSchema = z.object({
  /** A new version of this form (its family); otherwise a new form. */
  replaces: z.uuid().nullish(),
  /** A TREC form takes its official name. */
  name: z.string().trim().max(200).default(''),
  kind: z.enum(FORM_KINDS),
  source: z.enum(FORM_SOURCES),
  catalogKey: z.enum([...REGULATOR_FORMS, ...ASSOCIATION_FORMS].map((f) => f.key) as [string, ...string[]]).nullish(),
  formCode: z.string().trim().max(40).nullish().transform((v) => v || null),
  effectiveOn: z.iso.date().nullish(),
  requiredFor: z.enum(FORM_STAGES).nullish(),
  signerRoles: z.array(z.enum(SIGNER_ROLES)).max(3).default([]),
  /** The brokerage said it may use its own form (recorded with the upload). */
  rightsConfirmed: z.boolean().default(false),
});

/** Add a form (or a new version of one). Returns its id. The fields are read and matched to data by name. */
export function uploadFormTemplate(db: Db, tenantId: string, actor: Actor, input: z.input<typeof uploadSchema>, file: UploadedFile) {
  return run(db, tenantId, async (tx) => {
    const by = member(actor);
    const d = uploadSchema.parse(input);
    if (file.mime !== 'application/pdf' || file.bytes.subarray(0, 5).toString('latin1') !== '%PDF-') throw new OrgError('Upload the form as a PDF.', 'invalid');
    // Forms from zipForm are often bigger than other documents (QA AM-02): a big one is sent in parts.
    if (file.bytes.length > UPLOAD_PARTS_MAX_BYTES) throw new OrgError(`The form is larger than ${UPLOAD_PARTS_MAX_BYTES / 1024 / 1024} MB.`, 'invalid');
    if (d.replaces) {
      // A new version is the same form (QA QM-TXR-01): where it came from, which catalog form it is, and the step
      // it is required at come from the old version, never from the request.
      const [prev] = await rows<{ source: (typeof FORM_SOURCES)[number]; catalog_key: string | null; required_for: (typeof FORM_STAGES)[number] | null; signer_roles: (typeof SIGNER_ROLES)[number][]; kind: (typeof FORM_KINDS)[number] }>(tx, sql`
        select source, catalog_key, required_for, signer_roles, kind from property.form_templates where id = ${d.replaces} and active`);
      if (!prev) throw new OrgError('That form was already replaced. Open its newest version.', 'conflict');
      d.source = prev.source;
      d.catalogKey = prev.catalog_key;
      d.kind = prev.kind;
      // Where it is required and who signs are changed only on the form's page (saveFormTemplate), never by an upload (QA JG-01).
      d.requiredFor = prev.required_for;
      d.signerRoles = prev.signer_roles;
    }
    const reg = regulatorForm(d.catalogKey);
    const assoc = associationForm(d.catalogKey);
    // Only members may use association forms (each says so): a workspace Rent Hatch switched on.
    if ((assoc || d.source === 'association') && !(await associationAccessTx(tx))) {
      throw new OrgError('Texas REALTORS forms are for members only. Ask Rent Hatch support to switch them on: we check your membership first.', 'forbidden');
    }
    if (assoc && !d.replaces) {
      const [have] = await rows(tx, sql`select 1 from property.form_templates where catalog_key = ${assoc.key} and active`);
      if (have) throw new OrgError(`You already have the ${assoc.name}. Open it and upload the new version there.`, 'conflict');
    }
    if (!reg && !assoc && d.name.length < 2) throw new OrgError('Name the form.', 'invalid');
    if (reg) {
      // The file itself says which version it is only in print, so the broker reads it off the PDF (QA QM-F-07).
      const code = (x: string | null | undefined) => (x ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/^TREC/, '').replace(/^(NO|FORM)/, '');
      if (!d.formCode) throw new OrgError(`Type the form number printed at the bottom of the PDF (TREC's current one is ${reg.code}).`, 'invalid');
      if (code(d.formCode) !== code(reg.code)) throw new OrgError(`This PDF is ${d.formCode}, but TREC's current form is ${reg.code}. Download the current one from TREC and upload that.`, 'invalid');
    }
    let fields = await readPdfFields(file.bytes);
    let familyId: string | null = null;
    let oldMapping: FormMapping = {};
    let oldId: string | null = null;
    let oldFields = new Set<string>();
    let oldReviewed = false;
    if (d.replaces) {
      const [old] = await rows<{ id: string; family_id: string; mapping: FormMapping; catalog_key: string | null; fields: PdfField[]; reviewed: boolean; file_id: string }>(tx, sql`
        select id, family_id, mapping, catalog_key, fields, reviewed_at is not null as reviewed, file_id from property.form_templates where id = ${d.replaces} and active for update`);
      if (!old) throw new OrgError('That form was already replaced. Open its newest version.', 'conflict');
      familyId = old.family_id;
      oldMapping = old.mapping;
      oldId = old.id;
      oldFields = new Set(old.fields.map((f) => f.name));
      oldReviewed = old.reviewed;
      // Boxes drawn on the old version stay where they were; the new version is checked again if its pages moved.
      const boxes = old.fields.filter((f) => parseBox(f.name));
      if (boxes.length) {
        fields = [...fields, ...boxes];
        if (!(await samePages(file.bytes, await templateBytesTx(tx, tenantId, old.file_id)))) oldReviewed = false;
      }
    } else if (reg) {
      const [have] = await rows(tx, sql`select 1 from property.form_templates where catalog_key = ${reg.key} and active`);
      if (have) throw new OrgError(`You already have the ${reg.name}. Open it and upload the new version there.`, 'conflict');
    }
    // A field with the same name keeps what it was matched to; new ones get a guess.
    const guessed: Record<string, string> = {};
    let guessedNew = false;
    for (const f of fields) {
      const g = oldMapping[f.name] ?? guessMapping(f.name.split('#')[0]!);
      if (g) guessed[f.name] = g;
      if (!oldFields.has(f.name) && f.type !== 'signature') guessedNew = true;
    }
    // A guess is only a suggestion (QA QM-F-06): a new form, or a version with new fields, is checked by a person before it is sent.
    // A new version whose fields are all the checked old ones stays checked.
    // Nothing to fill (a flat PDF, no boxes yet) is nothing to check: it can be sent or printed as it is (QA DR-03).
    const reviewed = (oldReviewed && !guessedNew) || fields.length === 0;
    const mapping = cleanMapping(fields, guessed);
    const fileId = await storeFile(tx, tenantId, by, file, 'property_form', false);
    // One version of a form is in use at a time: the old one steps aside first.
    if (oldId) await tx.execute(sql`update property.form_templates set active = false, updated_at = now() where id = ${oldId}`);
    const [row] = await rows<{ id: string }>(tx, sql`insert into property.form_templates (tenant_id, family_id, name, kind, source, catalog_key, form_code, effective_on, required_for, signer_roles,
        file_id, file_sha256, fields, mapping, reviewed_at, created_by)
      values (${tenantId}, coalesce(${familyId}::uuid, gen_random_uuid()), ${reg?.name ?? assoc?.name ?? d.name}, ${reg?.kind ?? assoc?.kind ?? d.kind}, ${reg ? 'trec' : assoc ? 'association' : d.source}, ${reg?.key ?? assoc?.key ?? null},
        ${reg ? reg.code : d.formCode ?? assoc?.code ?? null}, ${reg ? reg.effectiveOn : d.effectiveOn ?? null}, ${d.replaces ? d.requiredFor ?? null : d.requiredFor ?? reg?.stage ?? assoc?.stage ?? null},
        ${sql.raw(`ARRAY[${(d.signerRoles.length || (!reg && !assoc) ? d.signerRoles : (reg ?? assoc)!.signers).map((r) => `'${r}'`).join(',')}]::text[]`)},
        ${fileId}, ${sha(file.bytes)}, ${JSON.stringify(fields)}::jsonb, ${JSON.stringify(mapping)}::jsonb, ${reviewed ? sql`now()` : sql`null`}, ${by})
      returning id`);
    if (oldId) await tx.execute(sql`update property.form_templates set replaced_by = ${row!.id} where id = ${oldId}`);
    await audit(tx, tenantId, actor, { type: 'form_template', id: row!.id }, oldId ? 'form.new_version' : 'form.added', { name: reg?.name ?? assoc?.name ?? d.name, fields: fields.length, ...(d.rightsConfirmed ? { rightsConfirmed: true } : {}) });
    return row!.id;
  });
}

const settingsSchema = z.object({
  name: z.string().trim().max(200),
  requiredFor: z.enum(FORM_STAGES).nullable(),
  signerRoles: z.array(z.enum(SIGNER_ROLES)).max(3),
  mapping: z.record(z.string(), z.string()),
});

/** Change a form's name, where it is required, who signs it, and what each field fills with. */
export function saveFormTemplate(db: Db, tenantId: string, actor: Actor, id: string, input: z.input<typeof settingsSchema>) {
  return run(db, tenantId, async (tx) => {
    member(actor);
    const d = settingsSchema.parse(input);
    const [t] = await rows<{ fields: PdfField[]; catalog_key: string | null; mapping: FormMapping }>(tx, sql`select fields, catalog_key, mapping from property.form_templates where id = ${z.uuid().parse(id)} and active for update`);
    if (!t) throw new OrgError('Only the newest version of a form can be changed.', 'invalid');
    if (!t.catalog_key && d.name.length < 2) throw new OrgError('Name the form.', 'invalid');
    // The drawn boxes are matched on the page itself (saveFormBoxes); this form saves the PDF's own fields.
    const boxes = Object.fromEntries(Object.entries(t.mapping).filter(([f]) => parseBox(f)));
    const mapping = { ...cleanMapping(t.fields.filter((f) => !parseBox(f.name)), d.mapping), ...boxes };
    const fixedName = regulatorForm(t.catalog_key)?.name ?? associationForm(t.catalog_key)?.name;
    await tx.execute(sql`update property.form_templates set name = ${fixedName ?? d.name}, required_for = ${d.requiredFor},
      signer_roles = ${sql.raw(`ARRAY[${d.signerRoles.map((r) => `'${r}'`).join(',')}]::text[]`)}, mapping = ${JSON.stringify(mapping)}::jsonb, reviewed_at = now(), updated_at = now() where id = ${id}`);
    await audit(tx, tenantId, actor, { type: 'form_template', id }, 'form.saved', { requiredFor: d.requiredFor, signers: d.signerRoles, fields: Object.keys(mapping).length });
  });
}

/** Stop using a form. Packets that used it keep it. */
export function retireFormTemplate(db: Db, tenantId: string, actor: Actor, id: string) {
  return run(db, tenantId, async (tx) => {
    member(actor);
    const r = await rows(tx, sql`update property.form_templates set active = false, updated_at = now() where id = ${z.uuid().parse(id)} and active returning id`);
    if (!r.length) throw new OrgError('Form not found.', 'not_found');
    await audit(tx, tenantId, actor, { type: 'form_template', id }, 'form.retired');
  });
}

/** Pages of the same count and size: boxes drawn on one version land in the same place on the other. */
async function samePages(a: Buffer, b: Buffer) {
  const size = async (x: Buffer) => (await PDFDocument.load(x, { updateMetadata: false, ignoreEncryption: true })).getPages().map((p) => `${Math.round(p.getWidth())}x${Math.round(p.getHeight())}`).join(',');
  try { return (await size(a)) === (await size(b)); } catch { return false; }
}

const boxSchema = z.object({
  id: z.string().regex(/^[a-z0-9]{1,12}$/), page: z.number().int().min(0).max(999),
  x: z.number().min(-10).max(2000), y: z.number().min(-10).max(2000), w: z.number().min(4).max(2000), h: z.number().min(4).max(2000),
  type: z.enum(['text', 'check']), fills: z.string().max(220).default(''),
});

/** A fingerprint of a form's drawn boxes and what they fill with: two people saving boxes do not overwrite each other. */
export function boxesVersion(fields: PdfField[], mapping: FormMapping) {
  const boxes = fields.filter((f) => parseBox(f.name)).map((f) => `${f.name}=${mapping[f.name] ?? ''}`).sort();
  return createHash('sha256').update(boxes.join('\n')).digest('hex').slice(0, 16);
}

/**
 * Save the boxes drawn on a form and what each fills with. They replace the drawn boxes before them; the PDF's
 * own fields are kept. Saving them is the person checking the form, so it can be sent once saved.
 */
export function saveFormBoxes(db: Db, tenantId: string, actor: Actor, id: string, input: z.input<typeof boxSchema>[], expectedVersion: string) {
  return run(db, tenantId, async (tx) => {
    member(actor);
    const boxes = z.array(boxSchema).max(600).parse(input);
    const [t] = await rows<{ fields: PdfField[]; mapping: FormMapping; file_id: string; name: string; reviewed: boolean; source: string }>(tx, sql`select fields, mapping, file_id, name, reviewed_at is not null as reviewed, source from property.form_templates where id = ${z.uuid().parse(id)} and active for update`);
    if (!t) throw new OrgError('Only the newest version of a form can be changed.', 'invalid');
    if (t.source === 'association' && !(await associationAccessTx(tx))) throw new OrgError(`${t.name} is a Texas REALTORS form, for members only, and they are switched off for your brokerage. Ask Rent Hatch support.`, 'forbidden');
    // Saved by someone else since this page was opened (QA AM-03): never drop their boxes quietly.
    if (expectedVersion !== boxesVersion(t.fields, t.mapping)) {
      throw new OrgError('Someone else saved the boxes of this form after you opened it. Reload the page to see their boxes, then add yours again.', 'conflict');
    }
    const pages = (await PDFDocument.load(await templateBytesTx(tx, tenantId, t.file_id), { updateMetadata: false, ignoreEncryption: true })).getPages();
    const seen = new Set<string>();
    const placed: PdfField[] = [];
    const mapping: FormMapping = Object.fromEntries(Object.entries(t.mapping).filter(([f]) => !parseBox(f)));
    for (const b of boxes) {
      if (seen.has(b.id)) throw new OrgError('Two boxes have the same id. Reload the page and try again.', 'invalid');
      seen.add(b.id);
      const page = pages[b.page];
      if (!page) throw new OrgError(`A box is on page ${b.page + 1}, but ${t.name} has ${pages.length} pages.`, 'invalid');
      // On the page as it is shown (its crop box), give or take a point (QA AM-06).
      const cb = page.getCropBox();
      if (b.x < cb.x - 1 || b.y < cb.y - 1 || b.x + b.w > cb.x + cb.width + 1 || b.y + b.h > cb.y + cb.height + 1) {
        throw new OrgError(`A box on page ${b.page + 1} runs off the page. Move it inside the page and save again.`, 'invalid');
      }
      const name = boxName(b);
      const k = b.fills ? formDataKey(b.fills) : null;
      if (b.fills && !k) throw new OrgError(`A box on page ${b.page + 1} fills with something Rent Hatch does not know. Choose again.`, 'invalid');
      if (k && (k.type === 'check') !== (b.type === 'check')) throw new OrgError(`A ${b.type === 'check' ? 'tick box' : 'text box'} on page ${b.page + 1} cannot fill with “${k.label}”.`, 'invalid');
      placed.push({ name, type: b.type });
      if (k) mapping[name] = k.key;
    }
    const own = t.fields.filter((f) => !parseBox(f.name));
    const fields = [...own, ...placed];
    // Saving boxes checks the boxes only (QA QM-TXR-08): a PDF with its own fields still has them checked under the fields table.
    const reviewed = t.reviewed || !own.some((f) => f.type !== 'signature');
    await tx.execute(sql`update property.form_templates set fields = ${JSON.stringify(fields)}::jsonb, mapping = ${JSON.stringify(mapping)}::jsonb, reviewed_at = ${reviewed ? sql`coalesce(reviewed_at, now())` : sql`null`}, updated_at = now() where id = ${id}`);
    await audit(tx, tenantId, actor, { type: 'form_template', id }, 'form.boxes_saved', { boxes: placed.length, filled: Object.keys(mapping).filter((f) => parseBox(f)).length });
    return boxesVersion(fields, mapping);
  });
}

/** The blank form, for drawing boxes on it. */
export async function formBlank(db: Db, tenantId: string, id: string) {
  const t = await formTemplate(db, tenantId, id);
  if (t.source === 'association' && !(await associationAccess(db, tenantId))) throw new OrgError(`${t.name} is a Texas REALTORS form, for members only, and they are switched off for your brokerage. Ask Rent Hatch support.`, 'forbidden');
  return { filename: `${t.name}.pdf`, mime: 'application/pdf', bytes: await templateBytes(db, tenantId, t.fileId) };
}

/** Whether the workspace may use the association's forms (Rent Hatch checked the broker is a member). */
export async function associationAccessTx(tx: Tx, association: Association = 'texas_realtors') {
  const [a] = await rows<{ member_id: string; board: string | null; granted_at: string }>(tx, sql`
    select member_id, board, granted_at::date::text as granted_at from property.association_access where association = ${association} and revoked_at is null`);
  return a ? { memberId: a.member_id, board: a.board, grantedAt: a.granted_at } : null;
}
export function associationAccess(db: Db, tenantId: string, association: Association = 'texas_realtors') {
  return run(db, tenantId, (tx) => associationAccessTx(tx, association));
}

/** The association forms list with the workspace's copy of each, if it has one. */
export function associationFormStatus(db: Db, tenantId: string) {
  return run(db, tenantId, async (tx) => {
    const have = await rows<{ id: string; catalog_key: string; reviewed: boolean; boxes: number }>(tx, sql`select id, catalog_key, reviewed_at is not null as reviewed,
      (select count(*)::int from jsonb_array_elements(fields) e where e->>'name' like 'box:%') as boxes from property.form_templates where active and source = 'association' and catalog_key is not null`);
    return ASSOCIATION_FORMS.map((f) => {
      const t = have.find((h) => h.catalog_key === f.key);
      return { ...f, templateId: t?.id ?? null, ready: !!t?.reviewed && t.boxes > 0, boxes: t?.boxes ?? 0 };
    });
  });
}

/**
 * A copy to print and sign on paper, filled from a lease or an owner and locked. It is recorded, not kept: the
 * signed paper is uploaded afterwards ("Signed elsewhere") and counts for the form. `edits` are details the team
 * checked and changed first; they are used in place of what is on file, and which ones changed is recorded.
 */
export async function printForm(db: Db, tenantId: string, actor: Actor, id: string, subject: FormSubject, edits: Record<string, string> = {}) {
  return (await printForms(db, tenantId, actor, [id], subject, edits));
}

/** Several forms filled from one lease, owner, application or home, as one PDF to print (or to look at before sending). */
export async function printForms(db: Db, tenantId: string, actor: Actor, ids: string[], subject: FormSubject, edits: Record<string, string> = {}, opts: { preview?: boolean } = {}) {
  member(actor);
  const list = [...new Set(ids)];
  if (!list.length) throw new OrgError('Choose at least one form.', 'invalid');
  if (list.length > 20) throw new OrgError('Choose at most 20 forms at a time.', 'invalid');
  const templates = await Promise.all(list.map((id) => formTemplate(db, tenantId, id)));
  for (const t of templates) {
    if (!t.active) throw new OrgError(`${t.name} is an old version. Use the newest one.`, 'invalid');
    if (!t.reviewed) throw new OrgError(`Check what each field of ${t.name} fills with first (under Forms), then print it.`, 'invalid');
  }
  const clean = cleanFormEdits(edits);
  const { values, who } = await run(db, tenantId, async (tx) => {
    for (const t of templates) {
      if (t.source === 'association' && !(await associationAccessTx(tx))) throw new OrgError(`${t.name} is a Texas REALTORS form, for members only, and they are switched off for your brokerage. Ask Rent Hatch support.`, 'forbidden');
    }
    const { values: onFile } = await formValuesTx(tx, tenantId, actor, subject);
    const changed = Object.keys(clean).filter((k) => clean[k] !== (onFile[k] ?? ''));
    const values = { ...onFile, ...clean };
    if (!opts.preview) {
      for (const t of templates) await audit(tx, tenantId, actor, { type: 'form_template', id: t.id }, 'form.printed', { subjectType: subject.type, subjectId: subject.id, ...(changed.length ? { changed } : {}) });
    }
    return { values, who: subject.type === 'lease' ? values['lease.number'] : subject.type === 'application' ? values['applicant.name'] : subject.type === 'property' ? values['property.address'] : values['owner.name'] };
  });
  const filled: Buffer[] = [];
  for (const t of templates) filled.push(await fillPdf(await templateBytes(db, tenantId, t.fileId), t.mapping, values, { flatten: true, title: t.name }));
  const name = templates.length === 1 ? templates[0]!.name : `${templates.length} forms`;
  const filename = `${name}${who ? ` - ${who}` : ''}${opts.preview ? ' (preview)' : ''}.pdf`;
  if (filled.length === 1) return { filename, mime: 'application/pdf', bytes: filled[0]! };
  const out = await PDFDocument.create();
  out.setTitle(name);
  for (const b of filled) {
    const src = await PDFDocument.load(b);
    for (const page of await out.copyPages(src, src.getPageIndices())) out.addPage(page);
  }
  return { filename, mime: 'application/pdf', bytes: Buffer.from(await out.save()) };
}

/**
 * The details a set of forms fills in, as on file for this lease, owner, application or home: what the team checks
 * (and may change) before sending or printing. Only plain text details; signatures and ticks are not typed in.
 */
export function formDetails(db: Db, tenantId: string, actor: Actor, subject: FormSubject) {
  member(actor);
  return run(db, tenantId, async (tx) => (await formValuesTx(tx, tenantId, actor, subject)).values);
}

/**
 * A stored file's bytes read on the transaction's own connection. Reading with getFile(db) inside run() takes a
 * second pooled connection while holding the first, which deadlocks once the pool is busy (QA JG-R01).
 */
export async function fileBytesTx(tx: Tx, tenantId: string, fileId: string): Promise<Buffer | null> {
  const [f] = await rows<{ storage: string; storage_key: string | null; content: Buffer | null }>(tx, sql`select storage, storage_key, content from public.files where tenant_id = ${tenantId} and id = ${fileId}`);
  return f ? readFileBytes({ storage: f.storage, storageKey: f.storage_key, content: f.content }) : null;
}

export async function templateBytesTx(tx: Tx, tenantId: string, fileId: string) {
  const bytes = await fileBytesTx(tx, tenantId, fileId);
  if (!bytes) throw new OrgError('The form file is missing. Upload the form again.', 'invalid');
  return bytes;
}

export async function templateBytes(db: Db, tenantId: string, fileId: string) {
  const f = await getFile(db, tenantId, fileId);
  const bytes = f ? await readFileBytes(f) : null;
  if (!bytes) throw new OrgError('The form file is missing. Upload the form again.', 'invalid');
  return bytes;
}

/** A sample copy, filled from a lease or an owner, to check the matching before using the form. */
export async function previewForm(db: Db, tenantId: string, actor: Actor, id: string, subject: FormSubject | null) {
  const t = await formTemplate(db, tenantId, id);
  const bytes = await templateBytes(db, tenantId, t.fileId);
  const values = await run(db, tenantId, async (tx) => {
    // A sample is still the form (QA QM-TXR-06): association forms stay members-only here too.
    if (t.source === 'association' && !(await associationAccessTx(tx))) throw new OrgError(`${t.name} is a Texas REALTORS form, for members only, and they are switched off for your brokerage. Ask Rent Hatch support.`, 'forbidden');
    // From real data the signing boxes are still empty: stand-ins show where they land (QA AM-15).
    if (!subject) return sampleValues();
    const stand = Object.fromEntries(Object.entries(sampleValues()).filter(([k]) => k.startsWith('sign.')));
    return { ...stand, ...(await formValuesTx(tx, tenantId, actor, subject)).values };
  });
  // A sample shortens what does not fit instead of refusing (QA QM-TXR-02): it is for checking where things land.
  return { filename: `${t.name} (sample).pdf`, mime: 'application/pdf', bytes: await fillPdf(bytes, t.mapping, values, { flatten: false, title: t.name, lenient: true }) };
}

/** What each data key looks like, for a sample copy with nothing real in it. */
export function sampleValues(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of FORM_DATA_KEYS) out[k.key] = k.type === 'check' ? String(k.key.endsWith(':no')) : `[${k.label}]`;
  // Signing boxes are small: short stand-ins that look like what goes there.
  for (const k of FORM_DATA_KEYS) {
    if (!k.key.startsWith('sign.')) continue;
    if (k.key.endsWith('.initials')) out[k.key] = 'AS';
    else if (k.key.endsWith('.date')) out[k.key] = '01/31/2027';
    else if (k.key.endsWith('.name')) out[k.key] = 'A. Signer';
  }
  return out;
}

// ---------------------------------------------------------------- what a step needs

export type RequiredForm = {
  familyId: string; templateId: string; name: string; kind: FormKind; catalogKey: string | null; signerRoles: SignerRole[];
  status: 'signed' | 'uploaded' | 'given' | 'sent' | 'missing'; detail: string | null; documentId: string | null;
};

/** The step a subject's required forms are for: a lease's signing, an owner's sign-up. Applications and homes have none. */
const stageOf = (subject: FormSubject): FormStage | null => (subject.type === 'lease' ? 'lease' : subject.type === 'owner_lead' ? 'owner' : null);

/**
 * The forms a step needs, and where each one stands: a lease's papers (or, with `stage: 'move_in'`, what the
 * tenant signs at move-in), an owner's sign-up papers. Only forms for the kind of home: a commercial lease
 * is not asked of a house.
 */
export async function requiredFormsTx(tx: Tx, subject: FormSubject, opts: { stage?: FormStage } = {}): Promise<RequiredForm[]> {
  const stage = opts.stage ?? stageOf(subject);
  if (!stage) return [];
  const use = await subjectUseTx(tx, subject);
  const list = (await rows<{ family_id: string; id: string; name: string; kind: FormKind; catalog_key: string | null; signer_roles: SignerRole[] }>(tx, sql`
    select family_id, id, name, kind, catalog_key, signer_roles from property.form_templates where active and required_for = ${stage}
      -- Required from the moment it is added, boxes drawn or not: a copy signed in zipForm and uploaded counts for it (QA JG-08, kept on purpose).
      order by kind, name`)).filter((t) => !use || formFits(t.catalog_key, use));
  if (!list.length) return [];
  const signed = await rows<{ family_id: string; at: string; document_id: string | null; status: string }>(tx, sql`
    select d.family_id, to_char(coalesce(p.completed_at, p.created_at), 'YYYY-MM-DD') as at, d.signed_document_id as document_id, p.status
    from property.packet_documents d join property.signing_packets p on p.id = d.packet_id and p.tenant_id = d.tenant_id
    where p.subject_type = ${subject.type} and p.subject_id = ${subject.id} and p.status in ('sent','completed') order by p.created_at desc`);
  const uploaded = await rows<{ family: string; id: string; at: string }>(tx, sql`
    select d.form_template_family as family, d.id, d.created_at::date::text as at from property.documents d
    where d.removed_at is null and d.form_template_family is not null and d.subject_type = ${subject.type} and d.subject_id = ${subject.id}`);
  const [lead] = subject.type === 'owner_lead' ? await rows<{ iabs: string | null; proposal: string | null }>(tx, sql`select to_char(o.iabs_given_at, 'YYYY-MM-DD') as iabs,
    (select to_char(max(a.signed_at), 'YYYY-MM-DD') from property.owner_agreements a where a.lead_id = o.id and a.status = 'signed') as proposal
    from property.owner_leads o where o.id = ${subject.id}`) : [];
  return list.map((t): RequiredForm => {
    const base = { familyId: t.family_id, templateId: t.id, name: t.name, kind: t.kind, catalogKey: t.catalog_key, signerRoles: t.signer_roles };
    const s = signed.find((x) => x.family_id === t.family_id && x.status === 'completed');
    if (s) return { ...base, status: 'signed', detail: `Signed ${s.at}`, documentId: s.document_id };
    const u = uploaded.find((x) => x.family === t.family_id);
    if (u) return { ...base, status: 'uploaded', detail: `Signed copy uploaded ${u.at}`, documentId: u.id };
    if (t.catalog_key === 'trec_iabs' && lead?.iabs) return { ...base, status: 'given', detail: `Given ${lead.iabs}`, documentId: null };
    // The management agreement signed online with the proposal (QA JG-F-03).
    if (t.kind === 'owner_agreement' && lead?.proposal) return { ...base, status: 'signed', detail: `Signed with the proposal ${lead.proposal}`, documentId: null };
    const o = signed.find((x) => x.family_id === t.family_id && x.status === 'sent');
    if (o) return { ...base, status: 'sent', detail: `Sent ${o.at}, waiting to be signed`, documentId: null };
    return { ...base, status: 'missing', detail: null, documentId: null };
  });
}

export function requiredForms(db: Db, tenantId: string, subject: FormSubject, opts: { stage?: FormStage } = {}) {
  return run(db, tenantId, (tx) => requiredFormsTx(tx, subject, opts));
}

/** Forms still to sign for a step, as one plain sentence, or null when all are done. */
export async function formsBlockTx(tx: Tx, subject: FormSubject, opts: { except?: FormKind[] } = {}): Promise<string | null> {
  const open = (await requiredFormsTx(tx, subject)).filter((f) => (f.status === 'missing' || f.status === 'sent') && !opts.except?.includes(f.kind));
  return open.length ? `Still to sign: ${open.map((f) => f.name).join(', ')}.` : null;
}

/**
 * A form signed outside Rent Hatch (zipForm and Authentisign, another e-sign tool, or paper): the signed
 * copy, uploaded to the lease or the owner, stands for the form. It is kept like any other document.
 */
export function markDocumentAsForm(db: Db, tenantId: string, actor: Actor, documentId: string, familyId: string) {
  return run(db, tenantId, async (tx) => {
    member(actor);
    const [d] = await rows<{ subject_type: string }>(tx, sql`select subject_type from property.documents where id = ${z.uuid().parse(documentId)} and removed_at is null`);
    if (!d) throw new OrgError('Document not found.', 'not_found');
    if (!['lease', 'owner_lead', 'application', 'property'].includes(d.subject_type)) throw new OrgError('Upload the signed copy to the lease, owner, application or home it is for.', 'invalid');
    const [t] = await rows<{ name: string }>(tx, sql`select name from property.form_templates where family_id = ${z.uuid().parse(familyId)} order by created_at desc limit 1`);
    if (!t) throw new OrgError('Form not found.', 'not_found');
    await tx.execute(sql`update property.documents set form_template_family = ${familyId} where id = ${documentId}`);
    await audit(tx, tenantId, actor, { type: 'property_document', id: documentId }, 'document.signed_elsewhere', { form: t.name });
  });
}

// ---------------------------------------------------------------- flood answers

const floodSchema = z.object({ in100yr: z.enum(['yes', 'no']), in500yr: z.enum(['yes', 'no']), flooded5yrs: z.enum(['yes', 'no']), note: z.string().trim().max(1000).nullish() });

/** The landlord's flood answers for a home. They fill the flood notice on every lease from then on. */
export function saveFloodAnswers(db: Db, tenantId: string, actor: Actor, propertyId: string, input: z.input<typeof floodSchema>) {
  return run(db, tenantId, async (tx) => {
    const by = member(actor);
    const d = floodSchema.parse(input);
    const answers: FloodAnswers = { ...d, note: d.note || null, answeredBy: by, answeredAt: new Date().toISOString() };
    const r = await rows(tx, sql`update property.properties set flood = ${JSON.stringify(answers)}::jsonb where id = ${z.uuid().parse(propertyId)} returning id`);
    if (!r.length) throw new OrgError('Home not found.', 'not_found');
    await audit(tx, tenantId, actor, { type: 'property', id: propertyId }, 'property.flood_answers', d);
  });
}

export function floodAnswers(db: Db, tenantId: string, propertyId: string) {
  return run(db, tenantId, async (tx) => (await rows<{ flood: FloodAnswers | null }>(tx, sql`select flood from property.properties where id = ${z.uuid().parse(propertyId)}`))[0]?.flood ?? null);
}

/** The flood answers of every home, in one query (for the properties list). */
export function floodAnswersAll(db: Db, tenantId: string) {
  return run(db, tenantId, async (tx) => new Map((await rows<{ id: string; flood: FloodAnswers }>(tx, sql`select id, flood from property.properties where flood is not null`)).map((r) => [r.id, r.flood])));
}

// ---------------------------------------------------------------- the TREC website notices

export type BrokerNotices = { iabsUrl: string | null; cnUrl: string } | null;

/** The two TREC links for public pages, when the workspace shows them. The IABS link is its uploaded form, or its own link. */
export async function brokerNoticesTx(tx: Tx, slug: string, appUrl: string): Promise<BrokerNotices> {
  if (!(await settingTx(tx, P.trecNotices))) return null;
  const own = await settingTx(tx, P.iabsUrl);
  const [iabs] = own ? [] : await rows(tx, sql`select 1 from property.form_templates where catalog_key = 'trec_iabs' and active`);
  return { iabsUrl: own || (iabs ? `${appUrl}/sign/iabs/${slug}` : null), cnUrl: await settingTx(tx, P.consumerNoticeUrl) };
}

/** The workspace's IABS form, filled with its details, for the public link. */
export async function publicIabs(db: Db, slug: string) {
  if (!/^[a-z0-9-]{1,60}$/.test(slug)) return null;
  const [t] = await db.execute<{ id: string | null }>(sql`select app_tenant_id_by_slug(${slug}) as id`);
  const tenantId = t?.id;
  if (!tenantId) return null;
  const tpl = await run(db, tenantId, async (tx) => {
    if (!(await settingTx(tx, P.trecNotices))) return null;
    const [x] = await rows<{ file_id: string; mapping: FormMapping }>(tx, sql`select file_id, mapping from property.form_templates where catalog_key = 'trec_iabs' and active`);
    return x ?? null;
  });
  if (!tpl) return null;
  const bytes = await templateBytes(db, tenantId, tpl.file_id);
  // Only the brokerage's own details go on the public copy.
  const values = await run(db, tenantId, async (tx) => {
    const [b] = await rows<{ name: string; phone: string | null; email: string | null }>(tx, sql`select name, phone, email::text as email from public.tenants where id = ${tenantId}`);
    return { 'broker.name': b?.name ?? '', 'broker.phone': b?.phone ?? '', 'broker.email': b?.email ?? '', 'broker.license': await settingTx(tx, P.brokerLicense) };
  });
  const brokerOnly = Object.fromEntries(Object.entries(tpl.mapping).filter(([, k]) => k.startsWith('broker.')));
  return { filename: 'Information About Brokerage Services.pdf', mime: 'application/pdf', bytes: await fillPdf(bytes, brokerOnly, values, { flatten: true, title: 'Information About Brokerage Services' }) };
}

/** The TREC links for a public page of a workspace (rentals, applications, proposals, signing, portals), by its slug. */
export async function publicBrokerNotices(db: Db, slug: string, appUrl: string): Promise<BrokerNotices> {
  if (!/^[a-z0-9-]{1,60}$/.test(slug)) return null;
  const [t] = await db.execute<{ id: string | null }>(sql`select app_tenant_id_by_slug(${slug}) as id`);
  if (!t?.id) return null;
  return run(db, t.id, (tx) => brokerNoticesTx(tx, slug, appUrl));
}

/** The same for a page reached by a private link, which knows the workspace but not its slug. */
export async function brokerNoticesFor(db: Db, tenantId: string, appUrl: string): Promise<BrokerNotices> {
  return run(db, tenantId, async (tx) => {
    const [t] = await rows<{ slug: string }>(tx, sql`select slug from public.tenants where id = ${tenantId}`);
    return t ? brokerNoticesTx(tx, t.slug, appUrl) : null;
  });
}
