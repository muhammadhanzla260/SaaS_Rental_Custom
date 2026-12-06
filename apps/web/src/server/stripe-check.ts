import 'server-only';
import type { PaymentAccountInput } from '@rental/core';
import { connectConfigured, verifyStripeKey } from '@rental/payments';
import type { ActionResult } from '@/lib/result';

const mode = (key: string | undefined) => key?.match(/_(test|live)_/)?.[1];
const fail = (message: string): { ok: false; result: ActionResult<never> } => ({
  ok: false, result: { ok: false, error: 'Stripe keys need attention.', fieldErrors: { 'payments.secretKey': message } },
});

/** What a saved card account looks like to these checks (the stripped view from getIntegrations). */
type SavedAccount = { provider: string; connectionMode: string; stripeAccountId: string | null; hasSecret: boolean; keyMode: string | null } | null | undefined;

/** A workspace that already runs on pasted Stripe keys (from before Connect with Stripe) keeps them until it connects. */
const onKeys = (a: SavedAccount) => !!a && a.provider === 'stripe' && a.connectionMode !== 'connect' && a.hasSecret;

/**
 * Before new Stripe keys are stored: both must be test (or both live), and the secret must open the account.
 * Where Connect with Stripe is set up, owners link Stripe with one button instead, so new keys are refused unless this
 * account already runs on keys.
 */
export async function checkStripeKeys(p: PaymentAccountInput | undefined, saved?: SavedAccount) {
  if (p?.provider !== 'stripe' || !p.secretKey) return { ok: true as const, account: null };
  if (connectConfigured() && !onKeys(saved)) return fail('Use the "Connect with Stripe" button instead: sign in to Stripe and approve. No keys needed.');
  if (p.publishableKey && mode(p.publishableKey) !== mode(p.secretKey)) return fail('Use a matching pair: both test keys, or both live keys.');
  const r = await verifyStripeKey(p.secretKey);
  if (!r.ok) return fail('Stripe did not accept this secret key. Copy it again from Stripe → Developers → API keys.');
  return { ok: true as const, account: `${r.account}${mode(p.secretKey) === 'test' ? ' (test mode)' : ''}` };
}

export type StripeConnectInfo = {
  /** The platform is set up for Connect with Stripe (keys and client id on the server). */
  ready: boolean;
  connected: boolean;
  account: string | null;
  mode: 'test' | 'live' | null;
  /** Runs on pasted keys from before Connect: the key fields stay for it. */
  legacyKeys: boolean;
};

/** How the workspace's card account stands for the Connect with Stripe screens. */
export function stripeConnectInfo(saved: SavedAccount): StripeConnectInfo {
  const connected = saved?.connectionMode === 'connect' && !!saved.stripeAccountId;
  return {
    ready: connectConfigured(), connected, account: connected ? saved!.stripeAccountId : null,
    mode: connected ? (saved!.keyMode === 'live' ? 'live' : 'test') : null, legacyKeys: onKeys(saved),
  };
}
