/**
 * Leads board (events): every customer sits in one column, decided automatically by their latest order, so the
 * board moves by itself as orders move. Nobody drags cards.
 *   New        a customer with no order yet, or only a draft
 *   Quote sent the quote went out (an expired quote is still here, marked expired)
 *   Booked     booked (deposit or full payment in, or booked by staff)
 *   Completed  the event is done
 *   Rain check cancelled and the money became a rain check
 *   Refunded   cancelled and the money went back
 *   Cancelled  cancelled with nothing paid, or the money kept as wallet credit
 */
export const LEAD_STAGES = ['new', 'quote_sent', 'booked', 'completed', 'rain_check', 'refunded', 'cancelled'] as const;
export type LeadStage = (typeof LEAD_STAGES)[number];

export const LEAD_STAGE_LABELS: Record<LeadStage, { label: string; hint: string }> = {
  new: { label: 'New', hint: 'New customers and drafts, no quote sent yet' },
  quote_sent: { label: 'Quote sent', hint: 'Waiting for the customer to accept and pay' },
  booked: { label: 'Booked', hint: 'Paid or booked, event coming up' },
  completed: { label: 'Completed', hint: 'Event done' },
  rain_check: { label: 'Rain check', hint: 'Cancelled, money kept as a rain check' },
  refunded: { label: 'Refunded', hint: 'Cancelled, money given back' },
  cancelled: { label: 'Cancelled', hint: 'Cancelled with nothing paid, or kept as wallet credit' },
};

/** What the board needs from a customer's latest order (null: no order yet). */
export type LeadOrder = {
  status: string;
  cancelOutcome: string | null;
  totalCents: number;
  paidCents: number;
  quoteExpiresOn: string | null;
} | null;

/** The column for a customer, from their latest order. */
export function leadStage(order: LeadOrder): LeadStage {
  if (!order) return 'new';
  switch (order.status) {
    case 'quote_sent':
      return 'quote_sent';
    case 'booked':
      return 'booked';
    case 'completed':
      return 'completed';
    case 'cancelled':
      if (order.cancelOutcome === 'rain_check') return 'rain_check';
      if (order.cancelOutcome === 'refund') return 'refunded';
      return 'cancelled';
    default:
      return 'new';
  }
}

/** A short note on the card: payment state for booked orders, expiry for quotes. Null when there is nothing to add. */
export function leadNote(order: LeadOrder, today: string): { text: string; tone: 'success' | 'warning' | 'danger' | 'neutral' } | null {
  if (!order) return null;
  const stage = leadStage(order);
  // Money taken on a quote (cash, check...) without booking it: staff still need to click Book.
  if ((stage === 'quote_sent' || stage === 'new') && order.paidCents > 0) return { text: 'Paid, not booked yet', tone: 'warning' };
  if (stage === 'quote_sent' && order.quoteExpiresOn) {
    return order.quoteExpiresOn < today ? { text: 'Quote expired', tone: 'danger' } : null;
  }
  if (stage === 'booked' || stage === 'completed') {
    if (order.totalCents > 0 && order.paidCents >= order.totalCents) return { text: 'Paid in full', tone: 'success' };
    if (order.paidCents > 0) return { text: 'Deposit paid', tone: 'warning' };
    return { text: 'Unpaid', tone: 'danger' };
  }
  return null;
}

/**
 * Dragging a card does the real step on the order; the card then moves because the order moved, so the board never
 * disagrees with the orders. "open" sends staff to the order with that window open (?do=...), "complete" marks the
 * event done from the board, "refuse" explains why that move is not possible. Moving into Quote sent is not offered
 * (the user's call, 19 Dec 2026): quotes are sent from the order page.
 */
export type LeadOrderDo = 'book' | 'cancel' | 'refund' | 'rain_check';
export type LeadMove = { kind: 'open'; do: LeadOrderDo } | { kind: 'complete' } | { kind: 'refuse'; message: string } | { kind: 'none' };

const CLOSED: LeadStage[] = ['completed', 'rain_check', 'refunded', 'cancelled'];

export function leadMove(from: LeadStage, to: LeadStage, order: { status: string; paidCents: number } | null): LeadMove {
  if (from === to) return { kind: 'none' };
  if (!order) return { kind: 'refuse', message: 'This customer has no order yet. Create one first.' };
  if (CLOSED.includes(from)) return { kind: 'refuse', message: 'This order is closed, so it cannot move. Start a new order for this customer.' };
  switch (to) {
    case 'new':
      return { kind: 'refuse', message: 'An order cannot go back to new. Open it to change it.' };
    case 'quote_sent':
      return { kind: 'refuse', message: 'Send the quote from the order page.' };
    case 'booked':
      return order.status === 'booked' ? { kind: 'none' } : { kind: 'open', do: 'book' };
    case 'completed':
      return order.status === 'booked' ? { kind: 'complete' } : { kind: 'refuse', message: 'Only a booked order can be completed. Book it first.' };
    case 'rain_check':
      return order.paidCents > 0 ? { kind: 'open', do: 'rain_check' } : { kind: 'refuse', message: 'Nothing was paid, so there is nothing to keep as a rain check. Drag it to Cancelled instead.' };
    case 'refunded':
      return order.paidCents > 0 ? { kind: 'open', do: 'refund' } : { kind: 'refuse', message: 'Nothing was paid, so there is nothing to refund. Drag it to Cancelled instead.' };
    case 'cancelled':
      return { kind: 'open', do: 'cancel' };
    default:
      return { kind: 'none' };
  }
}
