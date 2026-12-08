import 'server-only';
import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { nextCookies } from 'better-auth/next-js';
import { APIError, createAuthMiddleware } from 'better-auth/api';
import { emailOTP } from 'better-auth/plugins/email-otp';
import { magicLink } from 'better-auth/plugins/magic-link';
import { twoFactor } from 'better-auth/plugins/two-factor';
import { PASSWORD_MIN } from '@rental/core';
import { clientAddress } from '@rental/core/edge';
import { schema } from '@rental/db';
import { THROTTLE, throttleClear, throttleHit, twoFactorEnabledFor } from '@rental/platform';
import { logAuthEvent } from './auth-activity';
import { authUserByEmail } from './auth-users';
import { db } from './db';
import { platformEmail, sendPlatformEmail } from './mailer';

export const auth = betterAuth({
  appName: 'Rent Hatch',
  baseURL: process.env.BETTER_AUTH_URL,
  secret: process.env.BETTER_AUTH_SECRET,
  database: drizzleAdapter(db, {
    provider: 'pg',
    usePlural: true,
    schema: {
      users: schema.users,
      sessions: schema.sessions,
      accounts: schema.accounts,
      verifications: schema.verifications,
      twoFactors: schema.twoFactors,
    },
  }),
  emailAndPassword: {
    enabled: true,
    minPasswordLength: PASSWORD_MIN,
    autoSignIn: false,
    // Nobody signs in until they proved the email is theirs with the emailed code (QA JG-02, DR-03):
    // an account registered with someone else's address can never be used, and the real owner takes it
    // over by registering again (registerStartAction replaces the password of an unverified account).
    requireEmailVerification: true,
    // A new password signs out every other device (QA JG-15).
    revokeSessionsOnPasswordReset: true,
    sendResetPassword: async ({ user, url }) => {
      if (!(await mailAllowed(user.email))) return;
      const mail = platformEmail({
        title: 'Reset your password',
        lines: [`Hi ${user.name.split(' ')[0]}, someone asked to reset the password for ${user.email}.`, 'If it was not you, ignore this email.'],
        cta: { label: 'Choose a new password', url },
      });
      await sendPlatformEmail({ to: user.email, subject: 'Reset your Rent Hatch password', ...mail });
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
  // The proxy writes the real client address here (only the hop our proxy appended; QA JG-05).
  advanced: { ipAddress: { ipAddressHeaders: ['x-rh-client-ip'] } },
  hooks: {
    before: createAuthMiddleware(async (ctx) => {
      // Endpoints the app does not use: closed, so they cannot become a way around the flows above.
      // Only requests from browsers: the app's own server calls (auth.api.signUpEmail) go through.
      if (ctx.request && BLOCKED_PATHS.has(ctx.path)) throw new APIError('NOT_FOUND');
      // Password guessing: per account and per address, checked BEFORE the password is hashed (QA AC-03).
      if (ctx.path === '/sign-in/email') {
        const email = String((ctx.body as { email?: string } | undefined)?.email ?? '').trim().toLowerCase();
        const ip = ctx.headers ? clientAddress(ctx.headers, { header: 'x-rh-client-ip' }) : 'unknown';
        const wait = Math.max(await throttleHit(db, `login:${email}`, THROTTLE.loginAccount), await throttleHit(db, `login-ip:${ip}`, THROTTLE.loginAddress));
        if (wait) {
          logAuthEvent(ctx, { name: 'Sign-in blocked: too many attempts', outcome: 'fail', email, message: `Locked for ${Math.ceil(wait / 60)} min` });
          throw new APIError('TOO_MANY_REQUESTS', { message: `Too many attempts. Try again in ${Math.ceil(wait / 60)} minute${wait > 60 ? 's' : ''}, or use Forgot password.` });
        }
      }
    }),
    after: createAuthMiddleware(async (ctx) => {
      // A successful password sign-in clears the account's failures.
      if (ctx.path === '/sign-in/email' && ctx.context.newSession) {
        await throttleClear(db, `login:${ctx.context.newSession.user.email.toLowerCase()}`);
      }
      // Platform activity log: sign-ins, failed sign-ins, codes, links, sign-out (never throws).
      logAuthEvent(ctx);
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
        const user = await authUserByEmail(email);
        if (!user) return;
        if (!user.emailVerified) {
          const finish = platformEmail({
            title: 'Finish creating your account',
            lines: ['Someone asked for a sign-in link for this email, but the account was never confirmed.', 'Create your account again with this email to get a confirmation code. If it was not you, ignore this email.'],
            cta: { label: 'Create my account', url: `${(process.env.BETTER_AUTH_URL ?? '').replace(/\/$/, '')}/register` },
          });
          await sendPlatformEmail({ to: email, subject: 'Finish creating your Rent Hatch account', ...finish });
          return;
        }
        // A sign-in link would skip the second step, so accounts with two-step verification don't get one.
        if (await twoFactorEnabledFor(db, { email })) {
          const notice = platformEmail({
            title: 'Sign in with your password',
            lines: [
              'Someone asked for a sign-in link for this account. Your account uses two-step verification, so sign-in links are switched off.',
              'Sign in with your password and the code from your authenticator app. If it was not you, you can ignore this email.',
            ],
            cta: { label: 'Go to sign-in', url: `${(process.env.BETTER_AUTH_URL ?? '').replace(/\/$/, '')}/sign-in` },
          });
          await sendPlatformEmail({ to: email, subject: 'Sign in to Rent Hatch with your password', ...notice });
          return;
        }
        const mail = platformEmail({
          title: 'Your sign-in link',
          lines: ['Use this link to sign in to Rent Hatch. It works once and expires in 15 minutes.', 'If you did not ask for it, ignore this email.'],
          cta: { label: 'Sign in', url },
        });
        await sendPlatformEmail({ to: email, subject: 'Sign in to Rent Hatch', ...mail });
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
        const mail = platformEmail({
          title: `${otp} is your Rent Hatch code`,
          lines: [`Enter this code to confirm ${email}: ${otp}`, 'It works for 10 minutes. If you did not create an account, ignore this email.'],
          cta: { label: 'Open the code screen', url: `${(process.env.BETTER_AUTH_URL ?? '').replace(/\/$/, '')}/verify-email?email=${encodeURIComponent(email)}` },
        });
        await sendPlatformEmail({ to: email, subject: `${otp} is your Rent Hatch code`, ...mail });
      },
    }),
    twoFactor({
      issuer: 'Rent Hatch',
      // Ten single-use backup codes, shown once when two-step verification is switched on.
      backupCodeOptions: { amount: 10, length: 10 },
    }),
    nextCookies(),
  ],
});

/** Unused better-auth endpoints, closed (sign-in by emailed code would skip two-step verification). */
const BLOCKED_PATHS = new Set(['/sign-in/email-otp', '/email-otp/request-email-change', '/email-otp/change-email', '/email-otp/get-verification-otp', '/email-otp/request-password-reset', '/email-otp/reset-password', '/forget-password/email-otp', '/sign-up/email']);

/** Codes and links mailed to one address are capped, so the app cannot be used to spam a mailbox (QA AC-02). */
async function mailAllowed(email: string): Promise<boolean> {
  return (await throttleHit(db, `mail:${email.trim().toLowerCase()}`, THROTTLE.mailRecipient)) === 0;
}

export type SessionUser = typeof auth.$Infer.Session.user;
