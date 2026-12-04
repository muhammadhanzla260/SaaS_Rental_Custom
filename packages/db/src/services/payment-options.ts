/**
 * Payment methods the owner offers, and the promises customers leave when they pick a manual one
 * (payment plan, release 1). Cards are not here: they come from a connected provider.
 */
import { and, asc, eq, isNull, or, sql } from 'drizzle-orm';
import { kindInfo, PAYMENT_PRESETS, paymentOptionSchema, toCents, type PaymentOptionInput, type PaymentPresetKey } from '@rental/core';
import { withTenant, type Db, type Tx } from '../client';
import { OrgError } from './errors';
import { paymentOptions, paymentPromises, orders, type PaymentOptionRow } from '../schema';
import { audit, type Actor } from './audit';

export type PaymentOptionView = Omit<PaymentOptionRow, 'createdAt' | 'updatedAt'>;

const view = (r: PaymentOptionRow): PaymentOptionView => {
  const { createdAt: _c, updatedAt: _u, ...rest } = r;
  return rest;
};

/** Every method the owner has set up, in the order customers see them. */
export function listPaymentOptions(db: Db, tenantId: string) {
  return withTenant(db, tenantId, async (tx) =>
    (await tx.select().from(paymentOptions).orderBy(asc(paymentOptions.sortOrder), asc(paymentOptions.createdAt))).map(view));
}

export async function savePaymentOption(db: Db, tenantId: string, actor: Actor, raw: PaymentOptionInput) {
  const v = paymentOptionSchema.parse(raw);
  return withTenant(db, tenantId, async (tx) => {
    const values = {
      kind: v.kind, label: v.label, instructions: v.instructions ?? null, enabled: v.enabled, locationId: v.locationId, appliesTo: v.appliesTo,
      minCents: v.minAmount !== undefined ? toCents(v.minAmount) : null, maxCents: v.maxAmount !== undefined ? toCents(v.maxAmount) : null,
    };
    if (v.id) {
      const [row] = await tx.update(paymentOptions).set(values).where(and(eq(paymentOptions.tenantId, tenantId), eq(paymentOptions.id, v.id))).returning();
      if (!row) throw new OrgError('That payment method no longer exists.', 'not_found');
      await audit(tx, tenantId, actor, { type: 'payment_method', id: row.id }, 'payments.method_saved', { kind: row.kind, enabled: row.enabled });
      return view(row);
    }
    const [last] = await tx.select({ n: sql<number>`coalesce(max(${paymentOptions.sortOrder}), 0)` }).from(paymentOptions);
    try {
      const [row] = await tx.insert(paymentOptions).values({ tenantId, ...values, sortOrder: (last?.n ?? 0) + 1 }).returning();
      await audit(tx, tenantId, actor, { type: 'payment_method', id: row!.id }, 'payments.method_added', { kind: row!.kind, enabled: row!.enabled });
      return view(row!);
    } catch (e) {
      if ((e as { code?: string; cause?: { code?: string } }).code === '23505' || (e as { cause?: { code?: string } }).cause?.code === '23505') {
        throw new OrgError(`${kindInfo(v.kind)?.label ?? 'That method'} is already set up. Change the existing one instead.`, 'conflict');
      }
      throw e;
    }
  });
}

export function deletePaymentOption(db: Db, tenantId: string, actor: Actor, id: string) {
  return withTenant(db, tenantId, async (tx) => {
    const rows = await tx.delete(paymentOptions).where(and(eq(paymentOptions.tenantId, tenantId), eq(paymentOptions.id, id))).returning({ id: paymentOptions.id, kind: paymentOptions.kind });
    if (rows[0]) await audit(tx, tenantId, actor, { type: 'payment_method', id }, 'payments.method_removed', { kind: rows[0].kind });
  });
}

/** Put the methods in this order (ids from the screen). Unknown ids are ignored. */
export function reorderPaymentOptions(db: Db, tenantId: string, ids: string[]) {
  return withTenant(db, tenantId, async (tx) => {
    for (const [i, id] of ids.entries()) {
      await tx.update(paymentOptions).set({ sortOrder: i + 1 }).where(and(eq(paymentOptions.tenantId, tenantId), eq(paymentOptions.id, id)));
    }
  });
}

/**
 * "How do you want to get paid?": add the methods a ready-made answer needs. Methods that need the owner's
 * details (Zelle, Venmo) are added switched off with suggested text, so nothing half-filled ever reaches a customer.
 * Methods already set up are left exactly as they are.
 */
export function applyPaymentPreset(db: Db, tenantId: string, actor: Actor, key: PaymentPresetKey) {
  const preset = PAYMENT_PRESETS.find((p) => p.key === key);
  if (!preset) throw new OrgError('Unknown choice.', 'invalid');
  return withTenant(db, tenantId, async (tx) => {
    const have = new Set((await tx.select({ kind: paymentOptions.kind }).from(paymentOptions).where(isNull(paymentOptions.locationId))).map((r) => r.kind));
    const [last] = await tx.select({ n: sql<number>`coalesce(max(${paymentOptions.sortOrder}), 0)` }).from(paymentOptions);
    let order = last?.n ?? 0;
    const added: string[] = [];
    for (const kind of preset.methods) {
      if (have.has(kind)) continue;
      const info = kindInfo(kind)!;
      await tx.insert(paymentOptions).values({
        tenantId, kind, label: info.label, instructions: info.suggested, enabled: !info.needsDetails, sortOrder: ++order,
      });
      added.push(kind);
    }
    await audit(tx, tenantId, actor, { type: 'workspace', id: tenantId }, 'payments.preset_applied', { preset: key, added });
    return { added };
  });
}

