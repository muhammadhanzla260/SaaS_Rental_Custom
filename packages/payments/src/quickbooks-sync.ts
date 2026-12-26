/**
 * The QuickBooks sync (one way: Rent Hatch is the source of truth). Each pass takes the workspace's lease, makes sure
 * the setup exists, then sends what the outbox says changed, dependencies first (customers and products, invoices,
 * gift card sales, payments, refunds); a record whose customer or product is missing creates it in the same pass.
 *
 * Every record is fingerprinted (a hash of the exact body), so an unchanged record is never sent again and any change
 * (an address, an email, a line) is. QuickBooks problems are handled where they can be: busy or down -> retried with
 * back-off (client); stale SyncToken (5010) -> reloaded and retried; deleted in QuickBooks (610) -> created again and
 * relinked; duplicate name (6240) -> the name gets the email added. Anything else is logged in plain words and the
 * record waits for the next pass (1, 2, 4... minutes). Changed in QuickBooks by someone: Rent Hatch's version wins.
 */
import {
  acquireSyncLease, accountingProfile, accountingTokens, claimOutbox, deleteLink, getLink, loadAccountingCustomer, loadAccountingGiftCard,
  loadAccountingOrder, loadAccountingPayment, loadAccountingProduct, loadAccountingRefund, logSync, markAccountingSynced, outboxDone, outboxFailed, outboxLabel, queueCustomerInvoices,
  refreshAccountingTokens, releaseSyncLease, saveLink, type AccountingEntity, type AccountingLink, type AccountingProfile, type AccountingSettings, type Db, type OutboxRow,
} from '@rental/db';
import { isQboCode, QBO_CODES, qboClient, refreshQboTokens, type QboClient } from './quickbooks';
import {
  applyCreditBody, cancelledOpenCents, creditMemoBody, customerBody, disambiguatedName, dollars, fingerprint, giftCardSaleBody, invoiceBody, METHOD_NAMES,
  paymentBody, paymentTotalCents, productItemBody, productItemName, refundReceiptBody, requestId, type Ref,
} from './quickbooks-map';
import { ensureSetup, fromSettings, type SetupRefs } from './quickbooks-setup';

type Fetch = typeof fetch;
export type SyncResult = { sent: number; skipped: number; failed: number; waiting: number; message: string; busy?: boolean };

type Ctx = {
  db: Db; tenantId: string; qbo: QboClient; refs: SetupRefs; profile: AccountingProfile; s: AccountingSettings; appUrl: string; userId: string | null;
  out: SyncResult; done: Map<string, unknown>;
  /**
   * Baseline (after an import from QuickBooks): nothing is written to QuickBooks. A record linked as "imported" gets
   * the fingerprint of what Rent Hatch would send, so only a later change in Rent Hatch updates it there.
   */
  baseline?: boolean;
};

const money = (cents: number) => `$${dollars(cents).toFixed(2)}`;
const KEEP_NOTE = " It had also been changed in QuickBooks; Rent Hatch's version was kept.";
const RECREATED_NOTE = ' It had been deleted in QuickBooks, so it was created again.';

