import { describe, expect, it } from 'vitest';
import { cardFeeCents, parsePreferences, paymentExtrasSchema, paymentOptionSchema, renderInstructions, stripeMethodTypes } from './index';

describe('payment options (release 1)', () => {
  it('fills in the amount and order number for the customer', () => {
    expect(renderInstructions('Send {amount} by Zelle. Put {order} in the note. ({order})', { order: 'Q-AUS-00025', amount: '$14.29' }))
      .toBe('Send $14.29 by Zelle. Put Q-AUS-00025 in the note. (Q-AUS-00025)');
  });
  it('will not switch on a method with placeholder text or no details', () => {
    expect(paymentOptionSchema.safeParse({ kind: 'zelle', label: 'Zelle', enabled: true, instructions: 'Send to [your Zelle email]' }).success).toBe(false);
    expect(paymentOptionSchema.safeParse({ kind: 'zelle', label: 'Zelle', enabled: true }).success).toBe(false);
    expect(paymentOptionSchema.safeParse({ kind: 'zelle', label: 'Zelle', enabled: false }).success).toBe(true);
    expect(paymentOptionSchema.safeParse({ kind: 'cash', label: 'Cash', enabled: true }).success).toBe(true);
  });
  it('limits must make sense', () => {
    expect(paymentOptionSchema.safeParse({ kind: 'cash', label: 'Cash', minAmount: 100, maxAmount: 50 }).success).toBe(false);
    expect(paymentOptionSchema.parse({ kind: 'cash', label: 'Cash', minAmount: '', maxAmount: '' })).toMatchObject({ minAmount: undefined, maxAmount: undefined });
  });
});

describe('card extras (release 2)', () => {
  it('defaults: wallets on, everything else off, no card fee', () => {
    expect(parsePreferences({}).payments).toEqual({ wallets: true, bankDebit: false, payLater: false, cashAppPay: false, cardFeePercent: 0, refundCardFee: false });
  });
  it('asks Stripe only for what the owner switched on', () => {
    const x = (o: object) => paymentExtrasSchema.parse(o);
    expect(stripeMethodTypes(x({}))).toEqual(['card']);
    expect(stripeMethodTypes(x({ bankDebit: true, payLater: true, cashAppPay: true }))).toEqual(['card', 'us_bank_account', 'affirm', 'afterpay_clearpay', 'klarna', 'cashapp']);
  });
  it('the card fee is a capped percent, rounded to the cent', () => {
    expect(cardFeeCents(10000, 3)).toBe(300);
    expect(cardFeeCents(1429, 3)).toBe(43);
    expect(cardFeeCents(10000, 0)).toBe(0);
    expect(paymentExtrasSchema.safeParse({ cardFeePercent: 5 }).success).toBe(false);
    expect(paymentExtrasSchema.parse({ cardFeePercent: '2.999' }).cardFeePercent).toBe(3);
  });
  it('a bad payments section never breaks the rest of the settings', () => {
    const p = parsePreferences({ payments: { cardFeePercent: 99 }, booking: { depositPercent: 25 } });
    expect(p.payments.cardFeePercent).toBe(0);
    expect(p.booking.depositPercent).toBe(25);
  });
});
