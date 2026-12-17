# Security and integrity audit: Rent Hatch cars (branch cars/phase-c3)
Auditor: John Gonzalez. Date: 2026-11-19. Code was not changed. Throwaway data (qa-john-*) was deleted and the cleanup checked.

## Verdict
No Critical findings. Cross-tenant isolation held in every test. Vertical isolation holds only on the `orders` table.
There are 3 High-class money and account issues to fix before any live gateway or public launch (JG-01, JG-02, JG-03).

## Automated checks
- Typecheck: clean in all 8 packages and apps.
- Tests: kernel 24, core 138, payments 11, messaging 12 and db 120 pass.
- Cars tests: 116 of 118 passed in the full run. The 2 failures were 5 s timeouts under load, and they pass when run alone.
- check-policies (71 tables), lint-migrations and lint-boundaries are green.
- `pnpm audit --prod`: 3 findings (1 high, 2 moderate), none in the runtime path of the car app.
  - The high one is zod, reached through astro in apps/site.
  - The moderate ones are esbuild (dev tooling) and astro.

## Findings
### High
- JG-01 (money): the deposit can be applied more than once.
  - `payFromDeposit` (packages/verticals/cars/src/infra/billing.ts:178) and `applyDeposit` (packages/payments/src/order-payments.ts:240) never check what is owed inside the transaction.
  - Proof: 5 parallel `payFromDeposit` calls on a booking owing 29,700 with a 100,000 deposit. 3 succeeded and applied 89,100, leaving the receivable at -59,400 and 3 receipts.
  - Fix: lock the order and re-read the balance inside the transaction, and add an idempotency key.
- JG-02 (security): pre-registration account takeover.
  - `requireEmailVerification:false` (apps/web/src/server/auth.ts:32), the magic link and the invitation flow combine into the attack.
  - Anyone can sign up as `victim@x`. When the victim is later invited or uses a magic link, they land in the attacker's account, whose password the attacker knows.
  - Proof: sign-up and sign-in worked unverified.
  - Fix: require verified email before sign-in, accepting an invitation or a magic link.
- JG-03 (money): a gateway webhook can be lost.
  - `recordWebhook` stores the event (order-payments.ts:285) before it is processed. If processing then fails, the gateway's retry is answered "already processed".
  - Proof: after the event was stored, a retry returned `{duplicate:true}` and the payment stayed `requires_action`.
  - Rated High once a live gateway is connected (Medium today).
  - Fix: record and process in one transaction, or retry when `processed_at` is null.

### Medium
- JG-04 (money): parallel rental payments overpay.
  - `payBooking` reads the balance outside any lock (billing.ts:124).
  - Proof: 6 parallel cash payments of half the balance with distinct keys all succeeded. 89,100 was paid against 29,700, with 6 receipts.
- JG-05 (security): the auth rate limit is keyed on a spoofable X-Forwarded-For.
  - Proof: 40 wrong passwords with rotating XFF all returned 401. With a fixed IP only 3 were allowed.
  - Fix: trust only the proxy's IP, and add a per-account lockout.
- JG-06 (isolation): the vertical policy covers only `orders`.
  - issued_documents, ledger_entries, gateway_payments, outbox_events, messages, cars.reservations and KYC rows are visible from the default events scope.
  - Proof: the events scope counted docs=1, ledger=3 and outbox=2, and could insert a gateway_payment on a car order.
  - The location_scope policy is also missing on these tables: a member limited to one branch saw 1 doc, 3 ledger rows and 1 reservation from other branches.
  - No code path exploits this today. Fix: add a vertical and branch policy through the order, or an order_vertical column.
- JG-07 (numbering): sequences are separate per vertical, but the visible numbers can collide.
  - An events quote prefix of `R-{LOC}-` produced `R-MAR-00001`, which is already a car booking number (cars reservations.ts:71). The insert fails with 23505 on orders_number, so event order creation breaks.
  - An events invoice prefix of `INV-` with padding 6 gives the same `INV-00000x` as car issued_documents (issued-documents.ts:22), with no DB guard.
  - Default prefixes do not collide.
  - Fix: reserve or validate prefixes, or prefix the car sequences distinctly.
- JG-08 (security): car booking links never expire.
  - The expiry check in `resolveOrderToken` (packages/db/src/services/messaging.ts:113) runs in the events scope, so the car order is invisible to it.
  - Proof: an event link is dead long after a paid event, while a car link stayed valid about 2.8 years after a paid return.
