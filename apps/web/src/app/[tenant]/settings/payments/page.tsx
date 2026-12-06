import { getIntegrations, listPaymentOptions } from '@rental/db';
import { kindInfo } from '@rental/core';
import { pageContext } from '@/server/guards';
import { stripeConnectInfo } from '@/server/stripe-check';
import { db } from '@/server/db';
import { PaymentsSettings, type CheckItem, type OptionRow } from './payments-settings';

export const metadata = { title: 'Payments' };

const STRIPE_RESULT: Record<string, { kind: 'success' | 'warning' | 'danger'; text: string }> = {
  connected: { kind: 'success', text: 'Stripe is connected. Customers can pay by card on the quote page.' },
  'connected-pending': { kind: 'warning', text: 'Stripe is connected, but Stripe still needs a few details from you before cards can be charged. Finish them in your Stripe dashboard.' },
  cancelled: { kind: 'warning', text: 'You cancelled on the Stripe page. Nothing changed.' },
  expired: { kind: 'warning', text: 'That Stripe link expired or was already used. Press Connect with Stripe again.' },
  failed: { kind: 'danger', text: 'Stripe could not be connected. Try again in a minute; if it keeps failing, contact Rent Hatch support.' },
};

export default async function PaymentsPage({ params, searchParams }: { params: Promise<{ tenant: string }>; searchParams: Promise<{ stripe?: string }> }) {
  const { tenant: slug } = await params;
  const sp = await searchParams;
  const ctx = await pageContext(slug, 'settings.manage');
  const [options, integrations] = await Promise.all([listPaymentOptions(db, ctx.tenant.id), getIntegrations(db, ctx.tenant.id)]);
  const card = integrations.orgPayments;
  const connect = stripeConnectInfo(card);
  // Cards work with pasted keys (from before Connect) or a Connect-linked account.
  const cardState: 'none' | 'test' | 'live' = connect.connected ? connect.mode ?? 'test' : card?.provider === 'stripe' && card.hasSecret ? (card.keyMode === 'live' ? 'live' : 'test') : 'none';
  const plugAndPlay = connect.ready && !connect.legacyKeys;

  const rows: OptionRow[] = options.map((o) => ({
    id: o.id, kind: o.kind as OptionRow['kind'], label: o.label, instructions: o.instructions ?? '', enabled: o.enabled,
    appliesTo: o.appliesTo as OptionRow['appliesTo'], minAmount: o.minCents === null ? '' : String(o.minCents / 100), maxAmount: o.maxCents === null ? '' : String(o.maxCents / 100),
  }));

  // "Why can't my customer pay?": what a customer would run into today, in plain words.
  const checks: CheckItem[] = [];
  const online = options.filter((o) => o.enabled);
  checks.push(cardState === 'none'
    ? { tone: 'info', text: plugAndPlay ? 'Cards are not connected yet: press Connect with Stripe above. Until then customers can pay the other ways below.' : 'Cards are not connected. That is fine: customers can still pay the other ways below.', fix: plugAndPlay ? undefined : { label: 'Set up card payments', href: `/${slug}/settings/workspace?tab=payments` } }
    : cardState === 'test'
      ? { tone: 'warning', text: 'Cards are connected in test mode. Customers can try the checkout, but no real money moves.', fix: { label: 'Card settings', href: `/${slug}/settings/workspace?tab=payments` } }
      : { tone: 'ok', text: 'Cards are connected and live.' });
  if (cardState === 'none' && online.length === 0) {
    checks.push({ tone: 'warning', text: 'Customers have no way to pay on the quote page yet. They are told to call you. Pick an option above to fix this.' });
  } else if (online.length > 0) {
    checks.push({ tone: 'ok', text: `${online.length} way${online.length === 1 ? '' : 's'} to pay besides cards: ${online.map((o) => o.label).join(', ')}.` });
  }
  for (const o of options) {
    if (!o.enabled && kindInfo(o.kind)?.needsDetails) checks.push({ tone: 'warning', text: `${o.label} is off. Add your details and switch it on, or remove it.` });
  }
  if (cardState === 'none' && options.some((o) => o.enabled && o.kind === 'pay_driver')) {
    checks.push({ tone: 'info', text: '"Pay the driver" works best when your crew records what they collect on the order.' });
  }

  return (
    <PaymentsSettings
      slug={slug} rows={rows} cardState={cardState} checks={checks} extras={ctx.prefs.payments}
      connect={connect} result={STRIPE_RESULT[sp.stripe ?? ''] ?? null} readOnly={ctx.readOnly}
    />
  );
}
