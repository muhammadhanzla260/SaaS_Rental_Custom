/**
 * Forms: what a form library holds, the regulator forms we know about, and the data a form can be filled
 * with. A form is a PDF with fill-in fields (TREC publishes its forms that way; zipForm and Word export
 * them that way too). Each field of the PDF is matched once to a piece of Rent Hatch data; from then on
 * every copy fills itself.
 */

export const FORM_KINDS = ['owner_agreement', 'lease', 'application', 'addendum', 'notice', 'other'] as const;
export type FormKind = (typeof FORM_KINDS)[number];
export const FORM_KIND_LABELS: Record<FormKind, string> = {
  owner_agreement: 'Management agreement', lease: 'Lease', application: 'Lease application', addendum: 'Addendum', notice: 'Notice', other: 'Other',
};

/** Where the form comes from. It decides nothing in the code; it tells the team (and an auditor) what it is. */
export const FORM_SOURCES = ['trec', 'association', 'attorney', 'broker'] as const;
export type FormSource = (typeof FORM_SOURCES)[number];
export const FORM_SOURCE_LABELS: Record<FormSource, string> = {
  trec: 'TREC (state form)', association: 'REALTOR association (for example Texas REALTORS, from zipForm)', attorney: 'Written by our attorney', broker: 'Our own form',
};

/** Who signs a form. "agent" is someone on the team, signing for the brokerage. */
export const SIGNER_ROLES = ['tenant', 'owner', 'agent'] as const;
export type SignerRole = (typeof SIGNER_ROLES)[number];
export const SIGNER_ROLE_LABELS: Record<SignerRole, string> = { tenant: 'Tenant', owner: 'Owner', agent: 'Our agent (for the brokerage)' };

/** A step a form can be required for: nothing moves on until it is signed, here or outside (an uploaded signed copy). */
export const FORM_STAGES = ['owner', 'lease', 'move_in'] as const;
export type FormStage = (typeof FORM_STAGES)[number];
export const FORM_STAGE_LABELS: Record<FormStage, string> = { owner: 'Signing up an owner', lease: 'A new lease', move_in: 'Move-in' };

/** What a home is, so the forms for it are offered: residential or commercial. */
/** A file bigger than one request may carry is sent in parts of this size (the host stops at 4.5 MB a request). */
export const UPLOAD_PART_BYTES = 3 * 1024 * 1024;
/** The largest form PDF sent in parts. */
export const UPLOAD_PARTS_MAX_BYTES = 25 * 1024 * 1024;

export const PROPERTY_USES = ['residential', 'commercial'] as const;
export type PropertyUse = (typeof PROPERTY_USES)[number];
/** Residential or commercial is always chosen, never assumed: it decides which forms are asked for. */
export const USE_REQUIRED = 'Choose whether the home is residential or commercial: it decides which forms are asked for.';
export const parseUse = (v: unknown): PropertyUse | null => (PROPERTY_USES as readonly unknown[]).includes(v) ? (v as PropertyUse) : null;

/**
 * TREC forms that apply to property management, as TREC lists them (trec.texas.gov, checked 20 Dec 2026).
 * TREC does not publish property management agreements or residential leases; those come from an
 * association (Texas REALTORS, through zipForm) or the broker's attorney, and are uploaded as their own forms.
 * When TREC issues a new version, change `code` and `effectiveOn` here: every workspace holding an older one
 * is told to replace it.
 */