/** The methods a customer may use for this order and amount: switched on, right place, right size, right stage. */
export async function customerOptionsTx(tx: Tx, locationId: string | null, amountCents: number, stage: 'deposit' | 'balance') {
  const rows = await tx.select().from(paymentOptions)
    .where(and(eq(paymentOptions.enabled, true), locationId ? or(isNull(paymentOptions.locationId), eq(paymentOptions.locationId, locationId)) : isNull(paymentOptions.locationId)))
    .orderBy(asc(paymentOptions.sortOrder), asc(paymentOptions.createdAt));
  // A location's own row for a kind replaces the workspace row for that kind.
  const byKind = new Map<string, PaymentOptionRow>();
  for (const r of rows) if (!byKind.has(r.kind) || r.locationId) byKind.set(r.kind, r);
  return [...byKind.values()]
    .filter((r) => (r.appliesTo === 'both' || r.appliesTo === stage) && (r.minCents === null || amountCents >= r.minCents) && (r.maxCents === null || amountCents <= r.maxCents))
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map(view);
}

export function customerPaymentOptions(db: Db, tenantId: string, locationId: string | null, amountCents: number, stage: 'deposit' | 'balance') {
  return withTenant(db, tenantId, (tx) => customerOptionsTx(tx, locationId, amountCents, stage));
}

// ---- promises -----------------------------------------------------------------------------------------------------

/**
 * A customer says how they will pay. Any earlier open promise on the order is replaced, the office is told,
 * and nothing is booked or marked paid: the money counts only when staff record it.
 */
export function promisePayment(
  db: Db, tenantId: string, actor: Actor, orderId: string,
  p: { methodId: string; plan: 'deposit' | 'full' | 'balance'; amountCents: number },
) {
  return withTenant(db, tenantId, async (tx) => {
    const [order] = await tx.select().from(orders).where(and(eq(orders.tenantId, tenantId), eq(orders.id, orderId))).for('update').limit(1);
    if (!order) throw new OrgError('Order not found.', 'not_found');
    if (order.status === 'cancelled') throw new OrgError('This order is cancelled.', 'invalid');
    const stage = p.plan === 'balance' ? 'balance' : 'deposit';
    const allowed = await customerOptionsTx(tx, order.locationId, p.amountCents, stage);
    const method = allowed.find((m) => m.id === p.methodId);
    if (!method) throw new OrgError('That way of paying is not available for this order.', 'invalid');
    if (p.amountCents <= 0) throw new OrgError('There is nothing to pay.', 'invalid');
    if (p.amountCents > Math.max(0, order.totalCents - order.paidCents)) throw new OrgError('That is more than this order still owes.', 'invalid');
    await tx.update(paymentPromises).set({ status: 'replaced', resolvedAt: new Date() })
      .where(and(eq(paymentPromises.tenantId, tenantId), eq(paymentPromises.orderId, orderId), eq(paymentPromises.status, 'pending')));
    const [row] = await tx.insert(paymentPromises).values({ tenantId, orderId, kind: method.kind, label: method.label, plan: p.plan, amountCents: p.amountCents }).returning();
    await audit(tx, tenantId, actor, { type: 'order', id: orderId }, 'order.payment_promised', { method: method.kind, plan: p.plan, cents: p.amountCents });
    const { enqueueOfficeAlert } = await import('./messaging');
    const dollars = `${(p.amountCents / 100).toFixed(2)}`;
    await enqueueOfficeAlert(tx, tenantId, 'payment_alert', `${orderId}:payment_promise:${method.kind}:${Math.floor(Date.now() / 600_000)}`, orderId, {
      reason: `${order.number}: the customer chose to pay ${dollars} (${p.plan === 'full' ? 'in full' : p.plan === 'balance' ? 'the balance' : 'the deposit'}) by ${method.label}. Record the payment on the order when it arrives; the note on the order clears itself.`,
    });
    return row!;
  });
}

export function pendingPromise(db: Db, tenantId: string, orderId: string) {
  return withTenant(db, tenantId, async (tx) => (await tx.select().from(paymentPromises)
    .where(and(eq(paymentPromises.tenantId, tenantId), eq(paymentPromises.orderId, orderId), eq(paymentPromises.status, 'pending'))).limit(1))[0] ?? null);
}

/** Money was recorded for the order: an open promise is kept (it may be a partial payment) only if still owed. */
export async function settlePromiseTx(tx: Tx, tenantId: string, orderId: string, paymentId: string, receivedCents: number) {
  const [open] = await tx.select().from(paymentPromises)
    .where(and(eq(paymentPromises.tenantId, tenantId), eq(paymentPromises.orderId, orderId), eq(paymentPromises.status, 'pending'))).limit(1);
  if (!open) return;
  if (receivedCents < open.amountCents) {
    await tx.update(paymentPromises).set({ amountCents: open.amountCents - receivedCents }).where(and(eq(paymentPromises.tenantId, tenantId), eq(paymentPromises.id, open.id)));
    return;
  }
  await tx.update(paymentPromises).set({ status: 'received', paymentId, resolvedAt: new Date() }).where(and(eq(paymentPromises.tenantId, tenantId), eq(paymentPromises.id, open.id)));
}
