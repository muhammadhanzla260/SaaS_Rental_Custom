/**
 * Car rental agreements (C4): the text is built from the booking and its locked terms; the customer (at
 * the counter or from their link) signs exactly the text they were shown. A signature counts while the
 * agreement text is unchanged; changing the booking (dates, price, drivers, terms) needs a new signature.
 */
import { asc, desc, eq } from 'drizzle-orm';
import { utcToWallTime } from '@rental/core';
import { schema, storeFile, withTenant, type Db, type Tx } from '@rental/db';
import { audit, OrgError, type Actor } from '@rental/platform';
import { renderCarAgreement, type AgreementInput } from '../domain/agreement';
import { priceInTx } from './fleet';
import { inputsOf, type StoredQuote } from './stored-quote';
import { agreements, reservationDrivers, reservations, vehicleClasses, vehicles } from './schema';

const CARS = { verticals: 'cars' as const };
const SIGNABLE = new Set(['confirmed', 'ready']);

async function agreementInput(tx: Tx, tenantId: string, reservationId: string): Promise<AgreementInput & { status: string }> {
  const [r] = await tx.select().from(reservations).where(eq(reservations.id, reservationId)).limit(1);
  if (!r) throw new OrgError('Booking not found.', 'not_found');
  const [h] = await tx.select().from(schema.orders).where(eq(schema.orders.id, reservationId)).limit(1);
  const [t] = await tx.select().from(schema.tenants).where(eq(schema.tenants.id, tenantId)).limit(1);
  const [c] = await tx.select().from(schema.customers).where(eq(schema.customers.id, h!.customerId)).limit(1);
  const drivers = await tx.select().from(reservationDrivers).where(eq(reservationDrivers.reservationId, reservationId)).orderBy(asc(reservationDrivers.sort));
  const [cls] = await tx.select({ name: vehicleClasses.name, example: vehicleClasses.example }).from(vehicleClasses).where(eq(vehicleClasses.id, r.classId)).limit(1);
  const [car] = r.vehicleId ? await tx.select({ plate: vehicles.plate }).from(vehicles).where(eq(vehicles.id, r.vehicleId)).limit(1) : [];
  const locs = await tx.select({ id: schema.locations.id, name: schema.locations.name, tz: schema.locations.timezone }).from(schema.locations);
  const pick = locs.find((l) => l.id === r.pickupLocationId);
  const ret = locs.find((l) => l.id === r.returnLocationId) ?? pick;
  const tz = pick?.tz ?? t!.timezone;
  const when = (d: Date) => { const w = utcToWallTime(d, tz); return `${w.date} ${w.time}`; };
  // Terms: what was locked at confirm; before that, today's settings (a held booking is not signable anyway).
  const locked = (r.policySnapshot as { terms?: { settings?: Record<string, unknown>; plan?: { kmPerDay?: number | null; kmPerMonth?: number | null; excessPerKm?: number } } } | null)?.terms;
  // Locked values win; anything the snapshot did not lock comes from today's settings.
  const priced = await priceInTx(tx, {
    classId: r.classId, locationId: r.pickupLocationId, pickupAt: r.pickupAt, returnAt: r.returnAt, pickupKind: r.pickupKind, channel: r.channel,
    drivers: drivers.map((d) => ({ age: d.age, primary: d.role === 'primary', resident: d.resident, licenceCountry: d.licenceCountry })), ...inputsOf(r), stage: 'confirm',
  });
  const settings: Record<string, unknown> = { ...priced.settings, ...(locked?.settings ?? {}) };
  const plan = { ...priced.plan, ...(locked?.plan ?? {}) };
  const num = (k: string, d = 0) => (typeof settings[k] === 'number' ? (settings[k] as number) : d);
  const quote = r.quote as StoredQuote | null;
  const address = [t!.line1, t!.city, t!.addressCountry].filter(Boolean).join(', ');
  return {
    status: r.status,
    business: { name: t!.name, legalName: t!.legalName, taxId: t!.taxId, address: address || null, phone: t!.phone },
    bookingNumber: h!.number,
    renter: { name: c ? [c.firstName, c.lastName].filter(Boolean).join(' ') || c.companyName || 'Customer' : 'Customer', phone: c?.phone ?? null, email: c?.email ?? null },
    drivers: drivers.map((d) => ({ name: d.fullName, role: d.role, licenceCountry: d.licenceCountry })),
    car: { className: cls?.name ?? 'Car', example: cls?.example ?? null, plate: car?.plate ?? null },
    pickup: { at: when(r.pickupAt), branch: pick?.name ?? '' },
    return: { at: when(r.returnAt), branch: ret?.name ?? '' },
    currency: h!.currency ?? t!.currency,
    locale: t!.locale,
    total: h!.totalCents,
    lines: (quote?.lines ?? []).map((l) => ({ label: l.label, amount: l.amount.amount })),
    terms: {
      deposit: quote?.deposit?.amount ?? num('cars.deposit_amount'), depositReleaseDays: num('cars.deposit_release_days'),
      kmPerDay: plan?.kmPerDay ?? null, kmPerMonth: plan?.kmPerMonth ?? null, excessPerKm: plan?.excessPerKm ?? num('cars.excess_per_km'),
      graceMinutes: num('cars.grace_minutes'), lateHoursMax: num('cars.late_hours_max'), tollAdminFee: num('cars.toll_admin_fee'), fineAdminFee: num('cars.fine_admin_fee'),
      pricesIncludeVat: settings['cars.prices_include_vat'] !== false, vatBp: num('cars.vat_bp'),
    },
    termsHash: r.snapshotHash,
  };
}

