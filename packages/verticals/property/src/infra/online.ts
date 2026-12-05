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
import { audit, decryptSecret, encryptSecret, OrgError, type Actor, type Db, type Tx } from '@rental/db';
import { managementFee } from '../domain/money-rules';
import { P } from '../domain/settings';
import { settingTx } from './config';
import { appUrl, usdText } from './notices';
import { handleProcessorEvent, testProcessor, type ProcessorEvent } from './processor';
import { run, today } from './run';

const PROVIDERS = ['test'] as const;
type Provider = (typeof PROVIDERS)[number];
const context = (tenantId: string) => `property-gateway:${tenantId}`;
const member = (actor: Actor) => {
  if (actor.type !== 'user' || !actor.userId) throw new OrgError('A team member must do this.', 'forbidden');
  return actor.userId;
};

// --- the processor slot ---------------------------------------------------------------------------

export type GatewayState = { provider: Provider; enabled: boolean; webhookUrl: string; test: boolean } | null;

export function gatewayState(db: Db, tenantId: string): Promise<GatewayState> {
  return run(db, tenantId, async (tx) => {
    const [g] = await tx.execute<{ provider: Provider; enabled: boolean }>(sql`select provider, enabled from property.payment_gateways`);
    return g ? { provider: g.provider, enabled: g.enabled, webhookUrl: `${appUrl()}/api/property/webhooks/${g.provider}/${tenantId}`, test: g.provider === 'test' } : null;
  });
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

async function processorTx(tx: Tx, tenantId: string, provider?: string) {
  const [g] = await tx.execute<{ provider: Provider; enabled: boolean; secret_enc: string }>(sql`select provider, enabled, secret_enc from property.payment_gateways`);
  if (!g || (provider && g.provider !== provider)) return null;
  if (g.provider === 'test' && !testProcessorAllowed()) return null;
  return { ...g, processor: testProcessor(decryptSecret(g.secret_enc, undefined, context(tenantId))) };
}

/**
 * The processor's webhook. The signature is checked with the workspace's own secret before anything is
 * trusted; the event is then applied (safe to repeat) and the payment request follows the receipt.
 */
export async function receiveProcessorWebhook(db: Db, tenantId: string, provider: string, body: string, signature: string) {
  const g = await run(db, tenantId, (tx) => processorTx(tx, tenantId, provider));
  // Events for money that already moved are still recorded when online payments were switched off.
  if (!g) throw new OrgError('No processor connected.', 'not_found');
  const event = g.processor.readWebhook(body, signature);
  return applyEvent(db, tenantId, provider, event);
}

async function applyEvent(db: Db, tenantId: string, provider: string, event: ProcessorEvent) {
  const r = await handleProcessorEvent(db, tenantId, provider, event);
  await run(db, tenantId, (tx) => tx.execute(sql`update property.payment_requests set receipt_id = ${r.receiptId}, updated_at = now(),
    status = case ${r.status} when 'returned' then 'returned' when 'cleared' then 'settled' else 'pending' end
    where provider = ${provider} and ref = ${event.ref} and status not in ('returned', 'cancelled')`));
  return r;
}

/** The test processor posts its own webhook through the real path, signed with the real secret. */
async function testDeliver(db: Db, tenantId: string, event: ProcessorEvent) {
  const g = await run(db, tenantId, (tx) => processorTx(tx, tenantId, 'test'));
  if (!g) throw new OrgError('The test processor is not connected.', 'invalid');
  const body = JSON.stringify(event);
  return receiveProcessorWebhook(db, tenantId, 'test', body, g.processor.sign(body));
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
async function onlineBlockTx(tx: Tx, tenantId: string, lease: { property_id: string; certified_funds_only: boolean }, autopay = false) {
  const g = await processorTx(tx, tenantId);
  if (!g || !g.enabled) return 'Online payment is not available yet.';
  if (!(await settingTx(tx, P.onlinePayments, lease.property_id)) || !(await settingTx(tx, P.paymentMethods, lease.property_id)).includes('ach')) return 'Online payment is not offered for this home.';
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
    return { leases: out, autopay: Array.from(autopay), requests: Array.from(requests), test: g?.provider === 'test' };
  });
}

/** The tenant starts a payment; the checkout then takes the bank details. */
export function tenantStartPayment(db: Db, tenantId: string, partyId: string, input: { leaseId: string; amountMinor: number }) {
  return run(db, tenantId, async (tx) => {
    const lease = await tenantLeaseTx(tx, partyId, z.uuid().parse(input.leaseId));
    const block = await onlineBlockTx(tx, tenantId, lease);
    if (block) throw new OrgError(block, 'invalid');
    const amount = amountSchema.parse(input.amountMinor);
    const most = Math.max(Number(lease.owed), Number(lease.rent_minor));
    if (amount > most) throw new OrgError(`You can pay up to ${usdText(most)} online.`, 'invalid');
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
    return { id: r.id, amount: Number(r.amount_minor), fee: Number(r.fee_minor), status: r.status, test: r.provider === 'test', property: r.property };
  });
}

