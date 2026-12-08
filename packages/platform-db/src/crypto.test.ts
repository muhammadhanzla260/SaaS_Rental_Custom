import { createCipheriv, randomBytes } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { currentKeyId, decryptSecret, encryptSecret, needsRotation, rotateSecret } from './crypto';

const k = () => randomBytes(32).toString('base64url');
const saved = { list: process.env.APP_ENCRYPTION_KEYS, legacy: process.env.APP_ENCRYPTION_KEY };
afterEach(() => {
  if (saved.list === undefined) delete process.env.APP_ENCRYPTION_KEYS;
  else process.env.APP_ENCRYPTION_KEYS = saved.list;
  if (saved.legacy === undefined) delete process.env.APP_ENCRYPTION_KEY;
  else process.env.APP_ENCRYPTION_KEY = saved.legacy;
});

/** A v1 value exactly as the old code wrote it. */
function legacyV1(plain: string, keyB64: string) {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', Buffer.from(keyB64, 'base64url'), iv);
  const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return ['v1', iv.toString('base64url'), c.getAuthTag().toString('base64url'), enc.toString('base64url')].join('.');
}

describe('secret format v2', () => {
  it('reads old v1 secrets with the legacy key and writes v2 with a key id', () => {
    const legacy = k();
    process.env.APP_ENCRYPTION_KEY = legacy;
    delete process.env.APP_ENCRYPTION_KEYS;
    const old = legacyV1('smtp-password', legacy);
    expect(decryptSecret(old)).toBe('smtp-password');
    const fresh = encryptSecret('smtp-password');
    expect(fresh.startsWith('v2.k0.')).toBe(true);
    expect(decryptSecret(fresh)).toBe('smtp-password');
    expect(needsRotation(old)).toBe(true);
    expect(needsRotation(fresh)).toBe(false);
  });

  it('rotates: a new current key writes, old keys still read, rotation moves secrets over', () => {
    const k1 = k();
    const k2 = k();
    process.env.APP_ENCRYPTION_KEYS = `k1:${k1}`;
    const a = encryptSecret('sk_live_123', undefined, 'payment_accounts.secret_enc');
    process.env.APP_ENCRYPTION_KEYS = `k2:${k2},k1:${k1}`;
    expect(currentKeyId()).toBe('k2');
    expect(decryptSecret(a, undefined, 'payment_accounts.secret_enc')).toBe('sk_live_123');
    expect(needsRotation(a)).toBe(true);
    const b = rotateSecret(a, 'payment_accounts.secret_enc');
    expect(b.startsWith('v2.k2.')).toBe(true);
    // k1 retired: the rotated value still reads, the old one no longer does.
    process.env.APP_ENCRYPTION_KEYS = `k2:${k2}`;
    expect(decryptSecret(b, undefined, 'payment_accounts.secret_enc')).toBe('sk_live_123');
    expect(() => decryptSecret(a, undefined, 'payment_accounts.secret_enc')).toThrow(/key k1/);
  });

  it('binds a secret to its column: moved to another column it fails', () => {
    process.env.APP_ENCRYPTION_KEYS = `k1:${k()}`;
    const s = encryptSecret('twilio-token', undefined, 'sms_accounts.auth_token_enc');
    expect(() => decryptSecret(s, undefined, 'mail_accounts.password_enc')).toThrow();
  });

  it('detects tampering and refuses bad configuration', () => {
    process.env.APP_ENCRYPTION_KEYS = `k1:${k()}`;
    const s = encryptSecret('x');
    const parts = s.split('.');
    // Flip one bit of the ciphertext (replacing it with a fixed byte was a no-op 1 time in 256).
    const body = Buffer.from(parts[4]!, 'base64url');
    body[0] = body[0]! ^ 1;
    parts[4] = body.toString('base64url');
    expect(() => decryptSecret(parts.join('.'))).toThrow();
    process.env.APP_ENCRYPTION_KEYS = 'K1:abc';
    expect(() => encryptSecret('x')).toThrow(/look like/);
    process.env.APP_ENCRYPTION_KEYS = `k1:${k()},k1:${k()}`;
    expect(() => encryptSecret('x')).toThrow(/twice/);
  });

  it('copying to another environment still writes v1 with the explicit target key', () => {
    const target = k();
    const s = encryptSecret('secret', target);
    expect(s.startsWith('v1.')).toBe(true);
    expect(decryptSecret(s, target)).toBe('secret');
  });
});
