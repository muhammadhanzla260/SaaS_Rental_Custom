/**
 * A person or organization a workspace deals with (events: customers; property: owners, tenants, vendors),
 * with the address and phone rules every app shares. Pure: no database.
 */
import { z } from 'zod';
import { normalizePhone } from './phone';

export const zText = (max: number) => z.string().trim().max(max);
export const zOptional = (max: number) => zText(max).transform((v) => (v ? v : undefined)).optional();
export const zOptionalText = zOptional;
export const zPhone = z
  .string()
  .trim()
  .optional()
  .transform((v, ctx) => {
    if (!v) return undefined;
    const e164 = normalizePhone(v, 'US');
    if (!e164) {
      ctx.addIssue({ code: 'custom', message: 'Enter a valid phone number.' });
      return z.NEVER;
    }
    return e164;
  });
export const zEmail = z
  .union([z.literal(''), z.email('Enter a valid email address.')])
  .optional()
  .transform((v) => v || undefined);

const text = zText;
const optional = zOptional;
const optionalText = zOptional;
const phone = zPhone;
const email = zEmail;

export const addressSchema = z.object({
  line1: optionalText(200),
  line2: optionalText(200),
  city: optionalText(120),
  region: optionalText(120),
  postalCode: optionalText(20),
  country: z.string().length(2).toUpperCase().default('US'),
  lat: z.coerce.number().min(-90).max(90).optional(),
  lng: z.coerce.number().min(-180).max(180).optional(),
});
export type Address = z.infer<typeof addressSchema>;

export const customerSchema = z
  .object({
    kind: z.enum(['individual', 'organization']).default('individual'),
    firstName: optional(80),
    lastName: optional(80),
    companyName: optional(120),
    email,
    phone,
    phoneSecondary: phone,
    address: addressSchema,
    source: optional(60),
    referredByCustomerId: z.string().uuid().nullable().optional(),
    notes: optional(4000),
    tags: z.array(text(30).min(1)).max(12).default([]),
    smsOptIn: z.boolean().default(true),
    marketingOptIn: z.boolean().default(false),
    taxExempt: z.boolean().default(false),
  })
  .refine((c) => !!(c.firstName || c.lastName || c.companyName), { message: 'Enter a name or a company.', path: ['firstName'] })
  .refine((c) => !!(c.email || c.phone), { message: 'Add an email or a phone number so you can reach them.', path: ['email'] });
export type CustomerInput = z.infer<typeof customerSchema>;
export type CustomerFormValues = z.input<typeof customerSchema>;