export const REGULATOR_FORMS = [
  {
    key: 'trec_iabs', name: 'Information About Brokerage Services', code: 'IABS 1-2', effectiveOn: '2026-01-01', kind: 'notice' as FormKind, stage: 'owner' as FormStage,
    url: 'https://www.trec.texas.gov/forms/information-about-brokerage-services',
    use: 'Given to an owner at the first talk about managing or leasing their home. Your filled-in copy is linked on your public pages and sent with every proposal.',
    signers: [] as SignerRole[], website: true,
  },
  {
    key: 'trec_cn', name: 'Consumer Protection Notice', code: 'CN 1-5', effectiveOn: '2023-09-01', kind: 'notice' as FormKind, stage: null,
    url: 'https://www.trec.texas.gov/forms/consumer-protection-notice',
    use: 'Linked on your public pages: rentals, applications, owner proposals and the portals.',
    signers: [] as SignerRole[], website: true,
  },
  {
    key: 'trec_flood', name: "Landlord's Floodplain and Flood Notice", code: '54-1', effectiveOn: '2025-11-26', kind: 'notice' as FormKind, stage: 'lease' as FormStage,
    url: 'https://www.trec.texas.gov/forms/landlords-floodplain-and-flood-notice-0',
    use: 'Signed by the tenant with every lease (Texas Property Code 92.0135). It fills itself from the flood answers on each home.',
    signers: ['tenant'] as SignerRole[], website: false,
    /** Texas Property Code 92.0135 covers residential leases: not asked for on a commercial lease (counsel to confirm). */
    homeUse: 'residential',
  },
] as const;
export type RegulatorFormKey = (typeof REGULATOR_FORMS)[number]['key'];
export const regulatorForm = (key: string | null | undefined) => REGULATOR_FORMS.find((f) => f.key === key) ?? null;

/**
 * Association forms: the Texas REALTORS forms a member broker uses, as zipForm exports them (flat PDFs, no
 * fill-in fields). Each form says only members may use it, so they are not shipped with Rent Hatch: the broker
 * uploads their own copies, and only a workspace Rent Hatch has checked is a member can (association_access).
 * The list says which slots to fill; the broker's copy is the form.
 */
export const ASSOCIATIONS = { texas_realtors: 'Texas REALTORS' } as const;
export type Association = keyof typeof ASSOCIATIONS;
export const ASSOCIATION_FORMS = [
  { key: 'txr_1102', group: 'Residential', code: 'TXR-1102', name: 'Residential Listing Agreement, Exclusive Right to Lease', kind: 'owner_agreement' as FormKind, stage: 'owner' as FormStage | null, signers: ['owner', 'agent'] as SignerRole[],
    use: 'The owner hires you to lease the home. You fill it and the owner signs, then you.' },
  { key: 'txr_2003', group: 'Residential', code: 'TXR-2003', name: 'Residential Lease Application', kind: 'application' as FormKind, stage: null, signers: ['tenant'] as SignerRole[],
    use: 'Filled by the applicant. Rent Hatch\u2019s online application asks the same; print this one when an applicant wants the paper form.' },
  { key: 'txr_2001', group: 'Residential', code: 'TXR-2001', name: 'Residential Lease', kind: 'lease' as FormKind, stage: 'lease' as FormStage | null, signers: ['tenant', 'agent'] as SignerRole[],
    use: 'Filled from the lease. The tenants sign, then you for the landlord (or tick the owner as a signer).' },
  { key: 'tar_2006', group: 'Residential', code: 'TAR-2006', name: 'Residential Lease Inventory and Condition Form', kind: 'other' as FormKind, stage: 'move_in' as FormStage | null, signers: ['tenant'] as SignerRole[],
    use: 'The tenant notes the condition of each room at move-in. Kept for the deposit at move-out.' },
  { key: 'txr_1302', group: 'Commercial', code: 'TXR-1302', name: 'Commercial Listing Agreement, Exclusive Right to Lease', kind: 'owner_agreement' as FormKind, stage: 'owner' as FormStage | null, signers: ['owner', 'agent'] as SignerRole[],
    use: 'The owner of a commercial property hires you to lease it.' },
  { key: 'txr_2120', group: 'Commercial', code: 'TXR-2120', name: 'Commercial Lease Application', kind: 'application' as FormKind, stage: null, signers: ['tenant'] as SignerRole[],
    use: 'Filled by the business applying, with its guarantor.' },
  { key: 'txr_2101', group: 'Commercial', code: 'TXR-2101', name: 'Commercial Lease', kind: 'lease' as FormKind, stage: 'lease' as FormStage | null, signers: ['tenant', 'agent'] as SignerRole[],
    use: 'The commercial lease. Rent per square foot and shared building costs are filled by hand for now.' },
  { key: 'tar_2121', group: 'Commercial', code: 'TAR-2121', name: 'Commercial Lease Inventory and Condition Form', kind: 'other' as FormKind, stage: 'move_in' as FormStage | null, signers: ['tenant'] as SignerRole[],
    use: 'The tenant notes the condition of the space at move-in.' },
] as const;
export const associationForm = (key: string | null | undefined) => ASSOCIATION_FORMS.find((f) => f.key === key) ?? null;
/** The kind of home an association form is for, or null for any form that is not one (it fits every home). */
export const formUse = (catalogKey: string | null | undefined): PropertyUse | null => {
  const r = regulatorForm(catalogKey);
  if (r && 'homeUse' in r) return r.homeUse;
  const f = associationForm(catalogKey);
  return f ? (f.group === 'Commercial' ? 'commercial' : 'residential') : null;
};
/** The kinds of form offered from each place (QA DR-11): a lease is not offered on an owner, nor a listing agreement on a lease. */
const KINDS_FOR: Record<'lease' | 'owner_lead' | 'application' | 'property', readonly FormKind[]> = {
  lease: ['lease', 'addendum', 'notice', 'other'],
  application: ['application', 'other'],
  owner_lead: ['owner_agreement', 'addendum', 'notice', 'other'],
  property: ['owner_agreement', 'addendum', 'notice', 'other'],
};
/** Whether a form of this kind is offered from this place. A condition form (other, at move-in) is not offered to an owner. */
export const formFitsSubject = (f: { kind: FormKind; requiredFor: FormStage | null }, subject: keyof typeof KINDS_FOR) =>
  KINDS_FOR[subject].includes(f.kind) && !(f.requiredFor === 'move_in' && subject !== 'lease');

