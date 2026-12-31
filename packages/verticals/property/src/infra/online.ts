/**
 * Money in online (Phase C): the workspace's processor slot, tenant payments with a checkout, autopay
 * with recorded consent, the processor's webhook, and the daily autopay run. Only the test processor
 * exists until a real one is chosen; it is labelled TEST everywhere and moves no money. A real
 * processor is another RentProcessor plus a checkout and a charge call: nothing else changes.
 *
 * The trust account receives the payment amount only. A fee the tenant pays is the processor's and is
 * added on top at checkout; a fee the company pays is billed to operating by the processor.
 */
import { randomBytes } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Db, Tx } from '../db';
import { decryptSecret, encryptSecret } from '@rental/platform-db';
import { audit, OrgError, type Actor } from '@rental/platform';
import { managementFee } from '../domain/money-rules';
import { P } from '../domain/settings';
import { settingTx } from './config';
import { appUrl, dateText, notifyApproversTx, notifyPartyTx, balanceTextTx, usdText } from './notices';
import { applyApplicationPaymentEvent } from './application-payments';
import { applyOwnerPaymentEvent } from './owner-payments';
import { applyTakeback, raiseIssueTx } from './payment-safety';
import { samePaymentTx } from './rent';
import { handleProcessorEvent, testProcessor, type ProcessorEvent, type RentProcessor } from './processor';
import { run, today } from './run';
import {
  cancelIntent, checkKeyShape, createRentIntent, createRentWebhook, isLocalUrl, createSetupIntent, ensureCustomerAt, intentEvent, readIntent, readSavedBank, rentMetadata, stripeProcessor, verifyStripeKeys, type StripeKeys,
} from './stripe-rent';

const PROVIDERS = ['test', 'stripe'] as const;
type Provider = (typeof PROVIDERS)[number];
const context = (tenantId: string) => `property-gateway:${tenantId}`;
const member = (actor: Actor) => {
  if (actor.type !== 'user' || !actor.userId) throw new OrgError('A team member must do this.', 'forbidden');
  return actor.userId;
};

// --- the processor slot ---------------------------------------------------------------------------

/** `test` is our own pretend processor; `sandbox` is Stripe in testing mode. Neither moves real money. */
export type GatewayState = { provider: Provider; enabled: boolean; webhookUrl: string; test: boolean; sandbox: boolean } | null;

export function gatewayState(db: Db, tenantId: string): Promise<GatewayState> {
  return run(db, tenantId, async (tx) => {
    const [g] = await tx.execute<{ provider: Provider; enabled: boolean }>(sql`select provider, enabled from property.payment_gateways`);
    if (!g) return null;
    const keys = g.provider === 'stripe' ? await stripeKeysTx(tx, tenantId) : null;
    return { provider: g.provider, enabled: g.enabled, webhookUrl: `${appUrl()}/api/property/webhooks/${g.provider}/${tenantId}`, test: g.provider === 'test', sandbox: keys?.mode === 'sandbox' };
  });
}

/** Where Stripe sends this workspace's events: shown before the keys are saved, so the business can set it up in Stripe first. */
export const stripeWebhookUrl = (tenantId: string) => `${appUrl()}/api/property/webhooks/stripe/${tenantId}`;

/** The business's Stripe keys, unsealed. They never leave the server. */
/**
 * Local testing only: Stripe TEST keys from the server's environment, shared by every workspace on it.
 * Keys saved on the Connections page always win. A live key in the environment is ignored on purpose.
 */
export function stripeEnvKeys(): StripeKeys | null {
  const k = { publishableKey: process.env.PROPERTY_STRIPE_PUBLISHABLE_KEY ?? '', secretKey: process.env.PROPERTY_STRIPE_SECRET_KEY ?? '', webhookSecret: process.env.PROPERTY_STRIPE_WEBHOOK_SECRET ?? '', mode: 'sandbox' as const };
  try { checkKeyShape(k, { needWebhook: true }); } catch { return null; }
  return k;
}

async function stripeKeysTx(tx: Tx, tenantId: string): Promise<StripeKeys | null> {
  const [c] = await tx.execute<{ credentials_enc: string; mode: 'sandbox' | 'live' }>(sql`select credentials_enc, mode from property.connections where kind = 'payments' and provider = 'stripe'`);
  if (!c) return stripeEnvKeys();
  const v = JSON.parse(decryptSecret(c.credentials_enc, undefined, `property-connection:${tenantId}:payments`)) as Record<string, string>;
  return { secretKey: v.secretKey ?? '', publishableKey: v.publishableKey ?? '', webhookSecret: v.webhookSecret ?? '', mode: c.mode };
}

/**
 * The test processor moves no real money, so a live server refuses it (QA JG-09) unless the operator
 * turns it on for a test environment with PROPERTY_TEST_PROCESSOR=on.
 */
export const testProcessorAllowed = () => process.env.NODE_ENV !== 'production' || process.env.PROPERTY_TEST_PROCESSOR === 'on';
const NO_TEST = 'The test processor is turned off on this server: it moves no real money.';

/** Connect (or reconnect with a fresh secret) the test processor. Returns the secret once. */
export function connectTestGateway(db: Db, tenantId: string, actor: Actor) {
  return run(db, tenantId, async (tx) => {
    if (!testProcessorAllowed()) throw new OrgError(NO_TEST, 'forbidden');
    const by = member(actor);
    const secret = randomBytes(24).toString('base64url');
    await tx.execute(sql`insert into property.payment_gateways (tenant_id, provider, enabled, secret_enc, updated_by)
      values (${tenantId}, 'test', true, ${encryptSecret(secret, undefined, context(tenantId))}, ${by})
      on conflict (tenant_id) do update set provider = 'test', enabled = true, secret_enc = excluded.secret_enc, updated_by = excluded.updated_by, updated_at = now()`);
    await audit(tx, tenantId, actor, { type: 'workspace', id: tenantId }, 'payment_gateway.connected', { provider: 'test' });
    return { secret };
  });
}

export function setGatewayEnabled(db: Db, tenantId: string, actor: Actor, enabled: boolean) {
  return run(db, tenantId, async (tx) => {
    const by = member(actor);
    const r = await tx.execute(sql`update property.payment_gateways set enabled = ${enabled}, updated_by = ${by}, updated_at = now() returning tenant_id`);
    if (!r.length) throw new OrgError('Connect a payment processor first.', 'invalid');
    await audit(tx, tenantId, actor, { type: 'workspace', id: tenantId }, enabled ? 'payment_gateway.enabled' : 'payment_gateway.disabled');
  });
}