const last4 = z.string().trim().regex(/^\d{4}$/, 'Enter the last 4 digits of the account.');

/** Test checkout: the tenant "authorises" the debit; the test processor reports it as on its way. */
export async function tenantSubmitTestCheckout(db: Db, tenantId: string, partyId: string, requestId: string, input: { accountLast4: string; agree: boolean }) {
  last4.parse(input.accountLast4);
  if (!input.agree) throw new OrgError('Tick the box to authorise the payment.', 'invalid');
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

export function tenantCancelPayment(db: Db, tenantId: string, partyId: string, requestId: string) {
  return run(db, tenantId, async (tx) => {
    const r = await tx.execute(sql`update property.payment_requests set status = 'cancelled', updated_at = now() where id = ${requestId} and party_id = ${partyId} and status = 'started' returning id`);
    if (!r.length) throw new OrgError('That payment can no longer be cancelled.', 'invalid');
  });
}

// --- autopay ---------------------------------------------------------------------------------------

/** The words the tenant agrees to. Stored with the enrolment exactly as shown. */
export function autopayConsentText(business: string, day: number, maxMinor: number, label: string) {
  return `I authorise ${business} to debit my bank account (${label}) on day ${day} of each month for the rent and charges then due on my lease, `
    + `up to ${usdText(maxMinor)} each month, until I cancel autopay in my portal. I can cancel at any time; a cancellation `
    + `made at least 3 business days before the debit day stops that month's payment.`;
}

const enrollSchema = z.object({
  leaseId: z.uuid(),
  day: z.number().int().min(1, 'Pick a day from 1 to 28.').max(28, 'Pick a day from 1 to 28.'),
  maxMinor: amountSchema,
  accountLast4: last4,
  agree: z.literal(true, { error: 'Tick the box to agree to autopay.' }),
  ip: z.string().max(100).nullish(),
});

export function tenantEnrollAutopay(db: Db, tenantId: string, partyId: string, input: z.input<typeof enrollSchema>) {
  const e = enrollSchema.parse(input);
  return run(db, tenantId, async (tx) => {
    const lease = await tenantLeaseTx(tx, partyId, e.leaseId);
    const block = await onlineBlockTx(tx, tenantId, lease, true);
    if (block) throw new OrgError(block, 'invalid');
    if (e.maxMinor < Number(lease.rent_minor)) throw new OrgError('The limit must cover at least one month of rent.', 'invalid');
    const g = (await processorTx(tx, tenantId))!;
    const label = `${g.provider === 'test' ? 'Test bank' : 'Bank'} ••••${e.accountLast4}`;
    const [b] = await tx.execute<{ name: string }>(sql`select name from public.tenants where id = ${tenantId}`);
    const consent = autopayConsentText(b!.name, e.day, e.maxMinor, label);
    // A real processor returns a token for the saved bank account; the test one makes one up.
    const token = `${g.provider}_tok_${randomBytes(12).toString('hex')}`;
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
    const list = await tx.execute<{ id: string; lease_id: string; party_id: string; max_minor: string; property_id: string; certified_funds_only: boolean; owed: string }>(sql`
      select a.id, a.lease_id, a.party_id, a.max_minor::text, l.property_id, l.certified_funds_only,
        -- Only what is already due: a bill dated next month is not taken early (QA JG-07).
        (coalesce((select sum(amount_minor) from property.charges c where c.lease_id = l.id and c.due_on <= current_date), 0)
          - coalesce((select sum(x.amount_minor) from property.allocations x join property.charges c on c.id = x.charge_id and c.tenant_id = x.tenant_id
                      where c.lease_id = l.id and c.due_on <= current_date and x.reversed_at is null), 0)
          - coalesce((select sum(r.amount_minor) from property.payment_requests r where r.lease_id = l.id and r.status = 'pending' and r.receipt_id is null), 0))::text as owed
      from property.autopay_enrollments a join property.leases l on l.id = a.lease_id and l.tenant_id = a.tenant_id and l.status = 'active'
      where a.status = 'active' and a.day_of_month <= ${Number(t.slice(8, 10))} and (a.last_period is null or a.last_period < ${period})
      for update of a`);
    const out: { ref: string; leaseId: string; amount: number }[] = [];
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
      if (r) out.push({ ref, leaseId: a.lease_id, amount });
    }
    return out;
  });
  // A real processor is asked to debit the saved account here; the test one reports it at once.
  for (const d of due) await testDeliver(db, tenantId, { type: 'payment.pending', ref: d.ref, leaseId: d.leaseId, amountMinor: d.amount, currency: 'USD' });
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
