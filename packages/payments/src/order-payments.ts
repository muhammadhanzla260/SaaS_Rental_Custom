/**
 * Payments on the shared order header (C3), for any vertical, through the gateway port.
 *
 * A card payment is written as `pending` first (one row per idempotency key, so a double click or a
 * retry reuses it), then the gateway is called outside any transaction, then the result is applied.
 * Applying a result only moves a payment forward (pending → authorized/succeeded/failed), so a result
 * that arrives twice (the browser and a webhook, or a replayed webhook) posts to the ledger once.
 *
 * Cash and bank transfers have no gateway: they are recorded as received in one transaction.
 * Every money movement posts to the ledger and every amount received gets a receipt.
 */
import { and, eq, lte, sql } from 'drizzle-orm';
import { PaymentReceived, schema, withTenant, type Db, type Tx, type VerticalScope } from '@rental/db';
import { appendEvent, audit, issueDocument, OrgError, postLedger, recordWebhook, markWebhook, releaseWebhook, paymentTenant, type Actor } from '@rental/platform';
import { GatewayError, type GatewayResult, type WebhookEvent } from './port';
import { testGatewayAllowed } from './test-gateway';
import { completeTestThreeDs, gatewayById } from './test-gateway';

type LedgerAccount = schema.LedgerAccount;
type Payment = typeof schema.gatewayPayments.$inferSelect;
type Purpose = schema.PaymentPurpose;
type Scope = { verticals: VerticalScope };

const PURPOSE_LABEL: Record<Purpose, string> = {
  rental: 'Rental payment', deposit: 'Security deposit', extension: 'Extension', damage: 'Damage', tolls: 'Tolls', fines: 'Traffic fines', fees: 'Fees', other: 'Payment',
};

const cashAccount = (method: schema.PaymentMethod): LedgerAccount => (method === 'cash' ? 'cash:till' : method === 'bank_transfer' ? 'cash:bank' : 'cash:gateway');
const creditAccount = (purpose: Purpose): LedgerAccount => (purpose === 'deposit' ? 'liability:deposit' : 'receivable:customer');

async function orderHeader(tx: Tx, orderId: string) {
  const [o] = await tx
    .select({ id: schema.orders.id, number: schema.orders.number, currency: schema.orders.currency, customerId: schema.orders.customerId })
    .from(schema.orders).where(eq(schema.orders.id, orderId)).limit(1);
  if (!o) throw new OrgError('Booking not found.', 'not_found');
  return o as typeof o & { currency: string };
}

async function buyerOf(tx: Tx, customerId: string) {
  const [c] = await tx.select().from(schema.customers).where(eq(schema.customers.id, customerId)).limit(1);
  const name = c ? [c.firstName, c.lastName].filter(Boolean).join(' ') || c.companyName || 'Customer' : 'Customer';
  return { name, legalName: c?.companyName ?? null, taxId: (c as { taxId?: string | null } | undefined)?.taxId ?? null, email: c?.email ?? null, phone: c?.phone ?? null, address: null };
}

/** Serialise money changes on one order: every payment, capture-and-apply and deposit apply takes this first. */
async function lockOrder(tx: Tx, orderId: string) {
  await tx.select({ id: schema.orders.id }).from(schema.orders).where(eq(schema.orders.id, orderId)).for('update').limit(1);
}

async function lockPayment(tx: Tx, id: string): Promise<Payment> {
  const [p] = await tx.select().from(schema.gatewayPayments).where(eq(schema.gatewayPayments.id, id)).for('update').limit(1);
  if (!p) throw new OrgError('Payment not found.', 'not_found');
  return p;
}

