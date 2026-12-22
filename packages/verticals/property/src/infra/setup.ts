/**
 * The records rent collection needs: trust and operating books, a property with its owners and fee,
 * a lease and its charges. A slice of PM1, PM2 and PM3-01; permission checks belong to the caller.
 */
import { randomUUID } from 'node:crypto';
import { sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { FEE_MODES, placementFee } from '../domain/money-rules';
import { P } from '../domain/settings';
import { settingTx } from './config';
import { insertOwnerFeeTx } from './owner-fees';
import { run, today } from './run';
import { addPartyRoleTx } from '../books/party-roles';
import { OPERATING_CHART, seedChartTx, TRUST_CHART } from '../books/trust-ledger';
import type { Db, Tx } from '../db';
import { encryptSecret, withTenant } from '@rental/platform-db';
import { audit, OrgError, type Actor } from '@rental/platform';

const money = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);

const bankSchema = z.object({
  institution: z.string().min(1),
  title: z.string().min(1),
  routingNumber: z.string().trim().regex(/^\d{9}$/, 'The routing number is exactly 9 digits (US banks only).'),
  accountNumber: z.string().trim().regex(/^\d{4,17}$/, 'The account number is 4 to 17 digits, with no spaces or letters.'),
});

/** Open the trust and operating books with their standard accounts. Once per workspace. */
export function setupTrustAccounting(db: Db, tenantId: string, actor: Actor, input: { trust: z.input<typeof bankSchema>; operating: z.input<typeof bankSchema> }) {
  return withTenant(db, tenantId, async (tx) => {
    // Serialise two people setting up at once.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'trust-setup/' + tenantId}, 0))`);
    const existing = await tx.execute(sql`select 1 from platform.books limit 1`);
    if (existing.length) throw new OrgError('The accounts are already set up.', 'conflict');
    for (const kind of ['trust', 'operating'] as const) {
      const bank = bankSchema.parse(input[kind]);
      const rows = await tx.execute<{ id: string }>(sql`
        insert into platform.bank_accounts (tenant_id, purpose, institution, title, routing_number, account_number_enc, account_number_last4, opened_on)
        values (${tenantId}, ${kind}, ${bank.institution}, ${bank.title}, ${bank.routingNumber}, ${encryptSecret(bank.accountNumber)}, ${bank.accountNumber.slice(-4)}, current_date)
        returning id`);
      const bookId = randomUUID();
      await tx.execute(sql`insert into platform.books (tenant_id, id, kind, name, currency, bank_account_id)
        values (${tenantId}, ${bookId}, ${kind}, ${kind === 'trust' ? 'Trust' : 'Operating'}, 'USD', ${rows[0]!.id})`);
      await seedChartTx(tx, tenantId, bookId, kind === 'trust' ? TRUST_CHART : OPERATING_CHART);
      await audit(tx, tenantId, actor, { type: 'book', id: bookId }, 'book.opened', { kind, last4: bank.accountNumber.slice(-4) });
    }
  });
}

const propertySchema = z.object({
  code: z.string().min(1).max(20),
  name: z.string().min(1).max(120),
  line1: z.string().min(1),
  city: z.string().min(1),
  region: z.string().length(2),
  /** Residential or commercial: the forms offered for it follow. The team always chooses it (server/context chosenUse); the default is for imports and tests. */
  use: z.enum(['residential', 'commercial']).default('residential'),
  county: z.string().trim().max(80).nullish().transform((v) => v || null),
  postalCode: z.string().trim().regex(/^[0-9]{5}(-[0-9]{4})?$/, 'Enter a 5-digit ZIP code.').nullish().or(z.literal('')).transform((v) => v || null),
  owners: z.array(z.object({ partyId: z.uuid(), shareBp: z.number().int().min(1).max(10_000) })).min(1),
  managementBp: z.number().int().min(0).max(10_000),
  feeMode: z.enum(FEE_MODES).default('percent'),
  feeFlatMinor: money.default(0),
  minimumMinor: money.default(0),
  reserveTargetMinor: money.default(0),
  startsOn: z.iso.date(),
});

/** A single-unit property with its owners and management terms. */
export function createProperty(db: Db, tenantId: string, actor: Actor, input: z.input<typeof propertySchema>) {
  return withTenant(db, tenantId, (tx) => createPropertyTx(tx, tenantId, actor, input));
}

