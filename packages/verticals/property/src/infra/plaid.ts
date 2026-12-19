/**
 * A small Plaid client over HTTPS (no SDK). Keys come from the server environment (PLAID_CLIENT_ID,
 * PLAID_SECRET, PLAID_ENV, optional PLAID_REDIRECT_URI); they are Rent Hatch's own, shared by every
 * workspace. Each workspace then links its own bank and gets its own access token.
 *
 * Tests replace the transport with setPlaidTransport, so they never call Plaid.
 */
import { OrgError } from '@rental/platform';

export type PlaidEnv = 'sandbox' | 'production';
const HOSTS: Record<PlaidEnv, string> = { sandbox: 'https://sandbox.plaid.com', production: 'https://production.plaid.com' };

export function plaidConfig() {
  const clientId = process.env.PLAID_CLIENT_ID?.trim();
  const secret = process.env.PLAID_SECRET?.trim();
  const env = (process.env.PLAID_ENV?.trim() || 'sandbox') as PlaidEnv;
  if (!clientId || !secret || !(env in HOSTS)) return null;
  return { clientId, secret, env, redirectUri: process.env.PLAID_REDIRECT_URI?.trim() || null };
}

export const plaidReady = () => plaidConfig() !== null;

/** Plaid's error, with the code kept so the caller can react (e.g. ITEM_LOGIN_REQUIRED). */
export class PlaidError extends Error {
  constructor(readonly code: string, readonly type: string, message: string, readonly display: string | null) {
    super(message);
    this.name = 'PlaidError';
  }
}

type Transport = (path: string, body: Record<string, unknown>) => Promise<unknown>;

const httpTransport: Transport = async (path, body) => {
  const c = plaidConfig();
  if (!c) throw new OrgError('Bank connection is not set up on this server (Plaid keys are missing).', 'invalid');
  const res = await fetch(`${HOSTS[c.env]}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ client_id: c.clientId, secret: c.secret, ...body }),
    signal: AbortSignal.timeout(30_000),
  });
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok || json.error_code) {
    throw new PlaidError(String(json.error_code ?? `HTTP_${res.status}`), String(json.error_type ?? 'API_ERROR'), String(json.error_message ?? 'Plaid request failed'), (json.display_message as string | null) ?? null);
  }
  return json;
};

let transport: Transport = httpTransport;
/** For tests only. Pass nothing to go back to the real Plaid. */
export function setPlaidTransport(t?: Transport) { transport = t ?? httpTransport; }

const call = <T>(path: string, body: Record<string, unknown>) => transport(path, body) as Promise<T>;

export type PlaidAccount = { account_id: string; name: string; official_name: string | null; mask: string | null; type: string; subtype: string | null };
export type PlaidTxn = { transaction_id: string; account_id: string; amount: number; date: string; name: string; merchant_name: string | null; pending: boolean; iso_currency_code: string | null };

/**
 * A short-lived token that opens Plaid Link in the browser. With an access token it opens "update mode"
 * to fix a connection whose bank login changed. client_user_id is the workspace id (no personal data).
 */
export function createLinkToken(workspaceId: string, opts: { accessToken?: string } = {}) {
  const c = plaidConfig();
  return call<{ link_token: string; expiration: string }>('/link/token/create', {
    client_name: 'Rent Hatch',
    language: 'en',
    country_codes: ['US'],
    user: { client_user_id: workspaceId },
    ...(opts.accessToken ? { access_token: opts.accessToken } : { products: ['transactions'], transactions: { days_requested: 730 } }),
    ...(c?.redirectUri ? { redirect_uri: c.redirectUri } : {}),
  });
}

export const exchangePublicToken = (publicToken: string) =>
  call<{ access_token: string; item_id: string }>('/item/public_token/exchange', { public_token: publicToken });

export const getAccounts = (accessToken: string) =>
  call<{ accounts: PlaidAccount[]; item: { item_id: string; institution_id: string | null; institution_name?: string | null } }>('/accounts/get', { access_token: accessToken });

export const removeItem = (accessToken: string) => call<{ request_id: string }>('/item/remove', { access_token: accessToken });

/**
 * Everything new since the cursor, all pages. If the bank changes data while paging, Plaid asks to start
 * again from the first cursor; this does so (up to three times).
 */
export async function syncTransactions(accessToken: string, cursor: string | null) {
  for (let attempt = 0; ; attempt++) {
    const added: PlaidTxn[] = [];
    const modified: PlaidTxn[] = [];
    const removed: { transaction_id: string; account_id?: string }[] = [];
    let next = cursor;
    try {
      for (let page = 0; page < 200; page++) {
        const r = await call<{ added: PlaidTxn[]; modified: PlaidTxn[]; removed: { transaction_id: string }[]; next_cursor: string; has_more: boolean }>(
          '/transactions/sync', { access_token: accessToken, count: 500, ...(next ? { cursor: next } : {}) });
        added.push(...r.added);
        modified.push(...r.modified);
        removed.push(...r.removed);
        next = r.next_cursor || next;
        if (!r.has_more) break;
      }
      return { added, modified, removed, cursor: next };
    } catch (e) {
      if (e instanceof PlaidError && e.code === 'TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION' && attempt < 2) continue;
      throw e;
    }
  }
}
