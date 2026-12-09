/**
 * Public online booking (QA DR-29): a customer picks a branch and dates, sees the classes free for them with
 * prices, adds extras and protection, enters the driver, and books. Per branch, the owner chooses
 * (Settings › Car rental › Online booking): off, requests the office confirms, or instant confirmation when the
 * rules allow. Payment is taken at pick-up until a card gateway is connected; documents and the agreement are
 * finished from the booking link the customer gets at once.
 */
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { customerSchema } from '@rental/kernel';
import { schema, withTenant, type Db } from '@rental/db';
import { type Actor, createCustomer, loadSettingLayers, OrgError } from '@rental/platform';
import { periodProblem } from '../domain/period';
import { carsSettings, countryLayer } from '../domain/settings';
import { listClasses, quoteFromStore, workspaceCars } from './fleet';
import { bookingLink } from './portal';
import { classFreeCount, confirmReservation, holdReservation } from './reservations';
import { extras, protectionPlans } from './schema';

const CARS = { verticals: 'cars' as const };
const ONLINE_KEYS = ['cars.online_booking', 'cars.online_lead_hours'];
export type OnlineMode = 'request' | 'instant';
export type OnlineBranch = { id: string; name: string; city: string | null; mode: OnlineMode; leadHours: number; timezone: string };

/** Branches that take online bookings, with how (request or instant) and the minimum notice. */
export async function onlineBranches(db: Db, tenantId: string): Promise<OnlineBranch[]> {
  return withTenant(db, tenantId, async (tx) => {
    const ws = await workspaceCars(tx);
    if (!ws.enabled) return [];
    const locs = await tx.select().from(schema.locations).where(eq(schema.locations.isActive, true));
    const out: OnlineBranch[] = [];
    for (const l of locs) {
      const layers = await loadSettingLayers(tx, ONLINE_KEYS, { branch: l.id });
      const r = carsSettings.resolveAll(Object.fromEntries(ONLINE_KEYS.map((k) => [k, [...(ws.country ? countryLayer(ws.country, k) : []), ...(layers[k] ?? [])]])));
      const mode = r['cars.online_booking']?.value as string;
      if (mode === 'request' || mode === 'instant') out.push({ id: l.id, name: l.name, city: l.city, mode, leadHours: Number(r['cars.online_lead_hours']?.value ?? 2), timezone: l.timezone ?? 'UTC' });
    }
    return out;
  }, CARS);
}

/** What the booking page offers: branches, classes, extras and protection, in the workspace currency. */
export async function onlineCatalog(db: Db, tenantId: string) {
  const branches = await onlineBranches(db, tenantId);
  if (!branches.length) return null;
  const [classes, rows] = await Promise.all([
    listClasses(db, tenantId),
    withTenant(db, tenantId, async (tx) => ({
      ws: await workspaceCars(tx),
      extras: await tx.select().from(extras).where(eq(extras.active, true)),
      protection: await tx.select().from(protectionPlans).where(eq(protectionPlans.active, true)),
    }), CARS),
  ]);
  return {
    branches,
    currency: rows.ws.currency,
    country: rows.ws.country,
    classes: classes.map((c) => ({ id: c.id, code: c.code, name: c.name, example: c.example, bookedAs: c.bookedAs })),
    extras: rows.extras.map((e) => ({ code: e.code, label: e.label, price: e.price, per: e.per })),
    protection: rows.protection.map((p) => ({ code: p.code, label: p.label, perDay: p.perDay })),
  };
}

const driverFacts = z.object({
  age: z.number({ error: 'Enter the driver’s age.' }).int('Enter the age in whole years.').min(16, 'Drivers must be at least 16.').max(110, 'Check the age.'),
  resident: z.boolean(),
  licenceCountry: z.string().trim().toUpperCase().length(2, 'Pick the licence country.'),
});

export const onlineSearchInput = z.object({
  locationId: z.uuid('Pick a branch.'),
  pickupAt: z.coerce.date(),
  returnAt: z.coerce.date(),
  driver: driverFacts,
  extras: z.array(z.object({ code: z.string().max(40), quantity: z.number().int().min(1).max(10) })).max(20).default([]),
  protection: z.string().max(40).nullable().optional(),
});

async function checkBranchAndDates(db: Db, tenantId: string, v: { locationId: string; pickupAt: Date; returnAt: Date }) {
  const branch = (await onlineBranches(db, tenantId)).find((b) => b.id === v.locationId);
  if (!branch) throw new OrgError('This branch does not take online bookings.', 'invalid');
  const p = periodProblem(v.pickupAt, v.returnAt);
  if (p) throw new OrgError(p.message, 'invalid');
  if (v.pickupAt.getTime() < Date.now() + branch.leadHours * 3_600_000) throw new OrgError(`Online bookings need at least ${branch.leadHours} hour${branch.leadHours === 1 ? '' : 's'} notice. Pick a later pick-up, or call the branch.`, 'invalid');
  return branch;
}

