/** Phase C: online payments through the test processor, autopay, and the bounced-payment rules. */
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { config } from 'dotenv';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { customerSchema } from '@rental/core';
import { createCustomer, createDb, schema, setupOrganization, withTenant } from '@rental/db';
import { createLease, createProperty, setupTrustAccounting } from './setup';
import { leaseBalance, postCharge, recordManualReceipt, setCertifiedFunds } from './rent';
import { setPropertySetting } from './config';
import { P } from '../domain/settings';
import {
  cancelAutopay, connectTestGateway, listOnlinePayments, receiveProcessorWebhook, resumeAutopay, runAutopay, tenantEnrollAutopay, tenantPayState,
  tenantStartPayment, tenantSubmitTestCheckout, testBankEvent,
} from './online';

config({ path: resolve(import.meta.dirname, '../../../../../.env'), quiet: true });
const app = createDb(process.env.DATABASE_URL!, { max: 6 });
const owner = createDb(process.env.DATABASE_URL_OWNER!, { max: 1 });
const db = app.db;
const run = randomUUID().slice(0, 8);
const actor = { type: 'user' as const, userId: `online-${run}`, role: 'owner' };
const today = new Date().toISOString().slice(0, 10);
let tenantId = '';
let n = 0;

async function person(first: string) {
  n++;
  return (await createCustomer(db, tenantId, actor, customerSchema.parse({ firstName: first, lastName: 'P', email: `${first}-${n}-${run}@example.test`, address: { country: 'US' } }))).id;
}

async function home() {
  const p = await createProperty(db, tenantId, actor, { code: `O${++n}`, name: 'Online home', line1: '1 Elm', city: 'San Antonio', region: 'TX', owners: [{ partyId: await person('owner'), shareBp: 10_000 }], managementBp: 800, startsOn: '2026-01-01' });
  const tenant = await person('tenant');
  const leaseId = await createLease(db, tenantId, actor, { unitId: p.unitId, tenantPartyId: tenant, startsOn: '2026-01-01', rentMinor: 150_000, chargePlacementFee: false });
  await postCharge(db, tenantId, actor, { leaseId, code: 'rent', amountMinor: 150_000, dueOn: today });
  return { ...p, leaseId, tenant };
}

const q = <T extends Record<string, unknown>>(query: ReturnType<typeof sql>) => withTenant(db, tenantId, async (tx) => Array.from(await tx.execute<T>(query)));

beforeAll(async () => {
  await owner.db.insert(schema.users).values({ id: actor.userId, name: 'Online', email: `online-${run}@example.test` });
  tenantId = (await setupOrganization(db, { userId: actor.userId }, {
    slug: `online-${run}`, name: 'M and G online',
    location: { name: 'San Antonio', code: 'SAT', address: { line1: '1 Main', city: 'San Antonio', country: 'US', lat: 29.42, lng: -98.49 } },
  })).id;
  const bank = { institution: 'Test Bank', title: 'M and G', routingNumber: '111000025', accountNumber: '000123456' };
  await setupTrustAccounting(db, tenantId, actor, { trust: bank, operating: bank });
});

afterAll(async () => {
  await app.client.end();
  await owner.client.end();
});

describe('online payments', () => {
  it('is closed until a processor is connected, then a tenant pays and the bank settles it', async () => {
    const h = await home();
    expect((await tenantPayState(db, tenantId, h.tenant)).leases[0]!.blocked).toMatch(/not available/);
    await expect(tenantStartPayment(db, tenantId, h.tenant, { leaseId: h.leaseId, amountMinor: 150_000 })).rejects.toThrow(/not available/);
    await connectTestGateway(db, tenantId, actor);
    // Someone else's lease is not found.
    await expect(tenantStartPayment(db, tenantId, await person('stranger'), { leaseId: h.leaseId, amountMinor: 150_000 })).rejects.toThrow(/not found/);
    await expect(tenantStartPayment(db, tenantId, h.tenant, { leaseId: h.leaseId, amountMinor: 900_000 })).rejects.toThrow(/up to/);
    const id = await tenantStartPayment(db, tenantId, h.tenant, { leaseId: h.leaseId, amountMinor: 150_000 });
    await expect(tenantSubmitTestCheckout(db, tenantId, h.tenant, id, { accountLast4: '12', agree: true })).rejects.toThrow(/last 4/);
    const r = await tenantSubmitTestCheckout(db, tenantId, h.tenant, id, { accountLast4: '6789', agree: true });
    expect(r.status).toBe('pending');
    await expect(tenantSubmitTestCheckout(db, tenantId, h.tenant, id, { accountLast4: '6789', agree: true })).rejects.toThrow(/already sent/);
    expect(await leaseBalance(db, tenantId, h.leaseId)).toBe(0);
    await testBankEvent(db, tenantId, actor, id, 'settled');
    const [row] = await q<{ status: string; receipt_status: string }>(sql`select r.status, x.status as receipt_status from property.payment_requests r join property.receipts x on x.id = r.receipt_id where r.id = ${id}`);
    expect(row).toEqual({ status: 'settled', receipt_status: 'cleared' });
  });

  it('adds the fee on top when the tenant pays it; only the payment reaches trust', async () => {
    const h = await home();
    await setPropertySetting(db, tenantId, actor, P.onlineFeePayer.key, 'tenant', h.propertyId);
    await setPropertySetting(db, tenantId, actor, P.onlineFeeFlatMinor.key, 100, h.propertyId);
    await setPropertySetting(db, tenantId, actor, P.onlineFeeBp.key, 50, h.propertyId);
    const id = await tenantStartPayment(db, tenantId, h.tenant, { leaseId: h.leaseId, amountMinor: 150_000 });
    const [r] = await q<{ fee_minor: string }>(sql`select fee_minor::text from property.payment_requests where id = ${id}`);
    expect(Number(r!.fee_minor)).toBe(100 + 750);
    await tenantSubmitTestCheckout(db, tenantId, h.tenant, id, { accountLast4: '1111', agree: true });
    const [x] = await q<{ amount_minor: string }>(sql`select x.amount_minor::text from property.receipts x join property.payment_requests r on r.receipt_id = x.id where r.id = ${id}`);
    expect(Number(x!.amount_minor)).toBe(150_000);
  });

  it('refuses a forged webhook', async () => {
    await expect(receiveProcessorWebhook(db, tenantId, 'test', JSON.stringify({ type: 'payment.settled' }), 'nope')).rejects.toThrow(/signature/i);
  });
});

