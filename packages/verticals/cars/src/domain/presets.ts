/**
 * Presets (plan section 7): fill settings, rules, classes and rate plans in one go. Everything a preset
 * writes is an ordinary editable value. Numbers are the researched defaults from the plan (vendor pages
 * are marketing, so these are starting points, not facts).
 */
import type { Rule } from '@rental/kernel';
import type { CountryCode } from './settings';
import type { Extra, Protection, RatePlan } from './pricing';
import { RENTAL_CLASSES } from './catalog';

export type PresetClass = {
  code: string;
  name: string;
  /** "Toyota RAV4 or similar" */
  example: string;
  bookedAs: 'class' | 'model' | 'vehicle';
  ratePlan: Omit<RatePlan, 'currency'>;
  /** Class-level settings (deposit, minimum age…). */
  settings: Record<string, unknown>;
};

export type Preset = {
  code: string;
  name: string;
  country: CountryCode;
  currency: string;
  description: string;
  /** Workspace-level settings. */
  settings: Record<string, unknown>;
  classes: PresetClass[];
  extras: Extra[];
  protection: Protection[];
  rules: Rule[];
};

const ACCEPTED_LICENCES_UAE = ['US', 'GB', 'CA', 'AU', 'NZ', 'DE', 'FR', 'IT', 'ES', 'NL', 'BE', 'CH', 'AT', 'IE', 'SE', 'NO', 'DK', 'FI', 'JP', 'KR', 'SG', 'SA', 'QA', 'OM', 'KW', 'BH', 'AE'];

const visitorLicenceRule: Rule = {
  id: 'visitor-licence',
  code: 'VISITOR_IDP',
  name: 'Visitor whose licence country is not on the accepted list needs an IDP, passport and visa by hand-over',
  scope: 'each_driver',
  when: { all: [{ fact: 'driver.resident', op: 'eq', value: false }, { fact: 'driver.licenceCountry', op: 'nin', value: ACCEPTED_LICENCES_UAE }] },
  effects: [
    { type: 'require', what: 'document', key: 'idp', by: 'handover', label: 'International driving permit' },
    { type: 'require', what: 'document', key: 'passport', by: 'handover', label: 'Passport' },
    { type: 'require', what: 'document', key: 'visa', by: 'handover', label: 'Visa or entry stamp' },
  ],
};

const residentDocsRule: Rule = {
  id: 'resident-docs',
  code: 'RESIDENT_DOCS',
  name: 'Residents show their Emirates ID and UAE licence by hand-over',
  scope: 'each_driver',
  when: { fact: 'driver.resident', op: 'eq', value: true },
  effects: [
    { type: 'require', what: 'document', key: 'emirates_id', by: 'handover', label: 'Emirates ID' },
    { type: 'require', what: 'document', key: 'uae_licence', by: 'handover', label: 'UAE driving licence' },
  ],
};

const under25LuxuryRule: Rule = {
  id: 'under25-luxury',
  code: 'UNDER25_LUX',
  name: 'Under 25 in a luxury car needs manager approval',
  scope: 'each_driver',
  stages: ['confirm', 'handover'],
  when: { all: [{ fact: 'driver.age', op: 'lt', value: 25 }, { fact: 'vehicle.class', op: 'in', value: ['LUX', 'SPORT', 'EXOTIC'] }] },
  effects: [{ type: 'require_approval', reason: 'Driver under 25 in a luxury car', role: 'manager' }],
};

const tooYoungRule: Rule = {
  id: 'below-min-age',
  code: 'BELOW_MIN_AGE',
  name: 'Drivers below the class minimum age cannot book it',
  scope: 'each_driver',
  when: { fact: 'driver.age', op: 'lt', ref: 'vehicle.minDriverAge' },
  effects: [{ type: 'deny', reason: 'A driver is below the minimum age for this car' }],
};

/** The amount comes from the "Young driver fee per day" setting, so changing the setting changes the fee. */
const youngDriverFee = (_defaultPerDay: number): Rule => ({
  id: 'young-driver-fee',
  code: 'YOUNG_DRIVER',
  name: 'Young driver fee',
  scope: 'each_driver',
  when: { fact: 'driver.age', op: 'lt', ref: 'settings.youngDriverAge' },
  effects: [{ type: 'add_fee', code: 'YOUNG_DRIVER', label: 'Young driver', amountFact: 'settings.youngDriverFeePerDay', per: 'day' }],
});

