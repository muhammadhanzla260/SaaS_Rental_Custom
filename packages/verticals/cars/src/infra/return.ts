/**
 * Return (C5): the car comes back. Record km, fuel, photos and new damage; work out the charges from
 * the terms locked at confirm and the hand-over record; invoice them; close the rental; move the
 * deposit's release date to the real return. One transaction, idempotent by client reference, and the
 * inspection is evidence (never changed).
 */
import { and, desc, eq, sql } from 'drizzle-orm';
import { addDays, utcToWallTime } from '@rental/core';
import { schema, storeFile, withTenant, type Db, type Tx, type UploadedFile } from '@rental/db';
import { appendEvent, audit, issueDocument, OrgError, type Actor, type PricedLine } from '@rental/platform';
import { format, money } from '@rental/kernel';
import { z } from 'zod';
import { ReservationReturned } from '../contract/events';
import { headerStage } from '../domain/reservation';
import { settleReturn, SettlementError, type ReturnTerms } from '../domain/settlement';
import { priceInTx } from './fleet';
import { inputsOf, type StoredQuote } from './stored-quote';
import { holds, inspections, reservationDrivers, reservations, vehicles, type DamageMark, type InspectionPhoto } from './schema';

const CARS = { verticals: 'cars' as const };
const PHOTO_MIME = ['image/jpeg', 'image/png', 'image/webp', 'image/heic'];

export const returnInput = z.object({
  reservationId: z.string().uuid(),
  odometerKm: z.coerce.number({ error: 'Enter the odometer reading.' }).int('Whole kilometres.').min(0).max(2_000_000),
  fuelEighths: z.coerce.number().int().min(0, 'Pick the fuel level.').max(8),
  /** When the car actually came back (default now; earlier for a key-box drop found in the morning). */
  returnedAt: z.coerce.date().optional(),
  returnLocationId: z.string().uuid().optional(),
  damage: z.array(z.object({
    zone: z.string().min(1).max(40), kind: z.string().min(1).max(40), note: z.string().max(300).optional().nullable(),
    amount: z.coerce.number().int().min(0).default(0), photoIndex: z.number().int().min(0).optional(),
  })).max(40).default([]),
  notes: z.string().max(2000).optional(),
  clientRef: z.string().min(8).max(80).optional(),
  dryRun: z.boolean().default(false),
});
export type ReturnInput = z.input<typeof returnInput>;

/** The terms a return is charged under: locked at confirm, today's settings for anything not locked. */
async function termsFor(tx: Tx, r: typeof reservations.$inferSelect): Promise<ReturnTerms & { vatBp: number; inclusive: boolean; releaseDays: number }> {
  const drivers = await tx.select().from(reservationDrivers).where(eq(reservationDrivers.reservationId, r.id));
  const priced = await priceInTx(tx, {
    classId: r.classId, locationId: r.pickupLocationId, pickupAt: r.pickupAt, returnAt: r.returnAt, pickupKind: r.pickupKind, channel: r.channel,
    drivers: drivers.map((d) => ({ age: d.age, primary: d.role === 'primary', resident: d.resident, licenceCountry: d.licenceCountry })), ...inputsOf(r), stage: 'confirm',
  });
  const locked = (r.policySnapshot as { terms?: { settings?: Record<string, unknown>; plan?: Record<string, unknown> } } | null)?.terms;
  const settings: Record<string, unknown> = { ...priced.settings, ...(locked?.settings ?? {}) };
  const plan = { ...priced.plan, ...(locked?.plan ?? {}) } as typeof priced.plan;
  const num = (k: string, d = 0) => (typeof settings[k] === 'number' ? (settings[k] as number) : d);
  const quote = r.quote as StoredQuote | null;
  return {
    currency: priced.currency, daily: plan.daily, hourly: plan.hourly ?? null, kmPerDay: plan.kmPerDay ?? null, kmPerMonth: plan.kmPerMonth ?? null,
    excessPerKm: plan.excessPerKm ?? num('cars.excess_per_km'), graceMinutes: num('cars.grace_minutes', 29), lateHoursMax: num('cars.late_hours_max', 2),
    fuelPerEighth: num('cars.fuel_per_eighth'), days: quote?.days ?? priced.quote.length.days,
    vatBp: quote?.taxRateBp ?? num('cars.vat_bp'), inclusive: quote?.taxInclusive ?? settings['cars.prices_include_vat'] !== false, releaseDays: num('cars.deposit_release_days'),
  };
}

