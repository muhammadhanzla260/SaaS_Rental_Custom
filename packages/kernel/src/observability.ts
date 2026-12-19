/**
 * Observability helpers (plan finding W12, section 13 "no personal data or secrets in logs").
 * Pure: structured log lines and scrubbing, shared by the web app, the worker and alert sinks.
 */

const SECRET_KEY = /pass(word)?|secret|token|authorization|cookie|api[-_]?key|card|cvc|cvv|iban|licen[cs]e(_?no|_?number)?|emirates[-_]?id|qid|passport|dob|date[-_]?of[-_]?birth|^otp$|^code$|backup_?codes?/i;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const LONG_DIGITS = /\b\d{12,19}\b/g; // card-like numbers
const BEARER = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi;
const SK = /\b(sk|rk|pk)_(live|test)_[A-Za-z0-9]+/g;

/** Mask what looks like a secret or personal identifier inside free text. */
export function scrubText(text: string): string {
  return text
    .replace(BEARER, '$1 [redacted]')
    .replace(SK, '$1_$2_[redacted]')
    .replace(LONG_DIGITS, '[number]')
    .replace(EMAIL, (m) => `${m[0]}***@${m.split('@')[1]}`);
}

/** Drop the query string (quote links, reset links and OAuth carry tokens there). */
export function scrubPath(path: string): string {
  const q = path.indexOf('?');
  return q === -1 ? path : `${path.slice(0, q)}?[query]`;
}

/** Deep copy with secret-looking keys redacted and free text scrubbed. Depth and size are capped. */
export function scrub(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return scrubText(value.length > 2000 ? `${value.slice(0, 2000)}…` : value);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Error) return { name: value.name, message: scrubText(value.message), stack: value.stack ? scrubText(value.stack.split('\n').slice(0, 8).join('\n')) : undefined };
  if (depth > 5) return '[depth]';
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => scrub(v, depth + 1));
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>).slice(0, 100)) out[k] = SECRET_KEY.test(k) ? '[redacted]' : scrub(v, depth + 1);
    return out;
  }
  return String(value);
}

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

/** One JSON log line (scrubbed), the format hosting platforms index. */
export function logLine(level: LogLevel, msg: string, fields: Record<string, unknown> = {}, at = new Date()): string {
  return JSON.stringify({ at: at.toISOString(), level, msg: scrubText(msg), ...(scrub(fields) as Record<string, unknown>) });
}

/** Short reference a person can quote to support ("Reference: 7KQ2-9XHD"). */
export function errorReference(random: () => number = Math.random): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let s = '';
  for (let i = 0; i < 8; i++) s += alphabet[Math.floor(random() * alphabet.length)];
  return `${s.slice(0, 4)}-${s.slice(4)}`;
}

/** Alert de-duplication: true when this fingerprint has not alerted within the window. */
export class AlertGate {
  private readonly last = new Map<string, number>();
  constructor(private readonly windowMs = 5 * 60_000, private readonly maxKeys = 1000) {}
  shouldAlert(fingerprint: string, now = Date.now()): boolean {
    const prev = this.last.get(fingerprint);
    if (prev !== undefined && now - prev < this.windowMs) return false;
    if (this.last.size >= this.maxKeys) this.last.delete(this.last.keys().next().value!);
    this.last.set(fingerprint, now);
    return true;
  }
}