/** The amount comes from the "Additional driver per day" setting. */
const additionalDriverFee = (_defaultPerDay: number): Rule => ({
  id: 'additional-driver-fee',
  code: 'ADDITIONAL_DRIVER',
  name: 'Additional driver fee',
  scope: 'each_driver',
  when: { fact: 'driver.primary', op: 'eq', value: false },
  effects: [{ type: 'add_fee', code: 'ADDITIONAL_DRIVER', label: 'Additional driver', amountFact: 'settings.additionalDriverFeePerDay', per: 'day' }],
});

const airportFee = (amount: number): Rule => ({
  id: 'airport-delivery',
  code: 'AIRPORT',
  name: 'Airport hand-over fee',
  when: { fact: 'booking.pickupKind', op: 'eq', value: 'airport' },
  effects: [{ type: 'add_fee', code: 'AIRPORT', label: 'Airport hand-over', amount, per: 'booking' }],
});

const uaeExtras: Extra[] = [
  { code: 'CHILD_SEAT', label: 'Child seat', price: 2500, per: 'day', capPerUnit: 25000 },
  { code: 'GPS', label: 'Navigation', price: 2000, per: 'day', capPerUnit: 20000 },
  { code: 'WIFI', label: 'Mobile Wi-Fi', price: 3500, per: 'day', capPerUnit: 35000 },
  { code: 'OMAN_COVER', label: 'Driving into Oman: insurance and NOC', price: 30000, per: 'rental' },
];

/**
 * United States: every standard rental class with USD rates (unlimited miles on everyday classes, a daily
 * allowance on specialty cars), ages 21+ (25+ for luxury, sports, exotic and ultra-luxury), a young driver
 * fee under 25. Sales tax and airport surcharges vary by state and city: set VAT (sales tax) per workspace.
 * Starting points to edit, not market facts.
 */
const US_RATES: Record<string, { daily: number; weekly?: number; monthly?: number; deposit: number; minAge: number; kmPerDay?: number; excessPerKm?: number }> = {
  ECON: { daily: 4500, weekly: 25900, monthly: 89900, deposit: 20000, minAge: 21 },
  COMP: { daily: 4900, weekly: 27900, monthly: 94900, deposit: 20000, minAge: 21 },
  MID: { daily: 5500, weekly: 31900, monthly: 104900, deposit: 20000, minAge: 21 },
  STD: { daily: 5900, weekly: 34900, monthly: 114900, deposit: 20000, minAge: 21 },
  FULL: { daily: 6500, weekly: 37900, monthly: 124900, deposit: 25000, minAge: 21 },
  PREM: { daily: 8500, weekly: 49900, monthly: 164900, deposit: 30000, minAge: 21 },
  LUX: { daily: 14900, weekly: 89900, monthly: 289900, deposit: 50000, minAge: 25 },
  CSUV: { daily: 6900, weekly: 39900, monthly: 134900, deposit: 25000, minAge: 21 },
  MSUV: { daily: 8500, weekly: 49900, monthly: 164900, deposit: 30000, minAge: 21 },
  FSUV: { daily: 12900, weekly: 77900, monthly: 249900, deposit: 40000, minAge: 21 },
  PSUV: { daily: 15900, weekly: 95900, monthly: 309900, deposit: 50000, minAge: 25 },
  LSUV: { daily: 27900, weekly: 167900, deposit: 100000, minAge: 25, kmPerDay: 320, excessPerKm: 75 },
  MINI: { daily: 9900, weekly: 59900, monthly: 189900, deposit: 30000, minAge: 21 },
  VAN: { daily: 15900, weekly: 95900, deposit: 50000, minAge: 25 },
  PICK: { daily: 9900, weekly: 59900, monthly: 189900, deposit: 30000, minAge: 21 },
  EV: { daily: 9900, weekly: 59900, monthly: 189900, deposit: 30000, minAge: 21 },
  CONV: { daily: 11900, weekly: 71900, deposit: 40000, minAge: 25 },
  SPORT: { daily: 39900, weekly: 239900, deposit: 250000, minAge: 25, kmPerDay: 160, excessPerKm: 190 },
  EXOTIC: { daily: 129900, weekly: 779900, deposit: 750000, minAge: 25, kmPerDay: 160, excessPerKm: 500 },
  ULUX: { daily: 149900, weekly: 899900, deposit: 1000000, minAge: 25, kmPerDay: 160, excessPerKm: 500 },
};

