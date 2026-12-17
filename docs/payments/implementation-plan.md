# Payments: Connect (basic) and API keys (advanced). Local implementation plan

Decided 2 Dec 2026. Local only: no push, no live Stripe, no real money. Stripe test mode throughout.

> This file is the Stripe part (Phases A and B) of the full plan in `payment-methods-plan.md`, which covers every payment option the competitors offer.

## What we are building
| | Basic: "Connect with Stripe" | Advanced: "Use my own API keys" |
|---|---|---|
| Who it is for | Most owners | Owners who want to control their keys, or whose Stripe setup does not suit Connect |
| Owner action | Click, sign in at Stripe, Allow | Paste restricted key (and publishable key), add Rent Hatch's webhook address to their Stripe, paste the signing secret |
| What Rent Hatch holds | The connected account id (`acct_...`), no owner secret | The owner's key, encrypted (AES-256-GCM, as today) |
| Can Rent Hatch write (charge, refund, save cards)? | Yes, within the permission Stripe grants | Yes, within what the key allows |
| Money | Straight to the owner's Stripe account | Same |
| Events from Stripe | One platform webhook, events carry the account id | One webhook address per owner, own signing secret |

One active mode per payment account. Existing workspaces stay on keys and see an "Upgrade to one-click connect" prompt.

## What exists today (checked in code)
- `packages/payments/src/stripe.ts`: `stripeClient(secret)` per workspace; PaymentIntents, saved cards, refunds.
- `packages/db/src/services/integrations.ts`: `getPaymentCredentials`, `stripeSecrets`, `savePaymentAccount`; table `payment_accounts` (provider manual/stripe/ipos, publishable key, encrypted secret, key mode); optional location-level account.
- `apps/web/src/server/stripe-check.ts`: validates pasted keys (matching test/live pair, secret opens the account).
- `apps/web/src/components/settings/connect-fields.tsx` and the onboarding wizard: the key fields.
- `apps/web/src/app/api/webhooks/[provider]/route.ts`: accepts only `test`; Stripe has no receiver. Payment truth today comes from reading the PaymentIntent back plus a worker reconcile job.
- `packages/payments/src/port.ts`: gateway port with holds, increment, void, refund, signed webhook model.

## Step 0: owner prep (before any code that talks to Stripe)
1. A Stripe account in test mode. Enable Connect in the Stripe dashboard (test mode needs no review).
2. Note the platform's test secret key, test publishable key and Connect `client_id` (ca_...). Put them in the local `.env` only (variables below); do not paste them in chat.
3. Add the redirect address `http://localhost:3000/api/stripe/connect/callback`.
4. Install the Stripe CLI to forward events locally: `stripe listen --forward-to localhost:3000/api/webhooks/stripe`.
5. Before coding step 3, re-read Stripe's current Connect docs (OAuth for existing Standard accounts vs account links) and confirm the flow; Stripe changes these. Record the decision at the top of the connect action file.

New env vars (local `.env`, documented in `.env.example`): `STRIPE_PLATFORM_SECRET_KEY`, `STRIPE_PLATFORM_PUBLISHABLE_KEY`, `STRIPE_CONNECT_CLIENT_ID`, `STRIPE_WEBHOOK_SECRET_CONNECT`.

## Steps
Branch: `payments/stripe-connect`, from the current working branch.

**1. Data model (migration 0064)** (about 0.5 day)
- `payment_accounts`: add `connection_mode` ('keys' | 'connect'), `stripe_account_id`, `webhook_secret_enc`, `webhook_token` (random, for the keys-mode endpoint), `charges_enabled`, `payouts_enabled`, `connected_at`, `last_event_at`, `status` ('active' | 'needs_attention' | 'disconnected').
- Constraints: connect mode needs an account id and no secret; keys mode needs a secret.
- A SECURITY DEFINER lookup (same pattern as the existing payment-tenant function) so a webhook with no tenant context can find the workspace from an account id or token; no broad table access.
- Check car and event separation: the lookup returns only the tenant; order access still goes through the existing scoped functions.

