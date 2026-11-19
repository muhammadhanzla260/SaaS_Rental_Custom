import { periodProblem } from '../domain/period';
/**
 * Validated inputs for the cars vertical's commands. Amounts are minor units of the workspace currency
 * (screens convert with @rental/kernel parseMajor, so OMR's 3 decimals are exact).
 */
import { z } from 'zod';

const minor = z.number().int().min(0).max(1e13);
const optMinor = minor.nullable().optional();
const text = (max: number) => z.string().trim().min(1).max(max);
const optText = (max: number) => z.string().trim().max(max).optional().transform((v) => v || null);

export const classInput = z.object({
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9][A-Z0-9_-]{0,15}$/, 'Use up to 16 capital letters, digits, - or _'),
  name: text(80),
  example: optText(120),
  bookedAs: z.enum(['class', 'model', 'vehicle']).default('class'),
  sort: z.number().int().min(0).max(999).default(0),
});
export type ClassInput = z.input<typeof classInput>;

export const modelInput = z.object({
  classId: z.string().uuid(),
  make: text(60),
  model: text(80),
  seats: z.number().int().min(1).max(60).default(5),
  doors: z.number().int().min(0).max(6).default(4),
  bags: z.number().int().min(0).max(20).default(2),
  transmission: z.enum(['automatic', 'manual']).default('automatic'),
  fuel: z.enum(['petrol', 'diesel', 'hybrid', 'electric']).default('petrol'),
});
export type ModelInput = z.input<typeof modelInput>;

const optDate = z.string().date().nullable().optional().or(z.literal('').transform(() => null));

export const BODY_TYPES = ['sedan', 'hatchback', 'suv', 'crossover', 'coupe', 'convertible', 'pickup', 'van', 'minivan', 'wagon', 'bus', 'truck', 'other'] as const;

export const vehicleInput = z
  .object({
    /** Either an existing model, or make + model + class (the model is created if new). */
    modelId: z.string().uuid().optional(),
    make: optText(60),
    model: optText(80),
    classId: z.string().uuid().optional(),
    homeLocationId: z.string().uuid(),
    // Registration
    plate: z.string().trim().toUpperCase().min(1, 'Enter the plate number').max(20),
    plateCode: optText(6),
    plateEmirate: optText(30),
    plateCategory: z.enum(['private', 'rental', 'commercial', 'other']).default('rental'),
    registrationNumber: optText(40),
    registrationExpiry: optDate,
    // Identity
    vin: z
      .string()
      .trim()
      .toUpperCase()
      .optional()
      .transform((v) => v || null)
      .refine((v) => v === null || /^[A-HJ-NPR-Z0-9]{17}$/.test(v), 'A chassis number (VIN) has 17 letters and digits (no I, O or Q)'),
    engineNumber: optText(40),
    // The car
    year: z.number().int('Year is a whole number, like 2024.').min(1990, 'Year must be 1990 or later.').max(2100, 'Check the year.').nullable().optional(),
    bodyType: z.enum(BODY_TYPES).nullable().optional(),
    colour: optText(30),
    seats: z.number().int('Seats is a whole number.').min(1, 'A car has at least 1 seat.').max(60, 'Check the number of seats.').nullable().optional(),
    doors: z.number().int('Doors is a whole number.').min(0, 'Doors cannot be negative.').max(6, 'Check the number of doors.').nullable().optional(),
    transmission: z.enum(['automatic', 'manual']).nullable().optional(),
    fuel: z.enum(['petrol', 'diesel', 'hybrid', 'electric']).nullable().optional(),
    odometerKm: z.number().int('Odometer is whole kilometres.').min(0, 'The odometer cannot be negative.').max(2_000_000, 'Check the odometer.').default(0),
    // Insurance
    insuranceCompany: optText(80),
    insurancePolicy: optText(60),
    insuranceExpiry: optDate,
    // Ownership and cost
    ownership: z.enum(['owned', 'leased', 'investor', 'hired_in']).default('owned'),
    ownerName: optText(120),
    investorShareBp: z.number().int().min(0).max(10_000).nullable().optional(),
    monthlyCost: optMinor,
    purchaseCost: optMinor,
    purchasedOn: optDate,
    inFleetFrom: optDate,
    inFleetTo: optDate,
    // Tracking
    salikTag: optText(30),
    gpsDeviceId: optText(60),
    notes: optText(1000),
  })
  .refine((v) => !!v.modelId || (!!v.make && !!v.model && !!v.classId), { message: 'Enter the make, model and class', path: ['make'] })
  .refine((v) => v.ownership !== 'investor' || v.investorShareBp != null, { message: 'Investor cars need the owner’s revenue share', path: ['investorShareBp'] })
  .refine((v) => !v.inFleetFrom || !v.inFleetTo || v.inFleetTo >= v.inFleetFrom, { message: 'Leaves the fleet before it joins', path: ['inFleetTo'] });