/** Money arrived (a charge succeeded, a hold was captured, cash was counted): post it and give a receipt. */
async function received(tx: Tx, tenantId: string, actor: Actor, p: Payment, amount: number, memo: string) {
  await postLedger(tx, tenantId, {
    orderId: p.orderId, currency: p.currency, memo, source: { type: 'payment', id: p.id },
    lines: [{ account: cashAccount(p.method), debit: amount }, { account: creditAccount(p.purpose), credit: amount }],
  });
  const o = await orderHeader(tx, p.orderId);
  const doc = await issueDocument(tx, tenantId, actor, {
    kind: 'receipt', orderId: p.orderId, currency: p.currency, buyer: await buyerOf(tx, o.customerId), paymentId: p.id, taxRateBp: 0, pricesIncludeTax: false,
    lines: [{ code: p.purpose, label: `${PURPOSE_LABEL[p.purpose]} · ${o.number}${p.cardLast4 ? ` · ${p.cardBrand ?? 'card'} •••• ${p.cardLast4}` : p.method === 'cash' ? ' · cash' : p.method === 'bank_transfer' ? ' · bank transfer' : ''}`, quantity: 1, unit: null, amount, taxable: false }],
  });
  if (!p.receiptNumber) await tx.update(schema.gatewayPayments).set({ receiptNumber: doc.number }).where(eq(schema.gatewayPayments.id, p.id));
  // Tell the rest of the system (booking emails, live screens); same transaction, so it is sent exactly when the money is recorded.
  await appendEvent(tx, tenantId, PaymentReceived, {
    key: `payment:${p.id}`,
    actor: { kind: actor.type === 'ai' ? 'agent' : actor.type === 'customer' ? 'customer' : actor.type === 'user' ? 'user' : 'system', id: actor.userId ?? null },
    payload: { paymentId: p.id, orderId: p.orderId, amount, currency: p.currency, purpose: p.purpose, method: p.method, card: p.cardLast4 ? `${p.cardBrand ?? 'card'} ${p.cardLast4}` : null, receiptNumber: doc.number },
  });
  return doc;
}

/** Move a payment forward with a gateway result. Never moves backwards; a repeat is a no-op. */
async function applyResult(tx: Tx, tenantId: string, actor: Actor, p: Payment, r: GatewayResult): Promise<Payment> {
  if (p.status !== 'pending' && p.status !== 'requires_action') return p;
  const card = r.card ? { cardBrand: r.card.brand, cardLast4: r.card.last4, cardCountry: r.card.country } : {};
  const base = { gatewayRef: r.gatewayRef, threeDs: r.threeDs ?? p.threeDs, updatedAt: new Date(), ...card };
  let status: schema.GatewayPaymentStatus;
  let captured = 0;
  if (r.status === 'declined') status = 'failed';
  else if (r.status === 'requires_action' || r.status === 'pending') status = r.status;
  else if (r.status === 'authorized') status = 'authorized';
  else {
    status = 'succeeded';
    captured = r.captured || p.amount;
  }
  const holdDays = status === 'authorized' ? gatewayById(p.gateway).capabilities.maxHoldDays : 0;
  const [next] = await tx
    .update(schema.gatewayPayments)
    .set({ ...base, status, captured, failureReason: status === 'failed' ? (r.declineReason ?? 'Declined') : null, holdExpiresAt: status === 'authorized' ? new Date(Date.now() + holdDays * 86_400_000) : null })
    .where(eq(schema.gatewayPayments.id, p.id))
    .returning();
  if (status === 'succeeded') next!.receiptNumber = (await received(tx, tenantId, actor, next!, captured, `${PURPOSE_LABEL[p.purpose]} by ${p.method}`)).number;
  if (status === 'succeeded' || status === 'authorized' || status === 'failed') {
    await audit(tx, tenantId, actor, { type: 'payment', id: p.id }, `payment.${status}`, { amount: p.amount, currency: p.currency, purpose: p.purpose, kind: p.kind, reason: next!.failureReason });
  }
  return next!;
}

export type TakePaymentInput = {
  orderId: string;
  purpose: Purpose;
  method: 'card' | 'cash' | 'bank_transfer';
  /** charge = take the money now; hold = authorise only (deposits). */
  kind: schema.PaymentKind;
  amount: number;
  /** Card token from the gateway's hosted fields (card only). */
  source?: string;
  idempotencyKey: string;
  gateway?: string;
  /** Deposits: the earliest day it may be released. */
  releaseAfter?: string | null;
  /**
   * Runs inside the transaction that creates the payment, after the order row is locked, so parallel
   * payments on one order see each other (e.g. refuse to take more than is left to pay).
   */
  guard?: (tx: Tx) => Promise<void>;
};

export type TakePaymentResult = { payment: Payment; actionUrl: string | null };

