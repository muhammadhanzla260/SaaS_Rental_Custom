import 'server-only';
import { createAuth } from '@rental/auth/server';
import { cleanPath, sessionKeyOf, track } from './activity';
import { db } from './db';
import { platformEmail, sendPlatformEmail } from './mailer';

/**
 * Sign-in for the events app (@rental/auth). The events app keeps better-auth's default cookie prefix,
 * so people signed in before the split stay signed in; other apps set their own (decision A8).
 */
export const auth = createAuth({
  product: 'Rent Hatch',
  baseURL: process.env.BETTER_AUTH_URL,
  secret: process.env.BETTER_AUTH_SECRET,
  db,
  mail: { render: platformEmail, send: sendPlatformEmail },
  // Platform activity log: sign-ins, failed sign-ins, codes, links, sign-out.
  onEvent: ({ referer, sessionToken, ...e }) => track({ ...e, path: cleanPath(referer), ...(sessionToken ? { sessionKey: sessionKeyOf(sessionToken) } : {}) }),
});

export type SessionUser = typeof auth.$Infer.Session.user;