async function returnInTx(tx: Tx, tenantId: string, actor: Actor, v: z.output<typeof returnInput>, files: { photos: { angle: string; file: UploadedFile }[]; damagePhotos?: UploadedFile[] }) {
  if (v.clientRef && !v.dryRun) {
    const [again] = await tx.select().from(inspections).where(eq(inspections.clientRef, v.clientRef)).limit(1);
    if (again) return { repeated: true as const, inspection: again, settlement: null, invoiceNumber: null };
  }
  const [r] = await tx.select().from(reservations).where(eq(reservations.id, v.reservationId)).for('update').limit(1);
  if (!r) throw new OrgError('Booking not found.', 'not_found');
  if (r.status !== 'on_rent') throw new OrgError(`Only a car on rent can be returned (this booking is ${r.status.replace('_', ' ')}).`, 'invalid');
  const [out] = await tx.select().from(inspections).where(and(eq(inspections.reservationId, r.id), eq(inspections.kind, 'handover'))).orderBy(desc(inspections.performedAt)).limit(1);
  if (!out) throw new OrgError('This booking has no hand-over record.', 'invalid');
  const returnedAt = v.returnedAt ?? new Date();
  if (returnedAt < out.performedAt) throw new OrgError('The return time is before the hand-over.', 'invalid');
  if (returnedAt.getTime() > Date.now() + 5 * 60_000) throw new OrgError('The return time is in the future.', 'invalid');
  const t = await termsFor(tx, r);
  let settlement;
  try {
    settlement = settleReturn(t, { bookedReturnAt: r.returnAt, returnedAt, kmOut: out.odometerKm, kmIn: v.odometerKm, fuelOut: out.fuelEighths, fuelIn: v.fuelEighths, newDamage: v.damage });
  } catch (e) {
    if (e instanceof SettlementError) throw new OrgError(e.message, 'invalid');
    throw e;
  }
  if (v.dryRun) return { repeated: false as const, inspection: null, settlement, invoiceNumber: null, currency: t.currency };

  for (const p of files.photos) if (!PHOTO_MIME.includes(p.file.mime) || p.file.bytes.length > 10 * 1024 * 1024) throw new OrgError('Photos must be JPG, PNG, WebP or HEIC, 10 MB or smaller.', 'invalid');
  const photos: InspectionPhoto[] = [];
  for (const p of files.photos) photos.push({ angle: p.angle.slice(0, 30), fileId: await storeFile(tx, tenantId, actor.userId ?? null, p.file, 'inspection', false) });
  const dmgIds: string[] = [];
  for (const f of files.damagePhotos ?? []) dmgIds.push(await storeFile(tx, tenantId, actor.userId ?? null, f, 'inspection', false));
  const damage: DamageMark[] = v.damage.map((d) => ({ zone: d.zone, kind: d.kind, note: d.note ?? null, amount: d.amount, fileId: d.photoIndex != null ? dmgIds[d.photoIndex] ?? null : null, isNew: true }));

  const [ins] = await tx.insert(inspections).values({
    tenantId, reservationId: r.id, vehicleId: out.vehicleId, kind: 'return', odometerKm: v.odometerKm, fuelEighths: v.fuelEighths, photos, damage,
    notes: v.notes?.trim() || null, clientRef: v.clientRef ?? null, performedByUserId: actor.userId ?? null, performedAt: returnedAt,
  }).returning();

  // Return charges on their own tax invoice; the booking total grows by them.
  const [h] = await tx.select().from(schema.orders).where(eq(schema.orders.id, r.id)).limit(1);
  let invoiceNumber: string | null = null;
  if (settlement.total > 0) {
    const [c] = await tx.select().from(schema.customers).where(eq(schema.customers.id, h!.customerId)).limit(1);
    const lines: PricedLine[] = settlement.lines.map((l) => ({ ...l, revenue: l.code === 'DAMAGE' ? 'revenue:damage' : 'revenue:fees' }));
    const doc = await issueDocument(tx, tenantId, actor, {
      kind: 'tax_invoice', orderId: r.id, currency: t.currency, lines, taxRateBp: t.vatBp, pricesIncludeTax: t.inclusive,
      buyer: { name: c ? [c.firstName, c.lastName].filter(Boolean).join(' ') || c.companyName || 'Customer' : 'Customer', email: c?.email ?? null, phone: c?.phone ?? null, address: null },
    });
    invoiceNumber = doc.number;
    await tx.update(schema.orders).set({ totalCents: sql`${schema.orders.totalCents} + ${doc.gross}` } as never).where(eq(schema.orders.id, r.id));
  }

  // Close the rental, free the car, update its odometer, move the deposit release to the real return.
  await tx.update(reservations).set({ status: 'closed', returnLocationId: v.returnLocationId ?? r.returnLocationId, updatedAt: new Date(), version: sql`${reservations.version} + 1` as never }).where(eq(reservations.id, r.id));
  await tx.update(schema.orders).set({ status: headerStage('closed') } as never).where(eq(schema.orders.id, r.id));
  await tx.update(holds).set({ active: false }).where(and(eq(holds.reservationId, r.id), eq(holds.active, true)));
  await tx.update(vehicles).set({ odometerKm: v.odometerKm }).where(eq(vehicles.id, out.vehicleId));
  const [loc] = await tx.select({ tz: schema.locations.timezone }).from(schema.locations).where(eq(schema.locations.id, r.pickupLocationId)).limit(1);
  const releaseOn = addDays(utcToWallTime(returnedAt, loc?.tz ?? 'UTC').date, t.releaseDays);
  await tx.update(schema.gatewayPayments).set({ releaseAfter: releaseOn, updatedAt: new Date() })
    .where(and(eq(schema.gatewayPayments.orderId, r.id), eq(schema.gatewayPayments.purpose, 'deposit')));

  await appendEvent(tx, tenantId, ReservationReturned, {
    key: `cars.reservation:${r.id}`,
    actor: { kind: actor.type === 'ai' ? 'agent' : actor.type === 'user' ? 'user' : 'system', id: actor.userId ?? null },
    payload: {
      reservationId: r.id, number: h!.number, classId: r.classId, vehicleId: out.vehicleId, inspectionId: ins!.id, kmIn: v.odometerKm, fuelIn: v.fuelEighths,
      driven: settlement.driven, charges: settlement.total, currency: t.currency, invoiceNumber, depositReleaseOn: releaseOn,
    },
  });
  await audit(tx, tenantId, actor, { type: 'cars.reservation', id: r.id }, 'cars.returned', {
    kmIn: v.odometerKm, fuelIn: v.fuelEighths, driven: settlement.driven, minutesLate: settlement.minutesLate, charges: settlement.lines.map((l) => ({ code: l.code, amount: l.amount })), invoiceNumber, releaseOn,
  });
  return { repeated: false as const, inspection: ins!, settlement, invoiceNumber, currency: t.currency };
}

/** Return the car (or, with dryRun, show what it will cost without recording anything). */
export async function returnCar(db: Db, tenantId: string, actor: Actor, raw: ReturnInput, files: { photos: { angle: string; file: UploadedFile }[]; damagePhotos?: UploadedFile[] } = { photos: [] }) {
  const v = returnInput.parse(raw);
  return withTenant(db, tenantId, (tx) => returnInTx(tx, tenantId, actor, v, files), CARS);
}

/** Display helper: the settlement as text lines in the booking currency. */
export function settlementText(s: { lines: { label: string; amount: number }[]; total: number }, currency: string, locale: string) {
  const fm = (n: number) => format(money(n, currency), locale);
  return { lines: s.lines.map((l) => ({ label: l.label, amount: fm(l.amount) })), total: fm(s.total) };
}
