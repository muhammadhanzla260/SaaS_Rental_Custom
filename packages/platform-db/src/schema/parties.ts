/** People and organizations a workspace deals with: the columns every product database has. */
import { sql } from 'drizzle-orm';
import { boolean, check, doublePrecision, index, jsonb, pgTable, primaryKey, text, uuid } from 'drizzle-orm/pg-core';
import { citext, createdAt, id, tenantId, updatedAt } from './columns';
import { tenants } from './org';

export const customers = pgTable(
  'customers',
  {
    tenantId: tenantId().references(() => tenants.id, { onDelete: 'cascade' }),
    id: id(),
    kind: text('kind').notNull().default('individual'),
    firstName: text('first_name'),
    lastName: text('last_name'),
    companyName: text('company_name'),
    displayName: text('display_name').generatedAlwaysAs(
      sql`coalesce(nullif(trim(coalesce(first_name,'') || ' ' || coalesce(last_name,'')), ''), company_name, 'Unnamed')`,
    ),
    email: citext('email'),
    phone: text('phone'),
    phoneSecondary: text('phone_secondary'),
    line1: text('line1'),
    line2: text('line2'),
    city: text('city'),
    region: text('region'),
    postalCode: text('postal_code'),
    country: text('country').notNull().default('US'),
    lat: doublePrecision('lat'),
    lng: doublePrecision('lng'),
    source: text('source'),
    referredByCustomerId: uuid('referred_by_customer_id'),
    notes: text('notes'),
    tags: text('tags').array().notNull().default(sql`'{}'::text[]`),
    smsOptIn: boolean('sms_opt_in').notNull().default(true),
    marketingOptIn: boolean('marketing_opt_in').notNull().default(false),
    taxExempt: boolean('tax_exempt').notNull().default(false),
    externalRefs: jsonb('external_refs').notNull().default({}),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    check('customers_kind', sql`${t.kind} in ('individual','organization')`),
    index('customers_email_idx').on(t.tenantId, t.email),
    index('customers_phone_idx').on(t.tenantId, t.phone),
  ],
);
