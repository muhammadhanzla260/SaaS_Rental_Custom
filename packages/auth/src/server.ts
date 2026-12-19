/**
 * Sign-in for every Rent Hatch app (plan task S1-06): one better-auth setup, created per app with that
 * app's name, address, secret and cookie prefix (decision A8: separate logins per app). Each app's
 * database has its own login tables (platform baseline), so a session from one app means nothing to another.
 *
 * What every app gets, unchanged from the events app where it was built:
 *  - email and password, with sign-in only after the email is confirmed by an emailed code (QA JG-02);
 *  - sign-in links for confirmed accounts without two-step verification (QA JG-02, JG-12);
 *  - two-step verification (TOTP) with ten backup codes;
 *  - password guessing limits per account and per address, before the password is hashed (QA AC-03);
 *  - a cap on codes and links mailed to one address (QA AC-02);
 *  - endpoints the apps do not use closed to browsers;
 *  - every sign-in step reported to the app's activity log (describeAuthEvent).
 */
import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { APIError, createAuthMiddleware } from 'better-auth/api';
import { nextCookies } from 'better-auth/next-js';
import { emailOTP } from 'better-auth/plugins/email-otp';
import { magicLink } from 'better-auth/plugins/magic-link';
import { twoFactor } from 'better-auth/plugins/two-factor';
import { clientAddress } from '@rental/edge';
import { PASSWORD_MIN } from '@rental/kernel';
import { loginByEmail, THROTTLE, throttleClear, throttleHit, twoFactorEnabledFor } from '@rental/platform';
import type { AnyDb } from '@rental/platform-db';
import { accounts, sessions, twoFactors, users, verifications } from '@rental/platform-db/schema';
import { describeAuthEvent, type AuthEvent, type AuthEventCtx, type AuthEventOverride } from './events';

export type AuthMail = { to: string; subject: string; html: string; text: string };

export type AuthConfig = {
  /** The product name shown in emails and authenticator apps, e.g. "Rent Hatch". */
  product: string;
  /** The app's own origin (BETTER_AUTH_URL of that app): links in emails point here. */
  baseURL: string | undefined;
  /**
   * The app's own auth secret (at least 32 characters), never shared between apps. Required: better-auth
   * would otherwise fall back to BETTER_AUTH_SECRET from the environment, which another app may have set.
   */
  secret: string | undefined;
  /**
   * The app's cookie prefix, required so no two apps share cookie names. The events app passes
   * "better-auth" (better-auth's default, so people signed in before the split stay signed in); every other
   * app its own, e.g. "rh-property". The app's proxy must use the same.
   */
  cookiePrefix: string;
  /** The app's database (any schema that includes the platform's login tables). */
  db: AnyDb;
  /** Renders a platform email (the app's branding) and sends it. */
  mail: {
    render: (opts: { title: string; lines: string[]; cta: { label: string; url: string } }) => { html: string; text: string };
    send: (mail: AuthMail) => Promise<unknown>;
  };
  /** Receives every sign-in step for the activity log. Must not throw. */
  onEvent?: (event: AuthEvent) => void;
};

/** better-auth endpoints no app uses, closed to browsers (sign-in by emailed code would skip two-step verification). */
export const BLOCKED_PATHS: ReadonlySet<string> = new Set([
  '/sign-in/email-otp', '/email-otp/request-email-change', '/email-otp/change-email', '/email-otp/get-verification-otp',
  '/email-otp/request-password-reset', '/email-otp/reset-password', '/forget-password/email-otp', '/sign-up/email',
]);

const COOKIE_PREFIX_RE = /^[a-z][a-z0-9-]{1,30}$/;

