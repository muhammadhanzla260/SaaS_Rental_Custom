/**
 * Connect with Stripe (payment plan, release 2): the owner presses one button, signs in on Stripe's own page,
 * approves, and comes back. Rent Hatch never sees their password or secret key; it stores only the account id
 * (acct_…) and acts on it with the platform key. Pasted keys stay as the "Advanced" option.
 *
 * Needs (local .env): STRIPE_PLATFORM_SECRET_KEY, STRIPE_PLATFORM_PUBLISHABLE_KEY, STRIPE_CONNECT_CLIENT_ID and,
 * for events, STRIPE_WEBHOOK_SECRET_CONNECT. Without them the button is hidden and nothing changes.
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import Stripe from 'stripe';

export const connectConfigured = () =>
  !!(process.env.STRIPE_PLATFORM_SECRET_KEY && process.env.STRIPE_PLATFORM_PUBLISHABLE_KEY && process.env.STRIPE_CONNECT_CLIENT_ID);

const stateKey = () => {
  const k = process.env.BETTER_AUTH_SECRET || process.env.APP_ENCRYPTION_KEY || process.env.APP_ENCRYPTION_KEYS;
  if (!k) throw new Error('BETTER_AUTH_SECRET is not set.');
  return createHmac('sha256', k).update('rent-hatch:stripe-connect-state:v1').digest();
};
const b64 = (b: Buffer | string) => Buffer.from(b).toString('base64url');

export type ConnectState = { tenantId: string; slug: string; userId: string; nonce: string; exp: number };

/** A signed, short-lived state for the Stripe round trip: it names the workspace and the person who started it. */
export function signConnectState(p: Omit<ConnectState, 'nonce' | 'exp'>, now = Date.now()): string {
  const body = b64(JSON.stringify({ ...p, nonce: b64(randomBytes(16)), exp: now + 10 * 60_000 } satisfies ConnectState));
  return `${body}.${b64(createHmac('sha256', stateKey()).update(body).digest())}`;
}

/** The state back from Stripe, if it is ours, untampered and not older than 10 minutes. */
export function readConnectState(state: string | null | undefined, now = Date.now()): ConnectState | null {
  if (!state || state.length > 1000) return null;
  const [body, mac] = state.split('.');
  if (!body || !mac) return null;
  const want = Buffer.from(b64(createHmac('sha256', stateKey()).update(body).digest()));
  const got = Buffer.from(mac);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  try {
    const s = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as ConnectState;
    return typeof s.exp === 'number' && s.exp > now && s.tenantId && s.userId && s.nonce ? s : null;
  } catch {
    return null;
  }
}

/** Where the button sends the owner: Stripe's sign-in and approve page for an existing (or new) Stripe account. */
export function connectAuthorizeUrl(state: string, redirectUri: string, email?: string | null) {
  const u = new URL('https://connect.stripe.com/oauth/authorize');
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('client_id', process.env.STRIPE_CONNECT_CLIENT_ID!);
  u.searchParams.set('scope', 'read_write');
  u.searchParams.set('redirect_uri', redirectUri);
  u.searchParams.set('state', state);
  if (email) u.searchParams.set('stripe_user[email]', email);
  return u.toString();
}

const platform = () => new Stripe(process.env.STRIPE_PLATFORM_SECRET_KEY!, { maxNetworkRetries: 2, timeout: 20_000, appInfo: { name: 'Rent Hatch' } });

/** Swap the one-time code Stripe sent back for the owner's account id. */
export async function finishConnect(code: string) {
  const s = platform();
  const t = await s.oauth.token({ grant_type: 'authorization_code', code });
  if (!t.stripe_user_id) throw new Error('Stripe did not return an account.');
  const acct = await s.accounts.retrieve(t.stripe_user_id).catch(() => null);
  return {
    stripeAccountId: t.stripe_user_id, livemode: !!t.livemode,
    name: acct?.settings?.dashboard?.display_name ?? acct?.business_profile?.name ?? null,
    chargesEnabled: acct?.charges_enabled ?? null,
  };
}

/** Remove Rent Hatch's access to the owner's Stripe account. */
export async function revokeConnect(stripeAccountId: string) {
  await platform().oauth.deauthorize({ client_id: process.env.STRIPE_CONNECT_CLIENT_ID!, stripe_user_id: stripeAccountId });
}
