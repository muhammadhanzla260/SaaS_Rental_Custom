/** Creating the person record every product shares (events customers; property owners, tenants, vendors). */
import { and, eq } from 'drizzle-orm';
import type { CustomerInput } from '@rental/kernel';
import { withTenant, type AnyDb, type TxOf } from '@rental/platform-db';
import { customers } from '@rental/platform-db/schema';
import { audit, type Actor } from '../../audit/contract';
import { OrgError } from '../../errors/contract';

type Db = AnyDb;
type Tx = TxOf<AnyDb>;

export type Customer = typeof customers.$inferSelect;

/** The columns a person form sets. */
export const customerValues = (c: CustomerInput) => ({
  kind: c.kind,
  firstName: c.firstName ?? null,
  lastName: c.lastName ?? null,
  companyName: c.companyName ?? null,
  email: c.email ?? null,
  phone: c.phone ?? null,
  phoneSecondary: c.phoneSecondary ?? null,
  line1: c.address.line1 ?? null,
  line2: c.address.line2 ?? null,
  city: c.address.city ?? null,
  region: c.address.region ?? null,
  postalCode: c.address.postalCode ?? null,
  country: c.address.country,
  lat: c.address.lat ?? null,
  lng: c.address.lng ?? null,
  source: c.source ?? null,
  referredByCustomerId: c.referredByCustomerId ?? null,
  notes: c.notes ?? null,
  tags: [...new Set(c.tags)],
  smsOptIn: c.smsOptIn,
  marketingOptIn: c.marketingOptIn,
  taxExempt: c.taxExempt,
});

/** A referrer must be another person of the same workspace. */
export async function checkCustomerReferrer(tx: Tx, tenantId: string, input: CustomerInput, selfId?: string) {
  if (!input.referredByCustomerId) return;
  if (input.referredByCustomerId === selfId) throw new OrgError('A customer cannot refer themselves.', 'invalid');
  const [r] = await tx
    .select({ id: customers.id })
    .from(customers)
    .where(and(eq(customers.tenantId, tenantId), eq(customers.id, input.referredByCustomerId)))
    .limit(1);
  if (!r) throw new OrgError('The referring customer was not found.', 'invalid');
}

export function createCustomer(db: Db, tenantId: string, actor: Actor, input: CustomerInput) {
  return withTenant(db, tenantId, async (tx) => createCustomerTx(tx, tenantId, actor, input));
}

export async function createCustomerTx(tx: Tx, tenantId: string, actor: Actor, input: CustomerInput) {
  await checkCustomerReferrer(tx, tenantId, input);
  const [c] = await tx.insert(customers).values({ tenantId, ...customerValues(input) }).returning();
  await audit(tx, tenantId, actor, { type: 'customer', id: c!.id }, 'customer.created', { name: c!.displayName });
  return c!;
}