/** Send one record: create it, or update it when its fingerprint changed (with QuickBooks' error handling). */
async function put(ctx: Ctx, p: {
  qboEntity: string; link: AccountingEntity; localId: string; label: string; body: Record<string, unknown>; sparse?: boolean;
  adopt?: () => Promise<{ Id: string; SyncToken: string } | null>; rename?: (body: Record<string, unknown>) => Record<string, unknown>;
  describe: (created: boolean) => string; entityWord?: string;
}): Promise<{ id: string; sent: boolean; recreated?: boolean }> {
  const { db, tenantId, qbo } = ctx;
  const fp = fingerprint(p.body);
  let link: AccountingLink | null = await getLink(db, tenantId, p.link, p.localId);
  if (link && link.fingerprint === fp) return { id: link.remoteId, sent: false };
  if (ctx.baseline) {
    if (!link) throw new Error(`${p.label} is not linked to QuickBooks yet, so it was left for the next sync.`);
    if (link.fingerprint === 'imported') await saveLink(db, tenantId, { entity: p.link, localId: p.localId, remoteId: link.remoteId, syncToken: link.syncToken, fingerprint: fp });
    return { id: link.remoteId, sent: false };
  }
  let note = '';
  const send = async (body: Record<string, unknown>) => {
    if (link) {
      for (let attempt = 0; ; attempt++) {
        let cur: { Id: string; SyncToken: string };
        try {
          cur = await qbo.get(p.qboEntity, link.remoteId);
        } catch (e) {
          if (!isQboCode(e, QBO_CODES.notFound)) throw e;
          note = RECREATED_NOTE;
          link = null;
          break;
        }
        if (link.syncToken && cur.SyncToken !== link.syncToken) note = KEEP_NOTE;
        try {
          const rec = await qbo.update(p.qboEntity, { ...body, Id: cur.Id, SyncToken: cur.SyncToken, sparse: p.sparse ?? false });
          return { rec, created: false };
        } catch (e) {
          if (isQboCode(e, QBO_CODES.staleToken) && attempt === 0) continue;
          throw e;
        }
      }
    }
    const found = p.adopt ? await p.adopt() : null;
    if (found) {
      const rec = await qbo.update(p.qboEntity, { ...body, Id: found.Id, SyncToken: found.SyncToken, sparse: true });
      return { rec, created: false };
    }
    const rec = await qbo.create(p.qboEntity, body, requestId(tenantId, p.link, p.localId, fingerprint(body)));
    return { rec, created: true };
  };
  let r: { rec: { Id: string; SyncToken: string }; created: boolean };
  try {
    r = await send(p.body);
  } catch (e) {
    if (!(p.rename && isQboCode(e, QBO_CODES.duplicateName))) throw e;
    r = await send(p.rename(p.body));
  }
  await saveLink(db, tenantId, { entity: p.link, localId: p.localId, remoteId: r.rec.Id, syncToken: r.rec.SyncToken, fingerprint: fp });
  await logSync(db, tenantId, { entity: p.entityWord ?? p.link, localId: p.localId, label: p.label, action: r.created ? 'create' : 'update', ok: true, message: p.describe(r.created) + note, userId: ctx.userId });
  ctx.out.sent++;
  return { id: r.rec.Id, sent: true, recreated: note === RECREATED_NOTE };
}

// ---- customers, products, payment methods ---------------------------------------------------------------------------

async function ensureCustomer(ctx: Ctx, customerId: string): Promise<Ref> {
  const key = `customer:${customerId}`;
  if (ctx.done.has(key)) return ctx.done.get(key) as Ref;
  const c = await loadAccountingCustomer(ctx.db, ctx.tenantId, customerId);
  if (!c) throw new Error('The customer was not found in Rent Hatch.');
  const body = customerBody(c);
  const r = await put(ctx, {
    qboEntity: 'Customer', link: 'customer', localId: c.id, label: String(body.DisplayName), body, sparse: true,
    // First time only: an existing QuickBooks customer with the same email (or name) is used instead of a duplicate.
    adopt: async () => {
      const byEmail = c.email ? await ctx.qbo.query<{ Id: string; SyncToken: string }>('Customer', `PrimaryEmailAddr = '${ctx.qbo.esc(c.email)}'`).catch(() => []) : [];
      if (byEmail[0]) return byEmail[0];
      // Same name: only when that customer has no email or the same one (two people can share a name).
      const byName = await ctx.qbo.query<{ Id: string; SyncToken: string; PrimaryEmailAddr?: { Address?: string } }>('Customer', `DisplayName = '${ctx.qbo.esc(String(body.DisplayName))}'`);
      return byName.find((x) => !x.PrimaryEmailAddr?.Address || x.PrimaryEmailAddr.Address.toLowerCase() === c.email?.toLowerCase()) ?? null;
    },
    rename: (b) => ({ ...b, DisplayName: disambiguatedName(c) }),
    describe: (created) => (created ? 'Customer created.' : 'Customer details updated.'),
  });
  const ref = { value: r.id };
  ctx.done.set(key, ref);
  return ref;
}