export type VehicleInput = z.input<typeof vehicleInput>;

export const ratePlanInput = z.object({
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9][A-Z0-9_-]{0,23}$/),
  name: text(80),
  classId: z.string().uuid(),
  locationId: z.string().uuid().nullable().optional(),
  daily: minor,
  weekly: optMinor,
  monthly: optMinor,
  hourly: optMinor,
  kmPerDay: z.number().int().min(0).max(5000).nullable().optional(),
  kmPerMonth: z.number().int().min(0).max(100_000).nullable().optional(),
  excessPerKm: minor.default(0),
  minDays: z.number().int().min(1).max(365).default(1),
});
export type RatePlanInput = z.input<typeof ratePlanInput>;

export const extraInput = z.object({
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9][A-Z0-9_-]{0,23}$/),
  label: text(80),
  price: minor,
  per: z.enum(['day', 'rental']).default('day'),
  capPerUnit: optMinor,
  taxable: z.boolean().default(true),
  stock: z.number().int().min(0).max(10_000).nullable().optional(),
});
export type ExtraInput = z.input<typeof extraInput>;

export const protectionInput = z.object({
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9][A-Z0-9_-]{0,23}$/),
  label: text(80),
  perDay: minor,
  excess: optMinor,
});
export type ProtectionInput = z.input<typeof protectionInput>;

const testBenchBase = z.object({
  classId: z.string().uuid(),
  locationId: z.string().uuid(),
  pickupAt: z.coerce.date(),
  returnAt: z.coerce.date(),
  pickupKind: z.enum(['branch', 'delivery', 'airport']).default('branch'),
  channel: z.string().max(40).default('counter'),
  drivers: z
    .array(
      z.object({
        age: z.number({ error: 'Enter the driver age.' }).int('Enter the driver age in whole years.').min(16, 'Drivers must be at least 16.').max(110, 'Check the driver age.'),
        primary: z.boolean(),
        resident: z.boolean(),
        licenceCountry: z.string().trim().toUpperCase().length(2),
      }),
    )
    .min(1)
    .max(6),
  extras: z.array(z.object({ code: z.string(), quantity: z.number().int().min(1).max(10) })).max(20).default([]),
  protection: z.string().nullable().optional(),
  discountBp: z.number().int().min(0).max(10_000).default(0),
  stage: z.enum(['search', 'step', 'confirm', 'handover']).default('confirm'),
});

/** Dates must be ones a person can mean (domain/period.ts). The rule test bench may price past dates. */
const period = (allowPast: boolean) => (v: { pickupAt: Date; returnAt: Date }, ctx: z.RefinementCtx) => {
  const p = periodProblem(v.pickupAt, v.returnAt, { allowPast });
  if (p) ctx.addIssue({ code: 'custom', path: [p.field], message: p.message });
};

export const testBenchInput = testBenchBase.superRefine(period(true));
export type TestBenchInput = z.input<typeof testBenchInput>;

export const holdInput = testBenchBase.extend({
  customerId: z.string().uuid(),
  returnLocationId: z.string().uuid().optional(),
  driverNames: z.array(z.string().trim().min(1).max(120)).min(1).max(6),
  flightNumber: z.string().trim().max(12).optional(),
  /** Minutes the car is blocked after return for cleaning and checks. */
  turnaroundMinutes: z.number().int().min(0).max(24 * 60).default(60),
  /** How long an unconfirmed hold keeps the car. */
  holdMinutes: z.number().int().min(5).max(7 * 24 * 60).default(30),
}).superRefine(period(false));
export type HoldInput = z.input<typeof holdInput>;