/** Whether a form fits a home of this kind. */
export const formFits = (catalogKey: string | null | undefined, use: PropertyUse) => (formUse(catalogKey) ?? use) === use;

/**
 * A box drawn on a flat PDF, where Rent Hatch writes a value. Its place is kept in its name
 * ("box:<id>:<page>:<x>:<y>:<w>:<h>", PDF points from the bottom left of the page), so every copy made from the
 * form, and every signed copy, carries it without anything else to keep in step.
 */
export type PlacedBox = { id: string; page: number; x: number; y: number; w: number; h: number };
const pt = (n: number) => Math.round(n * 10) / 10;
export const boxName = (b: PlacedBox) => `box:${b.id}:${b.page}:${pt(b.x)}:${pt(b.y)}:${pt(b.w)}:${pt(b.h)}`;
export function parseBox(name: string): PlacedBox | null {
  const m = /^box:([a-z0-9]{1,12}):(\d{1,3}):(-?\d+(?:\.\d)?):(-?\d+(?:\.\d)?):(\d+(?:\.\d)?):(\d+(?:\.\d)?)$/.exec(name);
  if (!m) return null;
  const [, id, page, x, y, w, h] = m;
  const b = { id: id!, page: Number(page), x: Number(x), y: Number(y), w: Number(w), h: Number(h) };
  return b.w >= 4 && b.h >= 4 && b.w <= 2000 && b.h <= 2000 ? b : null;
}

/** A box or field that always shows the same words (the broker's standard terms), instead of data. */
export const FIXED_PREFIX = 'fixed:';
export const fixedText = (key: string) => (key.startsWith(FIXED_PREFIX) ? key.slice(FIXED_PREFIX.length) : null);

/** The labels TREC asks for on the links to the two website notices. */
export const TREC_LINK_LABELS = {
  iabs: 'Texas Real Estate Commission Information About Brokerage Services',
  cn: 'Texas Real Estate Commission Consumer Protection Notice',
} as const;

/** The landlord's flood answers for one home. */
export type FloodAnswers = { in100yr: 'yes' | 'no'; in500yr: 'yes' | 'no'; flooded5yrs: 'yes' | 'no'; note?: string | null; answeredBy?: string; answeredAt?: string };

/** Data a form field can show. `check` fields tick a box when the value is true. */
export type FormDataKey = { key: string; label: string; group: string; type: 'text' | 'check' };

const yesNo = (key: string, label: string, group: string): FormDataKey[] => [
  { key: `${key}:yes`, label: `${label}: Yes`, group, type: 'check' },
  { key: `${key}:no`, label: `${label}: No`, group, type: 'check' },
];

