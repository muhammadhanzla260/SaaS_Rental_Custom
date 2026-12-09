/**
 * createAuth against the local database (login tables from the platform baseline): cookie names per app,
 * a session from one app is worthless in another (decision A8), closed endpoints, the confirm-email rule,
 * and the activity events.
 */
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { sql } from 'drizzle-orm';
import { afterAll, describe, expect, it } from 'vitest';
import { createDb } from '@rental/platform-db';
import * as schema from '@rental/platform-db/schema';
import { createAuth, type AuthEvent, type AuthMail } from './server';

try { process.loadEnvFile(resolve(import.meta.dirname, '../../../.env')); } catch { /* no .env */ }

const app = createDb(process.env.DATABASE_URL!, schema, { max: 2 });
const owner = createDb(process.env.DATABASE_URL_OWNER!, schema, { max: 1 });
const run = randomUUID().slice(0, 8);
const PASSWORD = 'Correct-horse-9!';
const made: string[] = [];

function makeApp(name: string, cookiePrefix = 'better-auth', secret: string | undefined = `test-secret-${name}-0123456789abcdef0123456789`) {
  const mail: AuthMail[] = [];
  const events: AuthEvent[] = [];
  const auth = createAuth({
    product: name,
    baseURL: 'http://localhost:3999',
    secret,
    cookiePrefix,
    db: app.db,
    mail: { render: (o) => ({ html: `<p>${o.title}</p>`, text: o.title }), send: async (m) => void mail.push(m) },
    onEvent: (e) => void events.push(e),
  });
  return { auth, mail, events };
}

