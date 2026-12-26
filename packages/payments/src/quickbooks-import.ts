/**
 * Bring orders in from QuickBooks (the other way round from the sync): invoices become booked or completed orders with
 * their payments, sales receipts become orders paid in full, open estimates become quotes. Refund receipts and credit
 * memos are listed for the owner to record by hand (Rent Hatch cannot tell which order and outcome they belong to).
 *
 * Preview first: every document is mapped (customer, location, event date, lines) and priced the Rent Hatch way; a
 * document whose Rent Hatch total is not exactly the QuickBooks total is not imported. The import then writes each
 * order in its final state without any message (see importAccountingOrder), links it to its QuickBooks record and runs
 * the baseline pass, so nothing goes back to QuickBooks now and a later change in Rent Hatch updates the same invoice.
 * Running it again never duplicates anything.
 */
import {
  accountingImportContext, accountingTokens, acquireSyncLease, getAccountingPrefs, importAccountingOrder, logSync, priceImportedOrder, refreshAccountingTokens,
  releaseSyncLease, type AccountingImportContext, type Db, type ImportedOrderSpec,
} from '@rental/db';
import { wallTimeToUtc, type OrderInput } from '@rental/core';
import type { CustomerInput } from '@rental/kernel';
import { qboClient, refreshQboTokens, type QboClient } from './quickbooks';
import { baselineImported } from './quickbooks-sync';

type Fetch = typeof fetch;
type R = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- QuickBooks records

export type ItemTarget =
  | { kind: 'product'; productId: string }
  | { kind: 'travel' | 'waiver' | 'discount' | 'misc' | 'custom' };
export type ImportMapping = Record<string, ItemTarget>;

export type ImportItem = { id: string; name: string; uses: number; target: ItemTarget; suggested: boolean };
export type ImportDoc = {
  kind: ImportedOrderSpec['kind']; remoteId: string; number: string; documentDate: string; eventDate: string;
  eventDateFrom: 'message' | 'ship date' | 'service date' | 'document date';
  customer: string; customerNew: boolean; location: string; status: ImportedOrderSpec['status'];
  totalCents: number; paidCents: number; rentHatchTotalCents: number | null;
  problems: string[]; notes: string[]; already: boolean;
};
export type ImportPreview = {
  from: string;
  counts: { invoices: number; salesReceipts: number; estimates: number; payments: number; refundReceipts: number; creditMemos: number };
  items: ImportItem[];
  docs: ImportDoc[];
  /** Not imported: to record by hand. */
  byHand: { kind: 'refund receipt' | 'credit memo' | 'estimate'; number: string; date: string; totalCents: number; why: string }[];
  ready: number;
  /** The products an item can become (for the item list). */
  products: { id: string; name: string }[];
};

const cents = (v: unknown) => Math.round(Number(v ?? 0) * 100);
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const iso = (y: number, m: number, d: number) => {
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d ? `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}` : null;
};

/** The first date written in a text: 3/24/26, 3/24/2026, 2026-03-24, October 17, 2026, Oct 10th (year from `yearOf`). */
export function dateInText(text: string, yearOf: string): string | null {
  const t = text.replace(/\s+/g, ' ');
  const found: { at: number; day: string }[] = [];
  for (const m of t.matchAll(/\b(\d{4})-(\d{1,2})-(\d{1,2})\b/g)) { const d = iso(+m[1]!, +m[2]!, +m[3]!); if (d) found.push({ at: m.index!, day: d }); }
  for (const m of t.matchAll(/\b(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})\b/g)) {
    const y = m[3]!.length === 2 ? 2000 + +m[3]! : +m[3]!;
    const d = iso(y, +m[1]!, +m[2]!);
    if (d) found.push({ at: m.index!, day: d });
  }
  for (const m of t.matchAll(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.? (\d{1,2})(?:st|nd|rd|th)?\b(?:,? (\d{4}))?/gi)) {
    const d = iso(m[3] ? +m[3] : +yearOf.slice(0, 4), MONTHS.indexOf(m[1]!.toLowerCase().slice(0, 3)) + 1, +m[2]!);
    if (d) found.push({ at: m.index!, day: d });
  }
  return found.sort((a, b) => a.at - b.at)[0]?.day ?? null;
}

