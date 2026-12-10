import { describe, expect, it } from 'vitest';
import { AlertGate, errorReference, logLine, scrub, scrubPath, scrubText } from './observability';

describe('observability', () => {
  it('redacts secret-looking keys and personal identifiers', () => {
    const out = scrub({
      user: { email: 'aisha@example.com', password: 'hunter22', licenceNumber: 'D123' },
      headers: { authorization: 'Bearer abc.def', cookie: 'better-auth.session_token=xyz' },
      note: 'card 4242424242424242 key sk_live_51AbC',
      nested: [{ emiratesId: '784-1990-1234567-1', ok: 1 }],
    }) as Record<string, any>;
    expect(out.user.password).toBe('[redacted]');
    expect(out.user.licenceNumber).toBe('[redacted]');
    expect(out.user.email).toBe('a***@example.com');
    expect(out.headers.authorization).toBe('[redacted]');
    expect(out.headers.cookie).toBe('[redacted]');
    expect(out.note).toBe('card [number] key sk_live_[redacted]');
    expect(out.nested[0].emiratesId).toBe('[redacted]');
    expect(out.nested[0].ok).toBe(1);
  });

  it('drops query strings and bearer tokens from free text', () => {
    expect(scrubPath('/q/abc123?token=secret')).toBe('/q/abc123?[query]');
    expect(scrubText('Authorization: Bearer eyJhbGciOi.x.y')).toBe('Authorization: Bearer [redacted]');
  });

  it('writes one JSON line', () => {
    const line = JSON.parse(logLine('error', 'failed for bob@x.io', { requestId: 'r1', secret: 's' }, new Date('2026-11-14T00:00:00Z')));
    expect(line).toEqual({ at: '2026-11-14T00:00:00.000Z', level: 'error', msg: 'failed for b***@x.io', requestId: 'r1', secret: '[redacted]' });
  });

  it('makes quotable references and de-duplicates alerts', () => {
    expect(errorReference()).toMatch(/^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
    const g = new AlertGate(1000);
    expect(g.shouldAlert('a', 0)).toBe(true);
    expect(g.shouldAlert('a', 500)).toBe(false);
    expect(g.shouldAlert('b', 500)).toBe(true);
    expect(g.shouldAlert('a', 1500)).toBe(true);
  });
});
