/**
 * Property management settings. Business choices live here and can be changed per workspace, and per
 * property where that makes sense. Money safety rules (no overdraft, second person, no editing history)
 * are deliberately not settings.
 */
import { SettingsRegistry } from '@rental/kernel';
import { z } from 'zod';

const EDITORS = ['owner', 'admin'] as const;
const minor = z.number().int().min(0);
export const PAYMENT_METHODS = ['ach', 'check', 'money_order', 'cashiers_check', 'transfer_in'] as const;
export const PAYOUT_METHODS = ['bank_transfer', 'check'] as const;

export const propertySettings = new SettingsRegistry();

const base = { context: 'property', editRoles: EDITORS, locksAtConfirm: false } as const;
const perProperty = ['workspace', 'property'] as const;

export const P = {
  paymentMethods: propertySettings.define({
    ...base, key: 'property.payment_methods', label: 'Accepted payment methods', description: 'How tenants may pay. "ach" is the online processor.',
    schema: z.array(z.enum(PAYMENT_METHODS)).min(1), default: [...PAYMENT_METHODS], levels: perProperty,
  }),
  allocationOrder: propertySettings.define({
    ...base, key: 'property.allocation_order', label: 'What a payment pays first', description: 'Order in which money is applied to what a tenant owes.',
    schema: z.array(z.enum(['deposit', 'rent'])).length(2).refine((a) => new Set(a).size === 2, 'List each once.'), default: ['deposit', 'rent'], levels: perProperty,
  }),
  clearingDays: propertySettings.define({
    ...base, key: 'property.clearing_days', label: 'Days a payment usually takes to clear', description: 'When to look at money still on hold. Holds lift only when it clears.',
    schema: z.number().int().min(1).max(30), default: 5, levels: perProperty,
  }),
  managementBp: propertySettings.define({
    ...base, key: 'property.management_fee_bp', label: 'Management fee for new properties', description: 'In hundredths of a percent: 800 is 8%.',
    schema: z.number().int().min(0).max(10_000), default: 800, levels: ['workspace'],
  }),
  reserveMinor: propertySettings.define({
    ...base, key: 'property.reserve_minor', label: 'Repair reserve for new properties', description: 'Kept back from each owner payout, per home.',
    schema: minor, default: 50_000, levels: ['workspace'],
  }),
  payoutDay: propertySettings.define({
    ...base, key: 'property.payout_day', label: 'Owner payout day', description: 'Day of the month owners are paid.',
    schema: z.number().int().min(1).max(28), default: 10, levels: ['workspace'],
  }),
  minimumPayoutMinor: propertySettings.define({
    ...base, key: 'property.minimum_payout_minor', label: 'Smallest payout', description: 'Smaller amounts wait for the next payout.',
    schema: minor, default: 0, levels: perProperty,
  }),
  payoutMethod: propertySettings.define({
    ...base, key: 'property.payout_method', label: 'How owners are paid', description: 'Bank transfer needs a verified bank account.',
    schema: z.enum(PAYOUT_METHODS), default: 'bank_transfer', levels: perProperty,
  }),
  minimumFeeMinor: propertySettings.define({
    ...base, key: 'property.minimum_fee_minor', label: 'Minimum monthly fee for new properties', description: 'Charged in months with rent collected, if the percentage fee is lower.',
    schema: minor, default: 12_500, levels: ['workspace'],
  }),
  lateFeeMinor: propertySettings.define({
    ...base, key: 'property.late_fee_minor', label: 'Late fee', description: 'Flat amount. 0 means no late fee. Confirm the legal limit with counsel.',
    schema: minor, default: 0, levels: perProperty,
  }),
  lateFeeGraceDays: propertySettings.define({
    ...base, key: 'property.late_fee_grace_days', label: 'Days after the due date before a late fee', description: 'At least 2 full days (verify with counsel).',
    schema: z.number().int().min(2).max(60), default: 3, levels: perProperty,
  }),
  lateFeeMaxBp: propertySettings.define({
    ...base, key: 'property.late_fee_max_bp', label: 'Largest late fee as a share of rent', description: 'In hundredths of a percent: 1000 is 10%. A placeholder until counsel confirms.',
    schema: z.number().int().min(0).max(2_000), default: 1_000, levels: perProperty,
  }),
  lateFeeCompanyBp: propertySettings.define({
    ...base, key: 'property.late_fee_company_bp', label: 'Your share of late fees', description: 'The rest goes to the owner.',
    schema: z.number().int().min(0).max(10_000), default: 0, levels: perProperty,
  }),
  depositRefundDays: propertySettings.define({
    ...base, key: 'property.deposit_refund_days', label: 'Days to refund a deposit after move-out', description: 'Legal deadline: confirm with counsel.',
    schema: z.number().int().min(1).max(30), default: 30, levels: perProperty,
  }),
  coolingOffHours: propertySettings.define({
    ...base, key: 'property.bank_cooling_off_hours', label: 'Wait after a bank account is verified (hours)', description: 'Protects against a fraudulent change. At least 24.',
    schema: z.number().int().min(24).max(720), default: 72, levels: ['workspace'],
  }),
};