/** The same, inside a transaction already open (signing an owner lead creates its property this way). */
export async function createPropertyTx(tx: Tx, tenantId: string, actor: Actor, input: z.input<typeof propertySchema>) {
  const p = propertySchema.parse(input);
  {
    const one = async (q: SQL) => (await tx.execute<{ id: string }>(q))[0]!.id;
    const propertyId = await one(sql`insert into property.properties (tenant_id, code, name, line1, city, region, use, county, postal_code)
      values (${tenantId}, ${p.code}, ${p.name}, ${p.line1}, ${p.city}, ${p.region.toUpperCase()}, ${p.use}, ${p.county}, ${p.postalCode}) returning id`);
    const unitId = await one(sql`insert into property.units (tenant_id, property_id, label) values (${tenantId}, ${propertyId}, 'Main') returning id`);
    const setId = await one(sql`insert into property.ownership_sets (tenant_id, property_id, effective)
      values (${tenantId}, ${propertyId}, daterange(${p.startsOn}::date, null)) returning id`);
    for (const o of p.owners) {
      await addPartyRoleTx(tx, tenantId, actor, o.partyId, 'owner');
      await tx.execute(sql`insert into property.ownership_shares (tenant_id, ownership_set_id, owner_party_id, share_bp)
        values (${tenantId}, ${setId}, ${o.partyId}, ${o.shareBp})`);
    }
    await tx.execute(sql`insert into property.management_agreements (tenant_id, property_id, term, management_bp, fee_mode, fee_flat_minor, minimum_minor, reserve_target_minor)
      values (${tenantId}, ${propertyId}, daterange(${p.startsOn}::date, null), ${p.managementBp}, ${p.feeMode}, ${p.feeFlatMinor}, ${p.minimumMinor}, ${p.reserveTargetMinor})`);
    await audit(tx, tenantId, actor, { type: 'property', id: propertyId }, 'property.created', { code: p.code });
    return { propertyId, unitId };
  }
}

const leaseSchema = z.object({
  unitId: z.uuid(), tenantPartyId: z.uuid(), startsOn: z.iso.date(), rentMinor: money.positive(),
  /** End of the fixed term; none means month to month. */
  termEndsOn: z.iso.date().nullish(),
  /** False for a tenant already in place when the property comes under management. */
  chargePlacementFee: z.boolean().default(true),
}).refine((l) => !l.termEndsOn || l.termEndsOn > l.startsOn, { message: 'The lease must end after it starts.', path: ['termEndsOn'] });

export function createLease(db: Db, tenantId: string, actor: Actor, input: z.input<typeof leaseSchema>) {
  const l = leaseSchema.parse(input);
  return withTenant(db, tenantId, (tx) => createLeaseTx(tx, tenantId, actor, l));
}

/** The lease, its first term and the placement fee, inside the caller's transaction. */
export async function createLeaseTx(tx: Tx, tenantId: string, actor: Actor, input: z.input<typeof leaseSchema>) {
  const l = leaseSchema.parse(input);
  {
    const unit = await tx.execute<{ property_id: string }>(sql`select property_id from property.units where id = ${l.unitId}`);
    if (!unit[0]) throw new OrgError('Unit not found.', 'not_found');
    await addPartyRoleTx(tx, tenantId, actor, l.tenantPartyId, 'tenant');
    const num = await tx.execute<{ number: string }>(sql`select app_next_number('lease', 'L-', 5) as number`);
    const rows = await tx.execute<{ id: string }>(sql`insert into property.leases (tenant_id, number, unit_id, property_id, tenant_party_id, occupancy, rent_minor, term_ends_on)
      values (${tenantId}, ${num[0]!.number}, ${l.unitId}, ${unit[0].property_id}, ${l.tenantPartyId}, daterange(${l.startsOn}::date, null), ${l.rentMinor}, ${l.termEndsOn ?? null}) returning id`);
    const leaseId = rows[0]!.id;
    const by = actor.userId ?? actor.type;
    await tx.execute(sql`insert into property.lease_terms (tenant_id, lease_id, kind, starts_on, ends_on, rent_minor, status, offered_by, decided_by, decided_at)
      values (${tenantId}, ${leaseId}, 'initial', ${l.startsOn}, ${l.termEndsOn ?? null}, ${l.rentMinor}, 'accepted', ${by}, ${by}, now())`);
    await audit(tx, tenantId, actor, { type: 'lease', id: leaseId }, 'lease.created', { number: num[0]!.number, termEndsOn: l.termEndsOn ?? null });
    if (l.chargePlacementFee) {
      const p = unit[0].property_id;
      const fee = placementFee(l.rentMinor, await settingTx(tx, P.placementFeeMode, p), await settingTx(tx, P.placementFeeBp, p), await settingTx(tx, P.placementFeeMinor, p));
      await insertOwnerFeeTx(tx, tenantId, actor, { propertyId: p, leaseId, kind: 'placement', description: `Placement fee, lease ${num[0]!.number}`, amountMinor: fee, sourceKey: `placement:${leaseId}` });
    }
    return leaseId;
  }
}

