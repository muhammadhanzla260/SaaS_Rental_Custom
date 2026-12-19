import type Stripe from 'stripe';
import { afterEach, describe, expect, it } from 'vitest';
import { removeStripeWebhook, setStripeSetupFactory, setupStripeKeys, stripeKeyPairProblem } from './stripe-setup';

const PK = 'pk_test_abc123', SK = 'sk_test_xyz789', URL_ = 'https://app.renthatch.org/api/webhooks/stripe/tok123';

/** A stand-in Stripe account: one account, a list of webhook endpoints. */
function fakeStripe(o: { auth?: 'bad' | 'ok'; webhookPermission?: boolean } = {}) {
  const endpoints: { id: string; url: string; metadata: Record<string, string> }[] = [
    { id: 'we_old', url: URL_, metadata: { app: 'rent-hatch' } },
    { id: 'we_theirs', url: 'https://zapier.example/hook', metadata: {} },
  ];
  let n = 0;
  const client = {
    accounts: {
      retrieveCurrent: async () => {
        if (o.auth === 'bad') throw Object.assign(new Error('Invalid API Key provided'), { type: 'StripeAuthenticationError' });
        return { id: 'acct_1', settings: { dashboard: { display_name: 'MGM Fun' } } };
      },
    },
    webhookEndpoints: {
      list: () => (async function* () { for (const e of [...endpoints]) yield e; })(),
      del: async (id: string) => { endpoints.splice(endpoints.findIndex((e) => e.id === id), 1); return { id, deleted: true }; },
      create: async (b: { url: string; enabled_events: string[]; metadata: Record<string, string> }) => {
        if (o.webhookPermission === false) throw Object.assign(new Error('forbidden'), { type: 'StripePermissionError', statusCode: 403 });
        const e = { id: `we_new${++n}`, url: b.url, metadata: b.metadata, enabled_events: b.enabled_events, secret: `whsec_new${n}` };
        endpoints.push(e);
        return e;
      },
    },
  };
  return { client: client as unknown as Stripe, endpoints };
}

afterEach(() => setStripeSetupFactory(null));

describe('Stripe keys, one step (every vertical)', () => {
  it('checks the pair before asking Stripe', () => {
    expect(stripeKeyPairProblem({ publishableKey: '', secretKey: SK })?.field).toBe('publishableKey');
    expect(stripeKeyPairProblem({ publishableKey: PK, secretKey: PK })?.message).toMatch(/publishable key again/);
    expect(stripeKeyPairProblem({ publishableKey: PK, secretKey: 'sk_live_xyz' })?.message).toMatch(/test key and the other a live key/);
    expect(stripeKeyPairProblem({ publishableKey: PK, secretKey: SK }, 'live')?.message).toMatch(/These are test keys/);
    expect(stripeKeyPairProblem({ publishableKey: PK, secretKey: 'rk_test_abc' })).toBeNull();
    expect(stripeKeyPairProblem({ publishableKey: PK, secretKey: SK })).toBeNull();
  });

  it('names the account and replaces only Rent Hatch’s own webhook', async () => {
    const f = fakeStripe();
    setStripeSetupFactory(() => f.client);
    const r = await setupStripeKeys({ publishableKey: PK, secretKey: SK, webhookUrl: URL_, events: ['payment_intent.succeeded'] });
    expect(r).toMatchObject({ ok: true, account: 'MGM Fun', mode: 'test', webhookSecret: 'whsec_new1', webhookId: 'we_new1', webhookError: null });
    expect(f.endpoints.map((e) => e.id)).toEqual(['we_theirs', 'we_new1']);
    // Saving again replaces it (Stripe shows a secret only once).
    const again = await setupStripeKeys({ publishableKey: PK, secretKey: SK, webhookUrl: URL_, events: ['payment_intent.succeeded'] });
    expect(again).toMatchObject({ ok: true, webhookSecret: 'whsec_new2' });
    expect(f.endpoints.map((e) => e.id)).toEqual(['we_theirs', 'we_new2']);
  });

  it('a wrong secret key is a field error; a key that cannot add webhooks still works', async () => {
    setStripeSetupFactory(() => fakeStripe({ auth: 'bad' }).client);
    expect(await setupStripeKeys({ publishableKey: PK, secretKey: SK, webhookUrl: URL_, events: [] })).toMatchObject({ ok: false, field: 'secretKey', message: expect.stringMatching(/did not accept/) });
    setStripeSetupFactory(() => fakeStripe({ webhookPermission: false }).client);
    expect(await setupStripeKeys({ publishableKey: PK, secretKey: 'rk_test_abc', webhookUrl: URL_, events: [] }))
      .toMatchObject({ ok: true, webhookSecret: null, webhookError: expect.stringMatching(/may not manage webhooks/) });
  });

  it('disconnect removes Rent Hatch’s webhook and leaves the rest', async () => {
    const f = fakeStripe();
    setStripeSetupFactory(() => f.client);
    expect(await removeStripeWebhook(SK, URL_)).toBe(true);
    expect(f.endpoints.map((e) => e.id)).toEqual(['we_theirs']);
  });
});
