import 'server-only';
import type { PaymentAccountInput } from '@rental/core';
import { getIntegrations, removeStripeKeys, saveStripeWebhookSecret, stripeAccountSecrets } from '@rental/db';
import type { Actor } from '@rental/platform';
import { connectConfigured, ensureStripeWebhook, ORDER_WEBHOOK_EVENTS, removeStripeWebhook, setupStripeKeys } from '@rental/payments';
import type { ActionResult } from '@rental/kernel';
import { db } from '@/server/db';

const fail = (field: string, message: string): { ok: false; result: ActionResult<never> } => ({
  ok: false, result: { ok: false, error: 'Stripe keys need attention.', fieldErrors: { [`payments.${field}`]: message } },
});

/** What a saved card account looks like to these checks (the stripped view from getIntegrations). */
type SavedAccount = {
  id?: string; provider: string; connectionMode: string; stripeAccountId: string | null; hasSecret: boolean; keyMode: string | null;
  publishableKey?: string | null; webhookToken?: string | null; hasWebhookSecret?: boolean; locationId?: string | null;
} | null | undefined;

/** A workspace that already runs on pasted Stripe keys. */
const onKeys = (a: SavedAccount) => !!a && a.provider === 'stripe' && a.connectionMode !== 'connect' && a.hasSecret;

const base = () => process.env.APP_URL || process.env.BETTER_AUTH_URL || '';
/** The private address Stripe calls for this card account (orders: events and cars). */
export const stripeWebhookUrl = (token: string) => `${base()}/api/webhooks/stripe/${token}`;

/**
 * Before new Stripe keys are stored: the pair must be right (shape, both test or both live) and Stripe must accept the
 * secret. Where Connect with Stripe is set up, owners use that button instead, so new keys are refused unless this
 * account already runs on keys.
 */
export async function checkStripeKeys(p: PaymentAccountInput | undefined, saved?: SavedAccount) {
  if (p?.provider !== 'stripe' || !p.secretKey) return { ok: true as const, account: null };
  if (connectConfigured() && !onKeys(saved)) return fail('secretKey', 'Use the "Connect with Stripe" button instead: sign in to Stripe and approve. No keys needed.');
  const r = await setupStripeKeys({ publishableKey: p.publishableKey || saved?.publishableKey || '', secretKey: p.secretKey, webhookUrl: null, events: [] });
  if (!r.ok) return fail(r.field, r.message);
  return { ok: true as const, account: `${r.account}${r.mode === 'test' ? ' (test mode)' : ''}` };
}

/**
 * Before a card account is saved: if it ran on pasted keys and the owner is switching away from Stripe or pasting new
 * keys, Rent Hatch's webhook must leave the old account. The old key is read now (the save replaces it) and the
 * returned step removes the webhook. Call that step only AFTER the save succeeded, so a failed save never leaves the
 * workspace without a webhook (QA QM-24-02). Best effort: it never throws.
 */
export async function planOldStripeWebhookRemoval(tenantId: string, saved: SavedAccount, p: PaymentAccountInput | undefined): Promise<() => Promise<void>> {
  const noop = async () => {};
  if (!saved?.id || !onKeys(saved) || !saved.webhookToken || !p) return noop;
  if (p.provider === 'stripe' && !p.secretKey) return noop;
  const s = await stripeAccountSecrets(db, tenantId, saved.id).catch(() => null);
  const url = stripeWebhookUrl(saved.webhookToken);
  const secret = s?.apiSecret;
  return secret ? async () => { await removeStripeWebhook(secret, url).catch(() => {}); } : noop;
}

/** Takes Rent Hatch's webhook out of the old pasted-keys account now (used when Stripe is removed outright). */
export async function dropOldStripeWebhook(tenantId: string, saved: SavedAccount, p: PaymentAccountInput | undefined) {
  await (await planOldStripeWebhookRemoval(tenantId, saved, p))();
}

/**
 * A card account linked with Connect with Stripe changes only through Connect and Disconnect, so a settings save that
 * would change it is refused with a clear message instead of a "saved" that changed nothing (QA QM-24-01).
 */
export function refuseConnectedChange(saved: SavedAccount, p: PaymentAccountInput | undefined): { ok: false; result: ActionResult<never> } | null {
  if (!p || saved?.connectionMode !== 'connect' || !saved.stripeAccountId) return null;
  if (p.provider === 'stripe' && !p.secretKey) return null;
  const message = 'Card payments are linked with "Connect with Stripe". Disconnect Stripe first, then save again. Nothing was changed.';
  return { ok: false, result: { ok: false, error: message, fieldErrors: { 'payments.provider': message } } };
}

/**
 * After a card account is saved with pasted keys: create the webhook in the owner's Stripe account and keep its signing
 * secret, so nothing has to be copied by hand. Runs when new keys were pasted, and as a retry while there is none yet.
 * Returns a sentence for the owner (what happened), or null if there was nothing to do.
 */
export async function connectStripeWebhook(tenantId: string, locationId: string | null, newSecret?: string | null): Promise<string | null> {
  const acc = (await getIntegrations(db, tenantId)).payments.find((a) => (a.locationId ?? null) === locationId);
  if (!acc || acc.provider !== 'stripe' || acc.connectionMode === 'connect' || !acc.hasSecret || !acc.webhookToken) return null;
  if (!newSecret && acc.hasWebhookSecret) return null;
  const secret = newSecret || (await stripeAccountSecrets(db, tenantId, acc.id))?.apiSecret;
  if (!secret) return null;
  const hook = await ensureStripeWebhook(secret, stripeWebhookUrl(acc.webhookToken), ORDER_WEBHOOK_EVENTS);
  if (hook.secret) {
    await saveStripeWebhookSecret(db, tenantId, acc.id, hook.secret);
    return 'Stripe now tells Rent Hatch about payments, refunds and disputes as they happen.';
  }
  return hook.error;
}

/** The owner removes Stripe (pasted keys): Rent Hatch's webhook leaves their account, and the keys are forgotten. */
export async function removeStripe(tenantId: string, actor: Actor, saved: SavedAccount) {
  if (!saved?.id || saved.connectionMode === 'connect') return null;
  await dropOldStripeWebhook(tenantId, saved, { provider: 'manual' } as PaymentAccountInput);
  return removeStripeKeys(db, tenantId, actor, saved.id);
}

export type StripeConnectInfo = {
  /** The platform is set up for Connect with Stripe (keys and client id on the server). */
  ready: boolean;
  connected: boolean;
  account: string | null;
  mode: 'test' | 'live' | null;
  /** Runs on pasted keys: the key fields stay for it. */
  legacyKeys: boolean;
};

/** How the workspace's card account stands for the card-payment screens. */
export function stripeConnectInfo(saved: SavedAccount): StripeConnectInfo {
  const connected = saved?.connectionMode === 'connect' && !!saved.stripeAccountId;
  return {
    ready: connectConfigured(), connected, account: connected ? saved!.stripeAccountId : null,
    mode: connected ? (saved!.keyMode === 'live' ? 'live' : 'test') : null, legacyKeys: onKeys(saved),
  };
}