export type OnlineOffer = {
  classId: string; code: string; name: string; example: string | null; bookedAs: string;
  free: number; total: number; perDay: number; days: number; deposit: number; currency: string; taxInclusive: boolean;
  allowed: boolean; reason: string | null;
};

/** Every class with its price for these dates and this driver, and how many cars are free. */
export async function onlineSearch(db: Db, tenantId: string, raw: unknown): Promise<OnlineOffer[]> {
  const v = onlineSearchInput.parse(raw);
  await checkBranchAndDates(db, tenantId, v);
  const classes = await listClasses(db, tenantId);
  const offers: OnlineOffer[] = [];
  for (const c of classes) {
    try {
      const q = await quoteFromStore(db, tenantId, {
        classId: c.id, locationId: v.locationId, pickupAt: v.pickupAt, returnAt: v.returnAt, channel: 'online', stage: 'confirm',
        drivers: [{ ...v.driver, primary: true }], extras: v.extras, protection: v.protection ?? null,
      } as never);
      const free = await classFreeCount(db, tenantId, c.id, v.pickupAt, v.returnAt);
      const deny = q.outcome.denies[0]?.reason ?? null;
      offers.push({
        classId: c.id, code: c.code, name: c.name, example: c.example, bookedAs: c.bookedAs, free,
        total: q.quote.total.amount, days: q.quote.length.days, perDay: Math.round(q.quote.total.amount / Math.max(1, q.quote.length.days)),
        deposit: q.quote.deposit.amount, currency: q.quote.total.currency, taxInclusive: q.quote.taxInclusive,
        allowed: q.outcome.decision !== 'deny' && free > 0, reason: deny ?? (free > 0 ? null : 'Fully booked for these dates'),
      });
    } catch {
      // A class without a rate plan for this branch is not offered online.
    }
  }
  return offers.sort((a, b) => Number(b.allowed) - Number(a.allowed) || a.total - b.total);
}

export const onlineBookInput = onlineSearchInput.extend({
  classId: z.uuid('Pick a car.'),
  firstName: z.string().trim().min(1, 'Enter the first name.').max(80),
  lastName: z.string().trim().min(1, 'Enter the last name.').max(80),
  email: z.email('Enter a valid email.').transform((e) => e.trim().toLowerCase()),
  phone: z.string().trim().min(6, 'Enter a phone number.').max(40),
  flightNumber: z.string().trim().max(12).optional(),
  acceptTerms: z.literal(true, { error: 'Please agree to the rental terms.' }),
});

export type OnlineBooking = { reservationId: string; number: string; status: 'confirmed' | 'requested' | 'pending_approval'; link: string; total: number; deposit: number; currency: string };

/**
 * Book online. The customer is matched by email (or added); the car is held, and confirmed at once on an
 * "instant" branch when the rules allow. On a "request" branch the hold lasts 24 hours for the office to confirm.
 */
export async function onlineBook(db: Db, tenantId: string, raw: unknown, meta: { ip?: string | null } = {}): Promise<OnlineBooking> {
  const v = onlineBookInput.parse(raw);
  const branch = await checkBranchAndDates(db, tenantId, v);
  const actor: Actor = { type: 'customer', ip: meta.ip ?? null };
  const country = await withTenant(db, tenantId, async (tx) => (await workspaceCars(tx)).country ?? 'US', CARS);
  const [existing] = await withTenant(db, tenantId, (tx) =>
    tx.select({ id: schema.customers.id }).from(schema.customers).where(and(eq(schema.customers.tenantId, tenantId), sql`lower(${schema.customers.email}) = ${v.email}`)).limit(1));
  const customerId = existing?.id ?? (await createCustomer(db, tenantId, actor, customerSchema.parse({
    firstName: v.firstName, lastName: v.lastName, email: v.email, phone: v.phone, address: { country }, source: 'Online booking',
  }))).id;
  const held = await holdReservation(db, tenantId, actor, {
    classId: v.classId, locationId: v.locationId, customerId, pickupAt: v.pickupAt, returnAt: v.returnAt, channel: 'online',
    drivers: [{ ...v.driver, primary: true }], driverNames: [`${v.firstName} ${v.lastName}`], extras: v.extras, protection: v.protection ?? null,
    flightNumber: v.flightNumber || undefined, holdMinutes: branch.mode === 'request' ? 24 * 60 : 30,
  } as never);
  let status: OnlineBooking['status'] = 'requested';
  if (branch.mode === 'instant') {
    const c = await confirmReservation(db, tenantId, actor, held.id);
    status = c.status === 'confirmed' ? 'confirmed' : c.status === 'pending_approval' ? 'pending_approval' : 'requested';
  }
  const link = await bookingLink(db, tenantId, held.id);
  return { reservationId: held.id, number: held.number, status, link: link.url, total: held.total.amount, deposit: held.deposit.amount, currency: held.total.currency };
}