/**
 * Connect Stripe: the keys were saved (sealed) on the Connections page; this checks them with Stripe
 * itself, then switches online payments on. A test key stays a test key: the page says "sandbox".
 */
export async function connectStripeGateway(db: Db, tenantId: string, actor: Actor) {
  const by = member(actor);
  const keys = await run(db, tenantId, (tx) => stripeKeysTx(tx, tenantId));
  if (!keys) throw new OrgError('Save your Stripe keys first.', 'invalid');
  if (!(await run(db, tenantId, hasTrustTx))) throw new OrgError('Add your bank accounts first (Overview, Set up accounts), so there is a trust account to record the money in. Then turn Stripe on.', 'invalid');
  const { account } = await verifyStripeKeys(keys);
  // Keys saved on the Connections page carry no signing secret: Stripe is asked to create the webhook and the secret it returns is sealed away.
  const saved = await run(db, tenantId, async (tx) => (await tx.execute<{ credentials_enc: string }>(sql`select credentials_enc from property.connections where kind = 'payments' and provider = 'stripe'`))[0]);
  // Test keys on a local computer: Stripe cannot reach it, so the worker asks Stripe instead (checkStripePayments).
  if (saved && !keys.webhookSecret && !(keys.mode === 'sandbox' && isLocalUrl(stripeWebhookUrl(tenantId)))) {
    const w = await createRentWebhook(keys, stripeWebhookUrl(tenantId), tenantId);
    const ctx = `property-connection:${tenantId}:payments`;
    const v = JSON.parse(decryptSecret(saved.credentials_enc, undefined, ctx)) as Record<string, string>;
    await run(db, tenantId, (tx) => tx.execute(sql`update property.connections set credentials_enc = ${encryptSecret(JSON.stringify({ ...v, webhookSecret: w.secret, webhookEndpointId: w.id }), undefined, ctx)}, updated_at = now() where kind = 'payments' and provider = 'stripe'`));
    keys.webhookSecret = w.secret;
  }
  await run(db, tenantId, async (tx) => {
    await tx.execute(sql`insert into property.payment_gateways (tenant_id, provider, enabled, secret_enc, updated_by)
      values (${tenantId}, 'stripe', true, null, ${by})
      on conflict (tenant_id) do update set provider = 'stripe', enabled = true, secret_enc = null, updated_by = excluded.updated_by, updated_at = now()`);
    // Keys from the environment have no saved row; keys saved on the Connections page do.
    await tx.execute(sql`update property.connections set status = 'connected', last_error = null, updated_at = now() where kind = 'payments' and provider = 'stripe'`);
    await audit(tx, tenantId, actor, { type: 'workspace', id: tenantId }, 'payment_gateway.connected', { provider: 'stripe', mode: keys.mode });
  });
  return { account, mode: keys.mode };
}

const hasTrustTx = async (tx: Tx) => (await tx.execute(sql`select 1 from platform.books where kind = 'trust' and status = 'active' limit 1`)).length > 0;

type LoadedProcessor = { provider: Provider; enabled: boolean; processor: RentProcessor; keys: StripeKeys | null };

export async function processorTx(tx: Tx, tenantId: string, provider?: string): Promise<LoadedProcessor | null> {
  const [g] = await tx.execute<{ provider: Provider; enabled: boolean; secret_enc: string | null }>(sql`select provider, enabled, secret_enc from property.payment_gateways`);
  if (!g || (provider && g.provider !== provider)) return null;
  if (g.provider === 'stripe') {
    const keys = await stripeKeysTx(tx, tenantId);
    return keys ? { provider: 'stripe', enabled: g.enabled, processor: stripeProcessor(keys, tenantId), keys } : null;
  }
  if (!testProcessorAllowed() || !g.secret_enc) return null;
  return { provider: 'test', enabled: g.enabled, processor: testProcessor(decryptSecret(g.secret_enc, undefined, context(tenantId))), keys: null };
}

/**
 * The processor's webhook. The signature is checked with the workspace's own secret before anything is
 * trusted; the event is then applied (safe to repeat) and the payment request follows the receipt.
 */
export async function receiveProcessorWebhook(db: Db, tenantId: string, provider: string, body: string, signature: string) {
  const g = await run(db, tenantId, (tx) => processorTx(tx, tenantId, provider));
  // Events for money that already moved are still recorded when online payments were switched off.
  if (!g) throw new OrgError('No processor connected.', 'not_found');
  const event = await g.processor.readWebhook(body, signature);
  // Not about rent (a processor sends many kinds of event): acknowledged so it is not sent again.
  if (!event) return { receiptId: null, status: 'ignored' };
  return 'takeback' in event ? applyTakeback(db, tenantId, provider, event) : applyEvent(db, tenantId, provider, event);
}

type Applied = { receiptId: string | null; status: string; reason?: string };

/**
 * Apply news about a payment. Money that matches nothing we know, or arrives in another amount, is never
 * guessed at and never lost: it goes on the "needs attention" list and the team is told.
 */
export async function applyEvent(db: Db, tenantId: string, provider: string, event: ProcessorEvent): Promise<Applied> {
  const money = usdText(event.amountMinor);
  if (event.mismatch) {
    await run(db, tenantId, (tx) => raiseIssueTx(tx, tenantId, { kind: 'mismatch', ref: event.ref, amountMinor: event.amountMinor, what: `A payment of ${money} was not recorded as paid: ${event.mismatch}. Check it in Stripe (${event.ref})` }));
    return { receiptId: null, status: 'mismatch' };
  }
  try {
    return await applyKnown(db, tenantId, provider, event);
  } catch (e) {
    if (!(e instanceof OrgError) || e.code !== 'not_found' || provider !== 'stripe') throw e;
    if (event.type !== 'payment.failed') {
      await run(db, tenantId, (tx) => raiseIssueTx(tx, tenantId, { kind: 'unmatched', ref: event.ref, amountMinor: event.amountMinor, what: `A payment of ${money} reached Stripe but matches no tenant, owner or applicant here (${event.ref}). Find who paid, then record or refund it in Stripe` }));
    }
    return { receiptId: null, status: 'unmatched' };
  }
}