const words = (s: string) => s.toLowerCase().replace(/\([^)]*\)/g, ' ').split(/[^a-z0-9]+/).filter((w) => w && !['with', 'and', 'the', 'a'].includes(w));
const squash = (s: string) => words(s).join('');
/** "Rockwall:4-Person Rockwall (SA)" -> leaf "4-Person Rockwall (SA)", hint "SA". */
const leafOf = (name: string) => name.split(':').pop()!.trim();
const hintOf = (name: string) => leafOf(name).match(/\(([^)]+)\)\s*$/)?.[1]?.trim() ?? null;

/** What a QuickBooks item becomes: a product (same name, words in any order, or the item the sync made), or a fee. */
export function suggestTarget(item: { id: string; name: string }, ctx: Pick<AccountingImportContext, 'products' | 'productByRemote'>, setupItems: Record<string, string>): ItemTarget {
  const linked = ctx.productByRemote.get(item.id);
  if (linked && ctx.products.some((p) => p.id === linked)) return { kind: 'product', productId: linked };
  const setupKey = Object.entries(setupItems).find(([, id]) => id === item.id)?.[0];
  if (setupKey === 'travel') return { kind: 'travel' };
  if (setupKey === 'waiver') return { kind: 'waiver' };
  if (setupKey === 'discount') return { kind: 'discount' };
  if (setupKey && setupKey !== 'rental') return { kind: setupKey === 'gift_card' ? 'custom' : 'misc' };
  const leaf = leafOf(item.name);
  if (/travel|delivery|mileage|trip charge/i.test(leaf)) return { kind: 'travel' };
  if (/waiver/i.test(leaf)) return { kind: 'waiver' };
  if (/discount/i.test(leaf)) return { kind: 'discount' };
  const key = squash(leaf);
  const set = words(leaf).sort().join(' ');
  const same = ctx.products.filter((p) => squash(p.name) === key || words(p.name).sort().join(' ') === set);
  if (same.length === 1) return { kind: 'product', productId: same[0]!.id };
  // "Rockwall-1": the one product with all its words (numbers aside); of several, the plainest (fewest words).
  const need = words(leaf).filter((w) => !/^\d+$/.test(w));
  const having = need.length ? ctx.products.filter((p) => need.every((w) => words(p.name).includes(w))).sort((a, b) => words(a.name).length - words(b.name).length) : [];
  if (having.length === 1 || (having.length > 1 && words(having[0]!.name).length < words(having[1]!.name).length)) return { kind: 'product', productId: having[0]!.id };
  if (/holiday|fee|surcharge|overtime|setup|set-up|after hours|hours/i.test(leaf)) return { kind: 'misc' };
  return { kind: 'custom' };
}

async function all(qbo: QboClient, entity: string, where: string) {
  const out: R[] = [];
  for (let s = 1; ; s += 1000) {
    const page = await qbo.query<R>(entity, `${where} startposition ${s}`, 1000);
    out.push(...page);
    if (page.length < 1000) break;
  }
  return out;
}

/** Item lines, with bundles (groups) opened up. */
function itemLines(doc: R): R[] {
  const out: R[] = [];
  for (const l of (doc.Line as R[] | undefined) ?? []) {
    if (l.DetailType === 'SalesItemLineDetail') out.push(l);
    else if (l.DetailType === 'GroupLineDetail') out.push(...((l.GroupLineDetail?.Line as R[] | undefined) ?? []).filter((x) => x.DetailType === 'SalesItemLineDetail'));
  }
  return out;
}

type Loaded = {
  qbo: QboClient; ctx: AccountingImportContext; setupItems: Record<string, string>; customers: Map<string, R>; today: string;
  /** The workspace's formula works the waiver out after the discount (then the % is of what is left). */
  waiverAfterDiscount: boolean;
  invoices: R[]; receipts: R[]; estimates: R[]; payments: R[]; refunds: R[]; memos: R[];
};

