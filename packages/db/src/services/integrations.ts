import { randomUUID } from 'node:crypto';
import { and, eq, isNull, sql } from 'drizzle-orm';
import type { MailAccountInput, PaymentAccountInput, SmsAccountInput } from '@rental/core';
import { withTenant, type Db, type Tx } from '../client';
import { decryptSecret, encryptSecret } from '@rental/platform-db';
import { mailAccounts, paymentAccounts, smsAccounts } from '../schema';
import { audit, type Actor } from '@rental/platform';

export type MailAccount = typeof mailAccounts.$inferSelect;

/** What screens may see: everything except the secret itself. */
export type MailAccountView = Omit<MailAccount, 'secretEnc'> & { hasSecret: boolean };
export type SmsAccountView = Omit<typeof smsAccounts.$inferSelect, 'secretEnc'> & { hasSecret: boolean };
export type PaymentAccountView = Omit<typeof paymentAccounts.$inferSelect, 'secretEnc' | 'webhookSecretEnc'> & { hasSecret: boolean; hasWebhookSecret: boolean };

/** Payment accounts leave the server without either secret. */
function stripPayment(row: typeof paymentAccounts.$inferSelect): PaymentAccountView {
  const { secretEnc, webhookSecretEnc, ...rest } = row;
  return { ...rest, hasSecret: !!secretEnc, hasWebhookSecret: !!webhookSecretEnc };
}

function strip<T extends { secretEnc: string | null }>(row: T): Omit<T, 'secretEnc'> & { hasSecret: boolean } {
  const { secretEnc, ...rest } = row;
  return { ...rest, hasSecret: !!secretEnc };
}

const scopeWhere = (table: typeof mailAccounts | typeof paymentAccounts, locationId: string | null) =>
  locationId ? eq(table.locationId, locationId) : isNull(table.locationId);

export function getIntegrations(db: Db, tenantId: string) {
  return withTenant(db, tenantId, async (tx) => {
    const mail = await tx.select().from(mailAccounts);
    const [sms] = await tx.select().from(smsAccounts).limit(1);
    const pay = await tx.select().from(paymentAccounts);
    return {
      mail: mail.map(strip),
      orgMail: mail.find((m) => !m.locationId) ? strip(mail.find((m) => !m.locationId)!) : null,
      sms: sms ? strip(sms) : null,
      payments: pay.map(stripPayment),
      orgPayments: pay.find((p) => !p.locationId) ? stripPayment(pay.find((p) => !p.locationId)!) : null,
    };
  });
}

async function upsertMailTx(tx: Tx, tenantId: string, actor: Actor, locationId: string | null, input: MailAccountInput) {
  const [existing] = await tx.select().from(mailAccounts).where(scopeWhere(mailAccounts, locationId)).limit(1);
  const smtp = input.mode === 'smtp';
  const values = {
    mode: input.mode,
    provider: input.provider,
    host: smtp ? input.host ?? null : null,
    port: input.port,
    security: input.security,
    username: smtp ? input.username ?? null : null,
    // An empty password keeps the saved one; switching to the platform sender forgets it.
    secretEnc: !smtp ? null : input.password ? encryptSecret(input.password) : existing?.secretEnc ?? null,
    fromName: input.fromName ?? null,
    fromEmail: smtp ? input.fromEmail ?? null : null,
    replyTo: input.replyTo ?? null,
    // Any change needs a new test before the account counts as verified.
    verifiedAt: null,
    lastError: null,
  };
  const [row] = existing
    ? await tx.update(mailAccounts).set(values).where(eq(mailAccounts.id, existing.id)).returning()
    : await tx.insert(mailAccounts).values({ tenantId, locationId, ...values }).returning();
  await audit(tx, tenantId, actor, { type: 'mail_account', id: row!.id }, 'integrations.mail_saved', {
    mode: input.mode, host: values.host, username: values.username, location: locationId ?? 'org', passwordChanged: !!input.password,
  });
  return strip(row!);
}