async function applyKnown(db: Db, tenantId: string, provider: string, event: ProcessorEvent): Promise<Applied> {
  if (event.contributionId) return applyOwnerPaymentEvent(db, tenantId, provider, event);
  if (event.applicationId) return applyApplicationPaymentEvent(db, tenantId, provider, event);
  const r = await handleProcessorEvent(db, tenantId, provider, event);
  if (r.status === 'failed') {
    // Nothing was paid: the request fails with the reason and the tenant can try again. No fee, no lock-out.
    await run(db, tenantId, (tx) => tx.execute(sql`update property.payment_requests set status = 'failed', failure = ${`Declined: ${r.reason}`.slice(0, 300)}, updated_at = now()
      where provider = ${provider} and ref = ${event.ref} and status not in ('returned', 'cancelled', 'settled')`));
    return r;
  }
  await run(db, tenantId, (tx) => tx.execute(sql`update property.payment_requests set receipt_id = ${r.receiptId}, updated_at = now(),
    status = case ${r.status} when 'returned' then 'returned' when 'cleared' then 'settled' else 'pending' end
    where provider = ${provider} and ref = ${event.ref} and status <> 'returned'`));
  return r;
}

/** The test processor posts its own webhook through the real path, signed with the real secret. */
async function testDeliver(db: Db, tenantId: string, event: ProcessorEvent) {
  const g = await run(db, tenantId, (tx) => processorTx(tx, tenantId, 'test'));
  if (!g) throw new OrgError('The test processor is not connected.', 'invalid');
  const body = JSON.stringify(event);
  return receiveProcessorWebhook(db, tenantId, 'test', body, (g.processor as ReturnType<typeof testProcessor>).sign(body));
}

/** Staff, test processor only: pretend the bank settled or returned a payment. */
export function testBankEvent(db: Db, tenantId: string, actor: Actor, requestId: string, outcome: 'settled' | 'returned') {
  member(actor);
  if (!testProcessorAllowed()) return Promise.reject(new OrgError(NO_TEST, 'forbidden'));
  const kind = z.enum(['settled', 'returned']).parse(outcome);
  return run(db, tenantId, async (tx) => {
    const [r] = await tx.execute<{ lease_id: string; ref: string; amount_minor: string; provider: string; status: string }>(
      sql`select lease_id, ref, amount_minor::text, provider, status from property.payment_requests where id = ${requestId}`);
    if (!r || r.provider !== 'test') throw new OrgError('Not a test payment.', 'not_found');
    if (r.status !== 'pending') throw new OrgError('Only a payment on its way can settle or bounce.', 'invalid');
    return r;
  }).then((r) => testDeliver(db, tenantId, {
    type: kind === 'settled' ? 'payment.settled' : 'payment.returned', ref: r.ref, leaseId: r.lease_id, amountMinor: Number(r.amount_minor), currency: 'USD',
    ...(kind === 'returned' ? { returnCode: 'R01' } : {}),
  }));
}

// --- tenant payments ------------------------------------------------------------------------------

async function tenantLeaseTx(tx: Tx, partyId: string, leaseId: string) {
  const [l] = await tx.execute<{ id: string; property_id: string; rent_minor: string; certified_funds_only: boolean; owed: string }>(sql`
    select l.id, l.property_id, l.rent_minor::text, l.certified_funds_only,
      (coalesce((select sum(amount_minor) from property.charges c where c.lease_id = l.id), 0)
        - coalesce((select sum(a.amount_minor) from property.allocations a join property.charges c on c.id = a.charge_id and c.tenant_id = a.tenant_id
                    where c.lease_id = l.id and a.reversed_at is null), 0))::text as owed
    from property.leases l where l.id = ${leaseId} and l.tenant_party_id = ${partyId} and l.status = 'active'`);
  if (!l) throw new OrgError('Lease not found.', 'not_found');
  return l;
}

/** Why online payment is not open for this lease, or null when it is. */
export async function onlineBlockTx(tx: Tx, tenantId: string, lease: { property_id: string; certified_funds_only: boolean }, autopay = false) {
  const g = await processorTx(tx, tenantId);
  // Without a trust account the money could be taken and have nowhere to be recorded.
  if (!g || !g.enabled || !(await hasTrustTx(tx))) return 'Online payment is not available yet.';
  const methods = await settingTx(tx, P.paymentMethods, lease.property_id);
  // Autopay takes a saved bank account; a one-off payment may be a bank transfer or, when the business turned it on, a card.
  const offered = autopay ? methods.includes('ach') : methods.includes('ach') || methods.includes('card');
  if (!(await settingTx(tx, P.onlinePayments, lease.property_id)) || !offered) return 'Online payment is not offered for this home.';
  if (autopay && !(await settingTx(tx, P.autopayAllowed, lease.property_id))) return 'Autopay is not offered for this home.';
  if (lease.certified_funds_only) return "After bounced payments, please pay by money order, cashier's check or bank transfer.";
  return null;
}

async function feeTx(tx: Tx, propertyId: string, amount: number) {
  const payer = await settingTx(tx, P.onlineFeePayer, propertyId);
  const fee = (await settingTx(tx, P.onlineFeeFlatMinor, propertyId)) + managementFee(amount, await settingTx(tx, P.onlineFeeBp, propertyId));
  return { payer, fee: payer === 'tenant' ? fee : 0 };
}

const amountSchema = z.number({ error: 'Enter an amount.' }).int().min(100, 'The smallest online payment is $1.00.').max(100_000_000);

