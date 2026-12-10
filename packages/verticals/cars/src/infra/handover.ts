/**
 * Hand-over (C5): assign a specific car, inspect it with the customer (km, fuel, photos, existing
 * damage), and start the rental. The hand-over gate (drivers verified, agreement signed, deposit
 * secured, paid, car assigned) must be open; a manager can override with a reason, which is recorded.
 * The inspection is evidence: written once, never changed. A client reference makes a retried or
 * offline-queued submit safe.
 */
import { and, asc, eq, sql } from 'drizzle-orm';
import { schema, withTenant, type Db, type Tx } from '@rental/db';
import { type Actor, appendEvent, audit, OrgError, storeFile, type UploadedFile } from '@rental/platform';
import { z } from 'zod';
import { ReservationHandedOver } from '../contract/events';
import { headerStage } from '../domain/reservation';
import { reservationInTx } from './reservations';
import { holds, inspections, reservations, vehicleModels, vehicles, type DamageMark, type InspectionPhoto } from './schema';

const CARS = { verticals: 'cars' as const };
const pgCode = (e: unknown) => (e as { cause?: { code?: string } })?.cause?.code ?? (e as { code?: string })?.code;
/** A hand-over more than this before the booked pick-up needs a manager's recorded reason. */
const EARLY_HANDOVER_HOURS = 12;

const PHOTO_MIME = ['image/jpeg', 'image/png', 'image/webp', 'image/heic'];

export const PHOTO_ANGLES = ['front', 'back', 'left', 'right', 'interior', 'dashboard'] as const;
export const DAMAGE_ZONES = ['front bumper', 'rear bumper', 'bonnet', 'roof', 'boot', 'windscreen', 'front left', 'front right', 'rear left', 'rear right', 'wheels', 'interior'] as const;
export const DAMAGE_KINDS = ['scratch', 'dent', 'chip', 'crack', 'scuff', 'missing part', 'stain', 'other'] as const;

/** Cars that can go out on this booking: its class, available, not booked by anyone else for these dates. */
export async function carsForBooking(db: Db, tenantId: string, reservationId: string) {
  return withTenant(db, tenantId, async (tx) => {
    const [r] = await tx.select().from(reservations).where(eq(reservations.id, reservationId)).limit(1);
    if (!r) throw new OrgError('Booking not found.', 'not_found');
    const rows = (await tx.execute(sql`
      select v.id, v.plate, v.plate_code, v.colour, v.odometer_km, m.make, m.model, v.home_location_id,
        exists (
          select 1 from cars.holds o, cars.holds mine
          where mine.reservation_id = ${reservationId}::uuid and mine.active
            and o.vehicle_id = v.id and o.active and o.reservation_id <> ${reservationId}::uuid and o.during && mine.during
        ) as taken
      from cars.vehicles v join cars.vehicle_models m on m.tenant_id = v.tenant_id and m.id = v.model_id
      where m.class_id = ${r.classId}::uuid and v.status = 'available'
      order by (v.home_location_id = ${r.pickupLocationId}::uuid) desc, v.odometer_km asc`)) as unknown as {
      id: string; plate: string; plate_code: string | null; colour: string | null; odometer_km: number; make: string; model: string; home_location_id: string | null; taken: boolean;
    }[];
    return rows.map((v) => ({ id: v.id, label: `${v.make} ${v.model} · ${[v.plate_code, v.plate].filter(Boolean).join(' ')}${v.colour ? ` · ${v.colour}` : ''}`, plate: v.plate, odometerKm: v.odometer_km, atBranch: v.home_location_id === r.pickupLocationId, taken: v.taken }));
  }, CARS);
}