async function ensureCategory(ctx: Ctx, name: string): Promise<Ref | null> {
  const key = `category:${name.toLowerCase()}`;
  if (ctx.done.has(key)) return ctx.done.get(key) as Ref | null;
  let ref: Ref | null = null;
  try {
    const link = await getLink(ctx.db, ctx.tenantId, 'category', name.toLowerCase());
    if (link) ref = { value: link.remoteId };
    else if (ctx.baseline) ref = null; // baseline creates nothing in QuickBooks
    else {
      const clean = name.replace(/:/g, '-').trim().slice(0, 100);
      const [found] = await ctx.qbo.query<{ Id: string }>('Item', `Type = 'Category' and Name = '${ctx.qbo.esc(clean)}'`);
      const id = found?.Id ?? (await ctx.qbo.create<{ Id: string }>('Item', { Name: clean, Type: 'Category' }, requestId(ctx.tenantId, 'category', name.toLowerCase()))).Id;
      await saveLink(ctx.db, ctx.tenantId, { entity: 'category', localId: name.toLowerCase(), remoteId: id });
      ref = { value: id };
    }
  } catch {
    ref = null; // categories are a nicety: without one the item is still sent, at the top level
  }
  ctx.done.set(key, ref);
  return ref;
}

/** A product as its own QuickBooks item (name, SKU, description, price, taxable; archived = inactive). */
async function ensureProduct(ctx: Ctx, productId: string, opts: { onlyIfActive?: boolean } = {}): Promise<Ref | null> {
  const key = `product:${productId}`;
  if (ctx.done.has(key)) return ctx.done.get(key) as Ref;
  const p = await loadAccountingProduct(ctx.db, ctx.tenantId, productId);
  if (!p) throw new Error('The product was not found in Rent Hatch.');
  if (opts.onlyIfActive && p.status !== 'active' && !(await getLink(ctx.db, ctx.tenantId, 'product', productId))) return null;
  const category = p.category ? await ensureCategory(ctx, p.category) : null;
  const body = productItemBody(p, ctx.refs.accounts.incomeAccountId, productItemName(p), category);
  const r = await put(ctx, {
    qboEntity: 'Item', link: 'product', localId: p.id, label: p.name, body, sparse: true,
    adopt: async () => (await ctx.qbo.query<{ Id: string; SyncToken: string; Type: string }>('Item', `Name = '${ctx.qbo.esc(String(body.Name))}'`)).find((i) => i.Type === 'Service') ?? null,
    rename: (b) => ({ ...b, Name: `${String(b.Name).slice(0, 80)} (${p.sku || 'Rent Hatch'})`.slice(0, 100) }),
    describe: (created) => (created ? `Item created at ${money(p.priceCents)}.` : p.status === 'archived' ? 'Item made inactive (product archived).' : 'Item updated.'),
  });
  const ref = { value: r.id };
  ctx.done.set(key, ref);
  return ref;
}

async function ensureMethod(ctx: Ctx, method: string): Promise<Ref> {
  const name = METHOD_NAMES[method] ?? 'Other';
  const key = `method:${method}`;
  if (ctx.done.has(key)) return ctx.done.get(key) as Ref;
  const link = await getLink(ctx.db, ctx.tenantId, 'item', key);
  let id = link?.remoteId;
  if (!id && ctx.baseline) {
    // Baseline writes nothing to QuickBooks: an existing method is used, a missing one is made at the next real send.
    const [found] = await ctx.qbo.query<{ Id: string }>('PaymentMethod', `Name = '${ctx.qbo.esc(name)}'`);
    if (found) await saveLink(ctx.db, ctx.tenantId, { entity: 'item', localId: key, remoteId: found.Id });
    const ref = { value: found?.Id ?? '', name };
    ctx.done.set(key, ref);
    return ref;
  }
  if (!id) {
    const [found] = await ctx.qbo.query<{ Id: string }>('PaymentMethod', `Name = '${ctx.qbo.esc(name)}'`);
    id = found?.Id ?? (await ctx.qbo.create<{ Id: string }>('PaymentMethod', { Name: name, Type: method === 'card' ? 'CREDIT_CARD' : 'NON_CREDIT_CARD' }, requestId(ctx.tenantId, 'method', method))).Id;
    await saveLink(ctx.db, ctx.tenantId, { entity: 'item', localId: key, remoteId: id });
  }
  const ref = { value: id, name };
  ctx.done.set(key, ref);
  return ref;
}

const beforeStart = (ctx: Ctx, day: string) => !!ctx.s.syncFrom && day < ctx.s.syncFrom;

/** Delete a QuickBooks record we made (a credit memo or the $0 payment applying it). */
async function removeRemote(ctx: Ctx, qboEntity: string, link: AccountingEntity, localId: string) {
  const l = await getLink(ctx.db, ctx.tenantId, link, localId);
  if (!l) return;
  try {
    const cur = await ctx.qbo.get(qboEntity, l.remoteId);
    await ctx.qbo.delete(qboEntity, { Id: cur.Id, SyncToken: cur.SyncToken });
  } catch (e) {
    if (!isQboCode(e, QBO_CODES.notFound)) throw e;
  }
  await deleteLink(ctx.db, ctx.tenantId, link, localId);
}

