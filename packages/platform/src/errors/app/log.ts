import { AlertGate, errorReference, logLine, scrub, type LogLevel } from '@rental/kernel';

/**
 * Structured logs and error reports (finding W12). Every line is JSON (scrubbed of secrets and personal
 * identifiers) so the host's log search can filter by request id, workspace or reference.
 * An error report gets a short reference the person can quote to support. When ERROR_WEBHOOK_URL is set
 * (Slack-compatible incoming webhook, or any JSON endpoint), errors also alert there, de-duplicated per
 * fingerprint for 5 minutes. A hosted error tracker plugs in here later without touching callers.
 */

const gate = new AlertGate(5 * 60_000);
/** The app writing the line: the events app logs as "web", the property app as "property". */
const SERVICE = process.env.RH_APP === 'property' ? 'property' : 'web';

export function log(level: LogLevel, msg: string, fields: Record<string, unknown> = {}) {
  const line = logLine(level, msg, { service: SERVICE, ...fields });
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.log(line);
}

export type ErrorContext = { requestId?: string | null; path?: string; routeType?: string; tenantId?: string; userId?: string; digest?: string; [k: string]: unknown };

/** Log an unexpected error, alert if configured, and return the reference shown to the person. */
export function reportError(err: unknown, ctx: ErrorContext = {}): string {
  const reference = errorReference();
  const e = err instanceof Error ? err : new Error(String(err));
  log('error', e.message, { reference, error: e, ...ctx });
  const url = process.env.ERROR_WEBHOOK_URL;
  const fingerprint = `${e.name}:${e.message.slice(0, 120)}:${ctx.path ?? ''}`;
  if (url && gate.shouldAlert(fingerprint)) {
    const safe = scrub({ message: e.message, path: ctx.path, routeType: ctx.routeType, reference, requestId: ctx.requestId }) as Record<string, string>;
    const text = `:rotating_light: Rent Hatch error ${reference}\n${safe.message}\n${safe.routeType ?? ''} ${safe.path ?? ''} · request ${safe.requestId ?? '-'}`;
    // Fire and forget, with a short timeout: alerting must never slow down or break the request.
    void fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text, ...safe }), signal: AbortSignal.timeout(3000) }).catch(() => {});
  }
  return reference;
}
