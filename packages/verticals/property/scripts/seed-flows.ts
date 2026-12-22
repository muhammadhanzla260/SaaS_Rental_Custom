/**
 * M&G test data: a property management workspace filled through the real domain code, so every flow
 * can be opened and tested by hand: owner leads at each stage, onboarding (approved and in progress),
 * inspections, listings and applications in every state, the five business-plan rehearsals, repairs
 * with an after-hours emergency and on-call rota, move-out and turnover, brokerage records and a
 * closed month with a reopen request.
 *
 * Local only, in the property database (jordan and alex are created when missing). Everyone in the data
 * uses a plus-address of SEED_TEST_EMAIL so any email that is really sent lands in one inbox.
 *
 *   pnpm seed:property:flows
 */
import './app';
import { randomUUID } from 'node:crypto';
import postgres from 'postgres';
import { hashPassword } from 'better-auth/crypto';
import { customerSchema } from '@rental/kernel';
import { createCustomer, insertWorkspace } from '@rental/platform';
import { createDb } from '@rental/platform-db';
import { assertApp, requireEnv } from '@rental/platform-db/env';
import * as schema from '@rental/platform-db/schema';
import { addPartyRole } from '../src/books/party-roles';
import { postLedgerEntries } from '../src/books/trust-ledger';
import { P } from '../src/domain/settings';
import * as S from '../src/server';
import { demoLogins, localOnly } from './demo-logins';

assertApp('property');

const SLUG = 'mg-test-data';
// Test people get plus-addresses on SEED_TEST_EMAIL (one inbox sees every message); without it, example.test (QA JG-G-19).
const [MAIL, DOMAIN] = (process.env.SEED_TEST_EMAIL || 'tester@example.test').split('@') as [string, string];
const at = (tag: string) => `${MAIL}+${tag}@${DOMAIN}`;
const PASSWORD = 'Tentpole-2026!';

localOnly(requireEnv('DATABASE_URL_OWNER'), requireEnv('DATABASE_URL'));
// Messages stay in the outbox: real email and texts never go to the test people.
if (process.env.MESSAGING_DELIVERY && process.env.MESSAGING_DELIVERY !== 'outbox') throw new Error('Run with MESSAGING_DELIVERY=outbox.');
const app = createDb(requireEnv('DATABASE_URL'), schema, { max: 4 });
const owner = { client: postgres(requireEnv('DATABASE_URL_OWNER'), { max: 1, onnotice: () => {} }) };
const db = app.db;

const { jordan: jordanU, alex: alexU } = await demoLogins(owner.client);
const jordan = { type: 'user' as const, userId: jordanU.id, role: 'owner' };
const alex = { type: 'user' as const, userId: alexU.id, role: 'admin' };

// ---------------------------------------------------------------- reset
const portalEmails = [at('tenant-terry'), at('owner-olivia'), at('tenant-dana')];
await owner.client`delete from users where email = any(${portalEmails})`;
await owner.client`delete from audit_log where tenant_id in (select id from tenants where slug = ${SLUG})`;
await owner.client`select set_config('app.retention_override', 'on', false)`;
// A legal hold blocks a purge even with the override: the demo releases its own holds first.
await owner.client`update property.legal_holds set released_at = now(), released_by = ${jordanU.id}, release_note = 'Test data reset' where released_at is null and tenant_id in (select id from tenants where slug = ${SLUG})`;
await owner.client`delete from tenants where slug = ${SLUG}`;
await owner.client`delete from released_slugs where slug = ${SLUG}`;

const ws = await insertWorkspace(db, { userId: jordanU.id }, { name: 'M&G Property (test data)', slug: SLUG, country: 'US', timezone: 'America/Chicago', currency: 'USD', locale: 'en-US', settings: {}, plan: 'growth', status: 'active', verticals: ['property'] });
const T = ws.id;
await owner.client`insert into memberships (tenant_id, user_id, role, status) values (${T}, ${alexU.id}, 'admin', 'active') on conflict do nothing`;