/** Take a payment against an order (card through the gateway, or cash / bank transfer as received). */
export async function takePayment(db: Db, tenantId: string, actor: Actor, input: TakePaymentInput, scope: Scope): Promise<TakePaymentResult> {
  if (!Number.isSafeInteger(input.amount) || input.amount <= 0) throw new OrgError('Enter an amount above zero.', 'invalid');
  if (input.method !== 'card' && input.kind === 'hold') throw new OrgError('Only a card can be held.', 'invalid');
  if (input.method === 'card' && !input.source) throw new OrgError('Card details are missing.', 'invalid');
  const gatewayId = input.method === 'card' ? (input.gateway ?? 'test') : 'manual';
  const gw = input.method === 'card' ? gatewayById(gatewayId) : null;
  if (gw && input.kind === 'hold' && !gw.capabilities.holds) throw new OrgError('This gateway cannot hold a card; charge and refund the deposit instead.', 'invalid');

  // 1. One row per idempotency key.
  const { payment, fresh, number } = await withTenant(db, tenantId, async (tx) => {
    const o = await orderHeader(tx, input.orderId);
    if (gw && !gw.capabilities.currencies.includes(o.currency)) throw new OrgError(`This gateway does not take ${o.currency}.`, 'invalid');
    await lockOrder(tx, input.orderId);
    const [existing] = await tx.select().from(schema.gatewayPayments).where(eq(schema.gatewayPayments.idempotencyKey, input.idempotencyKey)).limit(1);
    if (existing) {
      if (existing.orderId !== input.orderId || existing.amount !== input.amount) throw new OrgError('This payment was already started with different details. Refresh and try again.', 'conflict');
      return { payment: existing, fresh: false, number: o.number };
    }
    if (input.guard) await input.guard(tx);
    const [row] = await tx
      .insert(schema.gatewayPayments)
      .values({
        tenantId, orderId: input.orderId, gateway: gatewayId, purpose: input.purpose, method: input.method, kind: input.kind, amount: input.amount, currency: o.currency,
        idempotencyKey: input.idempotencyKey, releaseAfter: input.releaseAfter ?? null, createdByUserId: actor.userId ?? null,
      })
      .returning();
    if (!gw) return { payment: await applyResult(tx, tenantId, actor, row!, { status: 'succeeded', gatewayRef: `manual_${row!.id}`, authorized: input.amount, captured: input.amount }), fresh: false, number: o.number };
    return { payment: row!, fresh: true, number: o.number };
  }, scope);
  if (!gw || (!fresh && payment.status !== 'pending')) return { payment, actionUrl: null };

  // 2. The gateway, outside any transaction (it is idempotent on the same key).
  let result: GatewayResult;
  try {
    result = await gw.authorize({ amount: input.amount, currency: payment.currency, capture: input.kind === 'charge', source: input.source!, reference: `${number}:${payment.id}`, idempotencyKey: input.idempotencyKey, description: `${PURPOSE_LABEL[input.purpose]} ${number}` });
  } catch (e) {
    const msg = e instanceof GatewayError ? e.message : 'The payment service did not answer. Nothing was charged; try again.';
    await withTenant(db, tenantId, async (tx) => {
      await tx.update(schema.gatewayPayments).set({ status: 'failed', failureReason: msg, updatedAt: new Date() }).where(and(eq(schema.gatewayPayments.id, payment.id), eq(schema.gatewayPayments.status, 'pending')));
    }, scope);
    throw new OrgError(msg, 'invalid');
  }

  // 3. Apply what the gateway said.
  const next = await withTenant(db, tenantId, async (tx) => applyResult(tx, tenantId, actor, await lockPayment(tx, payment.id), result), scope);
  return { payment: next, actionUrl: result.status === 'requires_action' ? (result.actionUrl ?? null) : null };
}

/** Test mode: finish a 3-D Secure challenge (a real gateway reports this by webhook or redirect). */
export async function finishTestThreeDs(db: Db, tenantId: string, actor: Actor, paymentId: string, pass: boolean, scope: Scope) {
  return withTenant(db, tenantId, async (tx) => {
    const p = await lockPayment(tx, paymentId);
    if (p.gateway !== 'test' || p.status !== 'requires_action' || !p.gatewayRef || !testGatewayAllowed()) throw new OrgError('No test challenge waiting for this payment.', 'invalid');
    return applyResult(tx, tenantId, actor, p, completeTestThreeDs(p.gatewayRef, pass));
  }, scope);
}