**2. Client refactor** (about 1 day)
- One helper builds the Stripe client from credentials: keys mode uses the owner's secret; connect mode uses the platform secret with the `stripeAccount` header (direct charges on the owner's account).
- Replace the four call sites in `flows.ts` and the reconciler (`stripeSecrets` becomes a list of targets, not secrets).
- Browser side: the Payment Element loads with the publishable key and, in connect mode, the account id.
- Existing tests must still pass unchanged for keys mode.

**3. Basic: Connect flow** (about 2 days)
- Server action creates a signed `state` (tenant, user, nonce, 10-minute expiry, single use) and redirects to Stripe.
- Callback route verifies `state` and that the signed-in user is still an owner/admin of that tenant, exchanges the code, stores the account id, reads the account (name, country, currency, charges enabled), writes an audit entry, redirects back with a clear result. Refuse open redirects; log no codes or tokens.
- Disconnect button: deauthorizes at Stripe, marks the account disconnected, keeps history.
- Settings › Payments card and the onboarding step show: Not connected / Connected (test) / Connected (live) / Needs attention. "Skip for now: cash and cheque only."
- Wrong-country or no-charges-enabled accounts show a plain message, not a Stripe error.

**4. Stripe webhooks** (about 2 days; can ship first, on its own)
- `/api/webhooks/stripe`: verifies the Stripe signature on the raw body, resolves the tenant from the event's account id, stores each event once (reuse the existing idempotent store), returns 200 on replays.
- `/api/webhooks/stripe/[token]`: the same for keys mode, using that owner's signing secret.
- Events handled: `payment_intent.succeeded`, `payment_intent.payment_failed`, `charge.refunded`, `charge.dispute.created`, `charge.dispute.closed`, `account.updated`, `account.application.deauthorized`.
- Disputes raise an alert on the ops board and flag the order; refunds made in the Stripe dashboard are recorded; a deauthorization marks the account disconnected and tells the owner.
- Keep size cap and per-address limits; raise the cap only as far as Stripe events need. The reconcile job stays as a safety net.

**5. Advanced: keys** (about 1 day)
- Keep today's key fields under "Advanced: use my own API keys".
- Add: recommended restricted-key permissions list; "Test connection" button (existing `verifyStripeKey`); show this owner's webhook address and a field for the signing secret; show "last event received" so the owner can see it works.
- Accept restricted keys (`rk_test_`, `rk_live_`); keep the matching test/live rule.

**6. Owner-facing polish** (about 1 day)
- Test-mode banner on every screen while any account is test mode.
- "Take a $1 test payment" step in setup (test mode only).
- Plain-language errors, help text, and a short help page. Warn that switching to a different Stripe account loses saved cards.

**7. Tests** (about 2 days; written alongside each step)
- Unit and database tests: `state` signing, expiry and replay; callback checks; signature verification (good, bad, stale); event mapping; idempotency; tenant resolution; cross-tenant isolation; car-only and event-only scope.
- Local end-to-end with Stripe test mode: connect (the Stripe sign-in page is manual; automated runs call the callback with a fixture), deposit payment, refund from Rent Hatch, refund from Stripe dashboard, simulated dispute (`stripe trigger`), disconnect.
- Run the existing payments, db and cars suites, typecheck and lint before calling it done.

Rough total: about 10 working days for one developer. Webhooks alone (step 4 plus its tests) is about 2 to 3 days and fixes the chargeback gap for current key-based workspaces.

## Security checklist
- Secrets: platform key only from environment; owner keys encrypted; nothing secret logged or returned to the browser.
- OAuth: signed single-use `state`, short expiry, tenant and user bound, owner/admin only (MFA required as today).
- Webhooks: raw-body signature, time tolerance, idempotent store, tenant resolved server-side only.
- Public pages: the public booking page must be throttled and fixed (QA JG-21 and JG-22 on the car page) before it takes card payments. The shared rate limiter and Vercel Firewall remain launch items.

## Out of scope for this plan
Second providers (wallets, bank transfer, card fee, Square, PayPal, pay-later) each get their own adapter later through `port.ts`. No Rent Hatch fee on payments. Location-level Connect accounts: workspace-level first; the location override already in the table is kept for keys mode.

## Decisions still open
- Standard accounts (owner keeps their own Stripe dashboard) is assumed; Express would be a different flow.
- Live mode needs Stripe's platform review: apply when ready to go live, not for local work.
- Whether to ever take a platform fee.