/** Everything the tenant portal shows about paying online. */
export function tenantPayState(db: Db, tenantId: string, partyId: string) {
  return run(db, tenantId, async (tx) => {
    const leases = await tx.execute<{ id: string; property_id: string; rent_minor: string; certified_funds_only: boolean; owed: string; property: string }>(sql`
      select l.id, l.property_id, l.rent_minor::text, l.certified_funds_only, p.name as property,
        (coalesce((select sum(amount_minor) from property.charges c where c.lease_id = l.id), 0)
          - coalesce((select sum(a.amount_minor) from property.allocations a join property.charges c on c.id = a.charge_id and c.tenant_id = a.tenant_id
                      where c.lease_id = l.id and a.reversed_at is null), 0))::text as owed
      from property.leases l join property.properties p on p.id = l.property_id and p.tenant_id = l.tenant_id
      where l.tenant_party_id = ${partyId} and l.status = 'active' order by l.number`);
    const out = [];
    for (const l of Array.from(leases)) {
      const fee = await feeTx(tx, l.property_id, Math.max(Number(l.owed), 0));
      out.push({
        leaseId: l.id, property: l.property, owed: Number(l.owed), rent: Number(l.rent_minor), certified: l.certified_funds_only,
        blocked: await onlineBlockTx(tx, tenantId, l), autopayBlocked: await onlineBlockTx(tx, tenantId, l, true),
        recent: (await tx.execute<{ amount: string; on: string }>(sql`select amount_minor::text as amount, received_at::date::text as on from property.receipts where lease_id = ${l.id} and status <> 'returned' and refunded_minor = 0 and received_at > now() - interval '3 days' order by received_at desc limit 1`))[0] ?? null,
        feePayer: fee.payer, feeFlat: await settingTx(tx, P.onlineFeeFlatMinor, l.property_id), feeBp: await settingTx(tx, P.onlineFeeBp, l.property_id),
      });
    }
    const autopay = await tx.execute<{ id: string; lease_id: string; status: string; day_of_month: number; max_minor: string; method_label: string; paused_reason: string | null; consented_at: string }>(sql`
      select a.id, a.lease_id, a.status, a.day_of_month, a.max_minor::text, a.method_label, a.paused_reason, a.consented_at::date::text as consented_at
      from property.autopay_enrollments a where a.party_id = ${partyId} and a.status <> 'cancelled'`);
    const requests = await tx.execute<{ id: string; amount_minor: string; fee_minor: string; status: string; created_at: string; autopay: boolean }>(sql`
      select id, amount_minor::text, fee_minor::text, status, created_at::date::text as created_at, autopay_id is not null as autopay
      from property.payment_requests where party_id = ${partyId} order by created_at desc limit 20`);
    const g = await processorTx(tx, tenantId);
    return { leases: out, autopay: Array.from(autopay), requests: Array.from(requests), test: g?.provider === 'test', provider: g?.provider ?? null, sandbox: g?.keys?.mode === 'sandbox' };
  });
}

/**
 * Close payments this tenant started and did not finish, at Stripe too: an old tab or a back button must
 * not pay twice. If one of them went through meanwhile, it is recorded and the tenant is told.
 */
async function closeOldTries(db: Db, tenantId: string, partyId: string, where: ReturnType<typeof sql>) {
  const { tries, keys } = await run(db, tenantId, async (tx) => ({
    tries: Array.from(await tx.execute<{ id: string; provider: string; provider_ref: string | null }>(sql`select id, provider, provider_ref from property.payment_requests
      where party_id = ${partyId} and autopay_id is null and ${where} and (status = 'started' or (status = 'failed' and provider_ref is not null and updated_at > now() - interval '2 days')) limit 20`)),
    keys: (await processorTx(tx, tenantId, 'stripe'))?.keys ?? null,
  }));
  for (const t of tries) {
    if (t.provider === 'stripe' && t.provider_ref && keys) {
      try { await cancelIntent(keys, t.provider_ref); } catch {
        // Too late to close it: it was paid, or is on its way.
        const event = intentEvent(await readIntent(keys, t.provider_ref), tenantId);
        if (event && (event.type === 'payment.pending' || event.type === 'payment.settled')) {
          await applyEvent(db, tenantId, 'stripe', event);
          throw new OrgError(`Your payment of ${usdText(event.amountMinor)} already went through. Nothing more was charged.`, 'conflict');
        }
      }
    }
    await run(db, tenantId, (tx) => tx.execute(sql`update property.payment_requests set status = 'cancelled', updated_at = now() where id = ${t.id} and status in ('started', 'failed')`));
  }
}

/** The tenant starts a payment; the checkout then takes the bank details. */
export async function tenantStartPayment(db: Db, tenantId: string, partyId: string, input: { leaseId: string; amountMinor: number; again?: boolean }) {
  await closeOldTries(db, tenantId, partyId, sql`lease_id = ${z.uuid().parse(input.leaseId)}`);
  return run(db, tenantId, async (tx) => {
    const lease = await tenantLeaseTx(tx, partyId, z.uuid().parse(input.leaseId));
    const block = await onlineBlockTx(tx, tenantId, lease);
    if (block) throw new OrgError(block, 'invalid');
    const amount = amountSchema.parse(input.amountMinor);
    const most = Math.max(Number(lease.owed), Number(lease.rent_minor));
    if (amount > most) throw new OrgError(`You can pay up to ${usdText(most)} online.`, 'invalid');
    const same = input.again ? null : await samePaymentTx(tx, lease.id, amount);
    if (same) throw new OrgError(`You already paid ${usdText(amount)} on ${dateText(same)}. To pay it a second time, tick "Pay again" and continue.`, 'conflict');
    const { payer, fee } = await feeTx(tx, lease.property_id, amount);
    const g = (await processorTx(tx, tenantId))!;
    const [r] = await tx.execute<{ id: string }>(sql`insert into property.payment_requests (tenant_id, lease_id, party_id, provider, ref, amount_minor, fee_minor, fee_payer)
      values (${tenantId}, ${lease.id}, ${partyId}, ${g.provider}, ${'tp_' + randomBytes(12).toString('hex')}, ${amount}, ${fee}, ${payer}) returning id`);
    await audit(tx, tenantId, { type: 'customer' }, { type: 'lease', id: lease.id }, 'online_payment.started', { amountMinor: amount, feeMinor: fee, by: `tenant:${partyId}` });
    return r!.id;
  });
}

export function tenantCheckout(db: Db, tenantId: string, partyId: string, requestId: string) {
  return run(db, tenantId, async (tx) => {
    const [r] = await tx.execute<{ id: string; amount_minor: string; fee_minor: string; status: string; provider: string; property: string }>(sql`
      select r.id, r.amount_minor::text, r.fee_minor::text, r.status, r.provider, p.name as property
      from property.payment_requests r join property.leases l on l.id = r.lease_id and l.tenant_id = r.tenant_id
      join property.properties p on p.id = l.property_id and p.tenant_id = l.tenant_id
      where r.id = ${z.uuid().parse(requestId)} and r.party_id = ${partyId}`);
    if (!r) throw new OrgError('Payment not found.', 'not_found');
    return { id: r.id, amount: Number(r.amount_minor), fee: Number(r.fee_minor), status: r.status, test: r.provider === 'test', provider: r.provider as Provider, property: r.property };
  });
}

