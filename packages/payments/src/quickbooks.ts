/**
 * QuickBooks Online (accounting). The owner connects with Intuit's own sign-in (OAuth 2.0); Rent Hatch then sends,
 * one way, what the accountant needs: customers, an invoice for each booked event order (updated when it changes,
 * voided when it is cancelled with nothing paid), payments applied to that invoice, and refunds as refund receipts.
 * Each record is sent once (links remember QuickBooks' ids) and every send is logged in plain words.
 *
 * Invoices always total exactly what Rent Hatch says: rental lines, fees and tax are separate lines, and credits,
 * discounts and rounding go on one discount or adjustment line. All lines are marked non-taxable so QuickBooks'
 * automated sales tax does not add tax a second time; Rent Hatch's tax is its own "Sales tax" line.
 *
 * Needs QBO_CLIENT_ID, QBO_CLIENT_SECRET (and QBO_ENVIRONMENT=sandbox|production). Without them the button is hidden.
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  accountingTokens, getLinks, logSync, markAccountingSynced, ordersToSync, paymentsToSync, refreshAccountingTokens, refundsToSync, saveLink,
  type AccountingSettings, type Db, type SyncOrder,
} from '@rental/db';

export const quickbooksConfigured = () => !!(process.env.QBO_CLIENT_ID?.trim() && process.env.QBO_CLIENT_SECRET?.trim());
export const quickbooksEnvironment = (): 'sandbox' | 'production' => (process.env.QBO_ENVIRONMENT === 'production' ? 'production' : 'sandbox');

const apiBase = (env: 'sandbox' | 'production') => (env === 'production' ? 'https://quickbooks.api.intuit.com' : 'https://sandbox-quickbooks.api.intuit.com');
const MINOR = '75';

type Fetch = typeof fetch;

// ---- Intuit's discovery document ----------------------------------------------------------------------------------

export type QboEndpoints = { authorize: string; token: string; revoke: string };
/** Used only when Intuit's discovery document cannot be read or looks wrong. */
export const QBO_FALLBACK_ENDPOINTS: QboEndpoints = {
  authorize: 'https://appcenter.intuit.com/connect/oauth2',
  token: 'https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer',
  revoke: 'https://developer.api.intuit.com/v2/oauth2/tokens/revoke',
};
const discoveryUrl = () => `https://developer.api.intuit.com/.well-known/openid_${quickbooksEnvironment() === 'production' ? '' : 'sandbox_'}configuration`;
const cache = new Map<string, { until: number; endpoints: QboEndpoints }>();

/** The client secret is sent to these addresses, so only https on intuit.com is accepted. */
const intuitUrl = (v: unknown) => {
  if (typeof v !== 'string') return null;
  try {
    const u = new URL(v);
    return u.protocol === 'https:' && (u.hostname === 'intuit.com' || u.hostname.endsWith('.intuit.com')) ? v : null;
  } catch {
    return null;
  }
};

/** The current OAuth endpoints, from the discovery document, kept for a day (five minutes after a failure). */
export async function qboEndpoints(f: Fetch = fetch, now = Date.now()): Promise<QboEndpoints> {
  const url = discoveryUrl();
  const hit = cache.get(url);
  if (hit && hit.until > now) return hit.endpoints;
  try {
    const r = await f(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(4000) });
    if (!r.ok) throw new Error(`discovery ${r.status}`);
    const d = (await r.json()) as Record<string, unknown>;
    const authorize = intuitUrl(d.authorization_endpoint);
    const token = intuitUrl(d.token_endpoint);
    const revoke = intuitUrl(d.revocation_endpoint);
    if (!authorize || !token || !revoke) throw new Error('discovery document incomplete');
    const endpoints = { authorize, token, revoke };
    cache.set(url, { until: now + 24 * 3_600_000, endpoints });
    return endpoints;
  } catch {
    const endpoints = hit?.endpoints ?? QBO_FALLBACK_ENDPOINTS;
    cache.set(url, { until: now + 5 * 60_000, endpoints });
    return endpoints;
  }
}

