/**
 * What each Rent Hatch record becomes in QuickBooks: pure functions, no I/O, so every mapping is unit-tested.
 *
 * Invoices always total exactly what Rent Hatch says (plus tips and card fees the customer paid): one line per product
 * with its own item, then fees, waiver, discounts and coupons (negative lines), tax, credits, tip and card fee, and an
 * adjustment line only if rounding left a cent over. Every line is non-taxable in QuickBooks ("NON"): Rent Hatch's tax
 * is its own line posted to a liability account, so QuickBooks never adds tax a second time.
 */
import { createHash } from 'node:crypto';
import type { AccountingCustomer, AccountingGiftCard, AccountingOrder, AccountingPayment, AccountingProduct, AccountingProfile, AccountingRefund, AddressParts } from '@rental/db';

export type Ref = { value: string; name?: string };

/** The fixed items Rent Hatch creates on connect, each pointing at its account. */
export const ITEM_KEYS = ['rental', 'travel', 'location_fee', 'setup_fee', 'overtime', 'misc', 'waiver', 'discount', 'tax', 'tip', 'card_fee', 'gift_card', 'adjustment', 'cancellation'] as const;
export type ItemKey = (typeof ITEM_KEYS)[number];
export type Items = Record<ItemKey, Ref>;

export const dollars = (cents: number) => Math.round(cents) / 100;
const money = (cents: number) => `$${dollars(cents).toFixed(2)}`;
const cut = (s: string | null | undefined, n: number) => (s ? s.trim().slice(0, n) || undefined : undefined);

/** A short, stable fingerprint of what was sent: any change to the body means it is sent again. */
export function fingerprint(v: unknown) {
  const stable = (x: unknown): unknown =>
    Array.isArray(x) ? x.map(stable) : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x as Record<string, unknown>).filter(([, y]) => y !== undefined).sort(([a], [b]) => a.localeCompare(b)).map(([k, y]) => [k, stable(y)])) : x;
  return createHash('sha256').update(JSON.stringify(stable(v))).digest('hex').slice(0, 32);
}

/** Intuit's requestid: the same id for the same record and content, so a retried create never makes a duplicate. */
export const requestId = (tenantId: string, kind: string, localId: string, fp = '') => `rh-${createHash('sha256').update(`${tenantId}|${kind}|${localId}|${fp}`).digest('hex').slice(0, 40)}`;

export function qboAddress(a: AddressParts | null | undefined) {
  if (!a || !(a.line1 || a.city || a.postalCode)) return undefined;
  return { Line1: cut(a.line1, 500), Line2: cut(a.line2, 500), City: cut(a.city, 255), CountrySubDivisionCode: cut(a.region, 255), PostalCode: cut(a.postalCode, 30), Country: cut(a.country, 255) };
}

// ---- customers ---------------------------------------------------------------------------------------------------

export function customerDisplayName(c: AccountingCustomer) {
  return (c.displayName && c.displayName !== 'Unnamed' ? c.displayName : [c.firstName, c.lastName].filter(Boolean).join(' ') || c.companyName || c.email || 'Customer').replace(/:/g, '-').trim().slice(0, 100);
}

/** On QuickBooks' "duplicate name" (6240): the same name with the email (or a short id) added. */
export const disambiguatedName = (c: AccountingCustomer) => `${customerDisplayName(c).slice(0, 60)} (${c.email ?? c.phone ?? c.id.slice(0, 8)})`.replace(/:/g, '-').slice(0, 100);

export function customerBody(c: AccountingCustomer, displayName = customerDisplayName(c)) {
  return {
    DisplayName: displayName,
    GivenName: cut(c.firstName, 100), FamilyName: cut(c.lastName, 100), CompanyName: cut(c.companyName, 100),
    PrimaryEmailAddr: c.email ? { Address: c.email.slice(0, 100) } : undefined,
    PrimaryPhone: c.phone ? { FreeFormNumber: c.phone.slice(0, 30) } : undefined,
    Mobile: c.mobile ? { FreeFormNumber: c.mobile.slice(0, 30) } : undefined,
    BillAddr: qboAddress(c.billing), ShipAddr: qboAddress(c.shipping),
    Notes: 'Rent Hatch customer', Active: true,
  };
}