// --- Stripe checkout --------------------------------------------------------------------------------

/** The tenant's Stripe customer: made once, remembered, so saved bank accounts belong to the right person. */
export async function stripeCustomer(db: Db, tenantId: string, keys: StripeKeys, partyId: string) {
  const known = await run(db, tenantId, async (tx) => (await tx.execute<{ customer_id: string }>(sql`select customer_id from property.stripe_customers where party_id = ${partyId}`))[0]?.customer_id);
  if (known) return known;
  const who = await run(db, tenantId, async (tx) => (await tx.execute<{ name: string; email: string | null }>(sql`select display_name as name, email from public.customers where id = ${partyId}`))[0]);
  if (!who) throw new OrgError('Tenant not found.', 'not_found');
  const id = await ensureCustomerAt(keys, { name: who.name, email: who.email, key: `${tenantId}:${partyId}` });
  return run(db, tenantId, async (tx) => {
    await tx.execute(sql`insert into property.stripe_customers (tenant_id, party_id, customer_id) values (${tenantId}, ${partyId}, ${id}) on conflict do nothing`);
    return (await tx.execute<{ customer_id: string }>(sql`select customer_id from property.stripe_customers where party_id = ${partyId}`))[0]!.customer_id;
  });
}

export async function stripeOf(db: Db, tenantId: string) {
  const g = await run(db, tenantId, (tx) => processorTx(tx, tenantId, 'stripe'));
  if (!g?.keys || !g.enabled) throw new OrgError('Online payment is not available yet.', 'invalid');
  return g.keys;
}

/**
 * The tenant's bank-transfer form: Stripe's own Payment Element takes the bank details in the browser.
 * The PaymentIntent is made once per request (the idempotency key makes a double click harmless).
 */
export async function stripeCheckout(db: Db, tenantId: string, partyId: string, requestId: string) {
  const keys = await stripeOf(db, tenantId);
  const r = await run(db, tenantId, async (tx) => {
    const [row] = await tx.execute<{ id: string; lease_id: string; ref: string; amount_minor: string; fee_minor: string; status: string; provider: string; provider_ref: string | null; property_id: string; certified_funds_only: boolean; property: string }>(sql`
      select r.id, r.lease_id, r.ref, r.amount_minor::text, r.fee_minor::text, r.status, r.provider, r.provider_ref, l.property_id, l.certified_funds_only, p.name as property
      from property.payment_requests r join property.leases l on l.id = r.lease_id and l.tenant_id = r.tenant_id
      join property.properties p on p.id = l.property_id and p.tenant_id = l.tenant_id
      where r.id = ${z.uuid().parse(requestId)} and r.party_id = ${partyId}`);
    if (!row) throw new OrgError('Payment not found.', 'not_found');
    if (row.provider !== 'stripe') throw new OrgError('This payment is not a Stripe payment.', 'invalid');
    if (row.status !== 'started') throw new OrgError('This payment was already sent.', 'conflict');
    const block = await onlineBlockTx(tx, tenantId, row);
    if (block) throw new OrgError(block, 'invalid');
    const accepted = await settingTx(tx, P.paymentMethods, row.property_id);
    const methods = [...(accepted.includes('ach') ? ['us_bank_account' as const] : []), ...(accepted.includes('card') ? ['card' as const] : [])];
    return { ...row, methods };
  });
  const meta = rentMetadata({ tenantId, ref: r.ref, leaseId: r.lease_id, amountMinor: Number(r.amount_minor), feeMinor: Number(r.fee_minor) });
  const customerId = await stripeCustomer(db, tenantId, keys, partyId);
  const pi = r.provider_ref
    ? await readIntent(keys, r.provider_ref)
    : await createRentIntent(keys, { methods: r.methods, customerId, totalMinor: Number(r.amount_minor) + Number(r.fee_minor), meta, description: `Rent: ${r.property}`, idempotencyKey: `rentpi:${tenantId}:${r.id}` });
  if (!r.provider_ref) await run(db, tenantId, (tx) => tx.execute(sql`update property.payment_requests set provider_ref = ${pi.id}, updated_at = now() where id = ${r.id} and provider_ref is null`));
  if (!pi.client_secret) throw new OrgError('Stripe did not start the payment. Try again.', 'invalid');
  return { clientSecret: pi.client_secret, publishableKey: keys.publishableKey, sandbox: keys.mode === 'sandbox' };
}

/**
 * "What happened to my payment?" Asks Stripe itself (never the browser) and applies the answer the same
 * way a webhook would, so the page is right even before the webhook arrives. Safe to repeat.
 */
export async function syncStripePayment(db: Db, tenantId: string, partyId: string, requestId: string) {
  const keys = await stripeOf(db, tenantId);
  const ref = await run(db, tenantId, async (tx) => (await tx.execute<{ provider_ref: string | null; status: string }>(sql`
    select provider_ref, status from property.payment_requests where id = ${z.uuid().parse(requestId)} and party_id = ${partyId} and provider = 'stripe'`))[0]);
  if (!ref?.provider_ref) return null;
  const event = intentEvent(await readIntent(keys, ref.provider_ref), tenantId);
  return event ? applyEvent(db, tenantId, 'stripe', event) : null;
}

/**
 * Ask Stripe about every payment still open (worker): the news arrives even when a webhook was missed, or
 * cannot arrive because the app runs on a local computer. Applied exactly like the webhook; safe to repeat.
 */
export async function checkStripePayments(db: Db, tenantId: string) {
  const open = await run(db, tenantId, async (tx) => {
    const g = await processorTx(tx, tenantId, 'stripe');
    if (!g?.keys) return null;
    const refs = Array.from(await tx.execute<{ ref: string }>(sql`
      select provider_ref as ref from property.owner_payments where provider = 'stripe' and provider_ref is not null
        and (status = 'pending' or (status in ('started', 'failed') and updated_at > now() - interval '2 days')) and created_at > now() - interval '30 days'
      union all
      select provider_ref from property.application_payments where provider = 'stripe' and provider_ref is not null
        and (status = 'pending' or (status = 'started' and updated_at > now() - interval '2 days')) and created_at > now() - interval '30 days'
      union all
      select provider_ref from property.payment_requests where provider = 'stripe' and provider_ref is not null
        and (status = 'pending' or (status in ('started', 'failed') and updated_at > now() - interval '2 days')) and created_at > now() - interval '30 days'
      limit 200`), (r) => r.ref);
    return { keys: g.keys, refs };
  });
  const tally = { asked: 0, failed: 0 };
  for (const ref of open?.refs ?? []) {
    tally.asked++;
    try {
      const event = intentEvent(await readIntent(open!.keys, ref), tenantId);
      if (event) await applyEvent(db, tenantId, 'stripe', event);
    } catch { tally.failed++; } // one payment that cannot be read never holds up the others; the job reports it
  }
  return tally;
}

