import 'server-only';
import { createAuth } from '@rental/auth/server';
import { EVENTS_COOKIE_PREFIX } from '../routes';
import { cleanPath, sessionKeyOf, track } from './activity';
import { db } from './db';
import { platformEmail, sendPlatformEmail } from './mailer';

/**
 * Sign-in for the events app (@rental/auth). Its cookie prefix is better-auth's default, so people signed
 * in before the split stay signed in; other apps use their own prefix and secret (decision A8).
 */
export const auth = createAuth({
  product: 'Rent Hatch',
  baseURL: process.env.BETTER_AUTH_URL,
  secret: process.env.BETTER_AUTH_SECRET,
  cookiePrefix: EVENTS_COOKIE_PREFIX,
  db,
  mail: { render: platformEmail, send: sendPlatformEmail },
  // Platform activity log: sign-ins, failed sign-ins, codes, links, sign-out.
  onEvent: ({ referer, sessionToken, ...e }) => track({ ...e, path: cleanPath(referer), ...(sessionToken ? { sessionKey: sessionKeyOf(sessionToken) } : {}) }),
});

export type SessionUser = typeof auth.$Infer.Session.user;