const usUnder25Rule: Rule = {
  id: 'us-under25-premium',
  code: 'UNDER25_PREMIUM',
  name: 'Under 25 in a luxury, sports, exotic or ultra-luxury car needs manager approval',
  scope: 'each_driver',
  stages: ['confirm', 'handover'],
  when: { all: [{ fact: 'driver.age', op: 'lt', value: 25 }, { fact: 'vehicle.class', op: 'in', value: ['LUX', 'PSUV', 'LSUV', 'CONV', 'SPORT', 'EXOTIC', 'ULUX', 'VAN'] }] },
  effects: [{ type: 'require_approval', reason: 'Driver under 25 in a premium car', role: 'manager' }],
};

export const PRESETS: Record<string, Preset> = {
  united_states: {
    code: 'united_states', name: 'United States', country: 'US', currency: 'USD',
    description: 'All 20 standard classes from Economy to Exotic and Ultra-luxury, USD rates, unlimited miles on everyday classes, 21+ (25+ premium), young driver fee under 25.',
    settings: {
      'cars.km_per_day': null, 'cars.km_per_month': null, 'cars.deposit_amount': 20000, 'cars.deposit_strategy': 'card_hold', 'cars.deposit_release_days': 7,
      'cars.min_driver_age': 21, 'cars.young_driver_age': 25, 'cars.young_driver_fee_per_day': 2500, 'cars.additional_driver_fee_per_day': 1300,
      'cars.vat_bp': 0, 'cars.prices_include_vat': false, 'cars.grace_minutes': 29, 'cars.late_hours_max': 3, 'cars.fuel_per_eighth': 1000,
      'cars.toll_admin_fee': 595, 'cars.fine_admin_fee': 2500,
    },
    classes: RENTAL_CLASSES.map((c) => {
      const r = US_RATES[c.code]!;
      return {
        code: c.code, name: c.name, example: c.example, bookedAs: c.bookedAs,
        ratePlan: { code: `${c.code}-US`, daily: r.daily, ...(r.weekly ? { weekly: r.weekly } : {}), ...(r.monthly ? { monthly: r.monthly } : {}), ...(r.kmPerDay ? { kmPerDay: r.kmPerDay, excessPerKm: r.excessPerKm } : {}) },
        settings: { 'cars.deposit_amount': r.deposit, 'cars.min_driver_age': r.minAge },
      };
    }),
    extras: [
      { code: 'CHILD_SEAT', label: 'Child seat', price: 1400, per: 'day', capPerUnit: 9800 },
      { code: 'BOOSTER', label: 'Booster seat', price: 1200, per: 'day', capPerUnit: 8400 },
      { code: 'GPS', label: 'Navigation', price: 1500, per: 'day', capPerUnit: 10500 },
      { code: 'TOLL_PASS', label: 'Unlimited toll pass', price: 1199, per: 'day', capPerUnit: 6000 },
      { code: 'ROADSIDE', label: 'Roadside assistance plus', price: 799, per: 'day', capPerUnit: 5600 },
      { code: 'PREPAID_FUEL', label: 'Prepaid fuel (return at any level)', price: 7500, per: 'rental' },
    ],
    protection: [
      { code: 'LDW', label: 'Loss damage waiver', perDay: 3299 },
      { code: 'SLI', label: 'Supplemental liability insurance', perDay: 1795 },
      { code: 'PAI', label: 'Personal accident insurance', perDay: 795 },
    ],
    rules: [tooYoungRule, youngDriverFee(2500), additionalDriverFee(1300), usUnder25Rule],
  },

  dubai_standard: {
    code: 'dubai_standard', name: 'Dubai standard', country: 'AE', currency: 'AED',
    description: 'Economy to SUV, daily and weekly, 250 km a day, VAT-inclusive prices, Salik at cost + AED 1.',
    settings: {
      'cars.km_per_day': 250, 'cars.km_per_month': 4500, 'cars.excess_per_km': 75, 'cars.deposit_amount': 100000, 'cars.deposit_release_days': 21,
      'cars.toll_admin_fee': 100, 'cars.fine_admin_fee': 5000, 'cars.young_driver_age': 25, 'cars.young_driver_fee_per_day': 3000, 'cars.fuel_per_eighth': 3000,
      'cars.additional_driver_fee_per_day': 2500, 'cars.vat_bp': 500, 'cars.prices_include_vat': true, 'cars.grace_minutes': 29, 'cars.late_hours_max': 2,
    },
    classes: [
      { code: 'ECON', name: 'Economy', example: 'Nissan Sunny or similar', bookedAs: 'class', ratePlan: { code: 'ECON-STD', daily: 9900, weekly: 59900, monthly: 179900, kmPerDay: 250, kmPerMonth: 4500, excessPerKm: 75 }, settings: { 'cars.deposit_amount': 100000, 'cars.min_driver_age': 21 } },
      { code: 'SUV', name: 'Mid-size SUV', example: 'Toyota RAV4 or similar', bookedAs: 'class', ratePlan: { code: 'SUV-STD', daily: 19900, weekly: 119900, monthly: 349900, kmPerDay: 250, kmPerMonth: 4500, excessPerKm: 100 }, settings: { 'cars.deposit_amount': 150000, 'cars.min_driver_age': 21 } },
      { code: 'PREM', name: 'Premium', example: 'Mercedes-Benz E-Class or similar', bookedAs: 'model', ratePlan: { code: 'PREM-STD', daily: 49900, weekly: 299900, monthly: 899900, kmPerDay: 250, kmPerMonth: 4500, excessPerKm: 300 }, settings: { 'cars.deposit_amount': 300000, 'cars.min_driver_age': 23 } },
    ],
    extras: uaeExtras,
    protection: [
      { code: 'CDW', label: 'Collision damage waiver', perDay: 3500 },
      { code: 'SCDW', label: 'Full protection (no excess)', perDay: 6500 },
    ],
    rules: [tooYoungRule, residentDocsRule, visitorLicenceRule, youngDriverFee(3000), additionalDriverFee(2500), airportFee(5000)],
  },
  dubai_luxury: {
    code: 'dubai_luxury', name: 'Dubai luxury', country: 'AE', currency: 'AED',
    description: 'Luxury and exotic cars booked as a specific vehicle, AED 5,000 deposits, 250 km a day, under-25 approval.',
    settings: {
      'cars.km_per_day': 250, 'cars.excess_per_km': 2000, 'cars.deposit_amount': 500000, 'cars.deposit_release_days': 30, 'cars.toll_admin_fee': 100, 'cars.fuel_per_eighth': 6000,
      'cars.fine_admin_fee': 5000, 'cars.young_driver_age': 25, 'cars.vat_bp': 500, 'cars.prices_include_vat': true, 'cars.booked_as': 'vehicle',
      'cars.grace_minutes': 29, 'cars.late_hours_max': 2,
    },
    classes: [
      { code: 'LUX', name: 'Luxury', example: 'Range Rover Sport', bookedAs: 'vehicle', ratePlan: { code: 'LUX-STD', daily: 149900, weekly: 899900, kmPerDay: 250, excessPerKm: 1000 }, settings: { 'cars.deposit_amount': 500000, 'cars.min_driver_age': 23 } },
      { code: 'SPORT', name: 'Sports', example: 'Porsche 911 Carrera', bookedAs: 'vehicle', ratePlan: { code: 'SPORT-STD', daily: 249900, kmPerDay: 250, excessPerKm: 1500 }, settings: { 'cars.deposit_amount': 500000, 'cars.min_driver_age': 25 } },
      { code: 'EXOTIC', name: 'Exotic', example: 'Lamborghini Huracán', bookedAs: 'vehicle', ratePlan: { code: 'EXOTIC-STD', daily: 449900, kmPerDay: 250, excessPerKm: 2000 }, settings: { 'cars.deposit_amount': 1000000, 'cars.min_driver_age': 25 } },
    ],
    extras: uaeExtras,
    protection: [{ code: 'SCDW', label: 'Full protection (no excess)', perDay: 25000 }],
    rules: [tooYoungRule, residentDocsRule, visitorLicenceRule, under25LuxuryRule, additionalDriverFee(5000), airportFee(15000)],
  },
  monthly_uae: {
    code: 'monthly_uae', name: 'Monthly UAE', country: 'AE', currency: 'AED',
    description: 'Monthly rentals: 4,500 km a month, every step done before confirm, recurring billing.',
    settings: {
      'cars.km_per_day': 150, 'cars.km_per_month': 4500, 'cars.excess_per_km': 50, 'cars.deposit_amount': 150000, 'cars.deposit_release_days': 21,
      'cars.vat_bp': 500, 'cars.prices_include_vat': true, 'cars.toll_admin_fee': 100, 'cars.fine_admin_fee': 5000,
    },
    classes: [
      { code: 'ECON', name: 'Economy', example: 'Nissan Sunny or similar', bookedAs: 'class', ratePlan: { code: 'ECON-MONTH', daily: 9900, weekly: 49900, monthly: 149900, kmPerDay: 150, kmPerMonth: 4500, excessPerKm: 50, minDays: 28 }, settings: {} },
      { code: 'SUV', name: 'Mid-size SUV', example: 'Toyota RAV4 or similar', bookedAs: 'class', ratePlan: { code: 'SUV-MONTH', daily: 17900, weekly: 89900, monthly: 279900, kmPerDay: 150, kmPerMonth: 4500, excessPerKm: 75, minDays: 28 }, settings: {} },
    ],
    extras: uaeExtras,
    protection: [{ code: 'CDW', label: 'Collision damage waiver', perDay: 2500 }],
    rules: [tooYoungRule, residentDocsRule, visitorLicenceRule],
  },
  doha: {
    code: 'doha', name: 'Doha', country: 'QA', currency: 'QAR',
    description: 'Unlimited km, QAR 1,500 card hold, visitor licence rules, no VAT today (verify).',
    settings: { 'cars.km_per_day': null, 'cars.deposit_amount': 150000, 'cars.deposit_strategy': 'card_hold', 'cars.vat_bp': 0, 'cars.min_driver_age': 21, 'cars.fuel_per_eighth': 3000 },
    classes: [{ code: 'ECON', name: 'Economy', example: 'Toyota Yaris or similar', bookedAs: 'class', ratePlan: { code: 'ECON-DOH', daily: 12000, weekly: 70000, monthly: 220000 }, settings: {} }],
    extras: [{ code: 'CHILD_SEAT', label: 'Child seat', price: 2500, per: 'day', capPerUnit: 25000 }],
    protection: [{ code: 'CDW', label: 'Collision damage waiver', perDay: 4000 }],
    rules: [tooYoungRule],
  },
  muscat: {
    code: 'muscat', name: 'Muscat', country: 'OM', currency: 'OMR',
    description: '200 km a day, OMR 0.070 per extra km, OMR 100 deposit, ages 21–75, OMR 5 a day under 25.',
    settings: { 'cars.km_per_day': 200, 'cars.excess_per_km': 70, 'cars.deposit_amount': 100000, 'cars.vat_bp': 500, 'cars.prices_include_vat': false, 'cars.young_driver_fee_per_day': 5000, 'cars.max_driver_age': 75, 'cars.fuel_per_eighth': 3000 },
    classes: [
      { code: 'ECON', name: 'Economy', example: 'Hyundai Accent or similar', bookedAs: 'class', ratePlan: { code: 'ECON-MCT', daily: 12500, weekly: 75000, monthly: 250000, kmPerDay: 200, excessPerKm: 70 }, settings: {} },
      { code: '4X4', name: '4x4', example: 'Toyota Land Cruiser or similar', bookedAs: 'class', ratePlan: { code: '4X4-MCT', daily: 45000, weekly: 270000, kmPerDay: 200, excessPerKm: 150 }, settings: { 'cars.min_driver_age': 25 } },
    ],
    extras: [{ code: 'CHILD_SEAT', label: 'Child seat', price: 2000, per: 'day', capPerUnit: 20000 }],
    protection: [{ code: 'CDW', label: 'Collision damage waiver', perDay: 3000 }],
    rules: [tooYoungRule, youngDriverFee(5000)],
  },
};
