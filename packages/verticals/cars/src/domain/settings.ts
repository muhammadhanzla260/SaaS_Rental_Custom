/**
 * Car rental settings (plan section 7) and country packs. Each setting is declared once: schema,
 * default, the levels it may be set at, who may edit it, whether it locks at confirm, and whether
 * the country value is a legal bound that can only be tightened.
 *
 * Country values are researched public norms (plan section 7 table), shipped marked "verify": the
 * owner and the C9 legal review confirm them before GA.
 */
import { SettingsRegistry, type LayerValue, type SettingLevel } from '@rental/kernel';
import { z } from 'zod';

const minor = z.number().int().min(0);
const EDITORS = ['owner', 'admin'] as const;
const MANAGERS = ['owner', 'admin', 'manager'] as const;
const PRICING_LEVELS: SettingLevel[] = ['workspace', 'branch', 'vehicle_class', 'booking'];

export const carsSettings = new SettingsRegistry();

export const S = {
  minDriverAge: carsSettings.define({
    key: 'cars.min_driver_age', context: 'cars', label: 'Minimum driver age', description: 'Youngest driver who may drive this car.',
    schema: z.number().int().min(16).max(99), default: 21, levels: ['workspace', 'branch', 'vehicle_class'], editRoles: EDITORS, locksAtConfirm: true, legal: 'higher',
  }),
  maxDriverAge: carsSettings.define({
    key: 'cars.max_driver_age', context: 'cars', label: 'Maximum driver age', description: 'Oldest driver allowed (0 = no limit).',
    schema: z.number().int().min(0).max(120), default: 0, levels: ['workspace', 'branch', 'vehicle_class'], editRoles: EDITORS, locksAtConfirm: true,
  }),
  youngDriverAge: carsSettings.define({
    key: 'cars.young_driver_age', context: 'cars', label: 'Young driver below', description: 'Drivers under this age pay the young driver fee.',
    schema: z.number().int().min(16).max(99), default: 25, levels: ['workspace', 'branch', 'vehicle_class'], editRoles: EDITORS, locksAtConfirm: true,
  }),
  youngDriverFeePerDay: carsSettings.define({
    key: 'cars.young_driver_fee_per_day', context: 'cars', label: 'Young driver fee per day', description: 'Charged per day for each driver under the young driver age.',
    schema: minor, default: 0, levels: PRICING_LEVELS, editRoles: MANAGERS, locksAtConfirm: true,
  }),
  additionalDriverFeePerDay: carsSettings.define({
    key: 'cars.additional_driver_fee_per_day', context: 'cars', label: 'Additional driver per day', description: 'Charged per day for each extra driver.',
    schema: minor, default: 0, levels: PRICING_LEVELS, editRoles: MANAGERS, locksAtConfirm: true,
  }),
  depositAmount: carsSettings.define({
    key: 'cars.deposit_amount', context: 'cars', label: 'Security deposit', description: 'Held at pickup, released after return.',
    schema: minor, default: 0, levels: PRICING_LEVELS, editRoles: MANAGERS, locksAtConfirm: true,
  }),
  depositStrategy: carsSettings.define({
    key: 'cars.deposit_strategy', context: 'cars', label: 'Deposit method', description: 'Card hold, charge and refund, no deposit with a surcharge, or none.',
    schema: z.enum(['card_hold', 'charge_refund', 'surcharge', 'none']), default: 'charge_refund', levels: ['workspace', 'branch', 'vehicle_class'], editRoles: EDITORS, locksAtConfirm: true,
  }),
  depositReleaseDays: carsSettings.define({
    key: 'cars.deposit_release_days', context: 'cars', label: 'Release deposit after (days)', description: 'Days after return before the deposit is released (fines and tolls arrive late).',
    schema: z.number().int().min(0).max(90), default: 21, levels: ['workspace', 'branch'], editRoles: EDITORS, locksAtConfirm: true, legal: 'lower',
  }),
  graceMinutes: carsSettings.define({
    key: 'cars.grace_minutes', context: 'cars', label: 'Late return grace (minutes)', description: 'Lateness within this is free.',
    schema: z.number().int().min(0).max(180), default: 29, levels: ['workspace', 'branch', 'vehicle_class'], editRoles: EDITORS, locksAtConfirm: true,
  }),
  lateHoursMax: carsSettings.define({
    key: 'cars.late_hours_max', context: 'cars', label: 'Hourly late charge up to (hours)', description: 'Beyond this a full day is charged.',
    schema: z.number().int().min(0).max(12), default: 2, levels: ['workspace', 'branch', 'vehicle_class'], editRoles: EDITORS, locksAtConfirm: true,
  }),
  kmPerDay: carsSettings.define({
    key: 'cars.km_per_day', context: 'cars', label: 'Included km per day', description: 'Blank = unlimited.',
    schema: z.number().int().min(0).nullable(), default: null, levels: PRICING_LEVELS, editRoles: MANAGERS, locksAtConfirm: true,
  }),
  kmPerMonth: carsSettings.define({
    key: 'cars.km_per_month', context: 'cars', label: 'Included km per month', description: 'For monthly blocks. Blank = 30 × the daily allowance.',
    schema: z.number().int().min(0).nullable(), default: null, levels: PRICING_LEVELS, editRoles: MANAGERS, locksAtConfirm: true,
  }),
  excessPerKm: carsSettings.define({
    key: 'cars.excess_per_km', context: 'cars', label: 'Excess distance per km', description: 'Charged for each km over the allowance.',
    schema: minor, default: 0, levels: PRICING_LEVELS, editRoles: MANAGERS, locksAtConfirm: true,
  }),
  vatBp: carsSettings.define({
    key: 'cars.vat_bp', context: 'cars', label: 'Sales tax or VAT', description: 'Set by the country.',
    schema: z.number().int().min(0).max(5000), default: 0, levels: ['workspace'], editRoles: EDITORS, locksAtConfirm: true,
  }),
  pricesIncludeVat: carsSettings.define({
    key: 'cars.prices_include_vat', context: 'cars', label: 'Prices include tax', description: 'UAE shows VAT-inclusive prices.',
    schema: z.boolean(), default: false, levels: ['workspace'], editRoles: EDITORS, locksAtConfirm: true,
  }),
  fuelPerEighth: carsSettings.define({
    key: 'cars.fuel_per_eighth', context: 'cars', label: 'Fuel charge per eighth of a tank', description: 'Charged for each eighth missing at return (fuel plus the refuelling service).',
    schema: minor, default: 0, levels: PRICING_LEVELS, editRoles: MANAGERS, locksAtConfirm: true,
  }),
  tollAdminFee: carsSettings.define({
    key: 'cars.toll_admin_fee', context: 'cars', label: 'Admin fee per toll', description: 'Added to each Salik/Darb crossing.',
    schema: minor, default: 0, levels: ['workspace', 'branch'], editRoles: EDITORS, locksAtConfirm: true,
  }),
  fineAdminFee: carsSettings.define({
    key: 'cars.fine_admin_fee', context: 'cars', label: 'Admin fee per fine', description: 'Added to each traffic fine passed on.',
    schema: minor, default: 0, levels: ['workspace', 'branch'], editRoles: EDITORS, locksAtConfirm: true,
  }),
  overbookingPct: carsSettings.define({
    key: 'cars.overbooking_pct', context: 'cars', label: 'Overbooking allowance %', description: 'Off by default; never applies to a specific vehicle.',
    schema: z.number().int().min(0).max(20), default: 0, levels: ['workspace', 'branch', 'vehicle_class'], editRoles: EDITORS, locksAtConfirm: false,
  }),
  onlineBooking: carsSettings.define({
    key: 'cars.online_booking', context: 'cars', label: 'Online booking', description: 'Your public booking page: off, requests the office confirms, or confirmed instantly when the rules allow.',
    schema: z.enum(['off', 'request', 'instant']), default: 'off', levels: ['workspace', 'branch'], editRoles: EDITORS, locksAtConfirm: false,
  }),
  onlineLeadHours: carsSettings.define({
    key: 'cars.online_lead_hours', context: 'cars', label: 'Online booking notice (hours)', description: 'The earliest pick-up an online booking may ask for, counted from now.',
    schema: z.number().int().min(0).max(168), default: 2, levels: ['workspace', 'branch'], editRoles: EDITORS, locksAtConfirm: false,
  }),
  bookedAs: carsSettings.define({
    key: 'cars.booked_as', context: 'cars', label: 'What is booked', description: 'Class ("or similar"), a guaranteed model, or a specific vehicle.',
    schema: z.enum(['class', 'model', 'vehicle']), default: 'class', levels: ['workspace', 'vehicle_class'], editRoles: EDITORS, locksAtConfirm: true,
  }),
} as const;