export function saveMailAccount(db: Db, tenantId: string, actor: Actor, locationId: string | null, input: MailAccountInput) {
  return withTenant(db, tenantId, (tx) => upsertMailTx(tx, tenantId, actor, locationId, input));
}

export function removeLocationMailAccount(db: Db, tenantId: string, actor: Actor, locationId: string) {
  return withTenant(db, tenantId, async (tx) => {
    const rows = await tx.delete(mailAccounts).where(eq(mailAccounts.locationId, locationId)).returning({ id: mailAccounts.id });
    if (rows[0]) await audit(tx, tenantId, actor, { type: 'mail_account', id: rows[0].id }, 'integrations.mail_removed', { location: locationId });
  });
}

/** Full credentials for sending (server only). */
export function getMailCredentials(db: Db, tenantId: string, locationId: string | null) {
  return withTenant(db, tenantId, async (tx) => {
    const [own] = locationId ? await tx.select().from(mailAccounts).where(eq(mailAccounts.locationId, locationId)).limit(1) : [];
    const [org] = await tx.select().from(mailAccounts).where(isNull(mailAccounts.locationId)).limit(1);
    const acc = own ?? org;
    if (!acc) return null;
    return { ...acc, password: acc.secretEnc ? decryptSecret(acc.secretEnc) : null };
  });
}

export function recordMailCheck(db: Db, tenantId: string, accountId: string, ok: boolean, error: string | null) {
  return withTenant(db, tenantId, (tx) =>
    tx.update(mailAccounts).set({ verifiedAt: ok ? new Date() : null, lastError: ok ? null : error?.slice(0, 500) ?? 'Failed' }).where(eq(mailAccounts.id, accountId)),
  );
}

async function upsertSmsTx(tx: Tx, tenantId: string, actor: Actor, input: SmsAccountInput) {
  const [existing] = await tx.select().from(smsAccounts).limit(1);
  const none = input.provider === 'none';
  const values = {
    provider: input.provider,
    sendingNumber: none ? null : input.sendingNumber ?? null,
    accountId: none ? null : input.accountId ?? null,
    secretEnc: none ? null : input.apiKey ? encryptSecret(input.apiKey) : existing?.secretEnc ?? null,
  };
  const [row] = existing
    ? await tx.update(smsAccounts).set(values).where(eq(smsAccounts.id, existing.id)).returning()
    : await tx.insert(smsAccounts).values({ tenantId, ...values }).returning();
  await audit(tx, tenantId, actor, { type: 'sms_account', id: row!.id }, 'integrations.sms_saved', {
    provider: input.provider, sendingNumber: values.sendingNumber, keyChanged: !!input.apiKey,
  });
  return strip(row!);
}

export function saveSmsAccount(db: Db, tenantId: string, actor: Actor, input: SmsAccountInput) {
  return withTenant(db, tenantId, (tx) => upsertSmsTx(tx, tenantId, actor, input));
}

