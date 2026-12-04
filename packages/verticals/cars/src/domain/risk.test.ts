import { describe, expect, it } from 'vitest';
import { assessRisk } from './risk';

const base = { blacklisted: false, recentBookings: 0, newCustomer: false, licenceCountry: 'AE', resident: true, youngestDriverAge: 35, luxury: false, total: 29700, dailyRate: 9900 };

describe('risk check', () => {
  it('a returning resident renting an economy car is allowed', () => {
    expect(assessRisk(base)).toMatchObject({ score: 0, decision: 'allow' });
  });
  it('a blacklisted customer is denied', () => {
    expect(assessRisk({ ...base, blacklisted: true }).decision).toBe('deny');
  });
  it('young, new visitor in a luxury car for a fortnight needs review', () => {
    const r = assessRisk({ ...base, newCustomer: true, resident: false, youngestDriverAge: 23, luxury: true, total: 149900 * 14, dailyRate: 149900, licenceCountry: 'IN', cardCountry: 'GB' });
    // young luxury 20 + new high value 15 + visitor luxury 10 + card/licence 15 = 60 → review
    expect(r.score).toBe(60);
    expect(r.decision).toBe('review');
    expect(r.reasons.map((x) => x.code).sort()).toEqual(['CARD_LICENCE', 'NEW_HIGH_VALUE', 'VISITOR_LUXURY', 'YOUNG_LUXURY']);
  });
  it('steps through deposit-up and pay-now before review', () => {
    expect(assessRisk({ ...base, recentBookings: 3 }).decision).toBe('deposit_up'); // 30
    expect(assessRisk({ ...base, recentBookings: 3, cardCountry: 'US' }).decision).toBe('pay_now'); // 45
    expect(assessRisk({ ...base, threeDs: 'failed', nameMismatch: true }).decision).toBe('review'); // 60
  });
});