/**
 * Our own payments and credits change the invoice (and credit memo) in QuickBooks: its balance, and so its SyncToken.
 * Remember the new token, so the next update does not mistake our own change for someone editing it in QuickBooks.
 */
async function rememberToken(ctx: Ctx, qboEntity: string, link: AccountingEntity, localId: string) {
  try {
    const l = await getLink(ctx.db, ctx.tenantId, link, localId);
    if (!l || l.fingerprint === 'void') return;
    const cur = await ctx.qbo.get(qboEntity, l.remoteId);
    if (cur.SyncToken !== l.syncToken) await saveLink(ctx.db, ctx.tenantId, { entity: link, localId, remoteId: l.remoteId, syncToken: cur.SyncToken, fingerprint: l.fingerprint });
  } catch {
    // Only a log note depends on it.
  }
}

/** A credit memo applied to an invoice with a $0 payment (kept in step when the amount changes; removed at 0). */
async function appliedCredit(ctx: Ctx, p: { orderId: string; key: string; customer: Ref; invoiceId: string; day: string; docNumber: string; item: Ref; cents: number; description: string; note: string; label: string }) {
  if (p.cents <= 0) {
    await removeRemote(ctx, 'Payment', 'apply_payment', p.key);
    await removeRemote(ctx, 'CreditMemo', 'credit_memo', p.key);
    await rememberToken(ctx, 'Invoice', 'invoice', p.orderId);
    return null;
  }
  const memo = await put(ctx, {
    qboEntity: 'CreditMemo', link: 'credit_memo', localId: p.key, label: p.label, entityWord: 'credit_memo',
    body: creditMemoBody({ customer: p.customer, day: p.day, docNumber: p.docNumber, item: p.item, cents: p.cents, description: p.description, note: p.note }),
    describe: (created) => `${created ? 'Credit memo created' : 'Credit memo updated'}: ${money(p.cents)}. ${p.description}.`,
  });
  const applied = await put(ctx, {
    qboEntity: 'Payment', link: 'apply_payment', localId: p.key, label: p.label, entityWord: 'credit_memo',
    body: applyCreditBody({ customer: p.customer, day: p.day, invoiceId: p.invoiceId, memoId: memo.id, cents: p.cents, note: `${p.note} (applies the credit memo to the invoice; no money moves)` }),
    describe: () => `Credit memo applied to the invoice (${money(p.cents)}).`,
  });
  if (memo.sent || applied.sent) {
    await rememberToken(ctx, 'Invoice', 'invoice', p.orderId);
    await rememberToken(ctx, 'CreditMemo', 'credit_memo', p.key);
  }
  return memo.id;
}

// ---- orders -----------------------------------------------------------------------------------------------------

/** The order's invoice, up to date (and voided, or cleared with a credit memo, when cancelled). Null: not for QuickBooks. */
type SentOrder = { invoiceId: string; customer: Ref; reapply?: string[] };

async function ensureOrder(ctx: Ctx, orderId: string): Promise<SentOrder | null> {
  const key = `order:${orderId}`;
  if (ctx.done.has(key)) return ctx.done.get(key) as SentOrder | null;
  const result = await sendOrder(ctx, orderId);
  ctx.done.set(key, result);
  // The invoice was deleted in QuickBooks and made again: its payments (and credits) are applied to the new one.
  for (const paymentId of result?.reapply ?? []) await sendPayment(ctx, paymentId);
  return result;
}