export const FORM_DATA_KEYS: FormDataKey[] = [
  { key: 'broker.name', label: 'Brokerage name', group: 'Brokerage', type: 'text' },
  { key: 'broker.license', label: 'Brokerage license number', group: 'Brokerage', type: 'text' },
  { key: 'broker.phone', label: 'Brokerage phone', group: 'Brokerage', type: 'text' },
  { key: 'broker.email', label: 'Brokerage email', group: 'Brokerage', type: 'text' },
  { key: 'agent.name', label: 'Agent who sent it', group: 'Brokerage', type: 'text' },
  { key: 'today', label: "Today's date", group: 'Dates', type: 'text' },
  { key: 'property.address', label: 'Home: street', group: 'Home', type: 'text' },
  { key: 'property.city', label: 'Home: city', group: 'Home', type: 'text' },
  { key: 'property.state', label: 'Home: state', group: 'Home', type: 'text' },
  { key: 'property.full_address', label: 'Home: full address', group: 'Home', type: 'text' },
  { key: 'property.unit', label: 'Home: unit', group: 'Home', type: 'text' },
  { key: 'property.year_built', label: 'Home: year built', group: 'Home', type: 'text' },
  { key: 'property.county', label: 'Home: county', group: 'Home', type: 'text' },
  { key: 'property.zip', label: 'Home: ZIP code', group: 'Home', type: 'text' },
  { key: 'owner.name', label: 'Owner: name', group: 'Owner', type: 'text' },
  { key: 'owner.email', label: 'Owner: email', group: 'Owner', type: 'text' },
  { key: 'owner.phone', label: 'Owner: phone', group: 'Owner', type: 'text' },
  { key: 'owner.mailing_address', label: 'Owner: mailing address', group: 'Owner', type: 'text' },
  { key: 'owner.leasing_fee', label: 'Leasing (placement) fee', group: 'Owner', type: 'text' },
  { key: 'owner.renewal_fee', label: 'Renewal fee', group: 'Owner', type: 'text' },
  { key: 'owner.fee_percent', label: 'Management fee (%)', group: 'Owner', type: 'text' },
  { key: 'owner.minimum_fee', label: 'Minimum monthly fee', group: 'Owner', type: 'text' },
  { key: 'owner.reserve', label: 'Repair reserve', group: 'Owner', type: 'text' },
  { key: 'owner.recommended_rent', label: 'Recommended rent', group: 'Owner', type: 'text' },
  { key: 'tenant.name', label: 'Tenant: name', group: 'Tenant', type: 'text' },
  { key: 'tenant.email', label: 'Tenant: email', group: 'Tenant', type: 'text' },
  { key: 'tenant.phone', label: 'Tenant: phone', group: 'Tenant', type: 'text' },
  { key: 'tenant.occupants', label: 'Number of people living there', group: 'Tenant', type: 'text' },
  { key: 'tenant.pets', label: 'Pets', group: 'Tenant', type: 'text' },
  { key: 'applicant.name', label: 'Applicant: name', group: 'Applicant', type: 'text' },
  { key: 'applicant.email', label: 'Applicant: email', group: 'Applicant', type: 'text' },
  { key: 'applicant.phone', label: 'Applicant: phone', group: 'Applicant', type: 'text' },
  { key: 'applicant.current_address', label: 'Applicant: where they live now', group: 'Applicant', type: 'text' },
  { key: 'applicant.employer', label: 'Applicant: employer', group: 'Applicant', type: 'text' },
  { key: 'applicant.monthly_income', label: 'Applicant: monthly income', group: 'Applicant', type: 'text' },
  { key: 'applicant.occupants', label: 'Applicant: number of people', group: 'Applicant', type: 'text' },
  { key: 'applicant.pets', label: 'Applicant: pets', group: 'Applicant', type: 'text' },
  { key: 'applicant.move_in', label: 'Applicant: move-in date wanted', group: 'Applicant', type: 'text' },
  { key: 'applicant.fee', label: 'Application fee', group: 'Applicant', type: 'text' },
  { key: 'lease.number', label: 'Lease number', group: 'Lease', type: 'text' },
  { key: 'lease.start', label: 'Lease starts', group: 'Lease', type: 'text' },
  { key: 'lease.end', label: 'Lease ends', group: 'Lease', type: 'text' },
  { key: 'lease.rent', label: 'Monthly rent', group: 'Lease', type: 'text' },
  { key: 'lease.deposit', label: 'Security deposit', group: 'Lease', type: 'text' },
  { key: 'lease.term_months', label: 'Lease length (months)', group: 'Lease', type: 'text' },
  { key: 'lease.rent_due_day', label: 'Rent due day of the month', group: 'Lease', type: 'text' },
  { key: 'lease.late_fee', label: 'Late fee', group: 'Lease', type: 'text' },
  { key: 'lease.late_fee_grace_days', label: 'Days before a late fee', group: 'Lease', type: 'text' },
  { key: 'lease.returned_fee', label: 'Returned payment fee', group: 'Lease', type: 'text' },
  { key: 'lease.notice_days', label: 'Days of notice before the lease ends', group: 'Lease', type: 'text' },
  { key: 'fixed.check', label: 'Always ticked', group: 'Always', type: 'check' },
  ...yesNo('flood.in100yr', 'In a 100-year floodplain', 'Flood answers'),
  ...yesNo('flood.in500yr', 'In a 500-year floodplain', 'Flood answers'),
  ...yesNo('flood.flooded5yrs', 'Flooded in the last 5 years', 'Flood answers'),
  { key: 'flood.note', label: 'Flood: details', group: 'Flood answers', type: 'text' },
  ...SIGNER_ROLES.flatMap((r): FormDataKey[] => [
    { key: `sign.${r}.name`, label: `${SIGNER_ROLE_LABELS[r]}: signature`, group: 'Signatures (filled when signed)', type: 'text' },
    { key: `sign.${r}.date`, label: `${SIGNER_ROLE_LABELS[r]}: date signed`, group: 'Signatures (filled when signed)', type: 'text' },
    { key: `sign.${r}.initials`, label: `${SIGNER_ROLE_LABELS[r]}: initials`, group: 'Signatures (filled when signed)', type: 'text' },
  ]),
];
export const formDataKey = (key: string): FormDataKey | null => {
  const fixed = fixedText(key);
  if (fixed !== null) return fixed.trim() && fixed.length <= 200 && !/[\r\n]/.test(fixed) ? { key, label: `“${fixed}”`, group: 'Always', type: 'text' } : null;
  return FORM_DATA_KEYS.find((k) => k.key === key) ?? null;
};

