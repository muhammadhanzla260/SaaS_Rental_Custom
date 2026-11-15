import { describe, expect, it } from 'vitest';
import { signWebhook, verifyWebhookSignature, WebhookError } from './port';
import { completeTestThreeDs, testGateway } from './test-gateway';

const key = () => `k-${Math.random().toString(36).slice(2)}`;

describe('webhook signatures', () => {
  it('accepts a fresh, correctly signed body and refuses tampering, wrong secrets and replays', () => {
    const body = JSON.stringify({ id: 'evt_1', type: 'payment.succeeded', gatewayRef: 'x' });
    const now = new Date('2026-11-15T10:00:00Z');
    const sig = signWebhook(body, 'whsec_test', now);
    expect(() => verifyWebhookSignature(body, sig, 'whsec_test', now)).not.toThrow();
    expect(() => verifyWebhookSignature(body.replace('evt_1', 'evt_2'), sig, 'whsec_test', now)).toThrow(WebhookError);
    expect(() => verifyWebhookSignature(body, sig, 'other', now)).toThrow(/Bad signature/);
    expect(() => verifyWebhookSignature(body, sig, 'whsec_test', new Date(now.getTime() + 10 * 60_000))).toThrow(/too old/);
    expect(() => verifyWebhookSignature(body, undefined, 'whsec_test', now)).toThrow(/Missing/);
  });
});

describe('test gateway', () => {
  it('charges, holds, captures, voids and refunds, idempotently', async () => {
    const k = key();
    const a = await testGateway.authorize({ amount: 29700, currency: 'AED', capture: true, source: 'tok_visa', reference: 'R-1', idempotencyKey: k });
    const again = await testGateway.authorize({ amount: 29700, currency: 'AED', capture: true, source: 'tok_visa', reference: 'R-1', idempotencyKey: k });
    expect(a).toMatchObject({ status: 'succeeded', captured: 29700 });
    expect(again.gatewayRef).toBe(a.gatewayRef);
    const hold = await testGateway.authorize({ amount: 100000, currency: 'AED', capture: false, source: 'tok_visa', reference: 'R-1-dep', idempotencyKey: key() });
    expect(hold).toMatchObject({ status: 'authorized', authorized: 100000, captured: 0 });
    await expect(testGateway.capture(hold.gatewayRef, 200000, key())).rejects.toThrow(/exceeds/);
    const cap = await testGateway.capture(hold.gatewayRef, 15000, key());
    expect(cap.captured).toBe(15000);
    await expect(testGateway.void(hold.gatewayRef, key())).rejects.toThrow();
    const r = await testGateway.refund(a.gatewayRef, 9900, key());
    expect(r.amount).toBe(9900);
    await expect(testGateway.refund(a.gatewayRef, 29700, key())).rejects.toThrow(/exceeds/);
  });

  it('declines test cards and runs 3-D Secure', async () => {
    expect((await testGateway.authorize({ amount: 100, currency: 'AED', capture: true, source: 'tok_decline', reference: 'x', idempotencyKey: key() })).status).toBe('declined');
    const p = await testGateway.authorize({ amount: 100, currency: 'AED', capture: true, source: 'tok_3ds', reference: 'x', idempotencyKey: key() });
    expect(p.status).toBe('requires_action');
    expect(completeTestThreeDs(p.gatewayRef)).toMatchObject({ status: 'succeeded', threeDs: 'passed' });
  });
});
