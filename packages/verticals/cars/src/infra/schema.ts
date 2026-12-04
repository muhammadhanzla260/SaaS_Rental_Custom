/**
 * The cars context's tables (Postgres schema `cars`, migration 0046). Owned by this package: no other
 * context reads them; they go through this package's server functions.
 */
import { bigint, boolean, date, integer, jsonb, numeric, pgSchema, primaryKey, smallint, text, timestamp, uuid } from 'drizzle-orm/pg-core';

export const cars = pgSchema('cars');

const tenantId = () => uuid('tenant_id').notNull();
const id = () => uuid('id').notNull().defaultRandom();
const amount = (name: string) => bigint(name, { mode: 'number' });

export const vehicleClasses = cars.table(
  'vehicle_classes',
  {
    tenantId: tenantId(),
    id: id(),
    code: text('code').notNull(),
    name: text('name').notNull(),
    example: text('example'),
    bookedAs: text('booked_as').$type<'class' | 'model' | 'vehicle'>().notNull().default('class'),
    sort: integer('sort').notNull().default(0),
    active: boolean('active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.id] })],
);

export const vehicleModels = cars.table(
  'vehicle_models',
  {
    tenantId: tenantId(),
    id: id(),
    classId: uuid('class_id').notNull(),
    make: text('make').notNull(),
    model: text('model').notNull(),
    seats: smallint('seats').notNull().default(5),
    doors: smallint('doors').notNull().default(4),
    bags: smallint('bags').notNull().default(2),
    transmission: text('transmission').$type<'automatic' | 'manual'>().notNull().default('automatic'),
    fuel: text('fuel').$type<'petrol' | 'diesel' | 'hybrid' | 'electric'>().notNull().default('petrol'),
    photoFileId: uuid('photo_file_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.id] })],
);

export const vehicles = cars.table(
  'vehicles',
  {
    tenantId: tenantId(),
    id: id(),
    modelId: uuid('model_id').notNull(),
    classId: uuid('class_id').notNull(),
    homeLocationId: uuid('home_location_id').notNull(),
    plate: text('plate').notNull(),
    plateEmirate: text('plate_emirate'),
    vin: text('vin'),
    /** Up to 8 photo file ids; the first is the cover (0063). */
    photos: jsonb('photos').$type<string[]>().notNull().default([]),
    colour: text('colour'),
    year: smallint('year'),
    odometerKm: integer('odometer_km').notNull().default(0),
    status: text('status').$type<'available' | 'maintenance' | 'out_of_service' | 'retired'>().notNull().default('available'),
    ownership: text('ownership').$type<'owned' | 'leased' | 'investor' | 'hired_in'>().notNull().default('owned'),
    ownerName: text('owner_name'),
    investorShareBp: integer('investor_share_bp'),
    monthlyCost: amount('monthly_cost'),
    purchaseCost: amount('purchase_cost'),
    purchasedOn: date('purchased_on'),
    inFleetFrom: date('in_fleet_from'),
    inFleetTo: date('in_fleet_to'),
    currency: text('currency'),
    notes: text('notes'),
    bodyType: text('body_type'),
    engineNumber: text('engine_number'),
    seats: smallint('seats'),
    doors: smallint('doors'),
    transmission: text('transmission').$type<'automatic' | 'manual'>(),
    fuel: text('fuel').$type<'petrol' | 'diesel' | 'hybrid' | 'electric'>(),
    plateCode: text('plate_code'),
    plateCategory: text('plate_category').$type<'private' | 'rental' | 'commercial' | 'other'>().notNull().default('rental'),
    registrationNumber: text('registration_number'),
    registrationExpiry: date('registration_expiry'),
    insuranceCompany: text('insurance_company'),
    insurancePolicy: text('insurance_policy'),
    insuranceExpiry: date('insurance_expiry'),
    salikTag: text('salik_tag'),
    gpsDeviceId: text('gps_device_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.id] })],
);

export const ratePlans = cars.table(
  'rate_plans',
  {
    tenantId: tenantId(),
    id: id(),
    code: text('code').notNull(),
    name: text('name').notNull(),
    classId: uuid('class_id').notNull(),
    locationId: uuid('location_id'),
    currency: text('currency'),
    daily: amount('daily').notNull(),
    weekly: amount('weekly'),
    monthly: amount('monthly'),
    hourly: amount('hourly'),
    kmPerDay: integer('km_per_day'),
    kmPerMonth: integer('km_per_month'),
    excessPerKm: amount('excess_per_km').notNull().default(0),
    minDays: smallint('min_days').notNull().default(1),
    active: boolean('active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.id] })],
);

export const extras = cars.table(
  'extras',
  {
    tenantId: tenantId(),
    id: id(),
    code: text('code').notNull(),
    label: text('label').notNull(),
    price: amount('price').notNull(),
    per: text('per').$type<'day' | 'rental'>().notNull().default('day'),
    capPerUnit: amount('cap_per_unit'),
    taxable: boolean('taxable').notNull().default(true),
    stock: integer('stock'),
    currency: text('currency'),
    active: boolean('active').notNull().default(true),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.id] })],
);

export const protectionPlans = cars.table(
  'protection_plans',
  {
    tenantId: tenantId(),
    id: id(),
    code: text('code').notNull(),
    label: text('label').notNull(),
    perDay: amount('per_day').notNull(),
    excess: amount('excess'),
    currency: text('currency'),
    active: boolean('active').notNull().default(true),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.id] })],
);

export const deliveryZones = cars.table(
  'delivery_zones',
  {
    tenantId: tenantId(),
    id: id(),
    locationId: uuid('location_id').notNull(),
    name: text('name').notNull(),
    kind: text('kind').$type<'radius' | 'polygon'>().notNull().default('radius'),
    radiusKm: numeric('radius_km', { precision: 6, scale: 2, mode: 'number' }),
    polygon: jsonb('polygon'),
    fee: amount('fee').notNull().default(0),
    isAirport: boolean('is_airport').notNull().default(false),
    currency: text('currency'),
    active: boolean('active').notNull().default(true),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.id] })],
);