async function sendOrder(ctx: Ctx, orderId: string): Promise<SentOrder | null> {
  const o = await loadAccountingOrder(ctx.db, ctx.tenantId, orderId);
  if (!o || o.order.vertical !== 'events' || !['booked', 'completed', 'cancelled'].includes(o.order.status)) return null;
  const ord = o.order;
  const link = await getLink(ctx.db, ctx.tenantId, 'invoice', ord.id);
  // Imported from a QuickBooks sales receipt: that stays the record in QuickBooks (it is not an invoice).
  if (link?.remoteId.startsWith('sr:')) return null;
  if (!link && beforeStart(ctx, o.dates.booked)) return null;
  const live = o.payments.filter((p) => p.status !== 'void' && paymentTotalCents(p) > 0);
  if (ord.status === 'cancelled' && !link && !live.length) return null; // never sent, nothing paid: nothing for the books

  const customer = await ensureCustomer(ctx, ord.billToCustomerId ?? ord.customerId);
  // Cancelled with nothing paid: void the invoice (once).
  if (ord.status === 'cancelled' && !live.length) {
    if (ctx.baseline) {
      // Imported as cancelled ($0 in QuickBooks): nothing to void there.
      if (link!.fingerprint === 'imported') await saveLink(ctx.db, ctx.tenantId, { entity: 'invoice', localId: ord.id, remoteId: link!.remoteId, syncToken: link!.syncToken, fingerprint: 'void' });
      return { invoiceId: link!.remoteId, customer };
    }
    if (link!.fingerprint !== 'void') {
      try {
        const cur = await ctx.qbo.get('Invoice', link!.remoteId);
        await ctx.qbo.void('Invoice', { Id: cur.Id, SyncToken: cur.SyncToken });
      } catch (e) {
        if (!isQboCode(e, QBO_CODES.notFound)) throw e;
      }
      await saveLink(ctx.db, ctx.tenantId, { entity: 'invoice', localId: ord.id, remoteId: link!.remoteId, fingerprint: 'void' });
      await logSync(ctx.db, ctx.tenantId, { entity: 'invoice', localId: ord.id, label: ord.number, action: 'void', ok: true, message: 'Cancelled with nothing paid: invoice voided.', userId: ctx.userId });
      ctx.out.sent++;
    }
    return { invoiceId: link!.remoteId, customer };
  }

  const productItems = new Map<string, Ref>();
  for (const pid of new Set(o.lines.map((l) => l.productId).filter((x): x is string => !!x))) productItems.set(pid, (await ensureProduct(ctx, pid))!);
  const billing = (ord.billing ?? {}) as { email?: string; address?: { line1?: string; line2?: string; city?: string; region?: string; postalCode?: string; country?: string } };
  const cust = await loadAccountingCustomer(ctx.db, ctx.tenantId, ord.billToCustomerId ?? ord.customerId);
  const billAddr = billing.address && (billing.address.line1 || billing.address.city)
    ? { line1: billing.address.line1 ?? null, line2: billing.address.line2 ?? null, city: billing.address.city ?? null, region: billing.address.region ?? null, postalCode: billing.address.postalCode ?? null, country: billing.address.country ?? null }
    : cust?.billing ?? null;
  const { body, totalCents } = invoiceBody({
    o, items: ctx.refs.items, productItems, customer, billEmail: billing.email || cust?.email || null, billing: billAddr, profile: ctx.profile, appUrl: ctx.appUrl,
  });
  const inv = await put(ctx, {
    qboEntity: 'Invoice', link: 'invoice', localId: ord.id, label: ord.number, body,
    describe: (created) => `${created ? 'Invoice created' : 'Invoice updated'}: ${money(totalCents)}.`,
  });

  // Cancelled after money was paid: a credit memo clears what was never paid, so income is exactly what was kept
  // (refunds then come off as refund receipts).
  if (ord.status === 'cancelled' && !ctx.baseline) {
    await appliedCredit(ctx, {
      orderId: ord.id, key: `cancel:${ord.id}`, customer, invoiceId: inv.id, day: o.dates.booked, docNumber: `${ord.number}-C`.slice(0, 21), item: ctx.refs.items.cancellation,
      cents: cancelledOpenCents(o, totalCents), description: `Order ${ord.number} cancelled: the unpaid balance is cleared`, note: `Rent Hatch order ${ord.number} cancelled`, label: ord.number,
    });
  }
  return { invoiceId: inv.id, customer, reapply: inv.recreated ? live.map((p) => p.id) : undefined };
}

// ---- payments, refunds, gift cards --------------------------------------------------------------------------------