// ---------------------------------------------------------------- helpers
const failures: string[] = [];
async function step<R>(name: string, fn: () => Promise<R>): Promise<R | undefined> {
  try {
    const r = await fn();
    console.log(`  ok   ${name}`);
    return r;
  } catch (e) {
    const err = e as Error & { cause?: Error };
    const msg = `${err.message}${err.cause ? ` (${err.cause.message})` : ''}`.replace(/\s+/g, ' ');
    failures.push(`${name}: ${msg}`);
    console.log(`  FAIL ${name}: ${msg}`);
    return undefined;
  }
}
// Lookups and the few back-dated rows go through the owner connection (no RLS): scoped to this workspace by hand.
const sqlc = owner.client;
const day = (offset = 0) => {
  const d = new Date(`${new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(new Date())}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().slice(0, 10);
};
const TODAY = day();
const lastMonth = (() => { const d = new Date(`${TODAY.slice(0, 7)}-01T12:00:00Z`); d.setUTCMonth(d.getUTCMonth() - 1); return d.toISOString().slice(0, 7); })();
const pdf = (name: string) => ({ filename: name, mime: 'application/pdf', bytes: Buffer.from(`%PDF-1.4\n% M&G test data: ${name}\n%%EOF\n`) });
const png = (name: string) => ({ filename: name, mime: 'image/png', bytes: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64') });
const person = async (first: string, last: string, tag: string, phone = '210-555-0100') =>
  (await createCustomer(db, T, jordan, customerSchema.parse({ firstName: first, lastName: last, email: at(tag), phone, address: { line1: '100 Commerce St', city: 'San Antonio', region: 'TX', postalCode: '78205', country: 'US' } }))).id;
const ackAll = async () => { await S.listDisclosures(db, T); return (await sqlc<{ k: string }[]>`select id || ':' || version as k from property.disclosures where tenant_id = ${T} and stage = 'application' and active`).map((r) => r.k); };
const hash = await hashPassword(PASSWORD);
async function portalUser(partyId: string, kind: 'owner' | 'tenant', email: string, name: string) {
  const id = randomUUID();
  await owner.client`insert into users (id, name, email, email_verified) values (${id}, ${name}, ${email}, true)`;
  await owner.client`insert into accounts (id, account_id, provider_id, user_id, password) values (${randomUUID()}, ${id}, 'credential', ${id}, ${hash})`;
  const inv = await S.invitePortal(db, T, jordan, partyId, kind);
  await S.acceptPortalInvite(db, inv.token, id);
}
const fillInspection = async (id: string, opts: { worse?: Record<string, string>; keys?: number } = {}) => {
  const i = (await S.getInspection(db, T, id))!;
  await S.saveInspection(db, T, jordan, id, {
    areas: i.areas.map((a) => ({ area: a.area, condition: opts.worse?.[a.area] ? 'damaged' as const : 'good' as const, note: opts.worse?.[a.area] ?? null })),
    safety: i.safety.map((s) => ({ item: s.item, ok: true, note: null })), meters: { electric: '10432', water: '55120' }, keys: opts.keys ?? 2,
  });
  const first = i.areas[0]!.area;
  await S.addInspectionPhoto(db, T, jordan, id, first, png(`${first}.png`));
  await S.finalizeInspection(db, T, jordan, id);
};

console.log(`Filling ${SLUG} (today ${TODAY}, last month ${lastMonth})`);

// ---------------------------------------------------------------- settings, trust, people
await step('trust accounting', () => S.setupTrustAccounting(db, T, jordan, {
  trust: { institution: 'Frost Bank', title: 'M&G Property Trust', routingNumber: '111000025', accountNumber: '000123456' },
  operating: { institution: 'Frost Bank', title: 'M&G Operating', routingNumber: '111000025', accountNumber: '000654321' },
}));
await step('application fee $60 (Mark, 6 Dec)', () => S.setPropertySetting(db, T, jordan, P.applicationFeeMinor.key, 6_000));
await step('online payment fee paid by the tenant (Mark, 6 Dec; online payments stay off until a processor is chosen)', () => S.setPropertySetting(db, T, jordan, P.onlineFeePayer.key, 'tenant'));
await step('payout by check', () => S.setPropertySetting(db, T, jordan, P.payoutMethod.key, 'check'));
// A proposal cannot go out with the starting placeholder wording, or without a way for the owner to pay (PR 27 QA).
await step('sample agreement wording (replace with counsel-approved wording before real use)', () => S.setPropertySetting(db, T, jordan, P.ownerAgreementText.key,
  P.ownerAgreementText.default.replace(/\n*\[Placeholder wording[^\]]*\]\s*$/, '\n\nSAMPLE WORDING FOR THE DEMO ONLY. Replace it with the wording your Texas lawyer approved.')));
await step('how owners pay by check (sample)', () => S.setPropertySetting(db, T, jordan, P.payInstructions.key,
  'Make checks out to: M&G Property Trust Account\nMail to: 100 Sample St, San Antonio, TX 78205\nWrite the home\'s address on the memo line.'));

const vendors: Record<string, string> = {};
for (const [first, last, tag, trade, ins] of [
  ['Alamo', 'Plumbing', 'vendor-plumber', 'Plumbing', day(200)],
  ['Hill Country', 'HVAC', 'vendor-hvac', 'HVAC', day(20)],
  ['Mission', 'Handyman', 'vendor-handyman', 'General repairs', day(300)],
] as const) {
  await step(`vendor ${first} ${last}`, async () => {
    const id = await person(first, last, tag, '210-555-0140');
    await S.saveVendor(db, T, jordan, { partyId: id, trade, insuranceExpiresOn: ins, w9Status: 'received', taxIdLast4: '4321', licenseNumber: tag === 'vendor-hvac' ? 'TACLA12345C' : null });
    vendors[tag] = id;
  });
}

// ---------------------------------------------------------------- owner leads and onboarding
type Home = { lead: string; ownerParty: string; propertyId: string; unitId: string };
async function signedHome(o: { name: string; first: string; last: string; tag: string; code: string; home: string; line1: string; sqft: number; comps: [string, number, number][] }): Promise<Home> {
  const lead = await S.createOwnerLead(db, T, jordan, { name: o.name, email: at(o.tag), phone: '210-555-0111', propertyAddress: `${o.line1}, San Antonio TX`, source: 'existing', referredBy: 'Past client', setup: { use: 'residential' } });
  await S.moveOwnerLead(db, T, jordan, lead, { stage: 'consultation' });
  await S.saveLeadDetails(db, T, jordan, lead, { beds: 3, baths: 2, sqft: o.sqft, makeReadyMinor: 85_000, makeReadyDays: 10, makeReadyNote: 'Paint touch-up, replace two blinds, deep clean' });
  for (const [address, sqft, rent] of o.comps) await S.addRentComp(db, T, jordan, lead, { address, sqft, rentMinor: rent, beds: 3, baths: 2, source: 'MLS', seenOn: day(-20) });
  await S.issueProposal(db, T, jordan, lead, { sentVia: 'email' });
  await S.recordLeadIabs(db, T, jordan, lead, 'email');
  await S.moveOwnerLead(db, T, jordan, lead, { stage: 'signed' });
  const ownerParty = (await S.leadFile(db, T, lead))!.ownerPartyId!;
  const p = await S.createProperty(db, T, jordan, { code: o.code, name: o.home, line1: o.line1, city: 'San Antonio', region: 'TX', owners: [{ partyId: ownerParty, shareBp: 10_000 }], managementBp: 800, startsOn: day(-200) });
  return { lead, ownerParty, propertyId: p.propertyId, unitId: p.unitId };
}
async function approveOnboarding(h: Home, existingTenant: string | null) {
  const id = await S.startOwnerOnboarding(db, T, jordan, h.propertyId);
  const deed = await S.uploadDocument(db, T, jordan, { subjectType: 'property', subjectId: h.propertyId, kind: 'agreement', title: 'Deed (Bexar County record)' }, pdf('deed.pdf'));
  const ins = await S.uploadDocument(db, T, jordan, { subjectType: 'property', subjectId: h.propertyId, kind: 'insurance', title: 'Landlord insurance declarations' }, pdf('insurance.pdf'));
  await S.tickChecklistItem(db, T, jordan, id, { key: 'authority', done: true, documentId: deed, note: 'Owner signs personally' });
  await S.tickChecklistItem(db, T, jordan, id, { key: 'insurance', done: true, documentId: ins });
  for (const key of ['consultation', 'make_ready', 'utilities']) await S.tickChecklistItem(db, T, jordan, id, { key, done: true, note: key === 'utilities' ? 'CPS Energy, SAWS; lockbox 4471; 2 garage remotes' : undefined });
  await S.tickChecklistItem(db, T, jordan, id, existingTenant ? { key: 'existing_tenant', done: true, note: existingTenant } : { key: 'existing_tenant', done: true, na: true, note: 'Vacant home' });
  const insp = await S.startInspection(db, T, jordan, { propertyId: h.propertyId, unitId: h.unitId, kind: 'onboarding', inspectedOn: day(-150) });
  await fillInspection(insp);
  await S.approveChecklist(db, T, alex, id);
}

const elm = await step('Elm House: lead signed (Olivia Martinez)', () => signedHome({ name: 'Olivia Martinez', first: 'Olivia', last: 'Martinez', tag: 'owner-olivia', code: 'ELM', home: 'Elm House', line1: '1418 Elm St', sqft: 1500,
  comps: [['1402 Elm St', 1450, 175_000], ['1520 Elm St', 1600, 195_000], ['9 Maple Ct', 1500, 180_000]] }));
const oak = await step('Oak Cottage: lead signed (Ben Carter)', () => signedHome({ name: 'Ben Carter', first: 'Ben', last: 'Carter', tag: 'owner-ben', code: 'OAK', home: 'Oak Cottage', line1: '22 Oak Ln', sqft: 1200,
  comps: [['30 Oak Ln', 1180, 150_000], ['14 Birch Rd', 1250, 160_000]] }));
const cedar = await step('Cedar Duplex: lead signed (Olivia, second home)', () => signedHome({ name: 'Olivia Martinez (Cedar)', first: 'Olivia', last: 'Martinez', tag: 'owner-olivia-cedar', code: 'CED', home: 'Cedar Duplex', line1: '804 Cedar Ave', sqft: 1100,
  comps: [['810 Cedar Ave', 1100, 140_000], ['77 Pine St', 1050, 135_000], ['5 Willow Way', 1150, 145_000]] }));
const pecan = await step('Pecan Place: lead signed (Carla Nguyen)', () => signedHome({ name: 'Carla Nguyen', first: 'Carla', last: 'Nguyen', tag: 'owner-carla', code: 'PEC', home: 'Pecan Place', line1: '3 Pecan Grove', sqft: 1800,
  comps: [['11 Pecan Grove', 1750, 210_000]] }));

if (elm) await step('Elm House: onboarding approved by alex', () => approveOnboarding(elm, null));
if (oak) await step('Oak Cottage: onboarding approved by alex', () => approveOnboarding(oak, null));
if (cedar) await step('Cedar Duplex: onboarding approved (existing tenant)', () => approveOnboarding(cedar, 'Lease, deposit ledger and keys received from Alamo City Realty'));
if (pecan) await step('Pecan Place: onboarding in progress (not listable)', async () => {
  const id = await S.startOwnerOnboarding(db, T, jordan, pecan.propertyId);
  await S.tickChecklistItem(db, T, jordan, id, { key: 'consultation', done: true, note: 'Owner relocating to Austin; wants 12-month lease' });
  await S.startInspection(db, T, jordan, { propertyId: pecan.propertyId, unitId: pecan.unitId, kind: 'onboarding' });
});

await step('owner leads in the other stages', async () => {
  await S.createOwnerLead(db, T, jordan, { name: 'Ivan Inquiry', email: at('lead-ivan'), phone: '210-555-0120', propertyAddress: '12 Mesquite Dr, San Antonio TX', source: 'website', setup: { use: 'residential' } });
  const c = await S.createOwnerLead(db, T, jordan, { name: 'Cora Consult', email: at('lead-cora'), propertyAddress: '45 Live Oak St, San Antonio TX', source: 'agent', referredBy: 'Ben Carter', setup: { use: 'residential' } });
  await S.moveOwnerLead(db, T, jordan, c, { stage: 'consultation' });
  await S.saveLeadDetails(db, T, jordan, c, { beds: 4, baths: 2.5, sqft: 2100 });
  for (const [a, s, r] of [['50 Live Oak St', 2000, 230_000], ['61 Live Oak St', 2200, 245_000], ['8 Juniper Pl', 2050, 225_000]] as const) await S.addRentComp(db, T, jordan, c, { address: a, sqft: s, rentMinor: r, status: 'leased' });
  await S.addRentComp(db, T, jordan, c, { address: '70 Live Oak St', sqft: 2100, rentMinor: 260_000, status: 'listed' });
  const p = await S.createOwnerLead(db, T, jordan, { name: 'Paul Proposal', email: at('lead-paul'), propertyAddress: '9 Agave Ct, San Antonio TX', source: 'website', setup: { use: 'residential' } });
  await S.saveLeadDetails(db, T, jordan, p, { beds: 2, baths: 1, sqft: 900, makeReadyMinor: 40_000, makeReadyDays: 5 });
  await S.addRentComp(db, T, jordan, p, { address: '11 Agave Ct', sqft: 950, rentMinor: 120_000 });
  await S.issueProposal(db, T, jordan, p, { sentVia: 'in_person' });
  const l = await S.createOwnerLead(db, T, jordan, { name: 'Lara Lost', email: at('lead-lara'), propertyAddress: '2 Yucca Ln, San Antonio TX', source: 'other', setup: { use: 'residential' } });
  await S.moveOwnerLead(db, T, jordan, l, { stage: 'lost', lostReason: 'Decided to sell instead' });
});

// ---------------------------------------------------------------- rehearsal 1: successful move-in (Elm House)
let elmLease: string | undefined;
let terry: string | undefined;
if (elm) {
  const listing = await step('Elm House: listing live', async () => {
    const id = await S.saveListing(db, T, jordan, { unitId: elm.unitId, headline: '3-bed home near the Pearl', rentMinor: 185_000, depositMinor: 185_000, beds: 3, baths: 2 });
    await S.setListingStatus(db, T, jordan, id, 'published');
    return id;
  });
  const listingSlug = listing ? (await sqlc<{ slug: string }[]>`select slug from property.listings where id = ${listing}`)[0]?.slug : undefined;
  if (listingSlug) {
    await step('rehearsal 1: Terry applies, is screened, approved, signs, moves in', async () => {
      const r = await S.submitApplication(db, SLUG, listingSlug, { firstName: 'Terry', lastName: 'Tenant', email: at('tenant-terry'), phone: '210-555-0130', currentAddress: '500 Broadway, San Antonio TX', monthlyIncomeMinor: 650_000, employer: 'H-E-B', occupants: 2, moveInOn: TODAY, acknowledged: await ackAll(), screeningConsent: true }, '127.0.0.1');
      const appId = (r as { id?: string }).id ?? (await sqlc<{ id: string }[]>`select a.id from property.applications a join public.customers c on c.id = a.party_id where a.tenant_id = ${T} and c.email = ${at('tenant-terry')}`)[0]!.id;
      await S.setApplicationFee(db, T, jordan, appId, 'paid');
      await S.recordScreeningResult(db, T, jordan, appId, { company: 'TenantBackgroundSearch.com', address: 'Address to confirm with M&G', phone: 'Phone to confirm', recommendation: 'accept', creditScore: 712, evictions: 0, criminal: 'none reported', notes: 'Income 3.5x rent' }, pdf('screening-terry.pdf'));
      await S.decideApplication(db, T, alex, appId, { decision: 'approved' });
      elmLease = await S.leaseFromApplication(db, T, jordan, appId, { startsOn: day(-60), termEndsOn: day(305), rentMinor: 185_000, depositMinor: 185_000 });
      const doc = await S.uploadDocument(db, T, jordan, { subjectType: 'lease', subjectId: elmLease!, kind: 'lease', title: 'TAR residential lease (Terry Tenant)', shareTenant: true }, pdf('lease-terry.pdf'));
      await S.recordPaperSignature(db, T, jordan, elmLease!, doc, 'Signed in the office; paper copy in the lease binder');
      const mi = await S.startInspection(db, T, jordan, { leaseId: elmLease!, kind: 'move_in', inspectedOn: day(-60) });
      await fillInspection(mi, { keys: 3 });
      await S.saveMoveInDetails(db, T, jordan, elmLease!, { keysIssued: 3, accessCodes: 'Gate 2468, garage remote x1', utilities: [{ service: 'Electric', provider: 'CPS Energy', inTenantName: true, account: '88812' }, { service: 'Water', provider: 'SAWS', inTenantName: true, account: null }] });
      await S.postCharge(db, T, jordan, { leaseId: elmLease!, code: 'rent', amountMinor: 185_000, dueOn: day(-60) }).catch(() => undefined);
      await S.recordManualReceipt(db, T, jordan, { leaseId: elmLease!, amountMinor: 370_000, idempotencyKey: randomUUID(), method: 'cashiers_check', receivedOn: day(-61) });
      const cl = await S.moveInChecklist(db, T, elmLease!);
      for (const i of cl.items) if (!i.done) await S.tickMoveInItem(db, T, jordan, elmLease!, i.key, true);
      await S.completeMoveIn(db, T, jordan, elmLease!);
      terry = (await sqlc<{ p: string }[]>`select tenant_party_id as p from property.leases where id = ${elmLease!}`)[0]!.p;
    });
  }
}

// ---------------------------------------------------------------- rehearsal 3: returned rent payment (Elm House)
if (elmLease) {
  await step('rehearsal 3: December rent paid by check, then returned NSF', async () => {
    await S.postCharge(db, T, jordan, { leaseId: elmLease!, code: 'rent', amountMinor: 185_000, dueOn: `${TODAY.slice(0, 7)}-01` }).catch(() => undefined);
    await S.recordManualReceipt(db, T, jordan, { leaseId: elmLease!, amountMinor: 185_000, idempotencyKey: randomUUID(), method: 'check', receivedOn: day(-4) });
    const [rc] = await sqlc<{ id: string }[]>`select id from property.receipts where lease_id = ${elmLease!} and amount_minor = 185000 order by received_at desc limit 1`;
    await S.returnReceipt(db, T, jordan, rc!.id, 'NSF');
  });
  await step('Terry portal login', () => portalUser(terry!, 'tenant', at('tenant-terry'), 'Terry Tenant'));
}
if (elm) await step('Olivia owner portal login', () => portalUser(elm.ownerParty, 'owner', at('owner-olivia'), 'Olivia Martinez'));

// ---------------------------------------------------------------- applications in every state, rehearsal 2 (Oak Cottage)
if (oak) {
  const listing = await step('Oak Cottage: listing live', async () => {
    const id = await S.saveListing(db, T, jordan, { unitId: oak.unitId, headline: 'Cozy 3-bed cottage, big yard', rentMinor: 155_000, depositMinor: 155_000, beds: 3, baths: 2 });
    await S.setListingStatus(db, T, jordan, id, 'published');
    return id;
  });
  const listingSlug = listing ? (await sqlc<{ slug: string }[]>`select slug from property.listings where id = ${listing}`)[0]?.slug : undefined;
  const apply = async (first: string, last: string, tag: string, income: number) => {
    await S.submitApplication(db, SLUG, listingSlug!, { firstName: first, lastName: last, email: at(tag), phone: '210-555-0150', currentAddress: '700 Main Ave, San Antonio TX', monthlyIncomeMinor: income, occupants: 1, moveInOn: day(14), pets: tag === 'app-alice' ? 'One assistance dog' : null, acknowledged: await ackAll(), screeningConsent: true }, '127.0.0.1');
    await sqlc`update property.applications set completed_at = created_at, decision_due_on = coalesce(decision_due_on, current_date + 7) where tenant_id = ${T} and completed_at is null`;
    return (await sqlc<{ id: string }[]>`select a.id from property.applications a join public.customers c on c.id = a.party_id where a.tenant_id = ${T} and c.email = ${at(tag)}`)[0]!.id;
  };
  if (listingSlug) {
    await step('application: new, decision overdue (Nina)', async () => {
      const id = await apply('Nina', 'New', 'app-nina', 520_000);
      await sqlc`update property.applications set created_at = now() - interval '9 days', decision_due_on = current_date - 2 where id = ${id}`;
    });
    await step('application: fee paid, screening entered, conditional (Sam)', async () => {
      const id = await apply('Sam', 'Screening', 'app-sam', 430_000);
      await S.setApplicationFee(db, T, jordan, id, 'paid');
      await S.recordScreeningResult(db, T, jordan, id, { company: 'TenantBackgroundSearch.com', address: 'Address to confirm with M&G', phone: 'Phone to confirm', recommendation: 'conditional', creditScore: 640, evictions: 0, criminal: 'none reported', notes: 'Thin credit file; extra deposit suggested' });
    });
    await step('rehearsal 2: declined from the screening report, fee refund due (Derek)', async () => {
      await S.setPropertySetting(db, T, jordan, P.refundFeeWhenDeclined.key, true);
      const id = await apply('Derek', 'Declined', 'app-derek', 300_000);
      await S.setApplicationFee(db, T, jordan, id, 'paid');
      await S.recordScreeningResult(db, T, jordan, id, { company: 'TenantBackgroundSearch.com', address: 'Address to confirm with M&G', phone: 'Phone to confirm', recommendation: 'decline', creditScore: 540, evictions: 1, criminal: 'none reported', notes: 'Eviction filed 2024' }, pdf('screening-derek.pdf'));
      await S.decideApplication(db, T, alex, id, { decision: 'denied', reason: 'Eviction record in the screening report (written criteria 4b)' });
    });
    await step('application: withdrawn (Wendy)', async () => {
      const id = await apply('Wendy', 'Withdrawn', 'app-wendy', 480_000);
      await S.withdrawApplication(db, T, jordan, id);
    });
    await step('application: asks for an assistance animal (Alice)', async () => {
      const id = await apply('Alice', 'Accommodation', 'app-alice', 470_000);
      const party = (await sqlc<{ p: string }[]>`select party_id as p from property.applications where id = ${id}`)[0]!.p;
      await S.addAccommodationRequest(db, T, alex, { partyId: party, applicationId: id, kind: 'accommodation', request: 'Asks to waive the no-pets rule and pet fee for an assistance dog.', receivedOn: day(-3) });
    });
  }
}

// ---------------------------------------------------------------- rehearsal 5: move-out with a partial deposit refund (Cedar Duplex)
let cedarLease: string | undefined;
if (cedar) {
  await step('Cedar Duplex: existing tenant Dana, deposit $1,400 held', async () => {
    const dana = await person('Dana', 'Departing', 'tenant-dana', '210-555-0160');
    await addPartyRole(db, T, jordan, dana, 'tenant');
    cedarLease = await S.createLease(db, T, jordan, { unitId: cedar.unitId, tenantPartyId: dana, startsOn: day(-180), termEndsOn: day(-5), rentMinor: 140_000, chargePlacementFee: false });
    await S.postCharge(db, T, jordan, { leaseId: cedarLease!, code: 'deposit', amountMinor: 140_000, dueOn: day(-180) });
    await S.recordManualReceipt(db, T, jordan, { leaseId: cedarLease!, amountMinor: 140_000, idempotencyKey: randomUUID(), method: 'cashiers_check', receivedOn: day(-30) });
    const mi = await S.startInspection(db, T, jordan, { leaseId: cedarLease!, kind: 'move_in', inspectedOn: day(-180) });
    await fillInspection(mi);
    await portalUser(dana, 'tenant', at('tenant-dana'), 'Dana Departing');
  });
  if (cedarLease) {
    await step('rehearsal 5: Dana moves out; inspection shows damage; keys back; deductions waiting for approval', async () => {
      await S.recordMoveOut(db, T, jordan, { leaseId: cedarLease!, surrenderedOn: day(-3), forwardingAddress: '9 Riverwalk Pl, San Antonio TX 78205' });
      const mo = await S.startInspection(db, T, jordan, { leaseId: cedarLease!, kind: 'move_out', inspectedOn: day(-2) });
      const areas = (await S.getInspection(db, T, mo))!.areas.map((a) => a.area);
      await fillInspection(mo, { worse: { [areas.find((a) => /Walls/.test(a)) ?? areas[0]!]: 'Two fist-size holes in the hallway wall', [areas.find((a) => /Floors/.test(a)) ?? areas[1]!]: 'Burn mark on bedroom carpet' }, keys: 2 });
      const [d] = await sqlc<{ id: string }[]>`select id from property.deposit_dispositions where lease_id = ${cedarLease!}`;
      await S.recordKeysAndPossession(db, T, jordan, d!.id, { keys: 2, returnedOn: day(-3), note: 'Both keys in the drop box; garage remote missing' });
      const inv = await S.uploadDocument(db, T, jordan, { subjectType: 'lease', subjectId: cedarLease!, kind: 'invoice', title: 'Mission Handyman invoice: wall repair' }, pdf('wall-repair.pdf'));
      const photo = await S.uploadDocument(db, T, jordan, { subjectType: 'lease', subjectId: cedarLease!, kind: 'photo', title: 'Carpet burn photo' }, png('carpet.png'));
      await S.prepareDisposition(db, T, jordan, d!.id, [
        { description: 'Repair two holes in hallway wall', amountMinor: 22_500, category: 'damage', area: 'Walls, paint and ceilings', beyondWear: true, documentId: inv },
        { description: 'Patch carpet burn', amountMinor: 15_000, category: 'damage', area: 'Floors and carpet', beyondWear: true, documentId: photo },
        { description: 'Missing garage remote (replacement receipt)', amountMinor: 4_500, category: 'other', area: null, beyondWear: false, documentId: inv },
      ]);
    });
  }
}

// ---------------------------------------------------------------- rehearsal 4: after-hours water leak, and repairs in every state
if (elm && elmLease && terry) {
  await step('on-call rota: alex this week, jordan next week', async () => {
    await S.addOnCallShift(db, T, jordan, { userId: alexU.id, startsOn: day(-1), endsOn: day(6), phone: '210-555-0199', note: 'Weekend backup: jordan' });
    await S.addOnCallShift(db, T, jordan, { userId: jordanU.id, startsOn: day(7), endsOn: day(13), phone: '210-555-0198' });
  });
  await step('rehearsal 4: Terry reports a water leak at night; not acknowledged; escalated', async () => {
    const wo = await S.tenantRequestRepair(db, T, terry!, { title: 'Water leaking under the kitchen sink', description: 'Water on the floor, I turned off the valve under the sink', urgent: true, permissionToEnter: true }, [png('leak.png')]);
    const id = typeof wo === 'string' ? wo : (wo as { id: string }).id;
    await sqlc`update property.work_orders set after_hours = true, created_at = (current_date - 1) + time '23:10', ack_due_at = (current_date - 1) + time '23:59' where id = ${id}`;
    await S.setBackupVendor(db, T, jordan, id, vendors['vendor-handyman']!);
    await S.escalateRepairs(db, T);
  });
  await step('repair done by the vendor, waiting for Terry to confirm', async () => {
    const { id } = await S.createWorkOrder(db, T, jordan, { propertyId: elm.propertyId, leaseId: elmLease!, title: 'Bathroom fan is noisy', category: 'electrical', estimateMinor: 18_000 });
    await S.assignVendor(db, T, jordan, id, { vendorPartyId: vendors['vendor-handyman']!, scheduledOn: day(0) });
    await S.completeWorkOrder(db, T, jordan, id, 'Replaced the fan motor', { photos: [png('fan.png')] });
  });
  await step('repair the tenant said was not fixed (reopened)', async () => {
    const { id } = await S.createWorkOrder(db, T, jordan, { propertyId: elm.propertyId, leaseId: elmLease!, title: 'Back door does not latch', category: 'general', estimateMinor: 9_500 });
    await S.assignVendor(db, T, jordan, id, { vendorPartyId: vendors['vendor-handyman']! });
    await S.completeWorkOrder(db, T, jordan, id, 'Adjusted strike plate', { photos: [png('door.png')] });
    await S.tenantConfirmRepair(db, T, terry!, id, { fixed: false, feedback: 'Still pops open when the AC kicks on' });
  });
}
if (oak) {
  await step('repair over the owner limit, waiting for the owner (Oak)', async () => {
    await S.createWorkOrder(db, T, jordan, { propertyId: oak.propertyId, title: 'Replace water heater (40 gal)', category: 'plumbing', estimateMinor: 145_000 });
  });
  await step('repair (acknowledged on creation by staff) sent to the vendor, scheduled (Oak)', async () => {
    const { id } = await S.createWorkOrder(db, T, jordan, { propertyId: oak.propertyId, title: 'AC tune-up before listing', category: 'hvac', estimateMinor: 12_000 });
    await S.assignVendor(db, T, jordan, id, { vendorPartyId: vendors['vendor-hvac']!, scheduledOn: day(2) });
  });
}
if (cedar) {
  await step('turnover repair open (Cedar)', async () => {
    await S.createWorkOrder(db, T, jordan, { propertyId: cedar.propertyId, title: 'Make-ready: patch and paint hallway', category: 'general', estimateMinor: 22_500, source: 'inspection' });
  });
}

// ---------------------------------------------------------------- brokerage records
await step('licenses and insurance', async () => {
  await S.saveLicense(db, T, jordan, { kind: 'entity_license', holder: 'M&G Property Management LLC', number: '0607232', issuedOn: '2025-03-01', expiresOn: '2027-02-28' });
  await S.saveLicense(db, T, jordan, { kind: 'broker_license', holder: `${alexU.name} (designated broker)`, number: 'TREC-TEST-0001', expiresOn: '2027-06-30' });
  await S.saveLicense(db, T, jordan, { kind: 'eo_insurance', holder: 'M&G Property Management LLC', number: 'EO-TEST-001', expiresOn: day(30), note: 'Renewal quote requested' });
  await S.saveLicense(db, T, jordan, { kind: 'assumed_name', holder: 'M&G Property Management', number: 'Bexar DBA (test)', expiresOn: day(-10) });
});
await step('supervision: jordan under alex', async () => {
  await S.assignSupervision(db, T, alex, { userId: alexU.id, role: 'designated_broker', duties: 'Supervises all licensed and unlicensed staff; approves trust disbursements', startsOn: '2026-01-01' });
  await S.assignSupervision(db, T, alex, { userId: jordanU.id, role: 'property_manager', supervisorUserId: alexU.id, duties: 'Leasing, maintenance, move-in and move-out; may not sign management agreements', startsOn: '2026-01-01' });
});
await step('notices given', async () => {
  await S.recordNoticeDelivery(db, T, jordan, { notice: 'consumer_protection', toName: 'Website footer link', method: 'website', givenOn: '2026-01-01', note: 'TREC CN 1-5 linked on every page' });
  if (terry) await S.recordNoticeDelivery(db, T, jordan, { notice: 'lead_paint', toName: 'Terry Tenant', partyId: terry, method: 'in_person', givenOn: day(-60), note: 'Home built 1962' });
});
await step('complaints: one open and late, one answered waiting to close', async () => {
  const a = await S.logComplaint(db, T, jordan, { source: 'neighbor', fromName: 'Neighbor at 1420 Elm', summary: 'Trash cans left at the curb all week', receivedOn: day(-15), assignedTo: jordanU.id });
  void a;
  const b = await S.logComplaint(db, T, jordan, { source: 'tenant', fromName: 'Terry Tenant', summary: 'Waited two days for a call back about the fan', receivedOn: day(-6) });
  await S.respondComplaint(db, T, jordan, b, { response: 'Apologised; fan fixed; on-call rota now covers weekends', respondedOn: day(-4), correctiveAction: 'Added weekend on-call shift' });
});
await step('disputes: owner disputes a charge', async () => {
  if (elm) await S.openDispute(db, T, jordan, { partyId: elm.ownerParty, subject: 'charge', propertyId: elm.propertyId, amountMinor: 18_000, summary: 'Owner says the fan repair was under the home warranty', receivedOn: day(-2) });
  if (oak) {
    const id = await S.openDispute(db, T, jordan, { partyId: oak.ownerParty, subject: 'statement', propertyId: oak.propertyId, summary: 'Asked why the listing photos fee shows twice', receivedOn: day(-20) });
    await S.resolveDispute(db, T, jordan, id, { status: 'resolved', resolution: 'Duplicate removed; corrected on the next statement' });
  }
});
await step('accommodation decided (earlier request)', async () => {
  if (!terry) return;
  const id = await S.addAccommodationRequest(db, T, alex, { partyId: terry, leaseId: elmLease ?? null, kind: 'modification', request: 'Install grab bars in the bathroom at own cost', receivedOn: day(-40) });
  await S.decideAccommodation(db, T, alex, id, { status: 'approved', note: 'Approved; licensed installer; restore at move-out not required' });
});
await step('record destruction logged (2020 files)', () => S.logDisposal(db, T, alex, { what: '2020 paper applications, box 2', recordsFrom: '2020-01-01', recordsTo: '2020-12-31', method: 'shredded', disposedOn: day(-30), witness: 'Shred-It certificate 5512' }));
await step('legal hold on the Cedar Duplex lease (deposit dispute letter)', async () => {
  if (!cedarLease) return;
  await S.placeLegalHold(db, T, alex, { subjectType: 'lease', subjectId: cedarLease, reason: "Tenant's attorney letter about the deposit; keep every record until counsel says otherwise" });
});

// ---------------------------------------------------------------- month end: last month closed, a reopen request waiting
if (elm) {
  await step(`month end: ${lastMonth} reconciled by jordan, approved by alex, statements issued`, async () => {
    const [a] = await sqlc<{ book: string; funds: string; cash: string }[]>`select b.id as book, (select id from platform.ledger_accounts where book_id = b.id and code = '2000') as funds,
      (select id from platform.ledger_accounts where book_id = b.id and code = '1000') as cash from platform.books b where b.kind = 'trust' and b.tenant_id = ${T}`;
    await postLedgerEntries(db, T, [{
      bookId: a!.book, effectiveOn: `${lastMonth}-05`, kind: 'opening_balance', idempotencyKey: randomUUID(), postedBy: jordanU.id,
      lines: [{ accountId: a!.cash, debit: 150_000 }, { accountId: a!.funds, credit: 150_000, partyId: elm.ownerParty, subjectType: 'property', subjectId: elm.propertyId }],
    }]);
    const { statementId } = await S.importBankStatement(db, T, jordan, { period: lastMonth, opening: 0, closing: 150_000, csv: `${lastMonth}-07,1500.00,Owner reserve deposit` });
    const recId = await S.prepareReconciliation(db, T, jordan, statementId);
    const open = await S.reconciliationOverview(db, T);
    if (open.openBank[0] && open.openCash.length) await S.matchByHand(db, T, jordan, open.openBank[0].id, open.openCash);
    await S.prepareReconciliation(db, T, jordan, statementId);
    await S.approveReconciliation(db, T, alex, recId);
    await S.issueOwnerStatements(db, T, alex, lastMonth);
    await S.requestMonthReopen(db, T, jordan, recId, 'The reserve deposit belongs to Cedar Duplex, not Elm House.');
  });
}

await step('deadline sweep (late complaints, decisions, licenses)', () => S.recordDeadlines(db, T));

console.log(`\nReady: http://localhost:3002/${SLUG}`);
console.log(`Staff: jordan@demo.tentpole.test (prepares), alex@demo.tentpole.test (approves). Portals: ${portalEmails.join(', ')}. Password for all: the local demo password.`);
if (failures.length) { console.log(`\n${failures.length} step(s) failed:`); for (const f of failures) console.log(`  - ${f}`); }
await app.client.end();
await owner.client.end();
process.exit(failures.length ? 1 : 0);