/** Capture part or all of a card hold (a deposit kept for damage, or an authorise-then-capture charge). */
export async function capturePayment(db: Db, tenantId: string, actor: Actor, paymentId: string, amount: number, scope: Scope) {
  const p = await withTenant(db, tenantId, (tx) => lockPayment(tx, paymentId), scope);
  if (p.status !== 'authorized' || !p.gatewayRef) throw new OrgError('Only an open card hold can be captured.', 'invalid');
  if (p.holdExpiresAt && p.holdExpiresAt.getTime() <= Date.now()) throw new OrgError('This card hold has lapsed at the bank, so it can no longer be captured. Take a new deposit or charge the card.', 'invalid');
  if (!Number.isSafeInteger(amount) || amount <= 0 || amount > p.amount) throw new OrgError('Capture between 1 and the held amount.', 'invalid');
  const r = await gatewayById(p.gateway).capture(p.gatewayRef, amount, `capture:${p.id}`);
  return withTenant(db, tenantId, async (tx) => {
    const cur = await lockPayment(tx, paymentId);
    if (cur.status !== 'authorized') return cur;
    const [next] = await tx.update(schema.gatewayPayments).set({ status: 'succeeded', captured: r.captured, holdExpiresAt: null, updatedAt: new Date() }).where(eq(schema.gatewayPayments.id, p.id)).returning();
    next!.receiptNumber = (await received(tx, tenantId, actor, next!, r.captured, `${PURPOSE_LABEL[p.purpose]} captured from card hold`)).number;
    await audit(tx, tenantId, actor, { type: 'payment', id: p.id }, 'payment.captured', { amount: r.captured, held: p.amount });
    return next!;
  }, scope);
}

/** Release a card hold without taking anything. Moves no money, so nothing posts. */
export async function voidPayment(db: Db, tenantId: string, actor: Actor, paymentId: string, scope: Scope) {
  const p = await withTenant(db, tenantId, (tx) => lockPayment(tx, paymentId), scope);
  if (p.status !== 'authorized' || !p.gatewayRef) throw new OrgError('Only an open card hold can be released.', 'invalid');
  await gatewayById(p.gateway).void(p.gatewayRef, `void:${p.id}`);
  return withTenant(db, tenantId, async (tx) => {
    const [next] = await tx.update(schema.gatewayPayments).set({ status: 'voided', holdExpiresAt: null, updatedAt: new Date() }).where(and(eq(schema.gatewayPayments.id, p.id), eq(schema.gatewayPayments.status, 'authorized'))).returning();
    await audit(tx, tenantId, actor, { type: 'payment', id: p.id }, 'payment.voided', { amount: p.amount });
    return next ?? (await lockPayment(tx, paymentId));
  }, scope);
}

/** Refund part or all of what a payment captured (card back to the card; cash and transfers recorded as paid out). */
export async function refundPayment(db: Db, tenantId: string, actor: Actor, input: { paymentId: string; amount: number; reason: string; idempotencyKey: string }, scope: Scope) {
  const p = await withTenant(db, tenantId, (tx) => lockPayment(tx, input.paymentId), scope);
  if (!['succeeded', 'partially_refunded'].includes(p.status)) throw new OrgError('Only a completed payment can be refunded.', 'invalid');
  if (!Number.isSafeInteger(input.amount) || input.amount <= 0 || input.amount > p.captured - p.refunded - p.applied) throw new OrgError('Refund between 1 and what is left on the payment.', 'invalid');
  if (!input.reason.trim()) throw new OrgError('Say why you are refunding.', 'invalid');
  const prior = await withTenant(db, tenantId, async (tx) => (await tx.select().from(schema.gatewayRefunds).where(eq(schema.gatewayRefunds.idempotencyKey, input.idempotencyKey)).limit(1))[0], scope);
  // The same key is the same refund only if it is for the same payment and amount (QA JG-18).
  if (prior) {
    if (prior.paymentId !== p.id || prior.amount !== input.amount) throw new OrgError('This refund was already started with different details. Refresh and try again.', 'conflict');
    return { refund: prior, payment: p };
  }
  const gw = p.method === 'card' && p.gatewayRef ? await gatewayById(p.gateway).refund(p.gatewayRef, input.amount, input.idempotencyKey) : null;
  return withTenant(db, tenantId, async (tx) => {
    const cur = await lockPayment(tx, p.id);
    const again = (await tx.select().from(schema.gatewayRefunds).where(eq(schema.gatewayRefunds.idempotencyKey, input.idempotencyKey)).limit(1))[0];
    if (again) {
      if (again.paymentId !== cur.id || again.amount !== input.amount) throw new OrgError('This refund was already started with different details. Refresh and try again.', 'conflict');
      return { refund: again, payment: cur };
    }
    return recordRefund(tx, tenantId, actor, cur, input.amount, input.reason.trim(), gw?.refundRef ?? null, input.idempotencyKey);
  }, scope);
}