async function sendPayment(ctx: Ctx, paymentId: string) {
  const r = await loadAccountingPayment(ctx.db, ctx.tenantId, paymentId);
  if (!r || r.order.vertical !== 'events') return;
  const p = r.payment;
  const label = `${p.number} · ${METHOD_NAMES[p.method] ?? p.method}`;
  const link = await getLink(ctx.db, ctx.tenantId, 'payment', p.id);
  // Imported and kept as it is in QuickBooks: part of a sales receipt (sr:), of a payment for several invoices (multi:)
  // or a deposit on the invoice itself (dep:). Rent Hatch cannot send these back as one payment of its own.
  if (link && /^(sr|multi|dep):/.test(link.remoteId)) return;

  if (p.status === 'void') {
    if (!link || link.fingerprint === 'void') return;
    if (link.remoteId.startsWith('memo:')) {
      await removeRemote(ctx, 'Payment', 'apply_payment', `pay:${p.id}`);
      await removeRemote(ctx, 'CreditMemo', 'credit_memo', `pay:${p.id}`);
    } else {
      try {
        const cur = await ctx.qbo.get('Payment', link.remoteId);
        await ctx.qbo.voidPayment({ Id: cur.Id, SyncToken: cur.SyncToken });
      } catch (e) {
        if (!isQboCode(e, QBO_CODES.notFound)) throw e;
      }
    }
    await saveLink(ctx.db, ctx.tenantId, { entity: 'payment', localId: p.id, remoteId: link.remoteId, fingerprint: 'void' });
    await logSync(ctx.db, ctx.tenantId, { entity: 'payment', localId: p.id, label, action: 'void', ok: true, message: 'Payment voided in Rent Hatch: voided in QuickBooks too.', userId: ctx.userId });
    ctx.out.sent++;
    await rememberToken(ctx, 'Invoice', 'invoice', r.order.id);
    await ensureOrder(ctx, r.order.id); // its tip and card fee lines come off the invoice
    return;
  }

  const total = paymentTotalCents(p);
  if (total <= 0 || (!link && beforeStart(ctx, r.day))) return;
  const inv = await ensureOrder(ctx, r.order.id);
  if (!inv) return;

  // A gift card used on an order: a credit memo for the gift card item (a giveaway card: the discount item), applied.
  if (p.method === 'gift_card') {
    const free = r.giftCard?.free ?? false;
    const memoId = await appliedCredit(ctx, {
      orderId: r.order.id, key: `pay:${p.id}`, customer: inv.customer, invoiceId: inv.invoiceId, day: r.day, docNumber: `${p.number}-GC`.slice(0, 21),
      item: free ? ctx.refs.items.discount : ctx.refs.items.gift_card, cents: total,
      description: `Gift card${r.giftCard ? ` ending ${r.giftCard.last4}` : ''} used${free ? ' (giveaway card)' : ''}`, note: `Rent Hatch payment ${p.number}`, label,
    });
    if (memoId) await saveLink(ctx.db, ctx.tenantId, { entity: 'payment', localId: p.id, remoteId: `memo:${memoId}`, fingerprint: fingerprint({ total, memoId }) });
    return;
  }

  const method = await ensureMethod(ctx, p.method);
  // Apply at most what is still open on the invoice; anything over stays on the customer as credit.
  let applied = total;
  if (!link) {
    const cur = await ctx.qbo.get<{ Balance?: number }>('Invoice', inv.invoiceId);
    applied = Math.min(total, Math.round((cur.Balance ?? dollars(total)) * 100));
  }
  const sent = await put(ctx, {
    qboEntity: 'Payment', link: 'payment', localId: p.id, label,
    body: paymentBody(r, inv.customer, inv.invoiceId, method, ctx.s.depositAccountId, applied),
    describe: (created) => `${created ? 'Payment' : 'Payment updated'}: ${money(total)}${p.tipCents ? ` (tip ${money(p.tipCents)})` : ''}${p.feeCents ? ` (card fee ${money(p.feeCents)})` : ''}${applied < total ? `; ${money(total - applied)} left as customer credit` : ''}.`,
  });
  if (sent.sent) await rememberToken(ctx, 'Invoice', 'invoice', r.order.id);
}