export type CountryCode = 'AE' | 'QA' | 'OM' | 'US';

export type CountryPack = {
  country: CountryCode;
  currency: string;
  /** Status of the researched values. */
  status: 'verify' | 'verified';
  /** Country layer values (legal bounds for settings with a `legal` direction, defaults for the rest). */
  values: Partial<Record<string, unknown>>;
  /** Weekend days and notes for people. */
  notes: string[];
};

export const COUNTRY_PACKS: Record<CountryCode, CountryPack> = {
  AE: {
    country: 'AE', currency: 'AED', status: 'verify',
    values: { 'cars.min_driver_age': 21, 'cars.deposit_release_days': 30, 'cars.vat_bp': 500, 'cars.prices_include_vat': true, 'cars.grace_minutes': 29, 'cars.late_hours_max': 2 },
    notes: ['VAT 5%, prices shown inclusive.', 'Deposit release cap of 30 days reported for Dubai (verify).', 'Salik/Darb tolls and RTA fines arrive weeks after return.'],
  },
  QA: {
    country: 'QA', currency: 'QAR', status: 'verify',
    values: { 'cars.min_driver_age': 21, 'cars.vat_bp': 0, 'cars.deposit_strategy': 'card_hold' },
    notes: ['No VAT today (verify).', 'Visitor licences valid 7 or 14 days, then an IDP.', 'Credit-card deposits are the norm.'],
  },
  OM: {
    country: 'OM', currency: 'OMR', status: 'verify',
    values: { 'cars.min_driver_age': 21, 'cars.max_driver_age': 75, 'cars.vat_bp': 500, 'cars.km_per_day': 200, 'cars.excess_per_km': 70 },
    notes: ['OMR has 3 decimals.', 'VAT 5%.', 'Fawtara e-invoicing phased from Aug 2026.'],
  },
  US: {
    country: 'US', currency: 'USD', status: 'verify',
    values: { 'cars.min_driver_age': 21, 'cars.young_driver_age': 25 },
    notes: ['Young-driver and debit-card rules vary by state.', 'Sales tax plus rental surcharges per jurisdiction.'],
  },
};

