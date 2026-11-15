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