const last4 = z.string().trim().regex(/^\d{4}$/, 'Enter the last 4 digits of the account.');

/** Test checkout: the tenant "authorizes" the debit; the test processor reports it as on its way. */
export async function tenantSubmitTestCheckout(db: Db, tenantId: string, partyId: string, requestId: string, input: { accountLast4: string; agree: boolean }) {
  last4.parse(input.accountLast4);
  if (!input.agree) throw new OrgError('Tick the box to authorize the payment.', 'invalid');
  const r = await run(db, tenantId, async (tx) => {
    const [row] = await tx.execute<{ lease_id: string; ref: string; amount_minor: string; provider: string; status: string; property_id: string; certified_funds_only: boolean }>(sql`
      select r.lease_id, r.ref, r.amount_minor::text, r.provider, r.status, l.property_id, l.certified_funds_only
      from property.payment_requests r join property.leases l on l.id = r.lease_id and l.tenant_id = r.tenant_id
      where r.id = ${z.uuid().parse(requestId)} and r.party_id = ${partyId} for update of r`);
    if (!row) throw new OrgError('Payment not found.', 'not_found');
    if (row.provider !== 'test') throw new OrgError('Finish this payment on the processor page.', 'invalid');
    if (row.status !== 'started') throw new OrgError('This payment was already sent.', 'conflict');
    const block = await onlineBlockTx(tx, tenantId, row);
    if (block) throw new OrgError(block, 'invalid');
    return row;
  });
  return testDeliver(db, tenantId, { type: 'payment.pending', ref: r.ref, leaseId: r.lease_id, amountMinor: Number(r.amount_minor), currency: 'USD' });
}

export async function tenantCancelPayment(db: Db, tenantId: string, partyId: string, requestId: string) {
  const id = z.uuid().parse(requestId);
  const open = await run(db, tenantId, (tx) => tx.execute(sql`select 1 from property.payment_requests where id = ${id} and party_id = ${partyId} and status = 'started'`));
  if (!open.length) throw new OrgError('That payment can no longer be cancelled.', 'invalid');
  await closeOldTries(db, tenantId, partyId, sql`id = ${id}`);
}

// --- autopay ---------------------------------------------------------------------------------------

/** The words the tenant agrees to. Stored with the enrolment exactly as shown. */
export function autopayConsentText(business: string, day: number, maxMinor: number, label: string) {
  return `I authorize ${business} to debit my bank account (${label}) on day ${day} of each month for the rent and charges then due on my lease, `
    + `up to ${usdText(maxMinor)} each month, until I cancel autopay in my portal. I can cancel at any time; a cancellation `
    + `made at least 3 business days before the debit day stops that month's payment.`;
}

const enrollSchema = z.object({
  leaseId: z.uuid(),
  day: z.number().int().min(1, 'Pick a day from 1 to 28.').max(28, 'Pick a day from 1 to 28.'),
  maxMinor: amountSchema,
  /** The test processor asks for the last 4 digits; Stripe tells us itself, from the saved bank account. */
  accountLast4: last4.optional(),
  /** Stripe: the SetupIntent the tenant confirmed in their browser. */
  setupIntentId: z.string().regex(/^seti_[A-Za-z0-9]+$/).optional(),
  agree: z.literal(true, { error: 'Tick the box to agree to autopay.' }),
  ip: z.string().max(100).nullish(),
});

/** Start saving a bank account for autopay: Stripe's own form takes the details and shows the mandate. */
export async function stripeAutopaySetup(db: Db, tenantId: string, partyId: string, leaseId: string) {
  const keys = await stripeOf(db, tenantId);
  await run(db, tenantId, async (tx) => {
    const lease = await tenantLeaseTx(tx, partyId, z.uuid().parse(leaseId));
    const block = await onlineBlockTx(tx, tenantId, lease, true);
    if (block) throw new OrgError(block, 'invalid');
  });
  const customerId = await stripeCustomer(db, tenantId, keys, partyId);
  const si = await createSetupIntent(keys, { customerId, meta: { app: 'rent', tenantId, leaseId, partyId }, idempotencyKey: `rentsi:${tenantId}:${leaseId}:${randomBytes(8).toString('hex')}` });
  if (!si.client_secret) throw new OrgError('Stripe did not start the setup. Try again.', 'invalid');
  return { clientSecret: si.client_secret, publishableKey: keys.publishableKey, sandbox: keys.mode === 'sandbox' };
}

