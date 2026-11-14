import 'server-only';
import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { nextCookies } from 'better-auth/next-js';
import { magicLink } from 'better-auth/plugins/magic-link';
import { twoFactor } from 'better-auth/plugins/two-factor';
import { PASSWORD_MIN } from '@rental/core';
import { schema, twoFactorEnabledFor } from '@rental/db';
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
    autoSignIn: true,
    // Verification is sent, but does not block the first session (design: "sends a verification email, then lands in onboarding").
    requireEmailVerification: false,
    sendResetPassword: async ({ user, url }) => {
      const mail = platformEmail({
        title: 'Reset your password',
        lines: [`Hi ${user.name.split(' ')[0]}, someone asked to reset the password for ${user.email}.`, 'If it was not you, ignore this email.'],
        cta: { label: 'Choose a new password', url },
      });
      await sendPlatformEmail({ to: user.email, subject: 'Reset your Rent Hatch password', ...mail });
    },
  },
  emailVerification: {
    sendOnSignUp: true,
    autoSignInAfterVerification: true,
    sendVerificationEmail: async ({ user, url }) => {
      const mail = platformEmail({
        title: 'Confirm your email',
        lines: [`Hi ${user.name.split(' ')[0]}, confirm ${user.email} so your workspace can send invitations and reset passwords.`],
        cta: { label: 'Confirm email', url },
      });
      await sendPlatformEmail({ to: user.email, subject: 'Confirm your email for Rent Hatch', ...mail });
    },
  },
  session: {
    expiresIn: 60 * 60 * 24 * 30,
    updateAge: 60 * 60 * 24,
    cookieCache: { enabled: true, maxAge: 5 * 60 },
  },
  rateLimit: { enabled: true, window: 60, max: 30 },
  plugins: [
    magicLink({
      // Only existing logins: accounts are created by registering or by an invitation.
      disableSignUp: true,
      expiresIn: 60 * 15,
      sendMagicLink: async ({ email, url }) => {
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
    twoFactor({
      issuer: 'Rent Hatch',
      // Ten single-use backup codes, shown once when two-step verification is switched on.
      backupCodeOptions: { amount: 10, length: 10 },
    }),
    nextCookies(),
  ],
});

export type SessionUser = typeof auth.$Infer.Session.user;