async function upsertPaymentTx(tx: Tx, tenantId: string, actor: Actor, locationId: string | null, input: PaymentAccountInput) {
  const [existing] = await tx.select().from(paymentAccounts).where(scopeWhere(paymentAccounts, locationId)).limit(1);
  const none = input.provider === 'manual';
  const key = input.secretKey || null;
  // An account linked with Connect with Stripe changes only through Connect and Disconnect: a settings form saved
  // around it (onboarding, Workspace › Payments) must not half-unlink it.
  if (existing?.connectionMode === 'connect' && existing.stripeAccountId) return stripPayment(existing);
  // Stripe picked but no key: the owner links Stripe with the Connect button, so there is nothing to store yet. Storing
  // an empty Stripe account here would stand in front of the workspace's account and switch card payments off.
  if (input.provider === 'stripe' && !key && !(existing?.provider === 'stripe' && existing.secretEnc)) return existing ? stripPayment(existing) : null;
  const values = {
    provider: input.provider,
    merchantId: input.provider === 'ipos' ? input.merchantId ?? existing?.merchantId ?? null : null,
    publishableKey: input.provider === 'stripe' ? input.publishableKey || existing?.publishableKey || null : null,
    secretEnc: none ? null : key ? encryptSecret(key) : existing?.provider === input.provider ? existing?.secretEnc ?? null : null,
    keyMode: input.provider !== 'stripe'
      ? null
      : key ? (key.includes('_live_') ? 'live' : 'test') : existing?.keyMode ?? ((input.publishableKey ?? '').includes('_live_') ? 'live' : 'test'),
    // Every Stripe account gets its own private webhook address; the signing secret is write-only.
    webhookToken: input.provider === 'stripe' ? existing?.webhookToken ?? randomUUID().replaceAll('-', '') : existing?.webhookToken ?? null,
    webhookSecretEnc: input.provider !== 'stripe' ? null : input.webhookSecret ? encryptSecret(input.webhookSecret) : existing?.webhookSecretEnc ?? null,
  };
  const [row] = existing
    ? await tx.update(paymentAccounts).set(values).where(eq(paymentAccounts.id, existing.id)).returning()
    : await tx.insert(paymentAccounts).values({ tenantId, locationId, ...values }).returning();
  await audit(tx, tenantId, actor, { type: 'payment_account', id: row!.id }, 'integrations.payments_saved', {
    provider: input.provider, mode: values.keyMode, location: locationId ?? 'org', keyChanged: !!key, webhookSecretChanged: !!input.webhookSecret,
  });
  return stripPayment(row!);
}

export function savePaymentAccount(db: Db, tenantId: string, actor: Actor, locationId: string | null, input: PaymentAccountInput) {
  return withTenant(db, tenantId, (tx) => upsertPaymentTx(tx, tenantId, actor, locationId, input));
}

export function removeLocationPaymentAccount(db: Db, tenantId: string, actor: Actor, locationId: string) {
  return withTenant(db, tenantId, async (tx) => {
    const rows = await tx.delete(paymentAccounts).where(and(eq(paymentAccounts.locationId, locationId))).returning({ id: paymentAccounts.id });
    if (rows[0]) await audit(tx, tenantId, actor, { type: 'payment_account', id: rows[0].id }, 'integrations.payments_removed', { location: locationId });
  });
}

/** Onboarding step 4: all three in one transaction. */
export function saveConnectStep(db: Db, tenantId: string, actor: Actor, input: { mail: MailAccountInput; sms: SmsAccountInput; payments: PaymentAccountInput }) {
  return withTenant(db, tenantId, async (tx) => {
    await upsertMailTx(tx, tenantId, actor, null, input.mail);
    await upsertSmsTx(tx, tenantId, actor, input.sms);
    await upsertPaymentTx(tx, tenantId, actor, null, input.payments);
  });
}

/**
 * Card gateway for a sale at a location: the location's own account if it has
 * one, else the workspace's. The secret is decrypted for server use only.
 */
/** The platform key used for accounts linked with Connect with Stripe (payment plan, release 2). */
const platformSecret = () => process.env.STRIPE_PLATFORM_SECRET_KEY?.trim() || null;
const platformPublishable = () => process.env.STRIPE_PLATFORM_PUBLISHABLE_KEY?.trim() || null;

/**
 * Every Stripe account a workspace has (one per account), for the payment reconciler: pasted keys use their own
 * secret; Connect accounts use the platform key acting on the owner's account.
 */
