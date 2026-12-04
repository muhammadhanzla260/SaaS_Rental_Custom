import { formatMoney } from '@rental/core';
import { giftCardTotals, listGiftCards } from '@rental/db';
import { pageContext } from '@/server/guards';
import { db } from '@/server/db';
import { GiftCardsView, type GiftCardRow } from './gift-cards-view';

export const metadata = { title: 'Gift cards' };

export default async function GiftCardsPage({ params }: { params: Promise<{ tenant: string }> }) {
  const { tenant: slug } = await params;
  const ctx = await pageContext(slug, 'orders.view');
  const today = new Date().toISOString().slice(0, 10);
  const [cards, totals] = await Promise.all([listGiftCards(db, ctx.tenant.id), giftCardTotals(db, ctx.tenant.id, today)]);
  const rows: GiftCardRow[] = cards.map((c) => ({
    id: c.id, code: c.code, initial: formatMoney(c.initialCents, ctx.tenant.currency), balance: formatMoney(c.balanceCents, ctx.tenant.currency),
    balanceCents: c.balanceCents, recipient: c.recipientName ?? c.recipientEmail ?? '', paidBy: c.paidBy, validUntil: c.validUntil,
    status: c.voidedAt ? 'Cancelled' : c.validUntil && c.validUntil < today ? 'Expired' : c.balanceCents <= 0 ? 'Used up' : 'Active',
    created: c.createdAt.toISOString().slice(0, 10),
  }));
  const outstanding = totals.outstandingCents;
  return (
    <GiftCardsView
      slug={slug} rows={rows} outstanding={formatMoney(outstanding, ctx.tenant.currency)} totals={totals}
      canIssue={ctx.can('payments.record')} canVoid={ctx.can('payments.refund')} readOnly={ctx.readOnly}
    />
  );
}
