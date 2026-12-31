import { afterEach, describe, expect, it, vi } from 'vitest';
import { reallySends } from './transport';

afterEach(() => vi.unstubAllEnvs());

describe('who gets a real email on a test machine', () => {
  it('nobody, unless listed', () => {
    vi.stubEnv('MESSAGING_DELIVERY', 'outbox');
    vi.stubEnv('MESSAGING_SEND_TO', '');
    expect(reallySends({ to: 'me@real.test' })).toBe(false);
    vi.stubEnv('MESSAGING_SEND_TO', 'Me@real.test, two@real.test');
    expect(reallySends({ to: '"Me <x>" <me@REAL.test>' })).toBe(true);
    expect(reallySends({ to: 'me+owner2@real.test' })).toBe(true);
    expect(reallySends({ to: 'other+me@real.test' })).toBe(false);
    expect(reallySends({ to: 'other@real.test' })).toBe(false);
    expect(reallySends({ to: '"me@real.test" <other@real.test>' })).toBe(false);
    expect(reallySends({ to: 'me@real.test', bcc: ['other@real.test'] })).toBe(false);
  });
  it('everybody when delivery is live', () => {
    vi.stubEnv('MESSAGING_DELIVERY', 'live');
    expect(reallySends({ to: 'anyone@real.test' })).toBe(true);
  });
});
