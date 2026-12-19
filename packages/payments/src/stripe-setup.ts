/**
 * Card payments with the business's own Stripe account, set up in one step (every vertical: events, cars, property).
 *
 * The owner copies two keys from Stripe → Developers → API keys. Everything else is done here: the pair is checked
 * (shape, test vs live), Stripe is asked whose account it is, and the webhook that tells Rent Hatch about payments,
 * refunds and disputes is created in their account, so there is no signing secret to copy. Each caller passes its own
 * webhook address and the events it handles, and stores what comes back in its own place (a workspace's card account,
 * a property trust account, ...).
 *
 * Until Rent Hatch can be a Stripe Connect platform this is how every workspace takes cards; Connect stays in
 * connect.ts for when it can.
 */
import Stripe from 'stripe';

/** Where the owner finds the two keys. */
export const STRIPE_KEYS_URL = { live: 'https://dashboard.stripe.com/apikeys', test: 'https://dashboard.stripe.com/test/apikeys' } as const;

/** Rent Hatch's endpoints in an owner's account carry this, so they are recognised (and replaced) later. */
const MARK = { app: 'rent-hatch' };
const DESCRIPTION = 'Rent Hatch: payments, refunds and disputes. Created by Rent Hatch; removing it stops these updates.';

let factory = (secret: string): Stripe => new Stripe(secret, { maxNetworkRetries: 2, timeout: 20_000, appInfo: { name: 'Rent Hatch' } });
/** Tests swap the Stripe client for a fake. */
export function setStripeSetupFactory(f: ((secret: string) => Stripe) | null) {
  factory = f ?? ((secret) => new Stripe(secret, { maxNetworkRetries: 2, timeout: 20_000, appInfo: { name: 'Rent Hatch' } }));
}

export type StripeKeyField = 'publishableKey' | 'secretKey';
const modeOf = (key: string) => key.match(/^(?:pk|sk|rk)_(test|live)_/)?.[1] as 'test' | 'live' | undefined;

/** The two keys, before asking Stripe: right shape, and both test or both live. */
export function stripeKeyPairProblem(k: { publishableKey?: string | null; secretKey?: string | null }, want?: 'test' | 'live'):
  { field: StripeKeyField; message: string } | null {
  const pk = (k.publishableKey ?? '').trim();
  const sk = (k.secretKey ?? '').trim();
  if (!pk) return { field: 'publishableKey', message: 'Paste the publishable key (it starts with pk_live_, or pk_test_ while testing).' };
  if (!/^pk_(test|live)_[A-Za-z0-9]+$/.test(pk)) return { field: 'publishableKey', message: 'That is not a publishable key. In Stripe → Developers → API keys, copy the one that starts with pk_.' };
  if (!sk) return { field: 'secretKey', message: 'Paste the secret key (it starts with sk_live_, or sk_test_ while testing).' };
  if (/^pk_/.test(sk)) return { field: 'secretKey', message: 'This is the publishable key again. The secret key starts with sk_: press "Reveal" next to it in Stripe and copy it.' };
  if (!/^(sk|rk)_(test|live)_[A-Za-z0-9]+$/.test(sk)) return { field: 'secretKey', message: 'That is not a secret key. In Stripe → Developers → API keys, press "Reveal" on the secret key (sk_...) and copy it.' };
  if (modeOf(pk) !== modeOf(sk)) return { field: 'secretKey', message: 'One key is a test key and the other a live key. Copy both from the same page in Stripe (both live, or both test).' };
  if (want && modeOf(sk) !== want) return { field: 'secretKey', message: want === 'live' ? 'These are test keys. Switch off Test mode in Stripe and copy the live keys.' : 'These are live keys. Switch on Test mode in Stripe and copy the test keys.' };
  return null;
}

export type StripeSetupResult =
  | {
      ok: true; account: string; accountId: string; mode: 'test' | 'live';
      /** The new webhook's signing secret; store it encrypted. null if the webhook could not be made (see webhookError). */
      webhookSecret: string | null; webhookId: string | null; webhookError: string | null;
    }
  | { ok: false; field: StripeKeyField; message: string };

const isPermission = (e: unknown) => {
  const x = e as { type?: string; statusCode?: number; code?: string };
  return x?.type === 'StripePermissionError' || x?.statusCode === 403;
};