async function sendRefund(ctx: Ctx, refundId: string) {
  const r = await loadAccountingRefund(ctx.db, ctx.tenantId, refundId);
  if (!r || r.order.vertical !== 'events' || r.refund.status !== 'done') return;
  const f = r.refund;
  const label = `${f.number} · ${METHOD_NAMES[f.method] ?? f.method}`;
  if (await getLink(ctx.db, ctx.tenantId, 'refund', f.id)) return;
  if (beforeStart(ctx, r.day)) return;
  const inv = await ensureOrder(ctx, r.order.id);
  const customer = inv?.customer ?? (await ensureCustomer(ctx, r.order.billToCustomerId ?? r.order.customerId));
  const item = (r.mainProductId ? await ensureProduct(ctx, r.mainProductId) : null) ?? ctx.refs.items.rental;
  const from = f.method === 'gift_card' ? ctx.s.giftCardAccountId : ctx.s.refundAccountId || ctx.s.depositAccountId;
  if (!from) throw new Error('Choose the account refunds are paid from in Settings › Accounting › Advanced.');
  const method = await ensureMethod(ctx, f.method);
  await put(ctx, {
    qboEntity: 'RefundReceipt', link: 'refund', localId: f.id, label, body: refundReceiptBody(r, customer, item, method, from),
    describe: () => `Refund receipt for ${money(f.amountCents)}.`,
  });
}

async function sendGiftCard(ctx: Ctx, id: string) {
  const g = await loadAccountingGiftCard(ctx.db, ctx.tenantId, id);
  if (!g) return;
  const label = `Gift card ending ${g.last4}`;
  const link = await getLink(ctx.db, ctx.tenantId, 'sales_receipt', g.id);
  if (link) {
    if (g.voided && link.fingerprint !== 'void') {
      await saveLink(ctx.db, ctx.tenantId, { entity: 'sales_receipt', localId: g.id, remoteId: link.remoteId, fingerprint: 'void' });
      await logSync(ctx.db, ctx.tenantId, { entity: 'gift_card', localId: g.id, label, action: 'review', ok: true, message: 'Gift card voided in Rent Hatch after it was sold: ask your accountant how to treat the unused balance.', userId: ctx.userId });
    }
    return;
  }
  if (g.paidBy === 'free' || g.voided || beforeStart(ctx, g.day)) return; // a giveaway is booked as a discount when it is used
  const method = await ensureMethod(ctx, g.paidBy);
  await put(ctx, {
    qboEntity: 'SalesReceipt', link: 'sales_receipt', localId: g.id, label, entityWord: 'gift_card',
    body: giftCardSaleBody(g, ctx.refs.items.gift_card, method, ctx.s.depositAccountId),
    describe: () => `Gift card sale for ${money(g.cents)} (gift card liability).`,
  });
}

async function handle(ctx: Ctx, row: OutboxRow) {
  switch (row.entity) {
    case 'customer': {
      const before = ctx.out.sent;
      await ensureCustomer(ctx, row.localId);
      // Changed details reach the open invoices too (their email and billing address); they go later in this pass.
      if (ctx.out.sent > before && (await queueCustomerInvoices(ctx.db, ctx.tenantId, row.localId))) {
        for (const k of [...ctx.done.keys()]) if (k.startsWith('order:')) ctx.done.delete(k);
      }
      return;
    }
    case 'product': return void (await ensureProduct(ctx, row.localId, { onlyIfActive: true }));
    case 'order': return void (await ensureOrder(ctx, row.localId));
    case 'payment': return sendPayment(ctx, row.localId);
    case 'refund': return sendRefund(ctx, row.localId);
    case 'gift_card': return sendGiftCard(ctx, row.localId);
  }
}

// ---- the pass -------------------------------------------------------------------------------------------------------

/**
 * One pass for one workspace. Never throws for a single bad record: it is logged and waits for a later pass; the
 * rest go on. Stops after `budgetMs` (a request must answer in time) and reports what is still waiting.
 */