/** Intuit's id for a request: their support finds the call with it. */
const tid = (r: Response) => {
  const v = r.headers.get('intuit_tid');
  return v ? ` (intuit_tid ${v.slice(0, 100)})` : '';
};

// ---- the sign-in round trip ---------------------------------------------------------------------------------------

const stateKey = () => createHmac('sha256', process.env.BETTER_AUTH_SECRET || process.env.APP_ENCRYPTION_KEY || 'x').update('rent-hatch:quickbooks-state:v1').digest();
const b64 = (b: Buffer | string) => Buffer.from(b).toString('base64url');
export type QboState = { tenantId: string; slug: string; userId: string; nonce: string; exp: number };

export function signQboState(p: Omit<QboState, 'nonce' | 'exp'>, now = Date.now()) {
  const body = b64(JSON.stringify({ ...p, nonce: b64(randomBytes(16)), exp: now + 10 * 60_000 } satisfies QboState));
  return `${body}.${b64(createHmac('sha256', stateKey()).update(body).digest())}`;
}

export function readQboState(state: string | null | undefined, now = Date.now()): QboState | null {
  if (!state || state.length > 1000) return null;
  const [body, mac] = state.split('.');
  if (!body || !mac) return null;
  const want = Buffer.from(b64(createHmac('sha256', stateKey()).update(body).digest()));
  const got = Buffer.from(mac);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  try {
    const s = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as QboState;
    return s.exp > now && s.tenantId && s.userId && s.nonce ? s : null;
  } catch {
    return null;
  }
}

export async function qboAuthorizeUrl(state: string, redirectUri: string, f: Fetch = fetch) {
  const u = new URL((await qboEndpoints(f)).authorize);
  u.searchParams.set('client_id', process.env.QBO_CLIENT_ID!);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('scope', 'com.intuit.quickbooks.accounting');
  u.searchParams.set('redirect_uri', redirectUri);
  u.searchParams.set('state', state);
  return u.toString();
}

const basic = () => `Basic ${Buffer.from(`${process.env.QBO_CLIENT_ID}:${process.env.QBO_CLIENT_SECRET}`).toString('base64')}`;

type TokenReply = { access_token: string; refresh_token: string; expires_in: number; x_refresh_token_expires_in?: number };
const toTokens = (t: TokenReply) => ({
  accessToken: t.access_token, refreshToken: t.refresh_token, accessExpiresAt: new Date(Date.now() + t.expires_in * 1000),
  refreshExpiresAt: t.x_refresh_token_expires_in ? new Date(Date.now() + t.x_refresh_token_expires_in * 1000) : null,
});

async function tokenCall(body: Record<string, string>, f: Fetch) {
  const r = await f((await qboEndpoints(f)).token, { method: 'POST', headers: { Authorization: basic(), Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body).toString() });
  if (!r.ok) throw new Error(`QuickBooks sign-in failed (${r.status}).${tid(r)}`);
  return toTokens((await r.json()) as TokenReply);
}

export const exchangeQboCode = (code: string, redirectUri: string, f: Fetch = fetch) => tokenCall({ grant_type: 'authorization_code', code, redirect_uri: redirectUri }, f);
export const refreshQboTokens = (refreshToken: string, f: Fetch = fetch) => tokenCall({ grant_type: 'refresh_token', refresh_token: refreshToken }, f);

export async function revokeQbo(refreshToken: string, f: Fetch = fetch) {
  const r = await f((await qboEndpoints(f)).revoke, { method: 'POST', headers: { Authorization: basic(), Accept: 'application/json', 'Content-Type': 'application/json' }, body: JSON.stringify({ token: refreshToken }) });
  if (!r.ok) throw new Error(`QuickBooks did not revoke the token (${r.status}).${tid(r)}`);
}

// ---- the API ------------------------------------------------------------------------------------------------------

export class QboError extends Error {
  constructor(message: string, readonly status: number, readonly detail: string) {
    super(message);
  }
}

