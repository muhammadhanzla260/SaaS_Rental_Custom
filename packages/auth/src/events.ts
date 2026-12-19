/**
 * Sign-in and account events for an app's activity log, from better-auth's hooks: success and failure of
 * each step (password, email link, two-step code, email confirmation, password reset, sign-out). Failed
 * attempts are tied to the person when the email belongs to an account; the email itself is never part of
 * the event. The app decides how to store it (AuthConfig.onEvent).
 */

export type AuthEventCtx = {
  path: string;
  body?: unknown;
  headers?: Headers;
  context: {
    newSession?: { user: { id: string; email: string }; session: { token: string } } | null;
    session?: { user: { id: string }; session: { token: string } } | null;
    returned?: unknown;
  };
};

export type AuthEventOverride = { name: string; outcome: 'ok' | 'fail' | 'info'; email?: string; message?: string };

export type AuthEvent = {
  kind: 'auth';
  name: string;
  outcome: 'ok' | 'fail' | 'info';
  message: string | null;
  /** The page the request came from (Referer), as sent: the app cleans it. */
  referer: string | null;
  requestId: string | null;
  ip: string | null;
  userAgent: string | null;
  meta: Record<string, unknown>;
  userId: string | null;
  /** The session token when there is a session: the app turns it into its own session key. */
  sessionToken: string | null;
};

const STEPS: Record<string, { ok: string; fail: string; info?: boolean }> = {
  '/sign-in/email': { ok: 'Signed in with password', fail: 'Sign-in failed' },
  '/sign-in/magic-link': { ok: 'Asked for an email sign-in link', fail: 'Email sign-in link not sent', info: true },
  '/magic-link/verify': { ok: 'Signed in with email link', fail: 'Email sign-in link did not work' },
  '/two-factor/verify-totp': { ok: 'Two-step code accepted', fail: 'Two-step code rejected' },
  '/two-factor/verify-backup-code': { ok: 'Backup code accepted', fail: 'Backup code rejected' },
  '/two-factor/enable': { ok: 'Started turning on two-step verification', fail: 'Could not turn on two-step verification' },
  '/two-factor/disable': { ok: 'Turned off two-step verification', fail: 'Could not turn off two-step verification' },
  '/email-otp/verify-email': { ok: 'Confirmed email with code', fail: 'Email confirmation code rejected' },
  '/email-otp/send-verification-otp': { ok: 'Asked for an email confirmation code', fail: 'Email confirmation code not sent', info: true },
  '/request-password-reset': { ok: 'Asked for a password reset link', fail: 'Password reset link not sent', info: true },
  '/reset-password': { ok: 'Reset password', fail: 'Password reset failed' },
  '/change-password': { ok: 'Changed password', fail: 'Password change failed' },
  '/update-user': { ok: 'Updated profile', fail: 'Profile update failed' },
  '/sign-out': { ok: 'Signed out', fail: 'Sign-out failed' },
  '/revoke-session': { ok: 'Signed out a device', fail: 'Could not sign out a device' },
  '/revoke-other-sessions': { ok: 'Signed out all other devices', fail: 'Could not sign out other devices' },
};

function failureOf(returned: unknown): string | null {
  if (!returned || typeof returned !== 'object') return null;
  const r = returned as { statusCode?: number; status?: number | string; message?: string; body?: { message?: string; code?: string } };
  const code = typeof r.statusCode === 'number' ? r.statusCode : typeof r.status === 'number' ? r.status : 0;
  if (code >= 400 || (r.body && (r.body.code || r.body.message) && code !== 200)) return r.body?.message || r.message || r.body?.code || `HTTP ${code}`;
  return null;
}

/**
 * The event for one better-auth request, or null when the step is not logged. `email` is returned (not put
 * in the event) so the caller can look up the account of a failed attempt.
 */
export function describeAuthEvent(ctx: AuthEventCtx, override?: AuthEventOverride): { event: AuthEvent; userId: string | null; email: string | null } | null {
  const step = STEPS[ctx.path];
  if (!step && !override) return null;
  const h = ctx.headers;
  const failure = override ? null : failureOf(ctx.context.returned);
  const twoFactorNext = !failure && !!(ctx.context.returned as { twoFactorRedirect?: boolean } | null)?.twoFactorRedirect;
  const name = override?.name ?? (failure ? step!.fail : twoFactorNext ? 'Password accepted; asked for two-step code' : step!.ok);
  const outcome = override?.outcome ?? (failure ? 'fail' : step!.info || twoFactorNext ? 'info' : 'ok');
  const session = ctx.context.newSession ?? ctx.context.session ?? null;
  const email = override?.email ?? String((ctx.body as { email?: unknown } | undefined)?.email ?? '').trim().toLowerCase();
  const event: AuthEvent = {
    kind: 'auth',
    name,
    outcome,
    message: override?.message ?? failure,
    referer: h?.get('referer') ?? null,
    requestId: h?.get('x-request-id') ?? null,
    ip: h?.get('x-rh-client-ip') ?? null,
    userAgent: h?.get('user-agent') ?? null,
    meta: { step: ctx.path },
    userId: session?.user.id ?? null,
    sessionToken: session?.session.token ?? null,
  };
  return { event, userId: event.userId, email: email || null };
}