async function recordRefund(tx: Tx, tenantId: string, actor: Actor, p: Payment, amount: number, reason: string, ref: string | null, key: string) {
  if (amount > p.captured - p.refunded - p.applied) throw new OrgError('Refund exceeds what is left on the payment.', 'invalid');
  const [refund] = await tx.insert(schema.gatewayRefunds).values({ tenantId, paymentId: p.id, amount, currency: p.currency, reason: reason.slice(0, 300), gatewayRefundRef: ref, idempotencyKey: key, createdByUserId: actor.userId ?? null }).returning();
  const refunded = p.refunded + amount;
  const [next] = await tx.update(schema.gatewayPayments).set({ refunded, status: refunded === p.captured ? 'refunded' : 'partially_refunded', updatedAt: new Date() }).where(eq(schema.gatewayPayments.id, p.id)).returning();
  await postLedger(tx, tenantId, {
    orderId: p.orderId, currency: p.currency, memo: `Refund · ${PURPOSE_LABEL[p.purpose]} · ${reason.slice(0, 120)}`, source: { type: 'refund', id: refund!.id },
    lines: [{ account: creditAccount(p.purpose), debit: amount }, { account: cashAccount(p.method), credit: amount }],
  });
  await audit(tx, tenantId, actor, { type: 'payment', id: p.id }, 'payment.refunded', { amount, reason, currency: p.currency });
  return { refund: refund!, payment: next! };
}

export async function orderPayments(db: Db, tenantId: string, orderId: string, scope: Scope) {
  return withTenant(db, tenantId, (tx) => tx.select().from(schema.gatewayPayments).where(eq(schema.gatewayPayments.orderId, orderId)).orderBy(schema.gatewayPayments.createdAt), scope);
}

/** Totals for the booking page: what was paid, refunded and is held on cards. */
/**
 * Apply part of a captured deposit to what the customer owes (return charges). The money stays: it moves
 * from the deposit liability to the customer's balance, with a receipt. Nothing is refunded or charged.
 */
