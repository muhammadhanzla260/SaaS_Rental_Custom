import { OrgError } from '@rental/platform';
/**
 * Test gateway: a deterministic simulator behind the gateway port, for test mode, local work and the
 * automated tests. Tokens decide the outcome, like real gateways' test cards:
 *   tok_visa / tok_mastercard  succeed          tok_decline   declined
 *   tok_3ds                    needs 3-D Secure tok_3ds_fail  3-D Secure fails
 *   tok_visa_gb                succeeds, card issued in GB (for the card/licence risk signal)
 * State lives in memory per process; our own payment rows are the record of truth.
 */
import { createHash } from 'node:crypto';
import { GatewayError, verifyWebhookSignature, type AuthorizeRequest, type GatewayResult, type PaymentGateway, type WebhookEvent } from './port';

type Intent = { ref: string; currency: string; authorized: number; captured: number; refunded: number; status: GatewayResult['status'] | 'voided'; card: GatewayResult['card'] };

const g = globalThis as unknown as { rhTestGateway?: { intents: Map<string, Intent>; byKey: Map<string, unknown> } };
const store = (g.rhTestGateway ??= { intents: new Map(), byKey: new Map() });

function once<T>(key: string, fn: () => T): T {
  if (store.byKey.has(key)) return store.byKey.get(key) as T;
  const v = fn();
  store.byKey.set(key, v);
  return v;
}

const refFor = (key: string) => `tg_${createHash('sha256').update(key).digest('hex').slice(0, 20)}`;

function view(i: Intent): GatewayResult {
  return { status: i.status === 'voided' ? 'succeeded' : i.status, gatewayRef: i.ref, authorized: i.authorized, captured: i.captured, card: i.card };
}

export const testGateway: PaymentGateway = {
  id: 'test',
  capabilities: { holds: true, incrementalAuth: true, maxHoldDays: 7, threeDs: true, currencies: ['AED', 'QAR', 'OMR', 'USD', 'SAR', 'KWD', 'BHD'] },

  async authorize(req: AuthorizeRequest) {
    if (!Number.isSafeInteger(req.amount) || req.amount <= 0) throw new GatewayError('Amount must be positive minor units', 'invalid');
    return once(`auth:${req.idempotencyKey}`, () => {
      const ref = refFor(req.idempotencyKey);
      const card = { brand: req.source.includes('mastercard') ? 'mastercard' : 'visa', last4: req.source.includes('decline') ? '0002' : '4242', country: req.source.endsWith('_gb') ? 'GB' : 'AE' };
      if (req.source.includes('decline')) return { status: 'declined', gatewayRef: ref, authorized: 0, captured: 0, card, declineReason: 'Card declined (test card)' } as GatewayResult;
      if (req.source === 'tok_3ds_fail') return { status: 'declined', gatewayRef: ref, authorized: 0, captured: 0, card, threeDs: 'failed', declineReason: '3-D Secure failed' } as GatewayResult;
      const intent: Intent = { ref, currency: req.currency, authorized: req.amount, captured: req.capture ? req.amount : 0, refunded: 0, status: req.capture ? 'succeeded' : 'authorized', card };
      if (req.source === 'tok_3ds') intent.status = 'requires_action';
      store.intents.set(ref, intent);
      return { ...view(intent), threeDs: req.source === 'tok_3ds' ? null : 'passed', actionUrl: req.source === 'tok_3ds' ? `/test-gateway/3ds/${ref}` : null };
    });
  },

  async capture(ref, amount, key) {
    return once(`capture:${key}`, () => {
      const i = store.intents.get(ref);
      if (!i) throw new GatewayError('Unknown payment', 'not_found');
      if (i.status !== 'authorized') throw new GatewayError(`Cannot capture a ${i.status} payment`, 'invalid');
      if (amount > i.authorized) throw new GatewayError('Capture exceeds the authorisation', 'invalid');
      i.captured = amount;
      i.status = 'succeeded';
      return view(i);
    });
  },

  async increment(ref, newTotal, key) {
    return once(`incr:${key}`, () => {
      const i = store.intents.get(ref);
      if (!i || i.status !== 'authorized') throw new GatewayError('Only an open hold can be increased', 'invalid');
      if (newTotal < i.authorized) throw new GatewayError('New total is lower than the hold', 'invalid');
      i.authorized = newTotal;
      return view(i);
    });
  },

  async void(ref, key) {
    return once(`void:${key}`, () => {
      const i = store.intents.get(ref);
      if (!i) throw new GatewayError('Unknown payment', 'not_found');
      if (i.status !== 'authorized') throw new GatewayError('Only an uncaptured hold can be released', 'invalid');
      i.status = 'voided';
      return { ...view(i), authorized: 0 };
    });
  },

  async refund(ref, amount, key) {
    return once(`refund:${key}`, () => {
      const i = store.intents.get(ref);
      if (!i) throw new GatewayError('Unknown payment', 'not_found');
      if (amount <= 0 || i.refunded + amount > i.captured) throw new GatewayError('Refund exceeds what was captured', 'invalid');
      i.refunded += amount;
      return { refundRef: `${ref}_r${i.refunded}`, amount };
    });
  },

  parseWebhook(rawBody, headers, secret, now) {
    verifyWebhookSignature(rawBody, headers['x-rh-signature'], secret, now);
    const e = JSON.parse(rawBody) as WebhookEvent;
    if (!e.id || !e.type || !e.gatewayRef) throw new GatewayError('Malformed event', 'invalid');
    return e;
  },
};

/** Test helper: complete a pending 3-D Secure challenge. */
export function completeTestThreeDs(ref: string, pass = true): GatewayResult {
  const i = store.intents.get(ref);
  if (!i || i.status !== 'requires_action') throw new GatewayError('No challenge pending', 'invalid');
  if (!pass) {
    i.status = 'declined';
    return { ...view(i), threeDs: 'failed' };
  }
  i.status = i.captured ? 'succeeded' : 'authorized';
  if (i.status === 'succeeded') i.captured = i.authorized;
  return { ...view(i), threeDs: 'passed' };
}

/** Pick a gateway by id (Stripe and the GCC gateway register here once chosen, decision D1). */
/**
 * The test gateway takes no real money. In production it runs only when PAYMENTS_TEST_MODE=1 is set on
 * purpose (a staging site, a demo); otherwise card payments are refused until a live gateway is
 * connected (open decision D1) and the counter takes cash or bank transfer (QA JG-16).
 */
export function testGatewayAllowed(env: Record<string, string | undefined> = process.env): boolean {
  return env.NODE_ENV !== 'production' || env.PAYMENTS_TEST_MODE === '1';
}

export function gatewayById(id: string): PaymentGateway {
  if (id === 'test') {
    if (!testGatewayAllowed()) throw new OrgError('Card payments are not switched on yet. Take cash or a bank transfer for now.', 'invalid');
    return testGateway;
  }
  throw new GatewayError(`Gateway ${id} is not connected yet`, 'not_supported');
}