/**
 * Check the keys with Stripe and create the webhook. Safe to repeat: Rent Hatch's earlier endpoints at the same
 * address are removed first (Stripe shows a signing secret only once, so an old endpoint is replaced, not reused).
 */
export async function setupStripeKeys(p: {
  publishableKey: string; secretKey: string; webhookUrl: string | null; events: readonly string[]; want?: 'test' | 'live';
}): Promise<StripeSetupResult> {
  const bad = stripeKeyPairProblem(p, p.want);
  if (bad) return { ok: false, ...bad };
  const stripe = factory(p.secretKey.trim());
  let acct: Stripe.Account;
  try {
    acct = await stripe.accounts.retrieveCurrent();
  } catch (e) {
    const x = e as { type?: string; message?: string };
    return {
      ok: false, field: 'secretKey',
      message: x?.type === 'StripeAuthenticationError'
        ? 'Stripe did not accept this secret key. Copy it again from Stripe → Developers → API keys (press "Reveal").'
        : isPermission(e)
          ? 'This restricted key cannot read the account. Use the standard secret key (sk_...), or give the restricted key more access.'
          : `Stripe could not be reached to check the key${x?.message ? `: ${x.message}` : ''}. Try again in a minute.`,
    };
  }
  const base = { ok: true as const, account: acct.settings?.dashboard?.display_name ?? acct.business_profile?.name ?? acct.id, accountId: acct.id, mode: modeOf(p.secretKey.trim())! };
  if (!p.webhookUrl) return { ...base, webhookSecret: null, webhookId: null, webhookError: null };
  const hook = await webhookWith(stripe, p.webhookUrl, p.events);
  return { ...base, webhookSecret: hook.secret, webhookId: hook.id, webhookError: hook.error };
}

/**
 * Create (or replace) Rent Hatch's webhook in an account whose keys were already checked, e.g. once the card account
 * is saved and has its webhook address, or to retry. Never throws.
 */
export async function ensureStripeWebhook(secretKey: string, webhookUrl: string, events: readonly string[]) {
  return webhookWith(factory(secretKey.trim()), webhookUrl, events);
}

async function webhookWith(stripe: Stripe, url: string, events: readonly string[]): Promise<{ secret: string | null; id: string | null; error: string | null }> {
  try {
    await removeEndpoints(stripe, url);
    const hook = await stripe.webhookEndpoints.create({
      url, enabled_events: [...events] as Stripe.WebhookEndpointCreateParams.EnabledEvent[], description: DESCRIPTION, metadata: MARK,
    });
    return { secret: hook.secret ?? null, id: hook.id, error: hook.secret ? null : 'Stripe did not return a signing secret.' };
  } catch (e) {
    return {
      secret: null, id: null,
      error: isPermission(e)
        ? 'The keys work, but this key may not manage webhooks, so payment updates arrive within 15 minutes instead of seconds. Use the standard secret key to fix this.'
        : `The keys work, but Stripe would not add the webhook${(e as Error)?.message ? ` (${(e as Error).message})` : ''}. Payment updates arrive within 15 minutes instead of seconds; save again to retry.`,
    };
  }
}

async function removeEndpoints(stripe: Stripe, url: string) {
  for await (const ep of stripe.webhookEndpoints.list({ limit: 100 })) {
    if (ep.url === url || (ep.metadata?.app === MARK.app && sameRoute(ep.url, url))) await stripe.webhookEndpoints.del(ep.id);
  }
}
/** The same Rent Hatch address on another host spelling (http vs https, trailing slash). */
const sameRoute = (a: string, b: string) => {
  try { const x = new URL(a); const y = new URL(b); return x.host === y.host && x.pathname.replace(/\/$/, '') === y.pathname.replace(/\/$/, ''); } catch { return false; }
};

/** Remove Rent Hatch's webhook from the owner's account (they disconnected, or changed keys). Never throws. */
export async function removeStripeWebhook(secretKey: string, webhookUrl: string) {
  try {
    await removeEndpoints(factory(secretKey.trim()), webhookUrl);
    return true;
  } catch {
    return false;
  }
}

/** The events the order engine (events and cars) handles: see stripe-events.ts. */
export const ORDER_WEBHOOK_EVENTS = ['payment_intent.succeeded', 'charge.refunded', 'charge.dispute.created', 'charge.dispute.updated', 'charge.dispute.closed'] as const;
