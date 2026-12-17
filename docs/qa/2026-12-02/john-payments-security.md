# John Gonzalez: payments release 1/2/4 security and integrity QA (2026-12-02)

Branch payments/release-1 (111dbbc), tested on the rental_fix copy (localhost:3020). No code changed. All probe scripts lived in the scratchpad, copied into packages/db only for the run and deleted afterwards.

## Automated checks
- packages/core vitest: 150/150 passed.
- packages/payments vitest: 21/21 passed.
- packages/db vitest (against rental_fix): 14 files, 138/138 passed.
- apps/web `tsc --noEmit`: clean (no output).
- Dependency audit: not run (not requested in the brief; no network checks done).

## Findings

### JG-01 High, money: card fee breaks Stripe-dashboard refunds (paidCents goes negative)
- packages/payments/src/stripe-events.ts (charge.refunded, `r.amount`) and packages/db/src/services/money.ts:357-375 (`recordGatewayRefund`).
- The card payment is recorded as `amountCents = charge - fee` (flows.ts finishCardPayment), and only that amount is added to `orders.paid_cents`. A refund made in Stripe is for the full charge (amount + fee). `recordGatewayRefund` subtracts the whole refund from `paid_cents` and does not cap it at the payment's `amount_cents`.
- Proof: $440.00 order, 3% fee ($13.20). `recordGatewayPayment(amount 44000, fee 1320)` gives paid 44000. `recordGatewayRefund(amount 45320)` gives paid = -1320, refunds total 45320 against a 44000 payment. With a second payment on the order the customer would instead be shown owing $13.20 more than is true.
- Fix direction: cap the refund recorded against the order at the payment's refundable amount (amount minus earlier refunds) and book the fee part separately (or refund the fee row).

### JG-02 Medium, money: gift-card payments can be turned into cash or wallet credit
- packages/db/src/services/orders.ts cancelOrder (~line 905-925) and planRefund (~848): a `gift_card` payment has gateway 'manual', so it is treated as money staff "hand back". Wallet/rain-check outcomes also accept it.
- Proof (service level, my own tenant): issue a $50 "free" card, redeem on a $440 order, cancel with outcome 'refund'. Result: refund row `method=gift_card, gateway=manual, 44000`, card balance unchanged (still the post-redeem balance), nothing restored. The `wallet` outcome also succeeded.
- Scenario: a gift card bought with a check or given free turns into a cash refund or reusable wallet credit; or the customer loses the value if staff refund "to the card".
- Fix direction: refund gift-card payments by re-crediting the card (and the redemption row), never as cash; block cash refunds beyond non-gift payments.

### JG-03 Medium, money: crew "Collect payment" can over-collect (check-then-act race) and the dedupe key is a one-minute bucket
- apps/web/src/server/actions/coach.ts collectPaymentAction: the "not more than due" check reads `dueCents` before and outside the transaction that records the payment. `recordPaymentInTx` has no cap.
- Proof: two parallel `recordPayment` calls of exactly the full due ($440) both succeeded, paid = 88000 against total 44000. The action's key `crew:<order>:<cents>:<minute>` only de-dupes the same amount inside one minute; a double tap that crosses a minute boundary, or two different partial amounts submitted together, both record.
- Impact: overpayment that the office must refund; two crew assigned to the same order can both collect.
- Fix direction: do the cap check inside the order-locked transaction (pass a `maxCents`/`cap=due` option to recordPaymentInTx); use a per-form request key from the client instead of a clock bucket.

### JG-04 Medium, integrity: quote-page gift card spends the card but may not book the order
- apps/web/src/server/actions/quote.ts quoteRedeemGiftCardAction: it records the gift-card payment first, then calls `transitionOrder(... 'book')` and swallows any error (`console.error`). The card flow books first and refunds if the stock is gone (`bookOrRefund`).
- Scenario: another customer takes the last unit, or the quote just expired. Redemption already consumed the card balance and posted a payment; the customer is told "Your gift card paid $X" and the order stays a quote. No refund and no office alert (only `dispatchOrder`). By inspection (I did not drive the public action in a browser).
- Fix direction: book before recording the payment, or on a failed booking reverse the redemption and tell the customer.

### JG-05 Medium, security: `payments.record` lets any such user mint unlimited free gift cards
- apps/web/src/server/actions/gift-cards.ts issueGiftCardAction (permission `payments.record`), `paidBy: 'free'`, up to $10,000 per card, no limit on count. Combined with JG-02 (redeem, then cancel with refund) a staff member with a modest permission can manufacture cash refunds. The sale of a paid card is not recorded as money anywhere either (no ledger entry for the liability), so "free" and "cash" cards look the same to the books.
- Fix direction: issuing needs a stronger permission (same level as refunds) or an owner approval for "free"; record the sale.

### JG-06 Low, security: webhook event ids are de-duplicated globally across tenants
- packages/payments/src/stripe-events.ts handleStripeEvent: `recordWebhook(db,'stripe',event.id)` is not scoped by tenant.
- Proof: the same event id sent on tenant B's URL (valid for B) was processed; then sent on tenant A's URL (valid for A) it returned `duplicate:true, "already processed"`. Because the owner picks the signing secret for keys-mode accounts, an owner can burn event ids. Real Stripe ids are unguessable, so exploitation needs a leaked id. Fix: key the dedupe on (tenant, event id).

