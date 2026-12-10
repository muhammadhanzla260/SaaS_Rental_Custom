import 'server-only';
import { createAuth } from '@rental/auth/server';
import { createSignup } from '@rental/auth/signup';
import { EVENTS_COOKIE_PREFIX } from '../routes';
import { cleanPath, sessionKeyOf, track } from './activity';
import { db } from './db';
import { platformEmail, sendPlatformEmail } from '@rental/messaging/platform-mail';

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

/** Creating a login (sign-up screen 1, "send the code again"): the shared steps, this app's mail. */
export const signup = createSignup(auth, { db, product: 'Rent Hatch', baseURL: process.env.BETTER_AUTH_URL, mail: { render: platformEmail, send: sendPlatformEmail } });

export type SessionUser = typeof auth.$Infer.Session.user;