/** Initials of a typed signature: "Ana María Ruiz" is "AMR". Several signers in one role are joined. */
/** "Ann Bell & Carl Dee" is ABCD: only words that start with a letter count (QA AM-05). */
export const initialsOf = (typed: string) => typed.split(/\s+/).filter((w) => /^\p{L}/u.test(w)).map((w) => w[0]!.toUpperCase()).join('');

/**
 * A good first guess for each PDF field, from its name ("Tenant Name", "Landlord", "Address of Property"...).
 * The team checks the guesses on the form's page; nothing is filled from a guess they did not see.
 */
export function guessMapping(field: string): string | null {
  const f = field.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const has = (...w: string[]) => w.every((x) => new RegExp(`\\b${x}`).test(f));
  // Who a signature or a signing date belongs to (QA AM-01, DR: "Owner Signature" is the owner's signature, not their name).
  const role = has('tenant') || has('resident') || has('lessee') ? 'tenant' : has('owner') || has('landlord') || has('lessor') ? 'owner' : has('broker') || has('agent') ? 'agent' : null;
  const signs = has('sign') || has('signature') || has('initial');
  if (role && signs && has('date')) return `sign.${role}.date`;
  if (role && signs) return `sign.${role}.name`;
  if (role && has('date')) return null;
  if (role === 'tenant' && has('email')) return 'tenant.email';
  if (role === 'tenant' && has('phone')) return 'tenant.phone';
  if (role === 'tenant') return 'tenant.name';
  if (role === 'owner' && has('email')) return 'owner.email';
  if (role === 'owner' && has('phone')) return 'owner.phone';
  if (role === 'owner') return 'owner.name';
  if (has('license')) return 'broker.license';
  if ((has('broker') || has('brokerage')) && has('email')) return 'broker.email';
  if ((has('broker') || has('brokerage')) && (has('phone') || has('tel'))) return 'broker.phone';
  if (has('broker') || has('brokerage')) return 'broker.name';
  if (has('city')) return 'property.city';
  if (has('address') || has('property') || has('premises')) return 'property.full_address';
  // Only the monthly rent: pet rent, late fees, prorated or daily rent are other amounts, left for a person to match.
  if (/\brent\b/.test(f) && !/\b(pet|late|prorat\w*|additional|daily|fee|fees|concession|date|due|day|increase|increases)\b/.test(f)) return 'lease.rent';
  if (has('security') && has('deposit')) return 'lease.deposit';
  if (has('deposit') && !/\b(pet|key|pool)\b/.test(f)) return 'lease.deposit';
  if (/\b(start|begin|beginning|commencement|commences)\b/.test(f)) return 'lease.start';
  if (/\b(end|ends|ending|expiration|expires|termination)\b/.test(f)) return 'lease.end';
  if (f === 'date' || f === 'today' || has('date', 'prepared')) return 'today';
  return null;
}