### JG-07 Low, robustness: events for unknown orders are reported as "payment recorded"
- stripe-events.ts payment_intent.succeeded: `settleIntent` returns null when the order is not found, but the log result says "payment recorded". Proof: signed intent with metadata for my tenant and a non-existent order returned `payment recorded`. Misleading event log; the money is not booked. Forged events cannot create payments anyway, because `finishCardPayment` re-reads the intent from Stripe (verified sound below).

### JG-08 Low, robustness: public promise action has no throttle; service accepts any amount
- apps/web/src/server/actions/quote.ts quotePromisePaymentAction: anyone with a quote token can call it unlimited times (each call replaces the promise, writes an audit row; the office alert is bucketed per 10 minutes so no email flood). `promisePayment` itself trusts `amountCents` (accepted 10,000,000c in my probe); the action recomputes it from the order, so this is only exposed if another caller is added. Also `plan:'full'` is checked against deposit-stage option limits.

### JG-09 Low, validation
- Gift card `validUntil` in the past is accepted at issue (card born expired); amount 0.005 becomes a 1-cent card. `checkGiftCardAction` needs only `orders.view`, so any viewer can check balances for codes they hold.
- Gift-card error messages tell "no such card", "cancelled", "expired", so codes can be confirmed; entropy is 32^8 (about 2^40) with 10 tries/hour/address, which is adequate.

### JG-10 Low, scope: new services use the default (events-only) scope
- promisePayment, pendingPromise, redeemGiftCard, collectPaymentAction and the quote page option lookups call `withTenant` without `verticals`. Under RLS a car order is invisible there, so on a car order promises, gift cards and crew collect return "Order not found" (by inspection plus the migration 0047/0057 policies; I did not create a car order). Safe direction (no leak), but the features do not work for cars workspaces. `gift_cards` itself is tenant-wide, not car/event scoped; only redemptions follow the order scope.

### JG-11 Low, card fee is never refunded
- `refundableTx` bases refunds on `payments.amount_cents` (fee excluded), so a staff card refund never returns the fee the customer paid. Policy decision; at least tell staff.

### JG-12 Info
- Connect state is HMAC'd with BETTER_AUTH_SECRET (fallback APP_ENCRYPTION_KEY) with no purpose tag in the MAC input; keep the key separate from session signing.
- Webhook route answers 404 for an unknown token, 503/400 for a known one: a token-validity oracle, but the token is 128 bits. No rate limit on the unauthenticated webhook route.

## Verified sound
- Gift card double-spend: one $700 card against 12 orders in parallel gave 2 successes, used 70000 + balance 0 = initial 70000; 5 parallel redemptions on one order gave 1 success and paid = total. Card and order are locked in a fixed order (order then card), no deadlock seen.
- RLS as the runtime role: tenant B sees 0 gift_cards and 0 payment_promises of A; cross-tenant INSERT blocked by policy; no tenant context sees 0 rows of gift_cards and payment_accounts. A foreign tenant's payment option and a foreign order are rejected by `promisePayment`.
- Promises: 4 parallel promises leave exactly one pending (unique partial index plus order lock); a partial payment of $20 against a $50 promise leaves $30 pending; recordPayment clears it.
- Definer functions: `app_stripe_account_by_token('short')` returns no rows; both only return tenant_id and account_id; EXECUTE revoked from PUBLIC.
- Secret exposure: `getIntegrations` returns `hasSecret/hasWebhookSecret` only; the full result contained no secret strings; stored values are encrypted (`v2.k0.` prefix).
- Webhook auth on 3020: no signature 400, bad signature 400, other account's secret 400, timestamp 1000 s old 400, garbage body with valid signature 400, GET 405, unknown or malformed token 404, 300 KB body 413 (signed and unsigned), valid event 200, replay 200 duplicate, Connect webhook 503 when the platform secret is not configured.
- Forged payment: a signed `payment_intent.succeeded` cannot book money, because `finishCardPayment` reads the intent from Stripe and checks tenant and order metadata.
- Connect callback: no state, forged state, over-long state and error param all redirect to `/` without calling Stripe; the redirect target is built from the origin and the signed slug, so no open redirect. Code reading: state is HMAC with timing-safe compare, 10-minute expiry, bound to tenant and user, single-use nonce, and the signed-in user must still have settings access.
- Crew collect: requires the coach portal permission, an assignment to the order and a Booked order; amount validated 0 < x <= 1,000,000 and <= due (except the race in JG-03); method limited to cash or check.
- Settings actions: all use `settings.manage`; preset key, reorder list size and option schema validated; min/max, label and instructions limits are enforced both in zod and CHECK constraints.

## Not checked
- The public quote-page server actions (promise, redeem, throttle bypass through x-forwarded-for) were not driven over HTTP; Next server-action ids made that impractical, so they are by code reading and service-level probes. The throttle function was read (per tenant + address key, 10/hour).
- Real Stripe/Connect calls, ACH pending state, live refunds, and the Connect platform webhook with a valid secret (no keys configured).
- Dependency audit.

## Cleanup
All data created lives in tenants with the prefix qa-john-; they and their users were deleted (leftover tenants: 0, verified). Event rows I stored in webhook_events were removed (0 left matching my prefix). Alexa's test data was not touched.