export const reservations = cars.table(
  'reservations',
  {
    tenantId: tenantId(),
    id: uuid('id').notNull(),
    vertical: text('vertical').notNull().default('cars'),
    status: text('status').$type<import('../domain/reservation').ReservationStatus>().notNull().default('draft'),
    classId: uuid('class_id').notNull(),
    modelId: uuid('model_id'),
    vehicleId: uuid('vehicle_id'),
    bookedAs: text('booked_as').$type<'class' | 'model' | 'vehicle'>().notNull().default('class'),
    serviceMode: text('service_mode').notNull().default('self_drive'),
    pickupLocationId: uuid('pickup_location_id').notNull(),
    returnLocationId: uuid('return_location_id').notNull(),
    pickupAt: timestamp('pickup_at', { withTimezone: true }).notNull(),
    returnAt: timestamp('return_at', { withTimezone: true }).notNull(),
    pickupKind: text('pickup_kind').$type<'branch' | 'delivery' | 'airport'>().notNull().default('branch'),
    channel: text('channel').notNull().default('counter'),
    flightNumber: text('flight_number'),
    holdExpiresAt: timestamp('hold_expires_at', { withTimezone: true }),
    quote: jsonb('quote'),
    policySnapshot: jsonb('policy_snapshot'),
    snapshotHash: text('snapshot_hash'),
    riskScore: integer('risk_score'),
    riskDecision: text('risk_decision'),
    decision: text('decision'),
    approvalId: uuid('approval_id'),
    confirmedAt: timestamp('confirmed_at', { withTimezone: true }),
    readyAt: timestamp('ready_at', { withTimezone: true }),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    cancelReason: text('cancel_reason'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    version: integer('version').notNull().default(1),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.id] })],
);