async function assignInTx(tx: Tx, tenantId: string, actor: Actor, reservationId: string, vehicleId: string) {
  const [r] = await tx.select().from(reservations).where(eq(reservations.id, reservationId)).for('update').limit(1);
  if (!r) throw new OrgError('Booking not found.', 'not_found');
  if (!['confirmed', 'ready'].includes(r.status)) throw new OrgError('A car is assigned to a confirmed booking.', 'invalid');
  const [v] = await tx.select({ id: vehicles.id, plate: vehicles.plate, status: vehicles.status, classId: vehicleModels.classId, odometerKm: vehicles.odometerKm })
    .from(vehicles).innerJoin(vehicleModels, and(eq(vehicleModels.tenantId, vehicles.tenantId), eq(vehicleModels.id, vehicles.modelId)))
    .where(eq(vehicles.id, vehicleId)).limit(1);
  if (!v) throw new OrgError('Car not found.', 'not_found');
  if (v.classId !== r.classId) throw new OrgError('That car is in another class. Change the booking class first (upgrades come later).', 'invalid');
  if (v.status !== 'available') throw new OrgError(`That car is ${v.status.replace('_', ' ')}.`, 'invalid');
  if (r.vehicleId === vehicleId) return v;
  try {
    // The exclusion constraint on holds refuses a car already booked for overlapping dates.
    await tx.transaction((sp) => sp.update(holds).set({ vehicleId }).where(and(eq(holds.reservationId, reservationId), eq(holds.active, true))));
  } catch (e) {
    if (pgCode(e) === '23P01') throw new OrgError('That car is already booked for these dates. Pick another.', 'conflict');
    throw e;
  }
  await tx.update(reservations).set({ vehicleId, bookedAs: r.bookedAs === 'class' ? 'class' : r.bookedAs, updatedAt: new Date() }).where(eq(reservations.id, reservationId));
  await audit(tx, tenantId, actor, { type: 'cars.reservation', id: reservationId }, 'cars.vehicle_assigned', { plate: v.plate, from: r.vehicleId });
  return v;
}

export function assignVehicle(db: Db, tenantId: string, actor: Actor, reservationId: string, vehicleId: string) {
  return withTenant(db, tenantId, (tx) => assignInTx(tx, tenantId, actor, reservationId, vehicleId), CARS);
}

export const inspectionInput = z.object({
  reservationId: z.string().uuid(),
  vehicleId: z.string().uuid(),
  odometerKm: z.coerce.number({ error: 'Enter the odometer reading.' }).int('Whole kilometres.').min(0).max(2_000_000),
  fuelEighths: z.coerce.number().int().min(0, 'Pick the fuel level.').max(8),
  damage: z.array(z.object({ zone: z.string().min(1).max(40), kind: z.string().min(1).max(40), note: z.string().max(300).optional().nullable(), photoIndex: z.number().int().min(0).optional() })).max(40).default([]),
  notes: z.string().max(2000).optional(),
  clientRef: z.string().min(8).max(80).optional(),
  /** Manager override of an unfinished hand-over gate: the reason is recorded. */
  override: z.string().trim().min(5, 'Say why the car goes out before the checklist is complete.').max(300).optional(),
});
export type InspectionInput = z.input<typeof inspectionInput>;

export type HandOverFiles = { photos: { angle: string; file: UploadedFile }[]; damagePhotos?: UploadedFile[]; signature?: UploadedFile | null };

function checkPhoto(f: UploadedFile) {
  if (!PHOTO_MIME.includes(f.mime)) throw new OrgError('Photos must be JPG, PNG, WebP or HEIC.', 'invalid');
  if (f.bytes.length > 10 * 1024 * 1024) throw new OrgError('Each photo must be 10 MB or smaller.', 'invalid');
}