export async function applyDeposit(db: Db, tenantId: string, actor: Actor, paymentId: string, amount: number, scope: Scope, cap?: (tx: Tx) => Promise<number>) {
  return withTenant(db, tenantId, async (tx) => {
    // Order first, then the payment: the same lock order as every other money path (no deadlocks).
    const [first] = await tx.select({ orderId: schema.gatewayPayments.orderId }).from(schema.gatewayPayments).where(eq(schema.gatewayPayments.id, paymentId)).limit(1);
    if (!first) throw new OrgError('Payment not found.', 'not_found');
    await lockOrder(tx, first.orderId);
    const p = await lockPayment(tx, paymentId);
    if (p.purpose !== 'deposit') throw new OrgError('Only a deposit can be applied.', 'invalid');
    // Re-read what is owed under the order lock: parallel applies must not pay the same balance twice.
    if (cap) {
      const owed = await cap(tx);
      if (owed <= 0) throw new OrgError('Nothing is owed on this booking.', 'invalid');
      amount = Math.min(amount, owed);
    }
    const left = p.captured - p.refunded - p.applied;
    if (!Number.isSafeInteger(amount) || amount <= 0 || amount > left) throw new OrgError(`Apply between 1 and what is left of the deposit (${left}).`, 'invalid');
    const [next] = await tx.update(schema.gatewayPayments).set({ applied: p.applied + amount, updatedAt: new Date() }).where(eq(schema.gatewayPayments.id, p.id)).returning();
    await postLedger(tx, tenantId, {
      orderId: p.orderId, currency: p.currency, memo: 'Paid from the security deposit', source: { type: 'deposit_applied', id: p.id },
      lines: [{ account: 'liability:deposit', debit: amount }, { account: 'receivable:customer', credit: amount }],
    });
    const o = await orderHeader(tx, p.orderId);
    const doc = await issueDocument(tx, tenantId, actor, {
      kind: 'receipt', orderId: p.orderId, currency: p.currency, buyer: await buyerOf(tx, o.customerId), paymentId: p.id, taxRateBp: 0, pricesIncludeTax: false,
      lines: [{ code: 'deposit_applied', label: `Paid from the security deposit · ${o.number}`, quantity: 1, unit: null, amount, taxable: false }],
    });
    await appendEvent(tx, tenantId, PaymentReceived, {
      key: `payment:${p.id}:applied:${next!.applied}`,
      actor: { kind: actor.type === 'ai' ? 'agent' : actor.type === 'user' ? 'user' : 'system', id: actor.userId ?? null },
      payload: { paymentId: p.id, orderId: p.orderId, amount, currency: p.currency, purpose: 'rental', method: 'deposit', card: null, receiptNumber: doc.number },
    });
    await audit(tx, tenantId, actor, { type: 'payment', id: p.id }, 'payment.deposit_applied', { amount, receipt: doc.number });
    return { payment: next!, receiptNumber: doc.number, amount };
  }, scope);
}

export function paymentSummary(pays: Payment[]) {
  const live = (p: Payment) => p.captured - p.refunded - p.applied;
  return {
    paid: pays.filter((p) => p.purpose !== 'deposit').reduce((s, p) => s + live(p), 0) + pays.reduce((s, p) => s + p.applied, 0),
    depositCharged: pays.filter((p) => p.purpose === 'deposit').reduce((s, p) => s + live(p), 0),
    // A hold past its expiry no longer secures anything, even before the worker marks it (QA JG-11).
    depositHeld: pays.filter((p) => p.purpose === 'deposit' && p.status === 'authorized' && !(p.holdExpiresAt && p.holdExpiresAt.getTime() <= Date.now())).reduce((s, p) => s + p.amount, 0),
    refunded: pays.reduce((s, p) => s + p.refunded, 0),
  };
}

const SYSTEM: Actor = { type: 'system' };

/**
 * A gateway webhook: verify, store once, apply. A replay (same event id) is recognised and changes
 * nothing; a second event that repeats a result already applied changes nothing either.
 */
export async function handleWebhook(db: Db, provider: string, rawBody: string, headers: Record<string, string | undefined>, secret: string, now = new Date()) {
  const gw = gatewayById(provider);
  const e: WebhookEvent = gw.parseWebhook(rawBody, headers, secret, now);
  const first = await recordWebhook(db, provider, e.id, e);
  if (!first) return { duplicate: true as const, result: 'already processed' };
  try {
    return await processWebhook(db, provider, e);
  } catch (err) {
    // Not processed: the gateway retries (we answer 500) and the retry processes it (QA JG-03).
    await releaseWebhook(db, provider, e.id).catch(() => {});
    throw err;
  }
}