async function load(db: Db, tenantId: string, from: string, f?: Fetch): Promise<Loaded> {
  const conn = await accountingTokens(db, tenantId);
  if (!conn) throw new Error('QuickBooks is not connected.');
  const qbo = qboClient({ env: conn.environment, realmId: conn.realmId, fetch: f, token: () => refreshAccountingTokens(db, tenantId, (rt) => refreshQboTokens(rt, f)) });
  const w = `TxnDate >= '${from}'`;
  const [invoices, receipts, estimates, payments, refunds, memos] = [
    await all(qbo, 'Invoice', w), await all(qbo, 'SalesReceipt', w), await all(qbo, 'Estimate', w), await all(qbo, 'Payment', w), await all(qbo, 'RefundReceipt', w), await all(qbo, 'CreditMemo', w),
  ];
  const custIds = [...new Set([...invoices, ...receipts, ...estimates].map((d) => d.CustomerRef?.value).filter(Boolean))] as string[];
  const customers = new Map<string, R>();
  for (let i = 0; i < custIds.length; i += 100) {
    const ids = custIds.slice(i, i + 100).map((id) => `'${qbo.esc(id)}'`).join(', ');
    for (const c of await qbo.query<R>('Customer', `Id in (${ids})`, 1000)) customers.set(String(c.Id), c);
  }
  const ctx = await accountingImportContext(db, tenantId);
  const waiverAfterDiscount = !!(await getAccountingPrefs(db, tenantId)).booking.pricingFormula?.waiverAfterDiscount;
  const tz = ctx.locations[0]?.timezone ?? 'UTC';
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  // What Rent Hatch itself sent there (gift card sales, refunds, credit memos) is left out: it is already here.
  const outside = (entity: string) => (r: R) => !ctx.madeHere.has(`${entity}:${r.Id}`);
  return {
    qbo, ctx, setupItems: conn.settings.setup?.items ?? {}, customers, today, invoices, estimates, payments, waiverAfterDiscount,
    receipts: receipts.filter(outside('sales_receipt')), refunds: refunds.filter(outside('refund')), memos: memos.filter(outside('credit_memo')),
  };
}

function customerInput(c: R | undefined, fallbackName: string): CustomerInput {
  const email = c?.PrimaryEmailAddr?.Address?.trim() || undefined;
  const digits = String(c?.PrimaryPhone?.FreeFormNumber ?? '').replace(/\D/g, '');
  const phone = digits.length === 10 ? `+1${digits}` : digits.length === 11 && digits.startsWith('1') ? `+${digits}` : undefined;
  const first = c?.GivenName?.trim() || undefined;
  const last = c?.FamilyName?.trim() || undefined;
  const company = c?.CompanyName?.trim() || (!first && !last ? (c?.DisplayName ?? fallbackName).trim() : undefined);
  const a = c?.BillAddr ?? {};
  return {
    kind: !first && !last ? 'organization' : 'individual', firstName: first, lastName: last, companyName: company, email, phone, phoneSecondary: undefined,
    address: { line1: a.Line1 || undefined, line2: a.Line2 || undefined, city: a.City || undefined, region: a.CountrySubDivisionCode || undefined, postalCode: a.PostalCode || undefined, country: (a.Country && a.Country.length === 2 ? a.Country : 'US').toUpperCase() },
    source: 'QuickBooks', notes: 'Imported from QuickBooks.', tags: [], referredByCustomerId: null,
    // Never asked in Rent Hatch: no texts or marketing until they say yes.
    smsOptIn: false, marketingOptIn: false, taxExempt: false,
  };
}

type Plan = { doc: ImportDoc; spec: ImportedOrderSpec | null };

