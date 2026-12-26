import { describe, expect, it } from 'vitest';
import { leadMove, leadNote, leadStage, type LeadOrder } from './leads';

const order = (o: Partial<NonNullable<LeadOrder>>): LeadOrder => ({ status: 'draft', cancelOutcome: null, totalCents: 50_000, paidCents: 0, quoteExpiresOn: null, ...o });

describe('leads board columns', () => {
  it('a customer with no order, or only a draft, is new', () => {
    expect(leadStage(null)).toBe('new');
    expect(leadStage(order({ status: 'draft' }))).toBe('new');
  });

  it('follows the order: quote sent, booked, completed', () => {
    expect(leadStage(order({ status: 'quote_sent' }))).toBe('quote_sent');
    expect(leadStage(order({ status: 'booked', paidCents: 15_000 }))).toBe('booked');
    expect(leadStage(order({ status: 'completed', paidCents: 50_000 }))).toBe('completed');
  });

  it('a cancelled order goes by what happened to the money', () => {
    expect(leadStage(order({ status: 'cancelled', cancelOutcome: 'rain_check' }))).toBe('rain_check');
    expect(leadStage(order({ status: 'cancelled', cancelOutcome: 'refund' }))).toBe('refunded');
    expect(leadStage(order({ status: 'cancelled', cancelOutcome: 'wallet' }))).toBe('cancelled');
    expect(leadStage(order({ status: 'cancelled', cancelOutcome: 'none' }))).toBe('cancelled');
    expect(leadStage(order({ status: 'cancelled', cancelOutcome: null }))).toBe('cancelled');
  });

  it('an unknown status stays new rather than disappearing', () => {
    expect(leadStage(order({ status: 'something_else' }))).toBe('new');
  });
});

describe('card notes', () => {
  it('marks an expired quote, not a current one', () => {
    expect(leadNote(order({ status: 'quote_sent', quoteExpiresOn: '2026-12-01' }), '2026-12-19')).toEqual({ text: 'Quote expired', tone: 'danger' });
    expect(leadNote(order({ status: 'quote_sent', quoteExpiresOn: '2026-12-30' }), '2026-12-19')).toBeNull();
    expect(leadNote(order({ status: 'quote_sent' }), '2026-12-19')).toBeNull();
  });

  it('flags money taken on a quote that was never booked', () => {
    expect(leadNote(order({ status: 'quote_sent', paidCents: 10_000 }), '2026-12-19')).toEqual({ text: 'Paid, not booked yet', tone: 'warning' });
    expect(leadNote(order({ status: 'draft', paidCents: 10_000 }), '2026-12-19')?.text).toBe('Paid, not booked yet');
    expect(leadNote(order({ status: 'quote_sent', paidCents: 10_000, quoteExpiresOn: '2026-12-01' }), '2026-12-19')?.text).toBe('Paid, not booked yet');
  });

  it('shows how much of a booking is paid', () => {
    expect(leadNote(order({ status: 'booked', paidCents: 50_000 }), '2026-12-19')?.text).toBe('Paid in full');
    expect(leadNote(order({ status: 'booked', paidCents: 15_000 }), '2026-12-19')?.text).toBe('Deposit paid');
    expect(leadNote(order({ status: 'booked', paidCents: 0 }), '2026-12-19')?.text).toBe('Unpaid');
    expect(leadNote(null, '2026-12-19')).toBeNull();
    expect(leadNote(order({ status: 'draft' }), '2026-12-19')).toBeNull();
  });
});

describe('dragging a card', () => {
  const quote = { status: 'quote_sent', paidCents: 0 };
  const booked = { status: 'booked', paidCents: 15_000 };
  const draft = { status: 'draft', paidCents: 0 };

  it('does the real step: book, complete, cancel, refund, rain check', () => {
    expect(leadMove('quote_sent', 'booked', quote)).toEqual({ kind: 'open', do: 'book' });
    expect(leadMove('new', 'booked', draft)).toEqual({ kind: 'open', do: 'book' });
    expect(leadMove('booked', 'completed', booked)).toEqual({ kind: 'complete' });
    expect(leadMove('booked', 'rain_check', booked)).toEqual({ kind: 'open', do: 'rain_check' });
    expect(leadMove('booked', 'refunded', booked)).toEqual({ kind: 'open', do: 'refund' });
    expect(leadMove('booked', 'cancelled', booked)).toEqual({ kind: 'open', do: 'cancel' });
    expect(leadMove('quote_sent', 'cancelled', quote)).toEqual({ kind: 'open', do: 'cancel' });
  });

  it('never sends a quote from the board', () => {
    expect(leadMove('new', 'quote_sent', draft).kind).toBe('refuse');
  });

  it('refuses moves an order cannot make', () => {
    expect(leadMove('booked', 'new', booked).kind).toBe('refuse');
    expect(leadMove('quote_sent', 'completed', quote).kind).toBe('refuse');
    expect(leadMove('quote_sent', 'refunded', quote).kind).toBe('refuse');
    expect(leadMove('quote_sent', 'rain_check', quote).kind).toBe('refuse');
    expect(leadMove('completed', 'cancelled', { status: 'completed', paidCents: 50_000 }).kind).toBe('refuse');
    expect(leadMove('refunded', 'booked', { status: 'cancelled', paidCents: 0 }).kind).toBe('refuse');
    expect(leadMove('new', 'booked', null).kind).toBe('refuse');
  });

  it('dropping in the same column does nothing', () => {
    expect(leadMove('booked', 'booked', booked)).toEqual({ kind: 'none' });
  });
});