async function processWebhook(db: Db, provider: string, e: WebhookEvent) {
  const tenantId = await paymentTenant(db, provider, e.gatewayRef);
  if (!tenantId) {
    await markWebhook(db, provider, e.id, null, 'unknown payment');
    return { duplicate: false as const, result: 'unknown payment' };
  }
  const result = await withTenant(db, tenantId, async (tx) => {
    const [p] = await tx.select().from(schema.gatewayPayments).where(and(eq(schema.gatewayPayments.gateway, provider), eq(schema.gatewayPayments.gatewayRef, e.gatewayRef))).for('update').limit(1);
    if (!p) return 'unknown payment';
    switch (e.type) {
      case 'payment.succeeded': {
        const next = await applyResult(tx, tenantId, SYSTEM, p, { status: p.kind === 'hold' ? 'authorized' : 'succeeded', gatewayRef: e.gatewayRef, authorized: e.amount ?? p.amount, captured: p.kind === 'hold' ? 0 : (e.amount ?? p.amount) });
        return next.status === p.status ? `no change (${p.status})` : `now ${next.status}`;
      }
      case 'payment.failed': {
        const next = await applyResult(tx, tenantId, SYSTEM, p, { status: 'declined', gatewayRef: e.gatewayRef, authorized: 0, captured: 0, declineReason: 'Declined by the bank' });
        return next.status === p.status ? `no change (${p.status})` : `now ${next.status}`;
      }
      case 'payment.voided':
        if (p.status !== 'authorized') return `no change (${p.status})`;
        await tx.update(schema.gatewayPayments).set({ status: 'voided', holdExpiresAt: null, updatedAt: new Date() }).where(eq(schema.gatewayPayments.id, p.id));
        await audit(tx, tenantId, SYSTEM, { type: 'payment', id: p.id }, 'payment.voided', { via: 'webhook' });
        return 'now voided';
      case 'payment.refunded': {
        // Refunds made in the gateway's own dashboard: record what we have not seen yet.
        const [{ total }] = (await tx.execute(sql`select coalesce(sum(amount), 0)::bigint as total from gateway_refunds where payment_id = ${p.id}::uuid`)) as unknown as [{ total: string }];
        const missing = (e.amount ?? 0) - Number(total);
        if (missing <= 0) return 'no change (refund already recorded)';
        await recordRefund(tx, tenantId, SYSTEM, p, missing, 'Refunded in the payment gateway', null, `webhook:${e.id}`);
        return `refund of ${missing} recorded`;
      }
      case 'payment.disputed':
        await audit(tx, tenantId, SYSTEM, { type: 'payment', id: p.id }, 'payment.disputed', { amount: e.amount });
        return 'dispute noted';
      default:
        return `ignored ${e.type}`;
    }
  }, { verticals: 'all' });
  await markWebhook(db, provider, e.id, tenantId, result);
  return { duplicate: false as const, result };
}

/**
 * Give up a card attempt that never finished (3-D Secure left open, page reloaded): nothing was captured,
 * so nothing posts. It stops counting as "in flight" and the booking can be paid again (QA AM-10).
 */
export async function abandonPayment(db: Db, tenantId: string, actor: Actor, paymentId: string, reason: string, scope: Scope) {
  return withTenant(db, tenantId, async (tx) => {
    const p = await lockPayment(tx, paymentId);
    if (!['pending', 'requires_action'].includes(p.status)) throw new OrgError('Only an unfinished card attempt can be cancelled.', 'invalid');
    const [next] = await tx.update(schema.gatewayPayments).set({ status: 'failed', failureReason: reason.slice(0, 200), updatedAt: new Date() }).where(eq(schema.gatewayPayments.id, p.id)).returning();
    await audit(tx, tenantId, actor, { type: 'payment', id: p.id }, 'payment.abandoned', { amount: p.amount, reason });
    return next!;
  }, scope);
}

/**
 * Card holds the bank has let lapse (past hold_expires_at): marked voided with the reason, so the booking
 * shows the deposit as not secured and staff take a new one (QA JG-11). A per-workspace worker job.
 */
export async function expireLapsedHolds(db: Db, tenantId: string, scope: Scope, now = new Date()) {
  return withTenant(db, tenantId, async (tx) => {
    const lapsed = await tx.update(schema.gatewayPayments)
      .set({ status: 'voided', failureReason: 'The card hold lapsed at the bank', holdExpiresAt: null, updatedAt: now })
      .where(and(eq(schema.gatewayPayments.status, 'authorized'), lte(schema.gatewayPayments.holdExpiresAt, now)))
      .returning({ id: schema.gatewayPayments.id, amount: schema.gatewayPayments.amount });
    for (const p of lapsed) await audit(tx, tenantId, SYSTEM, { type: 'payment', id: p.id }, 'payment.hold_lapsed', { amount: p.amount });
    return lapsed.length;
  }, scope);
}