function plan(l: Loaded, kind: ImportedOrderSpec['kind'], d: R, mapping: ImportMapping, items: Map<string, ImportItem>): Plan {
  const problems: string[] = [];
  const notes: string[] = [];
  const number = String(d.DocNumber || `QB-${d.Id}`).slice(0, 40);
  const documentDate = String(d.TxnDate);
  const total = cents(d.TotalAmt);
  const lines = itemLines(d);

  // Event date: written in the message or note, else the ship date, else a line's service date, else the document date.
  const text = [d.CustomerMemo?.value, d.PrivateNote, ...lines.map((x) => x.Description)].filter(Boolean).join(' \n ');
  let eventDate = dateInText(String(d.CustomerMemo?.value ?? '') + ' \n ' + String(d.PrivateNote ?? ''), documentDate);
  let eventDateFrom: ImportDoc['eventDateFrom'] = 'message';
  if (!eventDate && d.ShipDate) { eventDate = d.ShipDate; eventDateFrom = 'ship date'; }
  const svc = lines.map((x) => x.SalesItemLineDetail?.ServiceDate).find(Boolean);
  if (!eventDate && svc) { eventDate = svc; eventDateFrom = 'service date'; }
  if (!eventDate) { eventDate = dateInText(text, documentDate) ?? documentDate; eventDateFrom = eventDate === documentDate ? 'document date' : 'message'; }
  if (eventDateFrom === 'document date') notes.push('No event date in QuickBooks: the invoice date is used. Check it.');

  // Location: a name like "4-Person Rockwall (Troy)" says which warehouse; else the main one.
  const hints = lines.map((x) => hintOf(String(x.SalesItemLineDetail?.ItemRef?.name ?? ''))).filter(Boolean) as string[];
  const loc = l.ctx.locations.find((x) => hints.some((h) => x.code?.toLowerCase() === h.toLowerCase() || x.name.toLowerCase().startsWith(h.toLowerCase()))) ?? l.ctx.locations[0];
  if (!loc) problems.push('Add a location in Rent Hatch first.');

  // Lines -> the Rent Hatch order.
  const productLines: OrderInput['lines'] = [];
  const customLines: OrderInput['lines'] = [];
  let travel = 0, waiver = 0, discount = 0, misc = 0, merch = 0;
  for (const x of lines) {
    const ref = x.SalesItemLineDetail?.ItemRef ?? {};
    const id = String(ref.value ?? '');
    const item = items.get(id)!;
    const target = mapping[id] ?? item.target;
    const amt = cents(x.Amount);
    const name = String(x.Description || leafOf(String(ref.name ?? 'Item'))).replace(/\s+/g, ' ').trim().slice(0, 160);
    const taxable = x.SalesItemLineDetail?.TaxCodeRef?.value === 'TAX';
    if (target.kind === 'discount' || amt < 0) { discount += Math.abs(amt); continue; }
    if (target.kind === 'travel') { travel += amt; continue; }
    if (target.kind === 'waiver') { waiver += amt; continue; }
    if (target.kind === 'misc') { misc += amt; continue; }
    // A rental line is one line at the QuickBooks amount (QuickBooks' quantity is often hours, not units).
    const line = { productId: target.kind === 'product' ? target.productId : null, name, serviceMode: 'staffed' as const, quantity: 1, flatRate: true, overridePrice: amt / 100, taxable, lineId: null, basePrice: null, extraRate: null };
    if (target.kind === 'product') { productLines.push(line); merch += amt; } else customLines.push(line);
  }
  for (const x of ((d.Line as R[] | undefined) ?? []).filter((y) => y.DetailType === 'DiscountLineDetail')) discount += Math.abs(cents(x.Amount));

  // The waiver is a % of the rental items (of what is left after the discount, when the workspace works it out that
  // way); when no % (3 decimals) gives the exact cents, it is a line of its own.
  let waiverPercent: number | null = null;
  if (waiver) {
    const base = l.waiverAfterDiscount ? Math.max(0, merch - Math.min(merch, discount)) : merch;
    const exact = base ? (waiver / base) * 100 : 0;
    waiverPercent = [0, -0.001, 0.001, -0.002, 0.002].map((dlt) => Math.round((exact + dlt) * 1000) / 1000).find((p) => p > 0 && Math.round((base * p) / 100) === waiver) ?? null;
    if (waiverPercent == null) customLines.push({ productId: null, name: 'Damage waiver', serviceMode: 'staffed', quantity: 1, flatRate: true, overridePrice: waiver / 100, taxable: false, lineId: null, basePrice: null, extraRate: null });
  }
  const tax = cents(d.TxnTaxDetail?.TotalTax);
  const taxedBase = lines.filter((x) => x.SalesItemLineDetail?.TaxCodeRef?.value === 'TAX').reduce((s, x) => s + cents(x.Amount), 0);
  const taxPercent = tax && taxedBase ? Math.round((tax / taxedBase) * 100_000) / 1000 : 0;

  const tz = loc?.timezone ?? 'UTC';
  const ship = d.ShipAddr?.Line1 ? d.ShipAddr : null;
  const addr = ship ?? d.BillAddr ?? {};
  const qbCustomer = l.customers.get(String(d.CustomerRef?.value));
  const customerName = String(qbCustomer?.DisplayName ?? d.CustomerRef?.name ?? 'Customer');
  const memo = String(d.CustomerMemo?.value ?? '').trim();
  const word = kind === 'invoice' ? 'invoice' : kind === 'sales_receipt' ? 'sales receipt' : 'estimate';
  const input: Omit<OrderInput, 'customerId'> = {
    locationId: loc?.id ?? '00000000-0000-0000-0000-000000000000',
    eventType: undefined,
    startsAt: wallTimeToUtc(eventDate, '09:00', tz), endsAt: wallTimeToUtc(eventDate, '17:00', tz), multiDay: false,
    eventSameAsBilling: !ship, eventLocationName: undefined,
    eventAddress: { line1: addr.Line1 || undefined, line2: addr.Line2 || undefined, city: addr.City || undefined, region: addr.CountrySubDivisionCode || undefined, postalCode: addr.PostalCode || undefined, country: 'US' },
    eventContactName: undefined, eventContactMobile: undefined, eventContactEmail: undefined, contactConfirmed: false, customerAddressId: null,
    eventMiles: null, milesOverridden: false, setupSurface: null, eventLocationFee: false, eventLocationFeeAmount: 0,
    billing: { name: customerName.slice(0, 160), email: d.BillEmail?.Address || undefined, phone: undefined, phone2: undefined },
    salespersonUserId: null, referredByCustomerId: null,
    lines: [...productLines, ...customLines],
    damageWaiver: waiverPercent != null, damageWaiverPercent: waiverPercent ?? 0,
    travelFee: travel / 100, travelFeeOverridden: true, travelInfo: null, miscFees: misc / 100,
    discount: discount ? { kind: 'amount', value: discount / 100, afterTax: false } : null, discountNote: discount ? 'From QuickBooks' : undefined,
    couponCode: undefined, coupon: 0, credits: [], taxPercent, taxOverridden: true,
    deposit: { kind: 'none', value: 0 }, source: 'QuickBooks import',
    internalNotes: [
      `Imported from QuickBooks ${word} ${number} (dated ${documentDate}).`,
      eventDateFrom === 'document date' ? 'The event date is the invoice date (no date in QuickBooks): check it.' : `Event date from the QuickBooks ${eventDateFrom}.`,
      'Event times are not in QuickBooks: 9 am to 5 pm is shown.',
      memo ? `Message on the ${word}: ${memo}` : '',
      d.PrivateNote ? `QuickBooks note: ${String(d.PrivateNote).trim()}` : '',
    ].filter(Boolean).join('\n').slice(0, 4000),
    customerNotes: undefined, setupMapFileId: null,
  };
  if (!input.lines.length && !travel && !misc) problems.push('No lines to import.');

  // Payments: the ones applied to this invoice (one invoice each), the deposit on it, or the receipt itself.
  const payments: ImportedOrderSpec['payments'] = [];
  const noon = (day: string) => wallTimeToUtc(day, '12:00', tz);
  if (kind === 'invoice') {
    for (const p of l.payments) {
      const parts = ((p.Line as R[] | undefined) ?? []).filter((pl) => ((pl.LinkedTxn as R[] | undefined) ?? []).some((t) => t.TxnType === 'Invoice'));
      for (const pl of parts) {
        if (!((pl.LinkedTxn as R[]) ?? []).some((t) => t.TxnType === 'Invoice' && String(t.TxnId) === String(d.Id))) continue;
        const amt = cents(pl.Amount);
        if (amt <= 0) continue;
        payments.push({ remoteId: parts.length > 1 ? `multi:${p.Id}:${d.Id}` : String(p.Id), syncToken: parts.length > 1 ? null : p.SyncToken, amountCents: amt, receivedAt: noon(p.TxnDate), reference: p.PaymentRefNum || null, note: `Imported from QuickBooks (payment ${p.Id})` });
      }
    }
    if (cents(d.Deposit) > 0) payments.push({ remoteId: `dep:${d.Id}`, amountCents: cents(d.Deposit), receivedAt: noon(documentDate), note: 'Deposit recorded on the QuickBooks invoice' });
    const paidInQbo = total - cents(d.Balance);
    const found = payments.reduce((s, p) => s + p.amountCents, 0);
    if (found !== paidInQbo) problems.push(`QuickBooks shows $${(paidInQbo / 100).toFixed(2)} paid, but payments for $${(found / 100).toFixed(2)} were found (the rest may be a credit or a payment dated before ${documentDate}). Record it in QuickBooks as a payment on this invoice, or choose an earlier From date.`);
  } else if (kind === 'sales_receipt' && total > 0) {
    payments.push({ remoteId: `sr:${d.Id}`, amountCents: total, receivedAt: noon(documentDate), reference: d.PaymentRefNum || null, note: 'Paid on the QuickBooks sales receipt' });
  }

  const allZero = lines.every((x) => cents(x.Amount) === 0);
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const status: ImportedOrderSpec['status'] = kind === 'estimate' ? 'quote_sent' : total === 0 && allZero ? 'cancelled' : eventDate < today ? 'completed' : 'booked';
  if (status === 'cancelled') notes.push('A $0 invoice: imported as cancelled.');

  const remoteCustomer = String(d.CustomerRef?.value ?? '');
  const existing = l.ctx.customerByRemote.get(remoteCustomer)
    ?? (qbCustomer?.PrimaryEmailAddr?.Address ? l.ctx.customerByEmail.get(String(qbCustomer.PrimaryEmailAddr.Address).toLowerCase()) : undefined);
  const already = l.ctx.importedRemote.has(`${kind === 'estimate' ? 'estimate' : 'invoice'}:${kind === 'sales_receipt' ? `sr:${d.Id}` : d.Id}`);
  if (!already && l.ctx.orderNumbers.has(number)) problems.push(`An order numbered ${number} already exists in Rent Hatch.`);
  if (d.CurrencyRef?.value && d.CurrencyRef.value !== 'USD') notes.push(`In ${d.CurrencyRef.value}.`);

  const doc: ImportDoc = {
    kind, remoteId: String(d.Id), number, documentDate, eventDate, eventDateFrom, customer: customerName, customerNew: !existing, location: loc?.name ?? '-', status,
    totalCents: total, paidCents: payments.reduce((s, p) => s + p.amountCents, 0), rentHatchTotalCents: null, problems, notes, already,
  };
  const spec: ImportedOrderSpec | null = loc ? {
    kind, remoteId: String(d.Id), syncToken: d.SyncToken ?? null, number,
    customer: existing ? { id: existing, remoteId: remoteCustomer || undefined } : { remoteId: remoteCustomer, input: customerInput(qbCustomer, customerName) },
    status, documentDate, quoteExpiresOn: d.ExpirationDate ?? null, input, expectedTotalCents: total, payments,
  } : null;
  return { doc, spec };
}

