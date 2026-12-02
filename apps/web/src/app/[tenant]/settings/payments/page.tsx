import { getIntegrations, listPaymentOptions } from '@rental/db';
import { kindInfo } from '@rental/core';
import { pageContext } from '@/server/guards';
import { db } from '@/server/db';
import { PaymentsSettings, type CheckItem, type OptionRow } from './payments-settings';

export const metadata = { title: 'Payments' };

export default async function PaymentsPage({ params }: { params: Promise<{ tenant: string }> }) {
  const { tenant: slug } = await params;
  const ctx = await pageContext(slug, 'settings.manage');
  const [options, integrations] = await Promise.all([listPaymentOptions(db, ctx.tenant.id), getIntegrations(db, ctx.tenant.id)]);
  const card = integrations.orgPayments;
  const cardState: 'none' | 'test' | 'live' = card?.provider === 'stripe' && card.hasSecret ? (card.keyMode === 'live' ? 'live' : 'test') : 'none';

  const rows: OptionRow[] = options.map((o) => ({
    id: o.id, kind: o.kind as OptionRow['kind'], label: o.label, instructions: o.instructions ?? '', enabled: o.enabled,
    appliesTo: o.appliesTo as OptionRow['appliesTo'], minAmount: o.minCents === null ? '' : String(o.minCents / 100), maxAmount: o.maxCents === null ? '' : String(o.maxCents / 100),
  }));

  // "Why can't my customer pay?": what a customer would run into today, in plain words.
  const checks: CheckItem[] = [];
  const online = options.filter((o) => o.enabled);
  checks.push(cardState === 'none'
    ? { tone: 'info', text: 'Cards are not connected. That is fine: customers can still pay the other ways below.', fix: { label: 'Connect cards', href: `/${slug}/settings/workspace?tab=payments` } }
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

  return <PaymentsSettings slug={slug} rows={rows} cardState={cardState} checks={checks} extras={ctx.prefs.payments} readOnly={ctx.readOnly} />;
}