- JG-09 (isolation): customers are shared.
  - Events reports customer_list, customer_emails and customer_info (packages/db/src/services/reports.ts:353-390) include car-only customers.
  - Their order counts show 0 and their marketing flags and PII are exported.
- JG-10 (isolation): mixed-workspace gaps.
  - The car email settings tab is hidden whenever the workspace has events (apps/web/src/app/[tenant]/settings/messaging/page.tsx:19). The car email switches cannot be edited.
  - The events message log shows car messages with a null order link (proof: orderNumber null on all 3 rows).
  - CarHome is unreachable.
- JG-11 (money): card holds never expire in our records.
  - `holdExpiresAt` is written but nothing reads it. A deposit hold lapsed at the gateway still shows as secured, for example after an on-rent extension. A later capture fails.
- JG-12 (security): account enumeration.
  - Sign-up with an existing email returns 422 "User already exists".
  - A magic link for an unknown email returns 500, while sign-in and password reset answer uniformly.

### Low
- JG-13: KYC upload trusts the client MIME type (cars/infra/kyc.ts:45).
  - HTML bytes declared as image/png were stored, and the raw filename `../../x.html` was kept. Serving is safe (nosniff, sandbox CSP).
  - A customer on a link can supersede a staff-verified document with an unverified one (verified became pending).
- JG-14: `app_payment_tenant`, `app_webhook_record` and `app_webhook_mark` can be run by the app role (0050 line 159). With a known gateway ref they reveal the owning tenant. Not reachable from the web today.
- JG-15: sessions are not revoked on password reset (`revokeSessionsOnPasswordReset` is not set). The cookie cache lets a revoked session work for up to 5 minutes.
- JG-16: nothing stops the test gateway in production.
  - `takePayment` defaults to gateway 'test', and `finishTestThreeDsAction` lets any user with payments.record complete 3-D Secure. This is intentional until D1, but it is a release blocker.
- JG-17: `.env.production` holds production DB, R2 and key secrets in the dev workspace. It is git-ignored, and the dev keys differ from the production keys.
- JG-18: `refundPayment` finds a prior refund by idempotency key only (order-payments.ts:207). It does not check the payment or the amount, and the gateway call happens before the DB record.
- JG-19: two cars tests (return and reservations) time out at 5 s under load.
- JG-20: `kyc.verify` is granted to sales. There is no separation between booking and verifying, and sales can also see IDs.
- Info: /api/health is public and shows DB latency. The live SSE stream sends event names to every member, with no vertical or branch filter.

## Checked and found sound
- **Cross-tenant:** a signed-in outsider got 404 on workspace pages, car and event orders, SSE, print documents and /api/kyc. The app role read 0 rows of another tenant, and cross-tenant writes were refused.
- **Events versus car orders:** event services (getOrder, transition, recordPayment) return "not found" for car order ids. The orders vertical is immutable.
- **Immutability:** issued documents, ledger entries, outbox events and inspections cannot be updated or deleted by the app role. An unbalanced ledger group is refused.
- **Concurrency:** 12 parallel holds on 4 cars gave exactly 4. 6 parallel confirms gave 1 invoice and 1 event. Refund and release races were stopped by the DB re-check under lock. Cancel serialises.
- **Customer link:** the booking link redirects car tokens to /booking, and the event quote path refuses them. Truncated and uppercased tokens return 404. The page shows no document numbers.
- **XSS and CSV:** HTML and Arabic names were escaped in emails and the booking page. CSV exports guard formulas.
- **Webhook route:** signature verification is constant-time with a replay window, and an unknown provider returns 404.
- **Emails:** car messages use car templates with no event wording. The outbox relay is at-most-once per subscriber.
- **Auth and headers:** CSRF origin check (403 on a foreign origin), CSP/HSTS/frame headers, step-up on refunds, and encryption key ring v2 bound to a context.

## Not checked
- Browser-driven server actions (reviewed in code only).
- MFA and backup-code flows.
- Real SMTP or gateways.
- Cache and load behaviour.

## Cleanup
- Throwaway tenants (qa-john-*), users and webhook rows were deleted. A final query showed 0 left.
- Demo tenants were not modified.
- 3 sign-up verification mails went to @example.test through the web mailer.