export function stripeSecrets(db: Db, tenantId: string) {
  return withTenant(db, tenantId, async (tx) => {
    const rows = await tx.select().from(paymentAccounts).where(and(eq(paymentAccounts.tenantId, tenantId), eq(paymentAccounts.provider, 'stripe')));
    const out = new Map<string, { secret: string; account: string | null }>();
    for (const r of rows) {
      const t = r.connectionMode === 'connect'
        ? (platformSecret() && r.stripeAccountId ? { secret: platformSecret()!, account: r.stripeAccountId } : null)
        : r.secretEnc ? { secret: decryptSecret(r.secretEnc), account: null } : null;
      if (t) out.set(`${t.secret}|${t.account ?? ''}`, t);
    }
    return [...out.values()];
  });
}

export function getPaymentCredentials(db: Db, tenantId: string, locationId: string | null) {
  return withTenant(db, tenantId, async (tx) => {
    const own = locationId
      ? (await tx.select().from(paymentAccounts).where(and(eq(paymentAccounts.tenantId, tenantId), eq(paymentAccounts.locationId, locationId))).limit(1))[0]
      : undefined;
    const org = (await tx.select().from(paymentAccounts).where(and(eq(paymentAccounts.tenantId, tenantId), isNull(paymentAccounts.locationId))).limit(1))[0];
    const acc = own && own.provider !== 'manual' ? own : org;
    if (!acc || acc.provider === 'manual') return null;
    // Connect: the platform's keys act on the owner's account. The browser gets "pk_…#acct_…" and splits it.
    const connect = acc.connectionMode === 'connect' && !!acc.stripeAccountId;
    return {
      id: acc.id, provider: acc.provider as 'stripe' | 'ipos', merchantId: acc.merchantId, keyMode: acc.keyMode,
      mode: (connect ? 'connect' : 'keys') as 'connect' | 'keys', stripeAccountId: connect ? acc.stripeAccountId : null,
      publishableKey: connect ? (platformPublishable() ? `${platformPublishable()}#${acc.stripeAccountId}` : null) : acc.publishableKey,
      secret: connect ? platformSecret() : acc.secretEnc ? decryptSecret(acc.secretEnc) : null,
    };
  });
}

// ---- Stripe webhooks (payment plan, release 2) ------------------------------------------------------------------

/** Which workspace and account a webhook address belongs to (webhooks arrive without a workspace). */
export async function stripeWebhookTarget(db: Db, token: string): Promise<{ tenantId: string; accountId: string } | null> {
  if (!/^[a-f0-9]{24,64}$/.test(token)) return null;
  const rows = (await db.execute(sql`select tenant_id, account_id from app_stripe_account_by_token(${token})`)) as unknown as { tenant_id: string; account_id: string }[];
  return rows[0] ? { tenantId: rows[0].tenant_id, accountId: rows[0].account_id } : null;
}

/** Which workspace a Connect account (acct_…) belongs to. */
export async function stripeConnectTarget(db: Db, acct: string): Promise<{ tenantId: string; accountId: string } | null> {
  if (!/^acct_[A-Za-z0-9]+$/.test(acct)) return null;
  const rows = (await db.execute(sql`select tenant_id, account_id from app_stripe_account_by_acct(${acct})`)) as unknown as { tenant_id: string; account_id: string }[];
  return rows[0] ? { tenantId: rows[0].tenant_id, accountId: rows[0].account_id } : null;
}

/** The secrets for one account, decrypted for server use only. */
export function stripeAccountSecrets(db: Db, tenantId: string, accountId: string) {
  return withTenant(db, tenantId, async (tx) => {
    const [a] = await tx.select().from(paymentAccounts).where(and(eq(paymentAccounts.tenantId, tenantId), eq(paymentAccounts.id, accountId))).limit(1);
    if (!a) return null;
    return {
      mode: a.connectionMode as 'keys' | 'connect', stripeAccountId: a.stripeAccountId,
      apiSecret: a.secretEnc ? decryptSecret(a.secretEnc) : null, webhookSecret: a.webhookSecretEnc ? decryptSecret(a.webhookSecretEnc) : null,
    };
  });
}