export async function tenantEnrollAutopay(db: Db, tenantId: string, partyId: string, input: z.input<typeof enrollSchema>) {
  const e = enrollSchema.parse(input);
  // With Stripe the saved bank account is read back from Stripe before anything is stored (outside the transaction: it is a network call).
  const g0 = await run(db, tenantId, (tx) => processorTx(tx, tenantId));
  let saved: { token: string; label: string } | null = null;
  if (g0?.provider === 'stripe') {
    if (!e.setupIntentId) throw new OrgError('Add your bank account first.', 'invalid');
    const s = await readSavedBank(g0.keys!, e.setupIntentId);
    const mine = await run(db, tenantId, async (tx) => (await tx.execute<{ customer_id: string }>(sql`select customer_id from property.stripe_customers where party_id = ${partyId}`))[0]?.customer_id);
    if (s.status !== 'succeeded' || !s.paymentMethod || !s.last4) throw new OrgError('Your bank account was not saved. Please try again.', 'invalid');
    if (s.customerId !== mine || s.meta.tenantId !== tenantId || s.meta.leaseId !== e.leaseId) throw new OrgError('That bank account does not belong to this lease.', 'forbidden');
    saved = { token: s.paymentMethod, label: `${s.bank ?? 'Bank'} ••••${s.last4}` };
  } else if (!e.accountLast4) throw new OrgError('Enter the last 4 digits of the account.', 'invalid');
  return run(db, tenantId, async (tx) => {
    const lease = await tenantLeaseTx(tx, partyId, e.leaseId);
    const block = await onlineBlockTx(tx, tenantId, lease, true);
    if (block) throw new OrgError(block, 'invalid');
    if (e.maxMinor < Number(lease.rent_minor)) throw new OrgError('The limit must cover at least one month of rent.', 'invalid');
    const g = (await processorTx(tx, tenantId))!;
    const label = saved?.label ?? `${g.provider === 'test' ? 'Test bank' : 'Bank'} ••••${e.accountLast4}`;
    const [b] = await tx.execute<{ name: string }>(sql`select name from public.tenants where id = ${tenantId}`);
    const consent = autopayConsentText(b!.name, e.day, e.maxMinor, label);
    // Stripe returns the saved bank account's id; the test processor makes a token up.
    const token = saved?.token ?? `${g.provider}_tok_${randomBytes(12).toString('hex')}`;
    const [row] = await tx.execute<{ id: string }>(sql`insert into property.autopay_enrollments
      (tenant_id, lease_id, party_id, day_of_month, max_minor, method_label, method_token, consent_text, consent_ip)
      values (${tenantId}, ${lease.id}, ${partyId}, ${e.day}, ${e.maxMinor}, ${label}, ${token}, ${consent}, ${e.ip ?? null})
      on conflict do nothing returning id`);
    if (!row) throw new OrgError('Autopay is already set up for this lease.', 'conflict');
    // A month already paid or past its day is not taken again this month.
    const t = await today(tx);
    if (Number(t.slice(8, 10)) >= e.day) await tx.execute(sql`update property.autopay_enrollments set last_period = ${t.slice(0, 7)} where id = ${row.id}`);
    await audit(tx, tenantId, { type: 'customer' }, { type: 'lease', id: lease.id }, 'autopay.enrolled', { day: e.day, maxMinor: e.maxMinor, by: `tenant:${partyId}` });
    return row.id;
  });
}

/** The tenant (partyId) or a team member (actor) stops autopay. */
export function cancelAutopay(db: Db, tenantId: string, who: { partyId: string } | { actor: Actor }, id: string) {
  return run(db, tenantId, async (tx) => {
    const by = 'partyId' in who ? `tenant:${who.partyId}` : member(who.actor);
    const r = await tx.execute<{ lease_id: string }>(sql`update property.autopay_enrollments set status = 'cancelled', cancelled_at = now(), cancelled_by = ${by}, updated_at = now()
      where id = ${id} and status <> 'cancelled' ${'partyId' in who ? sql`and party_id = ${who.partyId}` : sql``} returning lease_id`);
    if (!r[0]) throw new OrgError('Autopay not found.', 'not_found');
    await audit(tx, tenantId, 'actor' in who ? who.actor : { type: 'customer' }, { type: 'lease', id: r[0].lease_id }, 'autopay.cancelled', { by });
  });
}

/** A team member turns paused autopay back on (after a bounce has been dealt with). */
export function resumeAutopay(db: Db, tenantId: string, actor: Actor, id: string) {
  return run(db, tenantId, async (tx) => {
    member(actor);
    const [a] = await tx.execute<{ lease_id: string; certified_funds_only: boolean; property_id: string }>(sql`select a.lease_id, l.certified_funds_only, l.property_id
      from property.autopay_enrollments a join property.leases l on l.id = a.lease_id and l.tenant_id = a.tenant_id where a.id = ${id} and a.status = 'paused'`);
    if (!a) throw new OrgError('Only paused autopay can be turned back on.', 'invalid');
    if (a.certified_funds_only) throw new OrgError('Lift the certified-funds rule on the lease first.', 'invalid');
    await tx.execute(sql`update property.autopay_enrollments set status = 'active', paused_reason = null, updated_at = now() where id = ${id}`);
    await audit(tx, tenantId, actor, { type: 'lease', id: a.lease_id }, 'autopay.resumed');
  });
}

/**
 * The daily autopay run (worker, hourly-safe): on or after each enrolment's day, take what the lease
 * owes up to the tenant's limit, once a month. Nothing owed means nothing taken.
 */
