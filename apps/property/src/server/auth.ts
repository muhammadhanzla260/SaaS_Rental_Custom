import 'server-only';
import { createAuth } from '@rental/auth/server';
import { createSignup } from '@rental/auth/signup';
import { platformEmail, sendPlatformEmail } from '@rental/messaging/platform-mail';
import { PROPERTY_COOKIE_PREFIX } from '../routes';
import { db } from './db';

/** Sign-in for the property app: its own database, secret and cookie prefix. */
export const auth = createAuth({
  product: 'Rent Hatch Property',
  baseURL: process.env.BETTER_AUTH_URL,
  secret: process.env.BETTER_AUTH_SECRET,
  cookiePrefix: PROPERTY_COOKIE_PREFIX,
  db,
  mail: { render: platformEmail, send: sendPlatformEmail },
});

export const signup = createSignup(auth, { db, product: 'Rent Hatch Property', baseURL: process.env.BETTER_AUTH_URL, mail: { render: platformEmail, send: sendPlatformEmail } });