export async function insertChargeTx(tx: Tx, tenantId: string, leaseId: string, code: 'rent' | 'deposit', amountMinor: number, dueOn: string) {
  const day = z.iso.date().parse(dueOn);
  // A bill dated inside the locked books would change a closed period (QA AM-01; the database refuses too).
  const [lock] = await tx.execute<{ d: string }>(sql`select locked_through::text as d from property.book_locks`);
  if (lock && day <= lock.d) throw new OrgError(`The books are locked through ${lock.d}. Use a later due date.`, 'invalid');
  // The same charge asked for twice is one charge: rent is never billed twice for a day.
  const rows = await tx.execute<{ id: string }>(sql`insert into property.charges (tenant_id, lease_id, code, amount_minor, due_on)
    values (${tenantId}, ${leaseId}, ${code}, ${money.positive().parse(amountMinor)}, ${day})
    on conflict (tenant_id, lease_id, code, due_on) where code <> 'returned_fee' do nothing returning id`);
  return rows[0]?.id ?? null;
}

/** The (single) unit of a property. */
export function unitOf(db: Db, tenantId: string, propertyId: string) {
  return withTenant(db, tenantId, async (tx) => {
    const rows = await tx.execute<{ id: string }>(sql`select id from property.units where property_id = ${propertyId} limit 1`);
    if (!rows[0]) throw new OrgError('Property not found.', 'not_found');
    return rows[0].id;
  });
}

const feeTermsSchema = z.object({ mode: z.enum(FEE_MODES), bp: z.number().int().min(0).max(10_000), flatMinor: money });

/**
 * Change a property's management fee from today. The old terms stay on record for rent already due
 * (the fee follows the terms on the day the rent was due).
 */
export function setFeeTerms(db: Db, tenantId: string, actor: Actor, propertyId: string, input: z.input<typeof feeTermsSchema>) {
  return run(db, tenantId, async (tx) => {
    const t = feeTermsSchema.parse(input);
    if (t.mode !== 'percent' && t.flatMinor === 0) throw new OrgError('Enter the flat fee.', 'invalid');
    if (actor.type !== 'user') throw new OrgError('A team member must do this.', 'forbidden');
    const day = { d: await today(tx) };
    const [cur] = await tx.execute<{ id: string; starts: string; minimum_minor: string; reserve_target_minor: string }>(sql`
      select id, lower(term)::text as starts, minimum_minor::text, reserve_target_minor::text from property.management_agreements
      where property_id = ${propertyId} and status = 'active' and term @> ${day.d}::date for update`);
    if (!cur) throw new OrgError('This property has no management terms today.', 'not_found');
    if (cur.starts >= day.d) {
      await tx.execute(sql`update property.management_agreements set management_bp = ${t.bp}, fee_mode = ${t.mode}, fee_flat_minor = ${t.flatMinor} where id = ${cur.id}`);
    } else {
      await tx.execute(sql`update property.management_agreements set term = daterange(lower(term), ${day.d}::date) where id = ${cur.id}`);
      await tx.execute(sql`insert into property.management_agreements (tenant_id, property_id, term, management_bp, fee_mode, fee_flat_minor, minimum_minor, reserve_target_minor)
        values (${tenantId}, ${propertyId}, daterange(${day.d}::date, null), ${t.bp}, ${t.mode}, ${t.flatMinor}, ${cur.minimum_minor}, ${cur.reserve_target_minor})`);
    }
    await audit(tx, tenantId, actor, { type: 'property', id: propertyId }, 'property.fee_changed', { ...t, from: day.d });
  });
}

const formDetailsSchema = z.object({
  use: z.enum(['residential', 'commercial']),
  county: z.string().trim().max(80).nullish().transform((v) => v || null),
  postalCode: z.union([z.literal(''), z.string().trim().regex(/^[0-9]{5}(-[0-9]{4})?$/, 'Enter a 5-digit ZIP code.')]).nullish().transform((v) => v || null),
});

/** What the forms need to know about a home: residential or commercial (which forms are offered), its county and ZIP. */
export function savePropertyFormDetails(db: Db, tenantId: string, actor: Actor, propertyId: string, input: z.input<typeof formDetailsSchema>) {
  return withTenant(db, tenantId, async (tx) => {
    if (actor.type !== 'user' || !actor.userId) throw new OrgError('A team member must do this.', 'forbidden');
    const d = formDetailsSchema.parse(input);
    const r = await tx.execute(sql`update property.properties set use = ${d.use}, county = ${d.county}, postal_code = ${d.postalCode} where id = ${z.uuid().parse(propertyId)} returning id`);
    if (!r.length) throw new OrgError('Home not found.', 'not_found');
    await audit(tx, tenantId, actor, { type: 'property', id: propertyId }, 'property.form_details', d);
  });
}
