import { describe, expect, it } from 'vitest';
import { mfaMode, mfaRequirement } from './security-policy';

describe('mfa policy', () => {
  it('requires owners and admins in production, suggests in development', () => {
    expect(mfaMode({ NODE_ENV: 'production' })).toBe('on');
    expect(mfaMode({ NODE_ENV: 'development' })).toBe('warn');
    expect(mfaMode({ NODE_ENV: 'production', MFA_ENFORCE: 'off' })).toBe('off');
    expect(mfaRequirement(['owner'], 'on')).toBe('required');
    expect(mfaRequirement(['sales', 'admin'], 'warn')).toBe('suggested');
    expect(mfaRequirement(['sales', 'viewer'], 'on')).toBe('none');
  });
});