// ---- products ----------------------------------------------------------------------------------------------------

export const productItemName = (p: Pick<AccountingProduct, 'name'>) => p.name.replace(/:/g, '-').replace(/\s+/g, ' ').trim().slice(0, 100) || 'Product';

export function productItemBody(p: AccountingProduct, incomeAccount: string, name = productItemName(p), category?: Ref | null) {
  return {
    Name: name, Type: 'Service', Sku: cut(p.sku, 100), Description: cut(p.description, 4000),
    UnitPrice: dollars(p.priceCents), IncomeAccountRef: { value: incomeAccount }, Taxable: p.taxable,
    Active: p.status !== 'archived',
    ...(category ? { SubItem: true, ParentRef: category } : {}),
  };
}

// ---- invoices ----------------------------------------------------------------------------------------------------

type Line = { amount: number; item: Ref; description: string; qty?: number; unit?: number; date?: string };

const salesLine = (l: Line) => ({
  DetailType: 'SalesItemLineDetail', Amount: dollars(l.amount), Description: l.description.slice(0, 4000),
  SalesItemLineDetail: {
    ItemRef: l.item, Qty: l.qty ?? 1, UnitPrice: l.unit !== undefined ? dollars(l.unit) : dollars(l.amount), TaxCodeRef: { value: 'NON' },
    ...(l.date ? { ServiceDate: l.date } : {}),
  },
});