export function createAuth(config: AuthConfig) {
  const { db, product, mail } = config;
  if (!COOKIE_PREFIX_RE.test(config.cookiePrefix ?? '')) throw new Error(`Invalid cookie prefix "${config.cookiePrefix}"`);
  if (!config.secret || config.secret.length < 32) throw new Error(`${product}: the auth secret is missing or shorter than 32 characters.`);
  // better-auth signs with BETTER_AUTH_SECRETS (its key-rotation variable) when that is set, ignoring the
  // secret given here, so two apps on one host would share a key (QA JG-S106-01). Rotation is not used:
  // refuse to start rather than sign with a key this app did not choose. (Passing `secrets` instead would
  // switch better-auth to its versioned key format and break existing sessions and two-step secrets.)
  if (process.env.BETTER_AUTH_SECRETS) throw new Error(`${product}: BETTER_AUTH_SECRETS is set; it would replace this app's own auth secret. Remove it.`);
  const origin = (config.baseURL ?? '').replace(/\/$/, '');

  /** Codes and links mailed to one address are capped, so an app cannot be used to spam a mailbox (QA AC-02). */
  const mailAllowed = async (email: string) => (await throttleHit(db, `mail:${email.trim().toLowerCase()}`, THROTTLE.mailRecipient)) === 0;
  const sendMail = (to: string, subject: string, body: Parameters<AuthConfig['mail']['render']>[0]) => mail.send({ to, subject, ...mail.render(body) });

  const report = (ctx: AuthEventCtx, override?: AuthEventOverride) => {
    if (!config.onEvent) return;
    try {
      const described = describeAuthEvent(ctx, override);
      if (!described) return;
      if (described.userId) {
        config.onEvent(described.event);
        return;
      }
      // No session (a failed attempt, a link request): tie it to the account when the email has one.
      void (async () => {
        const user = described.email ? await loginByEmail(db, described.email).catch(() => null) : null;
        config.onEvent!({ ...described.event, userId: user?.id ?? null, meta: { ...described.event.meta, knownAccount: !!user } });
      })().catch(() => {});
    } catch {
      // Never affects sign-in.
    }
  };

  return betterAuth({
    appName: product,
    baseURL: config.baseURL,
    secret: config.secret,
    database: drizzleAdapter(db, {
      provider: 'pg',
      usePlural: true,
      schema: { users, sessions, accounts, verifications, twoFactors },
    }),
    emailAndPassword: {
      enabled: true,
      minPasswordLength: PASSWORD_MIN,
      autoSignIn: false,
      // Nobody signs in until they proved the email is theirs with the emailed code (QA JG-02, DR-03):
      // an account registered with someone else's address can never be used, and the real owner takes it
      // over by registering again (the app's register action replaces the password of an unverified account).
      requireEmailVerification: true,
      // A new password signs out every other device (QA JG-15).
      revokeSessionsOnPasswordReset: true,
      sendResetPassword: async ({ user, url }) => {
        if (!(await mailAllowed(user.email))) return;
        await sendMail(user.email, `Reset your ${product} password`, {
          title: 'Reset your password',
          lines: [`Hi ${user.name.split(' ')[0]}, someone asked to reset the password for ${user.email}.`, 'If it was not you, ignore this email.'],
          cta: { label: 'Choose a new password', url },
        });
      },
    },
    emailVerification: {
      // The code is sent by the email-otp plugin below (overrideDefaultEmailVerification).
      sendOnSignUp: true,
      sendOnSignIn: true,
      autoSignInAfterVerification: true,
    },
    session: {
      expiresIn: 60 * 60 * 24 * 30,
      updateAge: 60 * 60 * 24,
      // Short, so a revoked session stops working within a minute (QA JG-15).
      cookieCache: { enabled: true, maxAge: 60 },
    },
    rateLimit: { enabled: true, window: 60, max: 30 },
    advanced: {
      // The proxy writes the real client address here (only the hop our proxy appended; QA JG-05).
      ipAddress: { ipAddressHeaders: ['x-rh-client-ip'] },
      cookiePrefix: config.cookiePrefix,
    },
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        // Endpoints the apps do not use: closed, so they cannot become a way around the flows above.
        // Only requests from browsers: the app's own server calls (auth.api.signUpEmail) go through.
        if (ctx.request && BLOCKED_PATHS.has(ctx.path)) throw new APIError('NOT_FOUND');
        // Password guessing: per account and per address, checked BEFORE the password is hashed (QA AC-03).
        if (ctx.path === '/sign-in/email') {
          const email = String((ctx.body as { email?: string } | undefined)?.email ?? '').trim().toLowerCase();
          const ip = ctx.headers ? clientAddress(ctx.headers, { header: 'x-rh-client-ip' }) : 'unknown';
          const wait = Math.max(await throttleHit(db, `login:${email}`, THROTTLE.loginAccount), await throttleHit(db, `login-ip:${ip}`, THROTTLE.loginAddress));
          if (wait) {
            report(ctx, { name: 'Sign-in blocked: too many attempts', outcome: 'fail', email, message: `Locked for ${Math.ceil(wait / 60)} min` });
            throw new APIError('TOO_MANY_REQUESTS', { message: `Too many attempts. Try again in ${Math.ceil(wait / 60)} minute${wait > 60 ? 's' : ''}, or use Forgot password.` });
          }
        }
      }),
      after: createAuthMiddleware(async (ctx) => {
        // A successful password sign-in clears the account's failures.
        if (ctx.path === '/sign-in/email' && ctx.context.newSession) {
          await throttleClear(db, `login:${ctx.context.newSession.user.email.toLowerCase()}`);
        }
        // Activity log: sign-ins, failed sign-ins, codes, links, sign-out (never throws).
        report(ctx);
      }),
    },
    plugins: [
      magicLink({
        // Only existing logins: accounts are created by registering or by an invitation.
        disableSignUp: true,
        expiresIn: 60 * 15,
        sendMagicLink: async ({ email, url }) => {
          if (!(await mailAllowed(email))) return;
          // Only verified accounts get a link: a link must never be the way an unverified (possibly
          // pre-registered by someone else) account becomes usable (QA JG-02). Unknown emails get nothing,
          // and the answer on screen is the same either way (QA JG-12).
          const user = await loginByEmail(db, email);
          if (!user) return;
          if (!user.emailVerified) {
            await sendMail(email, `Finish creating your ${product} account`, {
              title: 'Finish creating your account',
              lines: ['Someone asked for a sign-in link for this email, but the account was never confirmed.', 'Create your account again with this email to get a confirmation code. If it was not you, ignore this email.'],
              cta: { label: 'Create my account', url: `${origin}/register` },
            });
            return;
          }
          // A sign-in link would skip the second step, so accounts with two-step verification don't get one.
          if (await twoFactorEnabledFor(db, { email })) {
            await sendMail(email, `Sign in to ${product} with your password`, {
              title: 'Sign in with your password',
              lines: [
                'Someone asked for a sign-in link for this account. Your account uses two-step verification, so sign-in links are switched off.',
                'Sign in with your password and the code from your authenticator app. If it was not you, you can ignore this email.',
              ],
              cta: { label: 'Go to sign-in', url: `${origin}/sign-in` },
            });
            return;
          }
          await sendMail(email, `Sign in to ${product}`, {
            title: 'Your sign-in link',
            lines: [`Use this link to sign in to ${product}. It works once and expires in 15 minutes.`, 'If you did not ask for it, ignore this email.'],
            cta: { label: 'Sign in', url },
          });
        },
      }),
      emailOTP({
        overrideDefaultEmailVerification: true,
        sendVerificationOnSignUp: false,
        disableSignUp: true,
        otpLength: 6,
        expiresIn: 10 * 60,
        allowedAttempts: 5,
        storeOTP: 'hashed',
        sendVerificationOTP: async ({ email, otp, type }) => {
          if (type !== 'email-verification') return;
          if (!(await mailAllowed(email))) return;
          await sendMail(email, `${otp} is your ${product} code`, {
            title: `${otp} is your ${product} code`,
            lines: [`Enter this code to confirm ${email}: ${otp}`, 'It works for 10 minutes. If you did not create an account, ignore this email.'],
            cta: { label: 'Open the code screen', url: `${origin}/verify-email?email=${encodeURIComponent(email)}` },
          });
        },
      }),
      twoFactor({
        issuer: product,
        // Ten single-use backup codes, shown once when two-step verification is switched on.
        backupCodeOptions: { amount: 10, length: 10 },
      }),
      nextCookies(),
    ],
  });
}

export type Auth = ReturnType<typeof createAuth>;
export type { AuthEvent } from './events';