export function qboClient(p: { env: 'sandbox' | 'production'; realmId: string; token: () => Promise<string>; fetch?: Fetch }) {
  const f = p.fetch ?? fetch;
  const base = `${apiBase(p.env)}/v3/company/${encodeURIComponent(p.realmId)}`;
  async function call<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
    const sep = path.includes('?') ? '&' : '?';
    const r = await f(`${base}/${path}${sep}minorversion=${MINOR}`, {
      method, headers: { Authorization: `Bearer ${await p.token()}`, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await r.text();
    if (!r.ok) {
      // Intuit explains problems in Fault.Error[].Detail; keep it short and readable for the sync log.
      let detail = text.slice(0, 500);
      try {
        const j = JSON.parse(text) as { Fault?: { Error?: { Message?: string; Detail?: string }[] } };
        detail = j.Fault?.Error?.map((e) => e.Detail || e.Message).filter(Boolean).join('; ') || detail;
      } catch { /* not JSON */ }
      throw new QboError(`QuickBooks said: ${detail.slice(0, 1500)}${tid(r)}`, r.status, detail);
    }
    return JSON.parse(text) as T;
  }
  const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  return {
    query: async <T>(entity: string, where: string) =>
      ((await call<{ QueryResponse: Record<string, T[]> }>('GET', `query?query=${encodeURIComponent(`select * from ${entity} where ${where} maxresults 10`)}`)).QueryResponse[entity] ?? []),
    create: async <T>(entity: string, body: unknown) => (await call<Record<string, T>>('POST', entity.toLowerCase(), body))[entity]!,
    update: async <T>(entity: string, body: unknown) => (await call<Record<string, T>>('POST', entity.toLowerCase(), body))[entity]!,
    void: async (entity: string, body: { Id: string; SyncToken: string }) => (await call<Record<string, unknown>>('POST', `${entity.toLowerCase()}?operation=void`, body))[entity],
    get: async <T>(entity: string, id: string) => (await call<Record<string, T>>('GET', `${entity.toLowerCase()}/${encodeURIComponent(id)}`))[entity]!,
    companyName: async () => (await call<{ CompanyInfo: { CompanyName?: string } }>('GET', `companyinfo/${encodeURIComponent(p.realmId)}`)).CompanyInfo.CompanyName ?? null,
    accounts: async () => ((await call<{ QueryResponse: { Account?: { Id: string; Name: string; AccountType: string; AccountSubType?: string; Active?: boolean }[] } }>('GET',
      `query?query=${encodeURIComponent('select * from Account where Active = true maxresults 1000')}`)).QueryResponse.Account ?? []),
    esc,
  };
}
export type QboClient = ReturnType<typeof qboClient>;

// ---- what an order becomes ---------------------------------------------------------------------------------------

const dollars = (cents: number) => Math.round(cents) / 100;
type Ref = { value: string; name?: string };
export type ItemRefs = { rental: Ref; travel: Ref; locationFee: Ref; waiver: Ref; tax: Ref; adjustment: Ref };

/**
 * The invoice lines for an order: always the order's exact total. Rental lines carry their product names; fees,
 * the damage waiver and tax are their own lines; discounts, credits and rounding are one discount line (or a
 * positive adjustment line when Rent Hatch's total is higher than the parts).
 */
export function invoiceLines(o: SyncOrder, items: ItemRefs) {
  const sales: { amount: number; item: Ref; description: string }[] = [];
  for (const l of o.lines) if (l.lineTotalCents !== 0) sales.push({ amount: l.lineTotalCents, item: items.rental, description: l.quantity > 1 ? `${l.name} × ${l.quantity}` : l.name });
  const summary = (o.order.summary ?? {}) as Record<string, number>;
  if (o.order.travelFeeCents) sales.push({ amount: o.order.travelFeeCents, item: items.travel, description: 'Travel fee' });
  if (o.order.eventLocationFeeCents) sales.push({ amount: o.order.eventLocationFeeCents, item: items.locationFee, description: 'Event location fee' });
  if (summary.damageWaiverCents) sales.push({ amount: summary.damageWaiverCents, item: items.waiver, description: 'Damage waiver' });
  if (o.order.taxCents) sales.push({ amount: o.order.taxCents, item: items.tax, description: 'Sales tax (as charged in Rent Hatch)' });
  const parts = sales.reduce((s, l) => s + l.amount, 0);
  const diff = o.order.totalCents - parts;
  const lines: unknown[] = sales.map((l) => ({
    DetailType: 'SalesItemLineDetail', Amount: dollars(l.amount), Description: l.description,
    SalesItemLineDetail: { ItemRef: l.item, Qty: 1, UnitPrice: dollars(l.amount), TaxCodeRef: { value: 'NON' } },
  }));
  if (diff < 0) lines.push({ DetailType: 'DiscountLineDetail', Amount: dollars(-diff), Description: 'Discounts and credits', DiscountLineDetail: { PercentBased: false } });
  if (diff > 0) lines.push({ DetailType: 'SalesItemLineDetail', Amount: dollars(diff), Description: 'Adjustment', SalesItemLineDetail: { ItemRef: items.adjustment, Qty: 1, UnitPrice: dollars(diff), TaxCodeRef: { value: 'NON' } } });
  return lines;
}

/** What makes an invoice "changed": its total, status and lines. */
export const orderFingerprint = (o: SyncOrder) => `${o.order.status}|${o.order.totalCents}|${o.order.version}`;

const METHOD_NAMES: Record<string, string> = {
  card: 'Credit Card', cash: 'Cash', check: 'Check', zelle: 'Zelle', venmo: 'Venmo', cash_app: 'Cash App', ach: 'Bank transfer', link: 'Payment link', gift_card: 'Gift card', quickbooks: 'QuickBooks Payment', other: 'Other',
};

// ---- the sync ---------------------------------------------------------------------------------------------------

export type SyncResult = { sent: number; skipped: number; failed: number; message: string };

/** Find a QuickBooks record by name, or create it; remember it as a link so it is looked up once. */
async function ensureNamed(db: Db, tenantId: string, qbo: QboClient, entity: 'Item' | 'PaymentMethod', localKey: string, name: string, create: () => unknown): Promise<Ref> {
  const links = await getLinks(db, tenantId, 'item', [localKey]);
  const l = links.get(localKey);
  if (l) return { value: l.remoteId, name };
  const [found] = await qbo.query<{ Id: string }>(entity, `Name = '${qbo.esc(name)}'`);
  const rec = found ?? (await qbo.create<{ Id: string }>(entity, create()));
  await saveLink(db, tenantId, { entity: 'item', localId: localKey, remoteId: rec.Id });
  return { value: rec.Id, name };
}

async function ensureItems(db: Db, tenantId: string, qbo: QboClient, s: AccountingSettings): Promise<ItemRefs> {
  if (!s.incomeAccountId) throw new Error('Choose the income account for rentals in Settings › Accounting first.');
  const item = (key: string, name: string, account = s.incomeAccountId!) =>
    ensureNamed(db, tenantId, qbo, 'Item', `item:${key}`, name, () => ({ Name: name, Type: 'Service', IncomeAccountRef: { value: account } }));
  return {
    rental: await item('rental', 'Rental (Rent Hatch)'),
    travel: await item('travel', 'Travel fee (Rent Hatch)'),
    locationFee: await item('location_fee', 'Event location fee (Rent Hatch)'),
    waiver: await item('waiver', 'Damage waiver (Rent Hatch)'),
    tax: await item('tax', 'Sales tax (Rent Hatch)', s.taxAccountId || s.incomeAccountId),
    adjustment: await item('adjustment', 'Adjustment (Rent Hatch)'),
  };
}

async function ensureCustomer(db: Db, tenantId: string, qbo: QboClient, c: SyncOrder['customer']): Promise<Ref> {
  const l = (await getLinks(db, tenantId, 'customer', [c.id])).get(c.id);
  const display = (c.displayName || [c.firstName, c.lastName].filter(Boolean).join(' ') || c.email || 'Customer').slice(0, 90);
  if (l) return { value: l.remoteId, name: display };
  // Match an existing QuickBooks customer by email first, then by name; else create one.
  const byEmail = c.email ? await qbo.query<{ Id: string; DisplayName: string }>('Customer', `PrimaryEmailAddr = '${qbo.esc(c.email)}'`).catch(() => []) : [];
  const byName = byEmail.length ? byEmail : await qbo.query<{ Id: string; DisplayName: string }>('Customer', `DisplayName = '${qbo.esc(display)}'`);
  const rec = byName[0] ?? (await qbo.create<{ Id: string; DisplayName: string }>('Customer', {
    DisplayName: display, GivenName: c.firstName ?? undefined, FamilyName: c.lastName ?? undefined, CompanyName: c.companyName ?? undefined,
    PrimaryEmailAddr: c.email ? { Address: c.email } : undefined, PrimaryPhone: c.phone ? { FreeFormNumber: c.phone } : undefined,
  }));
  await saveLink(db, tenantId, { entity: 'customer', localId: c.id, remoteId: rec.Id });
  return { value: rec.Id, name: rec.DisplayName };
}

/**
 * One pass for one workspace: invoices for changed orders, then payments, then refunds. Stops at `limit` records of
 * each kind (the next pass continues). Never throws for a single bad record: it is logged and the rest go on.
 */
export async function syncQuickBooks(db: Db, tenantId: string, opts: { limit?: number; fetch?: Fetch; force?: boolean } = {}): Promise<SyncResult> {
  const conn = await accountingTokens(db, tenantId);
  if (!conn) return { sent: 0, skipped: 0, failed: 0, message: 'QuickBooks is not connected.' };
  const s = conn.settings;
  if (!s.enabled && !opts.force) return { sent: 0, skipped: 0, failed: 0, message: 'Sending is switched off in Settings › Accounting.' };
  const limit = opts.limit ?? 50;
  const from = s.syncFrom ?? new Date().toISOString().slice(0, 10);
  const qbo = qboClient({ env: conn.environment, realmId: conn.realmId, fetch: opts.fetch, token: () => refreshAccountingTokens(db, tenantId, (rt) => refreshQboTokens(rt, opts.fetch)) });
  const out: SyncResult = { sent: 0, skipped: 0, failed: 0, message: '' };
  const fail = async (entity: string, localId: string, label: string, action: string, e: unknown) => {
    out.failed++;
    await logSync(db, tenantId, { entity, localId, label, action, ok: false, message: (e as Error).message });
  };

  let items: ItemRefs;
  try {
    items = await ensureItems(db, tenantId, qbo, s);
  } catch (e) {
    await markAccountingSynced(db, tenantId, (e as Error).message);
    await logSync(db, tenantId, { entity: 'setup', action: 'check', ok: false, message: (e as Error).message });
    return { ...out, failed: 1, message: (e as Error).message };
  }

  // 1. Invoices.
  const orderRows = await ordersToSync(db, tenantId, { from, since: opts.force ? null : conn.lastSyncAt, limit });
  const invoiceLinks = await getLinks(db, tenantId, 'invoice', orderRows.map((o) => o.order.id));
  for (const o of orderRows) {
    const link = invoiceLinks.get(o.order.id);
    const fp = orderFingerprint(o);
    if (link?.fingerprint === fp) { out.skipped++; continue; }
    const label = o.order.number;
    try {
      if (o.order.status === 'cancelled') {
        if (!link) { out.skipped++; continue; }
        if (o.order.paidCents === 0) {
          const cur = await qbo.get<{ Id: string; SyncToken: string }>('Invoice', link.remoteId);
          await qbo.void('Invoice', { Id: cur.Id, SyncToken: cur.SyncToken });
          await saveLink(db, tenantId, { entity: 'invoice', localId: o.order.id, remoteId: link.remoteId, fingerprint: fp });
          await logSync(db, tenantId, { entity: 'invoice', localId: o.order.id, label, action: 'void', ok: true, message: 'Cancelled with nothing kept: invoice voided.' });
        } else {
          await saveLink(db, tenantId, { entity: 'invoice', localId: o.order.id, remoteId: link.remoteId, fingerprint: fp });
          await logSync(db, tenantId, { entity: 'invoice', localId: o.order.id, label, action: 'review', ok: true, message: 'Cancelled after money was paid: refunds are sent as refund receipts; adjust the invoice in QuickBooks if your accountant wants it reduced.' });
        }
        out.sent++;
        continue;
      }
      const customer = await ensureCustomer(db, tenantId, qbo, o.customer);
      const body = {
        CustomerRef: customer, DocNumber: o.order.number.slice(0, 21), TxnDate: o.order.createdAt.toISOString().slice(0, 10),
        DueDate: o.order.eventStartsAt.toISOString().slice(0, 10), PrivateNote: `Rent Hatch order ${o.order.number}`, Line: invoiceLines(o, items),
      };
      if (link) {
        const cur = await qbo.get<{ Id: string; SyncToken: string }>('Invoice', link.remoteId);
        const inv = await qbo.update<{ Id: string; SyncToken: string }>('Invoice', { ...body, Id: cur.Id, SyncToken: cur.SyncToken, sparse: false });
        await saveLink(db, tenantId, { entity: 'invoice', localId: o.order.id, remoteId: inv.Id, syncToken: inv.SyncToken, fingerprint: fp });
        await logSync(db, tenantId, { entity: 'invoice', localId: o.order.id, label, action: 'update', ok: true, message: `Invoice updated: $${dollars(o.order.totalCents).toFixed(2)}.` });
      } else {
        const inv = await qbo.create<{ Id: string; SyncToken: string }>('Invoice', body);
        await saveLink(db, tenantId, { entity: 'invoice', localId: o.order.id, remoteId: inv.Id, syncToken: inv.SyncToken, fingerprint: fp });
        await logSync(db, tenantId, { entity: 'invoice', localId: o.order.id, label, action: 'create', ok: true, message: `Invoice created: $${dollars(o.order.totalCents).toFixed(2)}.` });
      }
      out.sent++;
    } catch (e) {
      await fail('invoice', o.order.id, label, link ? 'update' : 'create', e);
    }
  }

  // 2. Payments, applied to their order's invoice.
  for (const r of await paymentsToSync(db, tenantId, { from, limit })) {
    const p = r.payment;
    const label = `${p.number} · ${METHOD_NAMES[p.method] ?? p.method}`;
    try {
      const inv = (await getLinks(db, tenantId, 'invoice', [p.orderId])).get(p.orderId);
      if (!inv) { out.skipped++; continue; } // its invoice goes first; the next pass sends it
      if (p.method === 'gift_card' && !s.giftCardAccountId) {
        await saveLink(db, tenantId, { entity: 'payment', localId: p.id, remoteId: 'skipped' });
        await logSync(db, tenantId, { entity: 'payment', localId: p.id, label, action: 'skip', ok: true, message: 'Gift card payment not sent: choose a gift card account in Settings › Accounting to include them.' });
        out.skipped++;
        continue;
      }
      const custLink = (await getLinks(db, tenantId, 'customer', [r.customerId])).get(r.customerId);
      if (!custLink) { out.skipped++; continue; }
      const methodName = METHOD_NAMES[p.method] ?? 'Other';
      const method = await ensureNamed(db, tenantId, qbo, 'PaymentMethod', `method:${p.method}`, methodName, () => ({ Name: methodName, Type: p.method === 'card' ? 'CREDIT_CARD' : 'NON_CREDIT_CARD' }));
      const deposit = p.method === 'gift_card' ? s.giftCardAccountId : s.depositAccountId;
      const pay = await qbo.create<{ Id: string; SyncToken: string }>('Payment', {
        CustomerRef: { value: custLink.remoteId }, TotalAmt: dollars(p.amountCents), TxnDate: p.receivedAt.toISOString().slice(0, 10),
        PaymentMethodRef: method, PaymentRefNum: (p.reference || p.number).slice(0, 21), PrivateNote: `Rent Hatch payment ${p.number}${p.cardLast4 ? ` · card •${p.cardLast4}` : ''}`,
        ...(deposit ? { DepositToAccountRef: { value: deposit } } : {}),
        Line: [{ Amount: dollars(p.amountCents), LinkedTxn: [{ TxnId: inv.remoteId, TxnType: 'Invoice' }] }],
      });
      await saveLink(db, tenantId, { entity: 'payment', localId: p.id, remoteId: pay.Id, syncToken: pay.SyncToken });
      await logSync(db, tenantId, { entity: 'payment', localId: p.id, label, action: 'create', ok: true, message: `Payment of $${dollars(p.amountCents).toFixed(2)} applied to the invoice.` });
      out.sent++;
    } catch (e) {
      await fail('payment', p.id, label, 'create', e);
    }
  }

  // 3. Refunds as refund receipts.
  for (const r of await refundsToSync(db, tenantId, { from, limit })) {
    const f = r.refund;
    const label = `${f.number} · ${METHOD_NAMES[f.method] ?? f.method}`;
    try {
      const custLink = (await getLinks(db, tenantId, 'customer', [r.customerId])).get(r.customerId);
      if (!custLink) { out.skipped++; continue; }
      const from = f.method === 'gift_card' ? s.giftCardAccountId : s.depositAccountId;
      if (!from) {
        await logSync(db, tenantId, { entity: 'refund', localId: f.id, label, action: 'skip', ok: false, message: f.method === 'gift_card' ? 'Choose a gift card account to send gift card refunds.' : 'Choose the account payments go to (it is also where refunds come from).' });
        out.skipped++;
        continue;
      }
      const methodName = METHOD_NAMES[f.method] ?? 'Other';
      const method = await ensureNamed(db, tenantId, qbo, 'PaymentMethod', `method:${f.method}`, methodName, () => ({ Name: methodName, Type: f.method === 'card' ? 'CREDIT_CARD' : 'NON_CREDIT_CARD' }));
      const rr = await qbo.create<{ Id: string; SyncToken: string }>('RefundReceipt', {
        CustomerRef: { value: custLink.remoteId }, TxnDate: f.createdAt.toISOString().slice(0, 10), DocNumber: f.number.slice(0, 21),
        DepositToAccountRef: { value: from }, PaymentMethodRef: method, PrivateNote: `Rent Hatch refund ${f.number}${f.reason ? ` · ${f.reason.slice(0, 200)}` : ''}`,
        Line: [{ DetailType: 'SalesItemLineDetail', Amount: dollars(f.amountCents), Description: f.reason?.slice(0, 200) || 'Refund', SalesItemLineDetail: { ItemRef: items.rental, Qty: 1, UnitPrice: dollars(f.amountCents), TaxCodeRef: { value: 'NON' } } }],
      });
      await saveLink(db, tenantId, { entity: 'refund', localId: f.id, remoteId: rr.Id, syncToken: rr.SyncToken });
      await logSync(db, tenantId, { entity: 'refund', localId: f.id, label, action: 'create', ok: true, message: `Refund receipt for $${dollars(f.amountCents).toFixed(2)}.` });
      out.sent++;
    } catch (e) {
      await fail('refund', f.id, label, 'create', e);
    }
  }

  out.message = out.failed ? `${out.sent} sent, ${out.failed} need attention (see the sync log).` : out.sent ? `${out.sent} sent to QuickBooks.` : 'Everything is up to date.';
  await markAccountingSynced(db, tenantId, out.failed ? out.message : null);
  return out;
}