/** The country layer for the resolver. */
export function countryLayer(country: CountryCode, key: string): LayerValue[] {
  const v = COUNTRY_PACKS[country]?.values[key];
  return v === undefined ? [] : [{ level: 'country', value: v, refLabel: country }];
}

/** How each setting is shown and typed on screens (explicit, never guessed from the key). */
export const SETTING_UNITS: Readonly<Record<string, 'money' | 'percent_bp' | 'km' | 'days' | 'minutes' | 'hours' | 'years' | 'percent' | 'boolean' | 'choice'>> = {
  'cars.min_driver_age': 'years',
  'cars.max_driver_age': 'years',
  'cars.young_driver_age': 'years',
  'cars.young_driver_fee_per_day': 'money',
  'cars.additional_driver_fee_per_day': 'money',
  'cars.deposit_amount': 'money',
  'cars.deposit_strategy': 'choice',
  'cars.deposit_release_days': 'days',
  'cars.grace_minutes': 'minutes',
  'cars.late_hours_max': 'hours',
  'cars.km_per_day': 'km',
  'cars.km_per_month': 'km',
  'cars.excess_per_km': 'money',
  'cars.vat_bp': 'percent_bp',
  'cars.prices_include_vat': 'boolean',
  'cars.fuel_per_eighth': 'money',
  'cars.toll_admin_fee': 'money',
  'cars.fine_admin_fee': 'money',
  'cars.overbooking_pct': 'percent',
  'cars.booked_as': 'choice',
  'cars.online_booking': 'choice',
  'cars.online_lead_hours': 'hours',
};

export const CHOICE_LABELS: Readonly<Record<string, string>> = {
  card_hold: 'Card hold',
  charge_refund: 'Charge, then refund',
  surcharge: 'No deposit, with a surcharge',
  none: 'No deposit',
  class: 'Class (“or similar”)',
  model: 'Guaranteed model',
  vehicle: 'Specific car',
  off: 'Off',
  request: 'Requests the office confirms',
  instant: 'Confirmed instantly when the rules allow',
};