async function build(db: Db, tenantId: string, l: Loaded, mapping: ImportMapping) {
  const items = new Map<string, ImportItem>();
  for (const d of [...l.invoices, ...l.receipts, ...l.estimates]) {
    for (const x of itemLines(d)) {
      const ref = x.SalesItemLineDetail?.ItemRef ?? {};
      const id = String(ref.value ?? '');
      const cur = items.get(id);
      if (cur) { cur.uses++; continue; }
      const target = suggestTarget({ id, name: String(ref.name ?? '') }, l.ctx, l.setupItems);
      items.set(id, { id, name: String(ref.name ?? id), uses: 1, target: mapping[id] ?? target, suggested: !mapping[id] });
    }
  }
  const byHand: ImportPreview['byHand'] = [];
  const openEstimates = l.estimates.filter((e) => !e.TxnStatus || e.TxnStatus === 'Pending');
  for (const e of l.estimates.filter((x) => !openEstimates.includes(x))) byHand.push({ kind: 'estimate', number: String(e.DocNumber ?? e.Id), date: e.TxnDate, totalCents: cents(e.TotalAmt), why: `${e.TxnStatus}: not imported (an accepted estimate comes in as its invoice).` });
  for (const r of l.refunds) byHand.push({ kind: 'refund receipt', number: String(r.DocNumber ?? r.Id), date: r.TxnDate, totalCents: cents(r.TotalAmt), why: 'Record it on its order (Cancel or Refund).' });
  for (const m of l.memos) byHand.push({ kind: 'credit memo', number: String(m.DocNumber ?? m.Id), date: m.TxnDate, totalCents: cents(m.TotalAmt), why: 'Record it on its order as a discount, credit or refund.' });

  const plans = [
    ...l.invoices.map((d) => plan(l, 'invoice', d, mapping, items)),
    ...l.receipts.map((d) => plan(l, 'sales_receipt', d, mapping, items)),
    ...openEstimates.map((d) => plan(l, 'estimate', d, mapping, items)),
  ].sort((a, b) => a.doc.eventDate.localeCompare(b.doc.eventDate) || a.doc.number.localeCompare(b.doc.number));

  // QuickBooks numbers invoices, receipts and estimates separately: two with the same number cannot both be an order.
  const seen = new Set<string>();
  for (const p of plans) {
    if (p.doc.already) continue;
    if (seen.has(p.doc.number)) p.doc.problems.push(`Another QuickBooks document in this import is also numbered ${p.doc.number}. Renumber one in QuickBooks.`);
    seen.add(p.doc.number);
  }

  // Price each one the Rent Hatch way: it must come to exactly the QuickBooks total.
  const prefs = await getAccountingPrefs(db, tenantId);
  for (const p of plans) {
    if (!p.spec || p.doc.already || p.doc.problems.length) continue;
    try {
      const cid = 'id' in p.spec.customer ? p.spec.customer.id : null;
      const t = await priceImportedOrder(db, tenantId, p.spec.input, cid, prefs);
      p.doc.rentHatchTotalCents = t;
      if (t != null && t !== p.doc.totalCents) p.doc.problems.push(`Rent Hatch works it out at $${(t / 100).toFixed(2)}, QuickBooks says $${(p.doc.totalCents / 100).toFixed(2)}.`);
    } catch (e) {
      p.doc.problems.push((e as Error).message);
    }
  }
  const preview: ImportPreview = {
    from: '', counts: { invoices: l.invoices.length, salesReceipts: l.receipts.length, estimates: l.estimates.length, payments: l.payments.length, refundReceipts: l.refunds.length, creditMemos: l.memos.length },
    items: [...items.values()].sort((a, b) => b.uses - a.uses), docs: plans.map((p) => p.doc), byHand, ready: plans.filter((p) => !p.doc.already && !p.doc.problems.length).length,
    products: l.ctx.products.map((x) => ({ id: x.id, name: x.name })),
  };
  return { preview, plans, prefs };
}