const call = (auth: ReturnType<typeof makeApp>['auth'], path: string, body?: unknown, cookie?: string) =>
  auth.handler(
    new Request(`http://localhost:3999/api/auth${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'content-type': 'application/json', origin: 'http://localhost:3999', 'x-rh-client-ip': `198.51.100.${Math.floor(Math.random() * 200) + 1}`, ...(cookie ? { cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );

const cookiesOf = (res: Response) => res.headers.getSetCookie().map((c) => c.split(';')[0]!);

async function verifiedUser(auth: ReturnType<typeof makeApp>['auth']) {
  const email = `auth-${run}-${made.length}@example.test`;
  await auth.api.signUpEmail({ body: { email, password: PASSWORD, name: 'Test Person' } });
  await owner.db.execute(sql`update users set email_verified = true where email = ${email}`);
  made.push(email);
  return email;
}

afterAll(async () => {
  for (const email of made) await owner.db.execute(sql`delete from users where email = ${email}`);
  await owner.db.execute(sql`delete from auth_throttle where key like ${`%auth-${run}-%`}`).catch(() => {});
  await app.client.end();
  await owner.client.end();
});

describe('createAuth', () => {
  it('refuses a cookie prefix that is not a plain name, or none', () => {
    expect(() => makeApp('X', 'Bad Prefix;')).toThrow(/Invalid cookie prefix/);
    expect(() => makeApp('X', '')).toThrow(/Invalid cookie prefix/);
  });

  it('refuses a missing or short secret, never falling back to BETTER_AUTH_SECRET from the environment', () => {
    const saved = process.env.BETTER_AUTH_SECRET;
    process.env.BETTER_AUTH_SECRET = 'an-environment-secret-another-app-set-0123456789';
    try {
      const base = { product: 'X', baseURL: 'http://localhost:3999', cookiePrefix: 'rh-x', db: app.db, mail: { render: () => ({ html: '', text: '' }), send: async () => {} } };
      expect(() => createAuth({ ...base, secret: undefined })).toThrow(/secret is missing/);
      expect(() => createAuth({ ...base, secret: '' })).toThrow(/secret is missing/);
      expect(() => makeApp('X', 'rh-x', 'short')).toThrow(/secret is missing or shorter than 32/);
    } finally {
      if (saved === undefined) delete process.env.BETTER_AUTH_SECRET;
      else process.env.BETTER_AUTH_SECRET = saved;
    }
  });

  it('refuses to start when BETTER_AUTH_SECRETS is set, which would replace the app secret (QA JG-S106-01)', () => {
    process.env.BETTER_AUTH_SECRETS = '1:shared-rotation-secret-0123456789abcdef0123456789';
    try {
      expect(() => makeApp('Y', 'rh-y')).toThrow(/BETTER_AUTH_SECRETS is set/);
    } finally {
      delete process.env.BETTER_AUTH_SECRETS;
    }
  });

  it('keeps better-auth cookie names for the events app and uses its own prefix elsewhere', async () => {
    const events = makeApp('Events');
    const property = makeApp('Property', 'rh-property');
    const email = await verifiedUser(events.auth);
    const a = cookiesOf(await call(events.auth, '/sign-in/email', { email, password: PASSWORD }));
    const b = cookiesOf(await call(property.auth, '/sign-in/email', { email, password: PASSWORD }));
    expect(a.map((c) => c.split('=')[0]).sort()).toEqual(['better-auth.session_data', 'better-auth.session_token']);
    expect(b.map((c) => c.split('=')[0]).sort()).toEqual(['rh-property.session_data', 'rh-property.session_token']);
  });

  it("a session from one app is not a session in another (own secret, own cookie)", async () => {
    const one = makeApp('One', 'rh-one');
    const two = makeApp('Two', 'rh-two');
    const email = await verifiedUser(one.auth);
    const cookies = cookiesOf(await call(one.auth, '/sign-in/email', { email, password: PASSWORD }));
    const token = cookies.find((c) => c.startsWith('rh-one.session_token='))!;
    const own = (await (await call(one.auth, "/get-session", undefined, token)).json()) as { user?: { email?: string } } | null;
    expect(own?.user?.email).toBe(email);
    // The same signed token under the other app's cookie name: its secret does not verify it.
    const replayed = token.replace('rh-one.', 'rh-two.');
    expect(await (await call(two.auth, '/get-session', undefined, replayed)).json()).toBeNull();
    // And app two does not read app one's cookie at all.
    expect(await (await call(two.auth, '/get-session', undefined, token)).json()).toBeNull();
  });

  it('closes endpoints the apps do not use to browsers', async () => {
    const { auth } = makeApp('Events');
    for (const path of ['/sign-up/email', '/sign-in/email-otp', '/forget-password/email-otp']) {
      expect((await call(auth, path, { email: `x-${run}@example.test`, password: PASSWORD, name: 'X', otp: '000000' })).status, path).toBe(404);
    }
  });

  it('does not sign in an account whose email was never confirmed, and sends the code instead', async () => {
    const { auth, mail } = makeApp('Events');
    const email = `auth-${run}-unverified@example.test`;
    made.push(email);
    await auth.api.signUpEmail({ body: { email, password: PASSWORD, name: 'Not Confirmed' } });
    const res = await call(auth, '/sign-in/email', { email, password: PASSWORD });
    expect(res.status).toBe(403);
    expect(cookiesOf(res).some((c) => c.includes('session_token=') && !c.endsWith('='))).toBe(false);
    expect(mail.some((m) => m.to === email && /is your Events code/.test(m.subject))).toBe(true);
  });

  it('reports sign-in steps to the app, tying failed attempts to the account without the email', async () => {
    const { auth, events } = makeApp('Events');
    const email = await verifiedUser(auth);
    await call(auth, '/sign-in/email', { email, password: 'Wrong-password-1!' });
    await call(auth, '/sign-in/email', { email, password: PASSWORD });
    await new Promise((r) => setTimeout(r, 300));
    const failed = events.find((e) => e.name === 'Sign-in failed');
    const ok = events.find((e) => e.name === 'Signed in with password');
    expect(failed).toMatchObject({ kind: 'auth', outcome: 'fail', sessionToken: null, meta: { step: '/sign-in/email', knownAccount: true } });
    expect(failed!.userId).toBeTruthy();
    expect(ok).toMatchObject({ outcome: 'ok', meta: { step: '/sign-in/email' } });
    expect(ok!.sessionToken).toBeTruthy();
    expect(JSON.stringify(events)).not.toContain(email);
  });
});