/** The agreement as it reads now, and whether the current terms are signed. */
export async function agreementInTx(tx: Tx, tenantId: string, reservationId: string) {
  const input = await agreementInput(tx, tenantId, reservationId);
  const rendered = renderCarAgreement(input);
  const [last] = await tx.select().from(agreements).where(eq(agreements.reservationId, reservationId)).orderBy(desc(agreements.version)).limit(1);
  // A signature counts for exactly the text signed: new dates, price, drivers or terms need a new one.
  const valid = !!last && last.bodyHash === rendered.hash;
  return {
    rendered, signable: SIGNABLE.has(input.status) && !!input.termsHash,
    signed: valid ? { id: last!.id, version: last!.version, signerName: last!.signerName, signedAt: last!.signedAt, method: last!.method } : null,
    previous: last && !valid ? { version: last.version, signedAt: last.signedAt } : null,
    drivers: input.drivers,
  };
}

export function bookingAgreement(db: Db, tenantId: string, reservationId: string) {
  return withTenant(db, tenantId, (tx) => agreementInTx(tx, tenantId, reservationId), CARS);
}

export type SignInput = {
  reservationId: string; signerName: string; reservationDriverId?: string | null;
  /** PNG of the drawn signature. */
  signature: Buffer;
  /** Hash of the text the signer was shown: if the agreement changed since, they must read it again. */
  shownHash: string;
  method: 'counter' | 'link'; ip?: string | null; userAgent?: string | null;
};

export async function signAgreement(db: Db, tenantId: string, actor: Actor, s: SignInput) {
  if (!s.signerName.trim()) throw new OrgError('Type the full name of the person signing.', 'invalid');
  if (s.signature.length < 200 || s.signature.length > 400_000 || s.signature.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') throw new OrgError('Draw the signature in the box.', 'invalid');
  return withTenant(db, tenantId, async (tx) => {
    const [lock] = await tx.select({ id: reservations.id }).from(reservations).where(eq(reservations.id, s.reservationId)).for('update').limit(1);
    if (!lock) throw new OrgError('Booking not found.', 'not_found');
    const a = await agreementInTx(tx, tenantId, s.reservationId);
    if (!a.signable) throw new OrgError('The agreement can be signed once the booking is confirmed.', 'invalid');
    if (a.rendered.hash !== s.shownHash) throw new OrgError('The agreement changed since it was opened. Read it again, then sign.', 'conflict');
    if (a.signed) return a.signed;
    const fileId = await storeFile(tx, tenantId, actor.userId ?? null, { bytes: s.signature, mime: 'image/png', filename: 'signature.png' }, 'signature', false);
    const [v] = await tx.select({ version: agreements.version }).from(agreements).where(eq(agreements.reservationId, s.reservationId)).orderBy(desc(agreements.version)).limit(1);
    const [row] = await tx.insert(agreements).values({
      tenantId, reservationId: s.reservationId, version: (v?.version ?? 0) + 1, bodyText: a.rendered.text, bodyHash: a.rendered.hash,
      termsHash: (await tx.select({ h: reservations.snapshotHash }).from(reservations).where(eq(reservations.id, s.reservationId)).limit(1))[0]?.h ?? null,
      signerName: s.signerName.trim().slice(0, 120), reservationDriverId: s.reservationDriverId ?? null, signatureFileId: fileId, method: s.method,
      ip: s.ip?.slice(0, 64) ?? null, userAgent: s.userAgent?.slice(0, 300) ?? null, signedByUserId: actor.userId ?? null,
    }).returning();
    await audit(tx, tenantId, actor, { type: 'cars.reservation', id: s.reservationId }, 'cars.agreement_signed', { version: row!.version, bodyHash: row!.bodyHash, method: s.method, signer: row!.signerName });
    return { id: row!.id, version: row!.version, signerName: row!.signerName, signedAt: row!.signedAt, method: row!.method };
  }, CARS);
}
