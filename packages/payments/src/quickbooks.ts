/**
 * QuickBooks Online (accounting): Intuit's sign-in (OAuth 2.0) and the v3 API client. What Rent Hatch sets up and sends
 * is in quickbooks-setup.ts, quickbooks-map.ts and quickbooks-sync.ts.
 *
 * Needs QBO_CLIENT_ID, QBO_CLIENT_SECRET (and QBO_ENVIRONMENT=sandbox|production). Without them the button is hidden.
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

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
  constructor(message: string, readonly status: number, readonly detail: string, readonly code: string | null = null) {
    super(message);
  }
}

/** QuickBooks' error codes the sync acts on. */
export const QBO_CODES = { staleToken: '5010', notFound: '610', duplicateName: '6240', throttled: '3001' } as const;
export const isQboCode = (e: unknown, code: string) => e instanceof QboError && (e.code === code || e.detail.includes(`code ${code}`));

type Rec = { Id: string; SyncToken: string; [k: string]: unknown };

export function qboClient(p: { env: 'sandbox' | 'production'; realmId: string; token: () => Promise<string>; fetch?: Fetch; sleep?: (ms: number) => Promise<void>; retries?: number }) {
  const f = p.fetch ?? fetch;
  const sleep = p.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const retries = p.retries ?? 3;
  const base = `${apiBase(p.env)}/v3/company/${encodeURIComponent(p.realmId)}`;
  async function call<T>(method: 'GET' | 'POST', path: string, body?: unknown, requestId?: string): Promise<T> {
    const sep = path.includes('?') ? '&' : '?';
    const url = `${base}/${path}${sep}minorversion=${MINOR}${requestId ? `&requestid=${encodeURIComponent(requestId.slice(0, 50))}` : ''}`;
    for (let attempt = 0; ; attempt++) {
      const r = await f(url, {
        method, headers: { Authorization: `Bearer ${await p.token()}`, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
      const text = await r.text();
      if (r.ok) return JSON.parse(text) as T;
      // Busy or down: wait and try again (Retry-After when QuickBooks gives one), then give up with its message.
      if ((r.status === 429 || r.status >= 500) && attempt < retries) {
        const after = Number(r.headers.get('retry-after'));
        await sleep(Number.isFinite(after) && after > 0 ? Math.min(after, 30) * 1000 : 1000 * 2 ** attempt);
        continue;
      }
      // Intuit explains problems in Fault.Error[].Detail; keep it short and readable for the sync log.
      let detail = text.slice(0, 500);
      let code: string | null = null;
      try {
        const j = JSON.parse(text) as { Fault?: { Error?: { Message?: string; Detail?: string; code?: string }[] } };
        detail = j.Fault?.Error?.map((e) => e.Detail || e.Message).filter(Boolean).join('; ') || detail;
        code = j.Fault?.Error?.[0]?.code ?? null;
      } catch { /* not JSON */ }
      throw new QboError(`QuickBooks said: ${detail.slice(0, 1500)}${code ? ` (code ${code})` : ''}${tid(r)}`, r.status, detail, code);
    }
  }
  const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  const q = async <T>(query: string) => {
    const r = await call<{ QueryResponse: Record<string, T[]> }>('GET', `query?query=${encodeURIComponent(query)}`);
    return r.QueryResponse;
  };
  const one = <T>(entity: string, r: Record<string, unknown>) => r[entity] as T;
  return {
    query: async <T>(entity: string, where: string, max = 10) => ((await q<T>(`select * from ${entity} where ${where} maxresults ${max}`))[entity] ?? []),
    /** Create once: the same requestId within Intuit's window returns the first result instead of a duplicate. */
    create: async <T = Rec>(entity: string, body: unknown, requestId?: string) => one<T>(entity, await call<Record<string, unknown>>('POST', entity.toLowerCase(), body, requestId)),
    update: async <T = Rec>(entity: string, body: unknown) => one<T>(entity, await call<Record<string, unknown>>('POST', entity.toLowerCase(), body)),
    get: async <T = Rec>(entity: string, id: string) => one<T>(entity, await call<Record<string, unknown>>('GET', `${entity.toLowerCase()}/${encodeURIComponent(id)}`)),
    /** Invoices, sales receipts, refund receipts: operation=void. */
    void: async (entity: string, body: { Id: string; SyncToken: string }) => one<Rec>(entity, await call<Record<string, unknown>>('POST', `${entity.toLowerCase()}?operation=void`, body)),
    /** Payments are voided by an update that includes "void". */
    voidPayment: async (body: { Id: string; SyncToken: string }) => one<Rec>('Payment', await call<Record<string, unknown>>('POST', 'payment?operation=update&include=void', { ...body, sparse: true })),
    delete: async (entity: string, body: { Id: string; SyncToken: string }) => call<Record<string, unknown>>('POST', `${entity.toLowerCase()}?operation=delete`, body),
    companyInfo: async () => (await call<{ CompanyInfo: Rec }>('GET', `companyinfo/${encodeURIComponent(p.realmId)}`)).CompanyInfo,
    companyName: async () => ((await call<{ CompanyInfo: { CompanyName?: string } }>('GET', `companyinfo/${encodeURIComponent(p.realmId)}`)).CompanyInfo.CompanyName ?? null),
    accounts: async () => ((await q<{ Id: string; Name: string; AccountType: string; AccountSubType?: string; Active?: boolean }>('select * from Account where Active = true maxresults 1000')).Account ?? []),
    items: async () => ((await q<{ Id: string; Name: string; Type: string; Active?: boolean; SyncToken: string; IncomeAccountRef?: { value: string } }>('select * from Item maxresults 1000')).Item ?? []),
    esc,
  };
}
export type QboClient = ReturnType<typeof qboClient>;