/** Read QuickBooks from a date and show what would come in. Writes nothing (a token refresh is saved). */
export async function previewQuickbooksImport(db: Db, tenantId: string, from: string, mapping: ImportMapping = {}, opts: { fetch?: Fetch } = {}): Promise<ImportPreview> {
  const l = await load(db, tenantId, from, opts.fetch);
  const { preview } = await build(db, tenantId, l, mapping);
  return { ...preview, from };
}

/** baselineProblems: imported fine, but QuickBooks' version could not be recorded (e.g. a product never synced); the next sync of those orders sends Rent Hatch's version. */
export type ImportResult = { imported: number; already: number; failed: { number: string; message: string }[]; customersCreated: number; message: string; baselineProblems?: string[] };

/** Import what the preview showed as ready (same date and mapping). Safe to run again. */
export async function runQuickbooksImport(db: Db, tenantId: string, p: { from: string; mapping?: ImportMapping; userId: string; fetch?: Fetch; budgetMs?: number }): Promise<ImportResult> {
  if (!(await acquireSyncLease(db, tenantId))) return { imported: 0, already: 0, failed: [], customersCreated: 0, message: 'A QuickBooks sync is running. Try again in a minute.' };
  const started = Date.now();
  const out: ImportResult = { imported: 0, already: 0, failed: [], customersCreated: 0, message: '' };
  try {
    const l = await load(db, tenantId, p.from, p.fetch);
    const conn = await accountingTokens(db, tenantId);
    if (!conn?.settings.setup) throw new Error('QuickBooks setup has not finished. Press Sync now once, then import.');
    const { plans, prefs } = await build(db, tenantId, l, p.mapping ?? {});
    const actor = { type: 'user' as const, userId: p.userId };
    const done: string[] = [];
    let left = 0;
    for (const x of plans) {
      if (x.doc.already) { out.already++; continue; }
      if (!x.spec || x.doc.problems.length) { out.failed.push({ number: x.doc.number, message: x.doc.problems.join(' ') || 'Not ready.' }); continue; }
      if (Date.now() - started > (p.budgetMs ?? 40_000)) { left++; continue; }
      try {
        const r = await importAccountingOrder(db, tenantId, actor, x.spec, prefs);
        if (!r.created) { out.already++; continue; }
        out.imported++;
        if (r.customerCreated) out.customersCreated++;
        done.push(r.orderId);
        await logSync(db, tenantId, {
          entity: 'invoice', localId: r.orderId, label: r.number, action: 'import', ok: true, userId: p.userId,
          message: `Imported from QuickBooks: $${(x.doc.totalCents / 100).toFixed(2)}, paid $${(x.doc.paidCents / 100).toFixed(2)}, event ${x.doc.eventDate} (${x.doc.status.replace('_', ' ')}).`,
        });
      } catch (e) {
        out.failed.push({ number: x.doc.number, message: (e as Error).message });
      }
    }
    // Baseline: record what Rent Hatch would send for each, writing nothing to QuickBooks.
    if (done.length) {
      const problems = await baselineImported(db, tenantId, { qbo: l.qbo, settings: (await accountingTokens(db, tenantId))!.settings, orderIds: done, userId: p.userId });
      for (const m of problems) await logSync(db, tenantId, { entity: 'invoice', action: 'import', ok: false, message: `After import: ${m}`, userId: p.userId });
      out.baselineProblems = problems;
    }
    out.message = [
      out.imported ? `${out.imported} order${out.imported === 1 ? '' : 's'} imported from QuickBooks.` : 'Nothing new to import.',
      out.already ? `${out.already} already in Rent Hatch.` : '',
      out.failed.length ? `${out.failed.length} not imported (see the list).` : '',
      left ? `${left} more waiting: press Import again.` : '',
      out.baselineProblems?.length ? `${out.baselineProblems.length} could not be matched to QuickBooks' version (see the sync log): if that order is changed and synced, Rent Hatch's version replaces it in QuickBooks.` : '',
    ].filter(Boolean).join(' ');
    return out;
  } finally {
    await releaseSyncLease(db, tenantId);
  }
}
