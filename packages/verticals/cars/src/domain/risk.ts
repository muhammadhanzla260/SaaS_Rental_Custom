/**
 * Fraud / risk check (plan section 6), worked out at Hold and again before Confirm. Pure: signals in,
 * score and decision out. Thresholds are settings; the rules engine and approvals act on the decision.
 * An agent can never confirm a booking whose decision is review or worse.
 */

export type RiskSignals = {
  blacklisted: boolean;
  /** Bookings this customer (or phone/email) made in the last 24 hours, this one excluded. */
  recentBookings: number;
  newCustomer: boolean;
  /** Country of the card, when a card is known (C3). */
  cardCountry?: string | null;
  licenceCountry: string;
  resident: boolean;
  youngestDriverAge: number;
  luxury: boolean;
  /** Booking total in minor units, and the class's daily rate, to spot unusually large first bookings. */
  total: number;
  dailyRate: number;
  /** The hirer's name differs from the primary driver's / card holder's. */
  nameMismatch?: boolean;
  /** 3-D Secure result once a card is authorised (C3). */
  threeDs?: 'passed' | 'failed' | 'not_attempted' | null;
};

export type RiskThresholds = { depositUp: number; payNow: number; review: number; deny: number };
export const DEFAULT_RISK_THRESHOLDS: RiskThresholds = { depositUp: 30, payNow: 45, review: 60, deny: 85 };

export type RiskResult = {
  score: number;
  decision: 'allow' | 'deposit_up' | 'pay_now' | 'review' | 'deny';
  reasons: { code: string; points: number; label: string }[];
};

export function assessRisk(s: RiskSignals, t: RiskThresholds = DEFAULT_RISK_THRESHOLDS): RiskResult {
  const reasons: RiskResult['reasons'] = [];
  const add = (code: string, points: number, label: string) => reasons.push({ code, points, label });
  if (s.blacklisted) add('BLACKLIST', 100, 'Customer is on the business’s blacklist');
  if (s.recentBookings >= 3) add('VELOCITY', 30, `${s.recentBookings} other bookings in the last 24 hours`);
  else if (s.recentBookings === 2) add('VELOCITY', 15, '2 other bookings in the last 24 hours');
  if (s.cardCountry && s.cardCountry.toUpperCase() !== s.licenceCountry.toUpperCase()) add('CARD_LICENCE', 15, 'Card country differs from licence country');
  if (s.youngestDriverAge < 25 && s.luxury) add('YOUNG_LUXURY', 20, 'Driver under 25 in a luxury car');
  if (s.newCustomer && s.dailyRate > 0 && s.total >= s.dailyRate * 7) add('NEW_HIGH_VALUE', 15, 'First booking worth a week or more');
  if (s.newCustomer && !s.resident && s.luxury) add('VISITOR_LUXURY', 10, 'First-time visitor in a luxury car');
  if (s.nameMismatch) add('NAME_MISMATCH', 20, 'Hirer, driver and card names differ');
  if (s.threeDs === 'failed') add('3DS_FAILED', 40, '3-D Secure failed');
  else if (s.threeDs === 'not_attempted') add('3DS_SKIPPED', 10, 'Card not checked with 3-D Secure');
  const score = Math.min(100, reasons.reduce((n, r) => n + r.points, 0));
  const decision = score >= t.deny ? 'deny' : score >= t.review ? 'review' : score >= t.payNow ? 'pay_now' : score >= t.depositUp ? 'deposit_up' : 'allow';
  return { score, decision, reasons };
}