/** How the first signers get their link: Rent Hatch emails it, or the team shares it from their own WhatsApp. */
export const SEND_CHANNELS = ['email', 'whatsapp'] as const;
export type SendChannel = (typeof SEND_CHANNELS)[number];
export const SEND_CHANNEL_LABELS: Record<SendChannel, string> = { email: 'Email', whatsapp: 'WhatsApp' };

/** The longest value the team may type over a filled-in detail before sending or printing. */
export const FORM_VALUE_MAX = 500;
const EDITABLE = new Set(FORM_DATA_KEYS.filter((k) => k.type === 'text' && !k.key.startsWith('sign.')).map((k) => k.key));
/** Whether the team may change this detail before sending: plain text details, never a signature, a date of signing or a tick. */
export const editableFormKey = (key: string) => EDITABLE.has(key);

/**
 * The details the team changed before sending or printing, cleaned: only plain text details, one line each, at most
 * FORM_VALUE_MAX characters. Anything else is dropped, so a signature or a tick can never be typed in.
 */
export function cleanFormEdits(input: Record<string, unknown> | null | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(input ?? {})) {
    if (!editableFormKey(k) || typeof v !== 'string') continue;
    out[k] = v.replace(/[\r\n\t]+/g, ' ').trim().slice(0, FORM_VALUE_MAX);
  }
  return out;
}

/**
 * A WhatsApp number from a phone as typed: digits only, with the country code. A 10-digit number is taken as US or
 * Canada (+1), the way Texas offices write them; a number written with + keeps its own code. Null when it is not a
 * phone number, and then WhatsApp asks who to send to.
 */
export function whatsappNumber(phone: string | null | undefined): string | null {
  if (!phone) return null;
  const digits = phone.replace(/\D/g, '');
  if (phone.trim().startsWith('+')) return digits.length >= 8 && digits.length <= 15 ? digits : null;
  if (digits.length === 10) return `1${digits}`;
  if (digits.length === 11 && digits.startsWith('1')) return digits;
  return digits.length >= 11 && digits.length <= 15 ? digits : null;
}

/** A link that opens WhatsApp (the app on a phone, WhatsApp Web on a computer) with the message ready to send. */
export function whatsappLink(phone: string | null | undefined, text: string): string {
  const n = whatsappNumber(phone);
  return `https://wa.me/${n ?? ''}?text=${encodeURIComponent(text)}`;
}

/** The message that goes with a signing link sent on WhatsApp. */
export function signingWhatsappText(p: { firstName: string; business: string; title: string; link: string; codeByEmail: boolean }) {
  return `Hi ${p.firstName}, ${p.business} sent you ${p.title} to sign. Your private link: ${p.link}`
    + (p.codeByEmail ? ' When you open it, we email you a code to confirm it is you.' : '')
    + ' Please do not share this link.';
}

/** The details typed in a send or print panel: its "value:<key>" fields, cleaned. */
export function formEditsFrom(form: { forEach(cb: (value: unknown, key: string) => void): void }): Record<string, string> {
  const raw: Record<string, unknown> = {};
  form.forEach((v, k) => { if (k.startsWith('value:') && typeof v === 'string') raw[k.slice(6)] = v; });
  return cleanFormEdits(raw);
}