/** Start the rental: inspection written, car's odometer updated, booking on rent. */
export async function handOver(db: Db, tenantId: string, actor: Actor, raw: InspectionInput, files: HandOverFiles) {
  const v = inspectionInput.parse(raw);
  for (const p of files.photos) checkPhoto(p.file);
  for (const f of files.damagePhotos ?? []) checkPhoto(f);
  return withTenant(db, tenantId, async (tx) => {
    // A retried submit (double tap, offline queue) returns the hand-over already recorded.
    if (v.clientRef) {
      const [again] = await tx.select().from(inspections).where(eq(inspections.clientRef, v.clientRef)).limit(1);
      if (again) return { inspection: again, repeated: true as const };
    }
    const [r] = await tx.select().from(reservations).where(eq(reservations.id, v.reservationId)).for('update').limit(1);
    if (!r) throw new OrgError('Booking not found.', 'not_found');
    if (!['confirmed', 'ready'].includes(r.status)) throw new OrgError(`A ${r.status.replace('_', ' ')} booking cannot be handed over.`, 'invalid');
    const car = await assignInTx(tx, tenantId, actor, v.reservationId, v.vehicleId);
    if (v.odometerKm < car.odometerKm) throw new OrgError(`The odometer reads less than the car's last reading (${car.odometerKm.toLocaleString()} km). Check the number.`, 'invalid');

    const data = await reservationInTx(tx, tenantId, v.reservationId);
    const missing: { label: string }[] = data.checklist.filter((i) => !i.done && i.key !== 'vehicle');
    // Handing a car over long before the booked pick-up is almost always a mistake (QA AM-15).
    const earlyHours = (r.pickupAt.getTime() - Date.now()) / 3_600_000;
    if (earlyHours > EARLY_HANDOVER_HOURS) missing.push({ label: `pick-up time (booked for ${r.pickupAt.toISOString().slice(0, 16).replace('T', ' ')} UTC, ${Math.round(earlyHours / 24) >= 1 ? `${Math.round(earlyHours / 24)} day(s)` : `${Math.round(earlyHours)} hours`} from now)` });
    // The car is assigned just above; anything else unfinished needs a manager's recorded override.
    if (missing.length && !v.override) {
      throw new OrgError(`Not ready for hand-over: ${missing.map((i) => i.label).join(', ')}.`, 'invalid');
    }

    const photos: InspectionPhoto[] = [];
    for (const p of files.photos) photos.push({ angle: p.angle.slice(0, 30), fileId: await storeFile(tx, tenantId, actor.userId ?? null, p.file, 'inspection', false) });
    const damagePhotoIds: string[] = [];
    for (const f of files.damagePhotos ?? []) damagePhotoIds.push(await storeFile(tx, tenantId, actor.userId ?? null, f, 'inspection', false));
    const damage: DamageMark[] = v.damage.map((d) => ({ zone: d.zone, kind: d.kind, note: d.note ?? null, fileId: d.photoIndex != null ? damagePhotoIds[d.photoIndex] ?? null : null, isNew: false }));
    const signatureFileId = files.signature ? await storeFile(tx, tenantId, actor.userId ?? null, files.signature, 'signature', false) : null;

    const [ins] = await tx.insert(inspections).values({
      tenantId, reservationId: v.reservationId, vehicleId: v.vehicleId, kind: 'handover', odometerKm: v.odometerKm, fuelEighths: v.fuelEighths,
      photos, damage, notes: v.notes?.trim() || null, signatureFileId, overrideReason: missing.length ? (v.override ?? null) : null, clientRef: v.clientRef ?? null, performedByUserId: actor.userId ?? null,
    }).returning();
    await tx.update(vehicles).set({ odometerKm: v.odometerKm }).where(eq(vehicles.id, v.vehicleId));
    // confirmed → ready → on rent (both steps recorded on the header in one go).
    const now = new Date();
    await tx.update(reservations).set({ status: 'on_rent', readyAt: r.readyAt ?? now, updatedAt: now, version: sql`${reservations.version} + 1` as never }).where(eq(reservations.id, v.reservationId));
    await tx.update(schema.orders).set({ status: headerStage('on_rent') } as never).where(eq(schema.orders.id, v.reservationId));
    await appendEvent(tx, tenantId, ReservationHandedOver, {
      key: `cars.reservation:${v.reservationId}`,
      actor: { kind: actor.type === 'ai' ? 'agent' : actor.type === 'user' ? 'user' : 'system', id: actor.userId ?? null },
      payload: { reservationId: v.reservationId, number: data.header.number, classId: r.classId, vehicleId: v.vehicleId, plate: car.plate, odometerKm: v.odometerKm, fuelEighths: v.fuelEighths, inspectionId: ins!.id, override: missing.length ? (v.override ?? null) : null },
    });
    await audit(tx, tenantId, actor, { type: 'cars.reservation', id: v.reservationId }, 'cars.handed_over', {
      plate: car.plate, odometerKm: v.odometerKm, fuelEighths: v.fuelEighths, photos: photos.length, damage: damage.length, override: missing.length ? v.override : null, missing: missing.map((i) => i.label),
    });
    return { inspection: ins!, repeated: false as const };
  }, CARS);
}

/** The inspections of a booking (hand-over and, later, return). */
export async function bookingInspections(db: Db, tenantId: string, reservationId: string) {
  return withTenant(db, tenantId, (tx) => tx.select().from(inspections).where(eq(inspections.reservationId, reservationId)).orderBy(asc(inspections.performedAt)), CARS);
}