export async function syncQuickBooks(db: Db, tenantId: string, opts: {
  limit?: number; fetch?: Fetch; force?: boolean; userId?: string | null; budgetMs?: number; sleep?: (ms: number) => Promise<void>; recheckSetup?: boolean;
} = {}): Promise<SyncResult> {
  const out: SyncResult = { sent: 0, skipped: 0, failed: 0, waiting: 0, message: '' };
  const conn = await accountingTokens(db, tenantId);
  if (!conn) return { ...out, message: 'QuickBooks is not connected.' };
  if (!conn.settings.enabled && !opts.force) return { ...out, message: 'Sending is paused in Settings › Accounting.' };
  if (!(await acquireSyncLease(db, tenantId))) return { ...out, busy: true, message: 'A sync is already running. It will finish on its own.' };
  const started = Date.now();
  const budget = opts.budgetMs ?? 45_000;
  try {
    const qbo = qboClient({ env: conn.environment, realmId: conn.realmId, fetch: opts.fetch, sleep: opts.sleep, token: () => refreshAccountingTokens(db, tenantId, (rt) => refreshQboTokens(rt, opts.fetch)) });
    const profile = await accountingProfile(db, tenantId);
    let refs: SetupRefs;
    try {
      refs = await ensureSetup(db, tenantId, qbo, conn.settings, profile, { force: opts.recheckSetup, userId: opts.userId });
    } catch (e) {
      const msg = `QuickBooks setup did not finish: ${(e as Error).message}`;
      await logSync(db, tenantId, { entity: 'setup', action: 'check', ok: false, message: msg, userId: opts.userId });
      await markAccountingSynced(db, tenantId, msg);
      return { ...out, failed: 1, message: msg };
    }
    const settings = (await accountingTokens(db, tenantId))?.settings ?? conn.settings;
    const ctx: Ctx = { db, tenantId, qbo, refs, profile, s: settings, appUrl: process.env.APP_URL || process.env.BETTER_AUTH_URL || 'https://app.renthatch.org', userId: opts.userId ?? null, out, done: new Map() };
    // Claim and send until nothing is due (records queued during the pass, such as invoices of a changed customer,
    // go in the same pass) or the time is up. Failed records are pushed later, so they are not claimed again now.
    const seen = new Set<string>();
    for (let round = 0; round < 25; round++) {
      const rows = (await claimOutbox(db, tenantId, opts.limit ?? 100)).filter((r) => !seen.has(`${r.id}:${r.queuedAt.getTime()}`));
      if (!rows.length) break;
      for (const row of rows) {
        seen.add(`${row.id}:${row.queuedAt.getTime()}`);
        if (Date.now() - started > budget) { out.waiting++; continue; }
        const before = out.sent;
        try {
          await handle(ctx, row);
          if (out.sent === before) out.skipped++;
          await outboxDone(db, tenantId, row);
        } catch (e) {
          out.failed++;
          const message = (e as Error).message;
          await outboxFailed(db, tenantId, row, message);
          const label = await outboxLabel(db, tenantId, row.entity, row.localId).catch(() => row.entity);
          await logSync(db, tenantId, { entity: row.entity === 'order' ? 'invoice' : row.entity, localId: row.localId, label, action: 'send', ok: false, message, userId: opts.userId });
          ctx.done.delete(`${row.entity}:${row.localId}`);
        }
      }
      if (Date.now() - started > budget) break;
    }
    out.message = out.failed
      ? `${out.sent} sent, ${out.failed} need attention (see below).`
      : out.sent ? `${out.sent} sent to QuickBooks.${out.waiting ? ` ${out.waiting} more waiting.` : ''}` : out.waiting ? `${out.waiting} waiting.` : 'Everything is up to date.';
    await markAccountingSynced(db, tenantId, out.failed ? out.message : null);
    return out;
  } finally {
    await releaseSyncLease(db, tenantId);
  }
}

/**
 * Baseline pass after an import: each imported order, its customer and payments get the fingerprint of what Rent Hatch
 * would send, without writing anything to QuickBooks (it only reads payment methods). Needs the setup done (it never
 * runs setup) and the sync lease held by the caller.
 */
export async function baselineImported(db: Db, tenantId: string, p: { qbo: QboClient; settings: AccountingSettings; orderIds: string[]; userId: string | null }) {
  const refs = fromSettings(p.settings);
  if (!refs) throw new Error('QuickBooks setup has not finished. Press Sync now once, then import.');
  const out: SyncResult = { sent: 0, skipped: 0, failed: 0, waiting: 0, message: '' };
  const ctx: Ctx = {
    db, tenantId, qbo: p.qbo, refs, profile: await accountingProfile(db, tenantId), s: p.settings, out, done: new Map(), baseline: true,
    appUrl: process.env.APP_URL || process.env.BETTER_AUTH_URL || 'https://app.renthatch.org', userId: p.userId,
  };
  const problems: string[] = [];
  for (const id of p.orderIds) {
    try {
      await ensureOrder(ctx, id);
      const o = await loadAccountingOrder(db, tenantId, id);
      for (const pay of o?.payments ?? []) await sendPayment(ctx, pay.id);
    } catch (e) {
      problems.push((e as Error).message);
    }
  }
  if (out.sent) throw new Error('Baseline sent to QuickBooks; this must never happen.');
  return problems;
}
