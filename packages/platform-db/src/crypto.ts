import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

/**
 * Secrets at rest (SMTP passwords, SMS keys, gateway keys, quote-link tokens): AES-256-GCM.
 * The plaintext never goes back to a browser; screens only show that a secret is saved.
 *
 * Format v2 (finding W6): "v2.<keyId>.<iv>.<tag>.<ciphertext>" (base64url parts).
 *  - Keys come from APP_ENCRYPTION_KEYS = "k2:<base64url>,k1:<base64url>". The first is the current key
 *    (new secrets); the others still decrypt, so a key can be rotated without downtime.
 *  - The legacy single APP_ENCRYPTION_KEY still works: it is key "k0" and decrypts v1 values.
 *  - An optional context (e.g. "payment_accounts.secret_enc") is bound in as additional authenticated
 *    data, so a ciphertext copied into another column fails to decrypt.
 *  - `scripts/rotate-secrets.ts` re-encrypts every stored secret with the current key.
 * Per-workspace keys in a KMS per regional cell replace the environment keys in C9 (same format).
 *
 * Format v1 (still read): "v1.<iv>.<tag>.<ciphertext>" with APP_ENCRYPTION_KEY, no key id, no context.
 */

const GEN_HINT = 'Generate one with: node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'base64url\'))"';
const KID_RE = /^[a-z0-9]{1,16}$/;

function decodeKey(raw: string, name: string): Buffer {
  const t = raw.trim();
  const buf = Buffer.from(t, t.includes('+') || t.includes('/') ? 'base64' : 'base64url');
  if (buf.length !== 32) throw new Error(`${name} must decode to exactly 32 bytes.`);
  return buf;
}

type Keyring = { current: { id: string; key: Buffer }; byId: Map<string, Buffer> };

let cached: { source: string; ring: Keyring } | null = null;

/** The keyring from the environment (cached until the variables change). */
function keyring(): Keyring {
  const list = process.env.APP_ENCRYPTION_KEYS?.trim() ?? '';
  const legacy = process.env.APP_ENCRYPTION_KEY?.trim() ?? '';
  const source = `${list}|${legacy}`;
  if (cached?.source === source) return cached.ring;
  const byId = new Map<string, Buffer>();
  let current: Keyring['current'] | null = null;
  for (const part of list.split(',').map((p) => p.trim()).filter(Boolean)) {
    const at = part.indexOf(':');
    const id = part.slice(0, at);
    if (at < 1 || !KID_RE.test(id)) throw new Error('APP_ENCRYPTION_KEYS entries look like "k2:<32-byte key>" (ids: a-z, 0-9).');
    if (byId.has(id)) throw new Error(`APP_ENCRYPTION_KEYS has key id ${id} twice.`);
    const key = decodeKey(part.slice(at + 1), `APP_ENCRYPTION_KEYS ${id}`);
    byId.set(id, key);
    current ??= { id, key };
  }
  if (legacy) {
    const key = decodeKey(legacy, 'APP_ENCRYPTION_KEY');
    if (!byId.has('k0')) byId.set('k0', key);
    current ??= { id: 'k0', key };
  }
  if (!current) throw new Error(`APP_ENCRYPTION_KEYS (or APP_ENCRYPTION_KEY) is not set. ${GEN_HINT}`);
  const ring = { current, byId };
  cached = { source, ring };
  return ring;
}

function aad(context: string | undefined): Buffer {
  return Buffer.from(`rh:v2:${context ?? ''}`, 'utf8');
}

/**
 * Encrypt a secret with the current key. `keyText` (copying a workspace to another environment)
 * encrypts with that one explicit key in the v1 format, which the target reads as its legacy key.
 */
export function encryptSecret(plain: string, keyText?: string, context?: string): string {
  if (keyText) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', decodeKey(keyText, 'target key'), iv);
    const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    return ['v1', iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), enc.toString('base64url')].join('.');
  }
  const { current } = keyring();
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', current.key, iv);
  cipher.setAAD(aad(context));
  const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return ['v2', current.id, iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), enc.toString('base64url')].join('.');
}

export function decryptSecret(sealed: string, keyText?: string, context?: string): string {
  const parts = sealed.split('.');
  if (parts[0] === 'v1') {
    const [, iv, tag, data] = parts;
    if (!iv || !tag || data === undefined) throw new Error('Unknown secret format');
    const key = keyText ? decodeKey(keyText, 'key') : keyring().byId.get('k0');
    if (!key) throw new Error('This secret was saved with APP_ENCRYPTION_KEY, which is not set any more.');
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(data, 'base64url')), decipher.final()]).toString('utf8');
  }
  if (parts[0] === 'v2') {
    const [, kid, iv, tag, data] = parts;
    if (!kid || !iv || !tag || data === undefined) throw new Error('Unknown secret format');
    const key = keyText ? decodeKey(keyText, 'key') : keyring().byId.get(kid);
    if (!key) throw new Error(`This secret was saved with key ${kid}, which is not in APP_ENCRYPTION_KEYS.`);
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
    decipher.setAAD(aad(context));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(data, 'base64url')), decipher.final()]).toString('utf8');
  }
  throw new Error('Unknown secret format');
}

/** True when a stored secret is not yet in format v2 under the current key. */
export function needsRotation(sealed: string): boolean {
  const [v, kid] = sealed.split('.');
  return v !== 'v2' || kid !== keyring().current.id;
}

/** Re-encrypt a stored secret with the current key. */
export function rotateSecret(sealed: string, context?: string): string {
  return encryptSecret(decryptSecret(sealed, undefined, context), undefined, context);
}

/** The id of the key new secrets are written with. */
export function currentKeyId(): string {
  return keyring().current.id;
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}
