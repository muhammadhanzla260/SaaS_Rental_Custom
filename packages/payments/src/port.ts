/**
 * Payment gateway port (plan section 10, finding F8). Every gateway (Stripe, the chosen GCC gateway,
 * a local acquirer for Qatar, the test gateway) implements the same operations and declares what it
 * can do, so booking code never depends on one provider. Card data never reaches our servers: the
 * browser hands the gateway's hosted fields a card and we only ever see a token.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';

export type GatewayCapabilities = {
  /** Can authorise now and capture later (card hold deposits). */
  holds: boolean;
  /** Can raise an existing authorisation (extensions). */
  incrementalAuth: boolean;
  /** Longest a hold stays valid; deposits held longer must be charged and refunded instead. */
  maxHoldDays: number;
  threeDs: boolean;
  currencies: readonly string[];
};

export type GatewayStatus = 'requires_action' | 'authorized' | 'succeeded' | 'declined' | 'pending';

export type GatewayResult = {
  status: GatewayStatus;
  gatewayRef: string;
  authorized: number;
  captured: number;
  card?: { brand: string; last4: string; country: string | null } | null;
  threeDs?: 'passed' | 'failed' | 'not_attempted' | null;
  /** Where to send the person for 3-D Secure when status is requires_action. */
  actionUrl?: string | null;
  declineReason?: string | null;
};

export type AuthorizeRequest = {
  amount: number;
  currency: string;
  /** false = hold only (capture later). */
  capture: boolean;
  /** Token from the gateway's hosted fields, or a saved payment method. */
  source: string;
  reference: string;
  idempotencyKey: string;
  description?: string;
};

export type WebhookEvent = {
  id: string;
  type: 'payment.succeeded' | 'payment.failed' | 'payment.captured' | 'payment.voided' | 'payment.refunded' | 'payment.disputed' | 'hold.expiring';
  gatewayRef: string;
  amount: number | null;
  currency: string | null;
  occurredAt: string;
};

export interface PaymentGateway {
  readonly id: string;
  readonly capabilities: GatewayCapabilities;
  authorize(req: AuthorizeRequest): Promise<GatewayResult>;
  capture(gatewayRef: string, amount: number, idempotencyKey: string): Promise<GatewayResult>;
  increment(gatewayRef: string, newTotal: number, idempotencyKey: string): Promise<GatewayResult>;
  void(gatewayRef: string, idempotencyKey: string): Promise<GatewayResult>;
  refund(gatewayRef: string, amount: number, idempotencyKey: string): Promise<{ refundRef: string; amount: number }>;
  /** Check signature and freshness, then parse. Throws WebhookError when it can't be trusted. */
  parseWebhook(rawBody: string, headers: Record<string, string | undefined>, secret: string, now?: Date): WebhookEvent;
}

export class GatewayError extends Error {
  constructor(message: string, readonly code: 'declined' | 'invalid' | 'not_supported' | 'unavailable' | 'not_found') {
    super(message);
  }
}

export class WebhookError extends Error {}

/** Shared HMAC-SHA256 webhook scheme: header "t=<unix>,v1=<hex(hmac(t + '.' + body))>", 5-minute tolerance. */
export function signWebhook(body: string, secret: string, at = new Date()): string {
  const t = Math.floor(at.getTime() / 1000);
  return `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`;
}

export function verifyWebhookSignature(body: string, header: string | undefined, secret: string, now = new Date(), toleranceSec = 300): void {
  if (!header) throw new WebhookError('Missing signature');
  const parts = Object.fromEntries(header.split(',').map((p) => p.split('=', 2) as [string, string]));
  const t = Number(parts.t);
  if (!Number.isFinite(t) || !parts.v1) throw new WebhookError('Malformed signature');
  if (Math.abs(now.getTime() / 1000 - t) > toleranceSec) throw new WebhookError('Signature too old (possible replay)');
  const expected = Buffer.from(createHmac('sha256', secret).update(`${t}.${body}`).digest('hex'));
  const got = Buffer.from(parts.v1);
  if (expected.length !== got.length || !timingSafeEqual(expected, got)) throw new WebhookError('Bad signature');
}