describe('bounced payments', () => {
  it('charges the fee, pauses autopay, and after two bounces takes certified funds only', async () => {
    const h = await home();
    await tenantEnrollAutopay(db, tenantId, h.tenant, { leaseId: h.leaseId, day: 28, maxMinor: 200_000, accountLast4: '4321', agree: true });
    const pay = async () => {
      const id = await tenantStartPayment(db, tenantId, h.tenant, { leaseId: h.leaseId, amountMinor: 100_000 });
      await tenantSubmitTestCheckout(db, tenantId, h.tenant, id, { accountLast4: '4321', agree: true });
      return id;
    };
    await testBankEvent(db, tenantId, actor, await pay(), 'returned');
    const fees = await q<{ amount_minor: string }>(sql`select amount_minor::text from property.charges where lease_id = ${h.leaseId} and code = 'returned_fee'`);
    expect(fees.map((f) => Number(f.amount_minor))).toEqual([3_000]);
    const [a] = await q<{ status: string }>(sql`select status from property.autopay_enrollments where lease_id = ${h.leaseId}`);
    expect(a!.status).toBe('paused');
    // The fee is company income by default: it goes to "due to operating", not to the owner.
    await recordManualReceipt(db, tenantId, actor, { leaseId: h.leaseId, amountMinor: 3_000, method: 'transfer_in', idempotencyKey: `fee-${run}` });
    await testBankEvent(db, tenantId, actor, await pay(), 'returned');
    const [l] = await q<{ certified_funds_only: boolean }>(sql`select certified_funds_only from property.leases where id = ${h.leaseId}`);
    expect(l!.certified_funds_only).toBe(true);
    await expect(recordManualReceipt(db, tenantId, actor, { leaseId: h.leaseId, amountMinor: 1_000, method: 'check', idempotencyKey: `chk-${run}` })).rejects.toThrow(/certified funds/);
    await expect(tenantStartPayment(db, tenantId, h.tenant, { leaseId: h.leaseId, amountMinor: 1_000 })).rejects.toThrow(/money order/);
    const [auto] = await q<{ id: string }>(sql`select id from property.autopay_enrollments where lease_id = ${h.leaseId}`);
    await expect(resumeAutopay(db, tenantId, actor, auto!.id)).rejects.toThrow(/certified/);
    const staff = await listOnlinePayments(db, tenantId);
    expect(staff.certified.some((c) => c.leaseId === h.leaseId)).toBe(true);
    expect(staff.autopay.find((x) => x.leaseId === h.leaseId)?.status).toBe('paused');
    expect(staff.requests.filter((r) => r.status === 'returned').length).toBeGreaterThanOrEqual(2);
    await setCertifiedFunds(db, tenantId, actor, h.leaseId, false);
    await resumeAutopay(db, tenantId, actor, auto!.id);
    await recordManualReceipt(db, tenantId, actor, { leaseId: h.leaseId, amountMinor: 1_000, method: 'check', idempotencyKey: `chk2-${run}` });
  });
});

describe('autopay', () => {
  it('stores the consent and takes what is owed once a month, up to the limit', async () => {
    const h = await home();
    await expect(tenantEnrollAutopay(db, tenantId, h.tenant, { leaseId: h.leaseId, day: 1, maxMinor: 100_000, accountLast4: '1234', agree: true })).rejects.toThrow(/at least one month/);
    const id = await tenantEnrollAutopay(db, tenantId, h.tenant, { leaseId: h.leaseId, day: 1, maxMinor: 160_000, accountLast4: '1234', agree: true });
    await expect(tenantEnrollAutopay(db, tenantId, h.tenant, { leaseId: h.leaseId, day: 2, maxMinor: 160_000, accountLast4: '1234', agree: true })).rejects.toThrow(/already/);
    const [c] = await q<{ consent_text: string; last_period: string | null }>(sql`select consent_text, last_period from property.autopay_enrollments where id = ${id}`);
    expect(c!.consent_text).toMatch(/M and G online.*day 1.*\$1,600\.00/);
    // Enrolling after the day skips this month; a new month is taken.
    await withTenant(db, tenantId, (tx) => tx.execute(sql`update property.autopay_enrollments set last_period = '2000-01' where id = ${id}`));
    expect(await runAutopay(db, tenantId)).toBeGreaterThanOrEqual(1);
    expect(await leaseBalance(db, tenantId, h.leaseId)).toBe(0);
    const before = (await q(sql`select 1 from property.payment_requests where autopay_id = ${id}`)).length;
    await runAutopay(db, tenantId);
    expect((await q(sql`select 1 from property.payment_requests where autopay_id = ${id}`)).length).toBe(before);
    await cancelAutopay(db, tenantId, { partyId: await person('other') }, id).catch((e: Error) => expect(e.message).toMatch(/not found/));
    await cancelAutopay(db, tenantId, { partyId: h.tenant }, id);
    const [s] = await q<{ status: string }>(sql`select status from property.autopay_enrollments where id = ${id}`);
    expect(s!.status).toBe('cancelled');
  });
});
