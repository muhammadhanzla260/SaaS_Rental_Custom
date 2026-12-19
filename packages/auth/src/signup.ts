/**
 * Creating a login, the same in every app (plan task S1-06): screen 1 of sign-up and "send the code again".
 * What the app does around it (which product the workspace becomes, where to go next) stays in the app.
 *
 * Always the same answer, so the screen never tells a stranger whether an email has an account (QA JG-12):
 *   - new email: the login is created (unverified) and a 6-digit code is mailed;
 *   - an unverified login already exists (someone may have registered this address first): its password is
 *     replaced with this one and a new code is mailed, so only the mailbox owner can ever use it (QA JG-02);
 *   - a verified login exists: "you already have an account" is mailed with a sign-in link instead (DR-05).
 * New accounts are limited per address, and mails per mailbox (QA AC-02).
 */
import { loginByEmail, THROTTLE, throttleHit } from '@rental/platform';
import type { AnyDb } from '@rental/platform-db';
import type { Auth, AuthConfig } from './server';

export type SignupResult = { ok: true } | { ok: false; error: string; fieldErrors?: Record<string, string> };

export function createSignup(auth: Auth, opts: { db: AnyDb; product: string; baseURL: string | undefined; mail: AuthConfig['mail'] }) {
  const { db, product, mail } = opts;
  const origin = (opts.baseURL ?? '').replace(/\/$/, '');

  /** Screen 1: email and password. `clientKey` is the caller's network (for the per-address limit). */
  async function start(input: { email: string; password: string }, ctx: { headers: Headers; clientKey: string }): Promise<SignupResult> {
    const email = input.email.trim().toLowerCase();
    const wait = await throttleHit(db, `signup:${ctx.clientKey}`, THROTTLE.signupAddress);
    if (wait) return { ok: false, error: `Too many new accounts from this network. Try again in ${Math.ceil(wait / 60)} minutes.` };

    const existing = await loginByEmail(db, email);
    if (!existing) {
      try {
        await auth.api.signUpEmail({ body: { name: email.split('@')[0]!.slice(0, 60), email, password: input.password }, headers: ctx.headers });
      } catch (e) {
        const msg = String((e as { body?: { message?: string } }).body?.message ?? (e as Error).message ?? '');
        if (/password/i.test(msg)) return { ok: false, error: msg, fieldErrors: { password: msg } };
        if (!/exist/i.test(msg)) throw e; // a parallel sign-up of the same email: same answer as below
      }
    } else if (!existing.emailVerified) {
      const c = await auth.$context;
      await c.internalAdapter.updatePassword(existing.id, await c.password.hash(input.password));
      await c.internalAdapter.deleteUserSessions(existing.id);
      await auth.api.sendVerificationOTP({ body: { email, type: 'email-verification' } });
    } else if ((await throttleHit(db, `mail:${email}`, THROTTLE.mailRecipient)) === 0) {
      const body = mail.render({
        title: 'You already have an account',
        lines: [`Someone tried to create a new ${product} account with ${email}, which already has one.`, 'Sign in instead. If you forgot your password, use "Forgot password" on the sign-in page. If it was not you, ignore this email.'],
        cta: { label: 'Sign in', url: `${origin}/sign-in?email=${encodeURIComponent(email)}` },
      });
      await mail.send({ to: email, subject: `You already have a ${product} account`, ...body });
    }
    return { ok: true };
  }

  /** Screen 2: mail the code again. Same answer whether or not the account exists, or is already confirmed. */
  async function resendCode(email: string): Promise<void> {
    const e = email.trim().toLowerCase();
    const u = await loginByEmail(db, e);
    if (u && !u.emailVerified) await auth.api.sendVerificationOTP({ body: { email: e, type: 'email-verification' } }).catch(() => {});
  }

  return { start, resendCode };
}