export const reservationDrivers = cars.table(
  'reservation_drivers',
  {
    tenantId: tenantId(),
    id: id(),
    reservationId: uuid('reservation_id').notNull(),
    customerId: uuid('customer_id'),
    role: text('role').$type<'primary' | 'additional'>().notNull().default('primary'),
    fullName: text('full_name').notNull(),
    age: smallint('age').notNull(),
    resident: boolean('resident').notNull(),
    licenceCountry: text('licence_country').notNull(),
    verified: boolean('verified').notNull().default(false),
    sort: smallint('sort').notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.id] })],
);

export const holds = cars.table(
  'holds',
  {
    tenantId: tenantId(),
    id: id(),
    reservationId: uuid('reservation_id').notNull(),
    classId: uuid('class_id').notNull(),
    vehicleId: uuid('vehicle_id'),
    active: boolean('active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.id] })],
);

/** C4: driver documents (KYC). Constraints, RLS and the encrypted-number rule live in migration 0052. */
export const driverDocuments = cars.table(
  'driver_documents',
  {
    tenantId: tenantId(),
    id: id(),
    customerId: uuid('customer_id'),
    reservationDriverId: uuid('reservation_driver_id'),
    kind: text('kind').$type<import('../domain/kyc').DocKind>().notNull(),
    numberEnc: text('number_enc'),
    numberLast4: text('number_last4'),
    issuingCountry: text('issuing_country'),
    fullName: text('full_name'),
    dateOfBirth: date('date_of_birth'),
    issuedOn: date('issued_on'),
    expiresOn: date('expires_on'),
    frontFileId: uuid('front_file_id'),
    backFileId: uuid('back_file_id'),
    status: text('status').$type<'pending' | 'verified' | 'rejected'>().notNull().default('pending'),
    source: text('source').$type<'counter' | 'link' | 'agent'>().notNull().default('counter'),
    verifiedByUserId: text('verified_by_user_id'),
    verifiedAt: timestamp('verified_at', { withTimezone: true }),
    rejectionReason: text('rejection_reason'),
    supersededAt: timestamp('superseded_at', { withTimezone: true }),
    createdByUserId: text('created_by_user_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.id] })],
);

/** C4: signed rental agreements (immutable; migration 0053). */
export const agreements = cars.table(
  'agreements',
  {
    tenantId: tenantId(),
    id: id(),
    reservationId: uuid('reservation_id').notNull(),
    version: integer('version').notNull(),
    bodyText: text('body_text').notNull(),
    bodyHash: text('body_hash').notNull(),
    termsHash: text('terms_hash'),
    signerName: text('signer_name').notNull(),
    reservationDriverId: uuid('reservation_driver_id'),
    signatureFileId: uuid('signature_file_id').notNull(),
    method: text('method').$type<'counter' | 'link'>().notNull(),
    signedAt: timestamp('signed_at', { withTimezone: true }).notNull().defaultNow(),
    ip: text('ip'),
    userAgent: text('user_agent'),
    signedByUserId: text('signed_by_user_id'),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.id] })],
);

/** C5: hand-over and return inspections (immutable; migration 0054). */
export type InspectionPhoto = { angle: string; fileId: string };
export type DamageMark = { zone: string; kind: string; note?: string | null; fileId?: string | null; isNew?: boolean; amount?: number };
export const inspections = cars.table(
  'inspections',
  {
    tenantId: tenantId(),
    id: id(),
    reservationId: uuid('reservation_id').notNull(),
    vehicleId: uuid('vehicle_id').notNull(),
    kind: text('kind').$type<'handover' | 'return'>().notNull(),
    odometerKm: integer('odometer_km').notNull(),
    fuelEighths: smallint('fuel_eighths').notNull(),
    photos: jsonb('photos').$type<InspectionPhoto[]>().notNull().default([]),
    damage: jsonb('damage').$type<DamageMark[]>().notNull().default([]),
    notes: text('notes'),
    signatureFileId: uuid('signature_file_id'),
    overrideReason: text('override_reason'),
    clientRef: text('client_ref'),
    performedByUserId: text('performed_by_user_id'),
    performedAt: timestamp('performed_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.id] })],
);