export async function runAutopay(db: Db, tenantId: string) {
  const due = await run(db, tenantId, async (tx) => {
    const g = await processorTx(tx, tenantId);
    if (!g || !g.enabled) return [];
    const t = await today(tx);
    const period = t.slice(0, 7);
    const list = await tx.execute<{ id: string; lease_id: string; party_id: string; max_minor: string; property_id: string; certified_funds_only: boolean; owed: string; method_token: string }>(sql`
      select a.id, a.lease_id, a.party_id, a.max_minor::text, a.method_token, l.property_id, l.certified_funds_only,
        -- Only what is already due: a bill dated next month is not taken early (QA JG-07).
        (coalesce((select sum(amount_minor) from property.charges c where c.lease_id = l.id and c.due_on <= current_date), 0)
          - coalesce((select sum(x.amount_minor) from property.allocations x join property.charges c on c.id = x.charge_id and c.tenant_id = x.tenant_id
                      where c.lease_id = l.id and c.due_on <= current_date and x.reversed_at is null), 0)
          - coalesce((select sum(r.amount_minor) from property.payment_requests r where r.lease_id = l.id and r.status = 'pending' and r.receipt_id is null), 0))::text as owed
      from property.autopay_enrollments a join property.leases l on l.id = a.lease_id and l.tenant_id = a.tenant_id and l.status = 'active'
      where a.status = 'active' and a.day_of_month <= ${Number(t.slice(8, 10))} and (a.last_period is null or a.last_period < ${period})
      for update of a`);
    const out: { ref: string; leaseId: string; amount: number; fee: number; requestId: string; partyId: string; token: string; provider: Provider; keys: StripeKeys | null }[] = [];
    for (const a of Array.from(list)) {
      const block = await onlineBlockTx(tx, tenantId, a, true);
      if (block) {
        await tx.execute(sql`update property.autopay_enrollments set status = 'paused', paused_reason = ${block}, updated_at = now() where id = ${a.id}`);
        continue;
      }
      await tx.execute(sql`update property.autopay_enrollments set last_period = ${period}, updated_at = now() where id = ${a.id}`);
      const amount = Math.min(Number(a.owed), Number(a.max_minor));
      if (amount < 100) continue;
      const { payer, fee } = await feeTx(tx, a.property_id, amount);
      const ref = `ap_${randomBytes(12).toString('hex')}`;
      const [r] = await tx.execute<{ id: string }>(sql`insert into property.payment_requests (tenant_id, lease_id, party_id, provider, ref, amount_minor, fee_minor, fee_payer, autopay_id, period)
        values (${tenantId}, ${a.lease_id}, ${a.party_id}, ${g.provider}, ${ref}, ${amount}, ${fee}, ${payer}, ${a.id}, ${period}) on conflict do nothing returning id`);
      if (r) out.push({ ref, leaseId: a.lease_id, amount, fee, requestId: r.id, partyId: a.party_id, token: a.method_token, provider: g.provider, keys: g.keys });
    }
    return out;
  });
  // Stripe is asked to debit the saved bank account (its answer comes back as events); the test processor reports at once.
  for (const d of due) {
    if (d.provider === 'test') { await testDeliver(db, tenantId, { type: 'payment.pending', ref: d.ref, leaseId: d.leaseId, amountMinor: d.amount, currency: 'USD' }); continue; }
    try {
      const customerId = await stripeCustomer(db, tenantId, d.keys!, d.partyId);
      const pi = await createRentIntent(d.keys!, {
        methods: ['us_bank_account'], customerId, totalMinor: d.amount + d.fee, meta: rentMetadata({ tenantId, ref: d.ref, leaseId: d.leaseId, amountMinor: d.amount, feeMinor: d.fee }),
        description: 'Rent (autopay)', idempotencyKey: `rentpi:${tenantId}:${d.requestId}`, autopay: { paymentMethod: d.token },
      });
      await run(db, tenantId, (tx) => tx.execute(sql`update property.payment_requests set provider_ref = ${pi.id}, updated_at = now() where id = ${d.requestId}`));
      const event = intentEvent(pi, tenantId);
      if (event) await applyEvent(db, tenantId, 'stripe', event);
    } catch (e) {
      // The debit could not even be started (a closed account, a bad key): the request fails and autopay pauses for a person to look.
      const why = (e instanceof Error ? e.message : 'Stripe refused the debit.').slice(0, 300);
      await run(db, tenantId, async (tx) => {
        await tx.execute(sql`update property.payment_requests set status = 'failed', failure = ${why}, updated_at = now() where id = ${d.requestId} and status = 'started'`);
        await tx.execute(sql`update property.autopay_enrollments set status = 'paused', paused_reason = ${`The bank debit could not be started: ${why}`.slice(0, 300)}, updated_at = now() where lease_id = ${d.leaseId} and status = 'active'`);
        // Nobody is watching an autopay: tell the team and the tenant, before it turns into a late fee.
        const [x] = await tx.execute<{ name: string; property: string; property_id: string }>(sql`select c.display_name as name, p.name as property, p.id as property_id from property.leases l join property.properties p on p.id = l.property_id and p.tenant_id = l.tenant_id
          join public.customers c on c.id = l.tenant_party_id where l.id = ${d.leaseId}`);
        await notifyApproversTx(tx, tenantId, { type: 'prop_deadline', key: `autopay-failed:${d.requestId}`, path: '/rent/online', what: `Autopay did not work for ${x!.name} (${x!.property}, ${usdText(d.amount)}) and is paused: ${why}` });
        await notifyPartyTx(tx, tenantId, { type: 'prop_autopay_failed', partyId: d.partyId, key: `autopay-failed:${d.requestId}`, propertyId: x!.property_id, portal: 'tenant',
          fields: { 'payment.amount': usdText(d.amount), 'property.name': x!.property, 'balance.due': await balanceTextTx(tx, d.leaseId) } });
      });
    }
  }
  return due.length;
}

// --- staff view -------------------------------------------------------------------------------------

export function listOnlinePayments(db: Db, tenantId: string) {
  return run(db, tenantId, async (tx) => ({
    requests: Array.from(await tx.execute<{ id: string; tenant: string; property: string; amount: string; fee: string; status: string; at: string; autopay: boolean; provider: string }>(sql`
      select r.id, c.display_name as tenant, p.name as property, r.amount_minor::text as amount, r.fee_minor::text as fee, r.status, to_char(r.created_at, 'YYYY-MM-DD HH24:MI') as at,
        r.autopay_id is not null as autopay, r.provider
      from property.payment_requests r join property.leases l on l.id = r.lease_id and l.tenant_id = r.tenant_id
      join property.properties p on p.id = l.property_id and p.tenant_id = l.tenant_id
      join public.customers c on c.id = l.tenant_party_id and c.tenant_id = l.tenant_id
      where r.status <> 'started' or r.created_at > now() - interval '1 day' order by r.created_at desc limit 50`)),
    autopay: Array.from(await tx.execute<{ id: string; tenant: string; property: string; status: string; day: number; max: string; label: string; reason: string | null; consented: string; consent: string; leaseId: string; certified: boolean }>(sql`
      select a.id, c.display_name as tenant, p.name as property, a.status, a.day_of_month as day, a.max_minor::text as max, a.method_label as label, a.paused_reason as reason,
        to_char(a.consented_at, 'YYYY-MM-DD') as consented, a.consent_text as consent, a.lease_id as "leaseId", l.certified_funds_only as certified
      from property.autopay_enrollments a join property.leases l on l.id = a.lease_id and l.tenant_id = a.tenant_id
      join property.properties p on p.id = l.property_id and p.tenant_id = l.tenant_id
      join public.customers c on c.id = l.tenant_party_id and c.tenant_id = l.tenant_id
      where a.status <> 'cancelled' order by a.status, c.display_name`)),
    certified: Array.from(await tx.execute<{ leaseId: string; tenant: string; property: string; note: string | null }>(sql`
      select l.id as "leaseId", c.display_name as tenant, p.name as property, l.certified_funds_note as note
      from property.leases l join property.properties p on p.id = l.property_id and p.tenant_id = l.tenant_id
      join public.customers c on c.id = l.tenant_party_id and c.tenant_id = l.tenant_id
      where l.certified_funds_only and l.status = 'active' order by c.display_name`)),
  }));
}