/** Remember when Stripe last reached this account, so the owner can see the link works. */
export function touchStripeAccount(db: Db, tenantId: string, accountId: string) {
  return withTenant(db, tenantId, (tx) => tx.update(paymentAccounts).set({ lastEventAt: new Date() }).where(and(eq(paymentAccounts.tenantId, tenantId), eq(paymentAccounts.id, accountId))));
}

// ---- Connect with Stripe (payment plan, release 2) -----------------------------------------------------------

/** Link the workspace's card payments to a Stripe account the owner approved on Stripe's own page. */
export function saveConnectedStripeAccount(db: Db, tenantId: string, actor: Actor, p: { stripeAccountId: string; livemode: boolean; name: string | null }) {
  return withTenant(db, tenantId, async (tx) => {
    const [existing] = await tx.select().from(paymentAccounts).where(and(eq(paymentAccounts.tenantId, tenantId), isNull(paymentAccounts.locationId))).limit(1);
    const values = {
      provider: 'stripe', connectionMode: 'connect', stripeAccountId: p.stripeAccountId, keyMode: p.livemode ? 'live' : 'test', status: 'active',
      publishableKey: null, secretEnc: null, merchantId: null, webhookToken: existing?.webhookToken ?? randomUUID().replaceAll('-', ''), webhookSecretEnc: null,
    };
    const [row] = existing
      ? await tx.update(paymentAccounts).set(values).where(eq(paymentAccounts.id, existing.id)).returning()
      : await tx.insert(paymentAccounts).values({ tenantId, locationId: null, ...values }).returning();
    await audit(tx, tenantId, actor, { type: 'payment_account', id: row!.id }, 'integrations.stripe_connected', { account: p.stripeAccountId, mode: values.keyMode, name: p.name });
    return stripPayment(row!);
  });
}

/** Unlink a Connect account (the owner pressed Disconnect, or removed Rent Hatch in their Stripe dashboard). */
export function disconnectStripeAccount(db: Db, tenantId: string, actor: Actor, accountId: string, why: 'owner' | 'stripe') {
  return withTenant(db, tenantId, async (tx) => {
    const [row] = await tx.update(paymentAccounts).set({ provider: 'manual', connectionMode: 'keys', stripeAccountId: null, status: 'disconnected', keyMode: null })
      .where(and(eq(paymentAccounts.tenantId, tenantId), eq(paymentAccounts.id, accountId))).returning();
    if (row) await audit(tx, tenantId, actor, { type: 'payment_account', id: row.id }, 'integrations.stripe_disconnected', { why });
    return row ? stripPayment(row) : null;
  });
}

// ---- Stripe with the owner's own keys, set up in one step (payment plan, plug and play) ---------------------------

/** Store the signing secret of the webhook Rent Hatch created in the owner's Stripe account. */
export function saveStripeWebhookSecret(db: Db, tenantId: string, accountId: string, secret: string) {
  return withTenant(db, tenantId, (tx) =>
    tx.update(paymentAccounts).set({ webhookSecretEnc: encryptSecret(secret) }).where(and(eq(paymentAccounts.tenantId, tenantId), eq(paymentAccounts.id, accountId))));
}

/** The owner removed Stripe (pasted keys): forget the keys and the webhook secret. The webhook address token stays, so a reconnect keeps the same address. */
export function removeStripeKeys(db: Db, tenantId: string, actor: Actor, accountId: string) {
  return withTenant(db, tenantId, async (tx) => {
    const [row] = await tx.update(paymentAccounts)
      .set({ provider: 'manual', publishableKey: null, secretEnc: null, webhookSecretEnc: null, keyMode: null, lastEventAt: null })
      .where(and(eq(paymentAccounts.tenantId, tenantId), eq(paymentAccounts.id, accountId), eq(paymentAccounts.connectionMode, 'keys'))).returning();
    if (row) await audit(tx, tenantId, actor, { type: 'payment_account', id: row.id }, 'integrations.stripe_keys_removed', {});
    return row ? stripPayment(row) : null;
  });
}