/** Balance due: the event day, or N days before it (Settings › Rental rules). */
export function balanceDueDate(eventDay: string, profile: Pick<AccountingProfile, 'balanceDue' | 'balanceDueDaysBefore'>) {
  if (profile.balanceDue !== 'days_before' || !profile.balanceDueDaysBefore) return eventDay;
  const d = new Date(`${eventDay}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - profile.balanceDueDaysBefore);
  return d.toISOString().slice(0, 10);
}

/** Tips and card fees the customer paid on this order (received, not voided): they go on the invoice too. */
export function paidExtras(o: AccountingOrder) {
  const live = o.payments.filter((p) => p.status !== 'void');
  return { tipCents: live.reduce((s, p) => s + p.tipCents, 0), feeCents: live.reduce((s, p) => s + p.feeCents, 0) };
}

export type InvoiceInput = {
  o: AccountingOrder; items: Items; productItems: Map<string, Ref>; customer: Ref; billEmail: string | null; billing: AddressParts | null;
  profile: AccountingProfile; appUrl: string;
};

/** The invoice for an order, and what it totals (the order total plus tips and card fees paid). */
export function invoiceBody({ o, items, productItems, customer, billEmail, billing, profile, appUrl }: InvoiceInput) {
  const ord = o.order;
  const sm = (ord.summary ?? {}) as Partial<Record<string, number>>;
  const n = (k: string, fallback = 0) => (typeof sm[k] === 'number' ? sm[k]! : fallback);
  const lines: Line[] = [];
  for (const l of o.lines) {
    if (l.lineTotalCents === 0) continue;
    const item = l.productId ? productItems.get(l.productId) : items.rental;
    if (!item) throw new Error(`The product on line "${l.name}" is not in QuickBooks yet.`);
    // Quantity x price must equal the line total to the cent; when pricing rules make it differ, send 1 x total.
    const exact = l.unitCents * l.quantity === l.lineTotalCents;
    lines.push(exact
      ? { amount: l.lineTotalCents, item, description: l.name, qty: l.quantity, unit: l.unitCents, date: o.dates.event }
      : { amount: l.lineTotalCents, item, description: l.quantity > 1 ? `${l.name} × ${l.quantity}` : l.name, date: o.dates.event });
  }
  const setup = o.lines.reduce((s, l) => s + (l.setupSurfaceFeeCents ?? 0), 0) || n('setupSurfaceCents');
  if (setup) lines.push({ amount: setup, item: items.setup_fee, description: 'Setup surface fee' });
  if (ord.travelFeeCents) lines.push({ amount: ord.travelFeeCents, item: items.travel, description: 'Travel fee' });
  if (ord.eventLocationFeeCents) lines.push({ amount: ord.eventLocationFeeCents, item: items.location_fee, description: 'Event location fee' });
  if (ord.miscFeesCents) lines.push({ amount: ord.miscFeesCents, item: items.misc, description: 'Misc. fees' });
  const waiver = n('damageWaiverCents');
  if (waiver) lines.push({ amount: waiver, item: items.waiver, description: 'Damage waiver' });
  const preTax = n('preTaxDiscountCents', ord.discountAfterTax ? 0 : ord.discountCents);
  if (preTax) lines.push({ amount: -preTax, item: items.discount, description: ord.discountNote ? `Discount: ${ord.discountNote}` : 'Discount' });
  const coupon = n('couponCents', ord.couponCents);
  if (coupon) lines.push({ amount: -coupon, item: items.discount, description: ord.couponCode ? `Coupon ${ord.couponCode}` : 'Coupon' });
  if (ord.taxCents) lines.push({ amount: ord.taxCents, item: items.tax, description: `Sales tax${ord.taxPercent ? ` (${ord.taxPercent}%)` : ''}, as charged in Rent Hatch` });
  const postTax = n('postTaxDiscountCents', ord.discountAfterTax ? ord.discountCents : 0);
  if (postTax) lines.push({ amount: -postTax, item: items.discount, description: ord.discountNote ? `Discount after tax: ${ord.discountNote}` : 'Discount after tax' });
  const credit = n('creditCents', ord.creditCents);
  if (credit) {
    const codes = o.creditsUsed.map((c) => c.code).filter(Boolean).join(', ');
    lines.push({ amount: -credit, item: items.discount, description: codes ? `Credit applied (${codes})` : 'Credit applied' });
  }
  const { tipCents, feeCents } = paidExtras(o);
  if (tipCents) lines.push({ amount: tipCents, item: items.tip, description: 'Tip for the crew' });
  if (feeCents) lines.push({ amount: feeCents, item: items.card_fee, description: 'Card fee' });
  const totalCents = ord.totalCents + tipCents + feeCents;
  const diff = totalCents - lines.reduce((s, l) => s + l.amount, 0);
  if (diff) lines.push({ amount: diff, item: items.adjustment, description: 'Rounding adjustment (matches the Rent Hatch total)' });

  const body = {
    CustomerRef: customer,
    DocNumber: ord.number.slice(0, 21),
    TxnDate: o.dates.booked,
    DueDate: balanceDueDate(o.dates.event, profile),
    ShipDate: o.dates.event,
    BillEmail: billEmail ? { Address: billEmail.slice(0, 100) } : undefined,
    BillAddr: qboAddress(billing),
    ShipAddr: qboAddress({ line1: ord.eventLine1, line2: ord.eventLine2, city: ord.eventCity, region: ord.eventRegion, postalCode: ord.eventPostalCode, country: ord.eventCountry }),
    PrivateNote: `Rent Hatch order ${ord.number}: ${appUrl.replace(/\/$/, '')}/${profile.slug}/orders/${ord.id}`.slice(0, 4000),
    // QuickBooks never emails the customer: Rent Hatch already sends the quote, invoice and receipts.
    EmailStatus: 'NotSet',
    Line: lines.map(salesLine),
  };
  return { body, totalCents };
}

// ---- payments, credit memos, refunds, gift cards ------------------------------------------------------------------

export const METHOD_NAMES: Record<string, string> = {
  card: 'Credit Card', cash: 'Cash', check: 'Check', zelle: 'Zelle', venmo: 'Venmo', cash_app: 'Cash App', ach: 'Bank transfer', link: 'Payment link', gift_card: 'Gift card', quickbooks: 'QuickBooks Payment', other: 'Other', free: 'Other',
};

export const paymentTotalCents = (p: AccountingPayment['payment']) => p.amountCents + p.tipCents + p.feeCents;

/** A payment applied to its invoice. `appliedCents` is at most what is still open on the invoice (any rest stays as credit). */
export function paymentBody(r: AccountingPayment, customer: Ref, invoiceId: string, method: Ref, depositAccount: string | undefined, appliedCents: number) {
  const p = r.payment;
  const total = paymentTotalCents(p);
  const parts = [p.tipCents ? `tip ${money(p.tipCents)}` : '', p.feeCents ? `card fee ${money(p.feeCents)}` : ''].filter(Boolean).join(', ');
  return {
    CustomerRef: customer, TotalAmt: dollars(total), TxnDate: r.day, PaymentMethodRef: method,
    PaymentRefNum: (p.reference || p.number).slice(0, 21),
    PrivateNote: `Rent Hatch payment ${p.number}${p.cardLast4 ? ` · card •${p.cardLast4}` : ''}${parts ? ` · includes ${parts}` : ''}`.slice(0, 4000),
    ...(depositAccount ? { DepositToAccountRef: { value: depositAccount } } : {}),
    Line: appliedCents > 0 ? [{ Amount: dollars(Math.min(appliedCents, total)), LinkedTxn: [{ TxnId: invoiceId, TxnType: 'Invoice' }] }] : [],
  };
}

/** A credit memo (gift card used on an order, or the unpaid part of a cancelled order). */
export function creditMemoBody(p: { customer: Ref; day: string; docNumber: string; item: Ref; cents: number; description: string; note: string }) {
  return {
    CustomerRef: p.customer, TxnDate: p.day, DocNumber: p.docNumber.slice(0, 21), PrivateNote: p.note.slice(0, 4000),
    Line: [salesLine({ amount: p.cents, item: p.item, description: p.description })],
  };
}

/** A $0 payment that applies a credit memo to an invoice (links both, moves no money). */
export function applyCreditBody(p: { customer: Ref; day: string; invoiceId: string; memoId: string; cents: number; note: string }) {
  return {
    CustomerRef: p.customer, TotalAmt: 0, TxnDate: p.day, PrivateNote: p.note.slice(0, 4000),
    Line: [
      { Amount: dollars(p.cents), LinkedTxn: [{ TxnId: p.invoiceId, TxnType: 'Invoice' }] },
      { Amount: dollars(p.cents), LinkedTxn: [{ TxnId: p.memoId, TxnType: 'CreditMemo' }] },
    ],
  };
}

/** What was never paid on a cancelled order: the invoice total less everything received. 0 when nothing is left open. */
export function cancelledOpenCents(o: AccountingOrder, invoiceTotalCents: number) {
  const received = o.payments.filter((p) => p.status !== 'void').reduce((s, p) => s + p.amountCents + p.tipCents + p.feeCents, 0);
  return Math.max(0, invoiceTotalCents - received);
}

export function refundReceiptBody(r: AccountingRefund, customer: Ref, item: Ref, method: Ref, fromAccount: string) {
  const f = r.refund;
  return {
    CustomerRef: customer, TxnDate: r.day, DocNumber: f.number.slice(0, 21), DepositToAccountRef: { value: fromAccount }, PaymentMethodRef: method,
    PrivateNote: `Rent Hatch refund ${f.number} for order ${r.order.number}${f.reason ? ` · ${f.reason.slice(0, 200)}` : ''}`,
    Line: [salesLine({ amount: f.amountCents, item, description: f.reason?.slice(0, 200) || `Refund for order ${r.order.number}` })],
  };
}

/** A gift card sold: a sales receipt for the gift card item, which posts to the gift card liability. */
export function giftCardSaleBody(g: AccountingGiftCard, item: Ref, method: Ref, depositAccount: string | undefined) {
  return {
    TxnDate: g.day, DocNumber: `GC-${g.last4}`, PaymentMethodRef: method, PrivateNote: `Rent Hatch gift card ending ${g.last4}${g.recipient ? ` for ${g.recipient.slice(0, 80)}` : ''}`,
    ...(depositAccount ? { DepositToAccountRef: { value: depositAccount } } : {}),
    Line: [salesLine({ amount: g.cents, item, description: `Gift card ending ${g.last4}` })],
  };
}
