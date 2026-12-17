# Re-test: security and integrity (Rent Hatch, branch cars/phase-c3, tip 9bfa650)
Auditor: John Gonzalez. Date: 2026-11-24. Code was not changed. Target: production build on http://localhost:3010, DB `rental_fix`. All throwaway data used the prefix `qa-john-` and was deleted after every probe (final query: 0 tenants, 0 users left). Probe scripts live outside the repo (system temp, `jg/`).

## Verdict
All earlier items except JG-17 (left to the owner on purpose) hold up. JG-06 is mostly closed, but `outbox_events` was never scoped (Low).
The new public booking page has two High problems that should be fixed before it is switched on for any real business:
- JG-21: anyone who knows a customer's email reads that customer's name and phone from the booking link.
- JG-22: anonymous, unverified visitors can confirm year-long bookings that lock a whole class and issue immutable invoices.

## Automated checks
- Typecheck (tsc --noEmit): clean in core, db, cars and apps/web (the other packages were clean on 2026-11-19 and are unchanged).
- Tests (vitest, run against rental_fix): kernel 24, core 143, payments 11, messaging 12, db 120, cars 139 (19 files). All passed, no timeouts.
- `pnpm audit --prod`: 3 findings (1 high, 2 moderate), same as before, all in apps/site (astro / zod / esbuild), not in the car app runtime.

## Earlier findings
| ID | Result | Evidence |
| --- | --- | --- |
| JG-01 deposit applied many times | Verified fixed | A booking made through the new online flow, deposit secured, then 6 parallel `payFromDeposit`: 1 succeeded, paid 13500 = owed 13500, balance 0, receivable 0. |
| JG-02 pre-registration takeover | Verified fixed, with a residual race (JG-25) | `/api/auth/sign-up/email` returns 404. Sign-in of an unconfirmed account returns 403 EMAIL_NOT_VERIFIED. Registering an unconfirmed address again replaces the password (proved: the new password gives 403 not-verified, the old one 401). |
| JG-03 lost webhook | Verified fixed (suite and code) | billing.test.ts:282 "stored but never processed is processed by the retry, once" passes. Not re-driven by hand. |
| JG-04 parallel rental payments | Verified fixed | 8 parallel cash payments of 60% of the balance with distinct keys: 1 succeeded, paid 8100 of 13500 owed. The same idempotency key sent 5 times: one payment (1000). |
| JG-05 spoofable client address | Verified fixed | 8 wrong passwords for one account from rotating IPs: 5x 401, then 429 (per-account lockout, checked before hashing). The correct password was refused while locked. Side effect: JG-26. |
| JG-06 vertical and branch scope | Mostly fixed; residual JG-31 | In a mixed workspace the events scope saw 0 issued documents, 0 ledger rows, 0 gateway payments and 0 messages, while the owner role counted 2 documents. `getOrder(car id)` from events returns null. `outbox_events` still shows `cars.*` events to the events scope. |
| JG-07 number clashes | Verified fixed (suite) | numbering-clash.test.ts passes. In a mixed workspace the numbers were Q-AUS-00001 (event), R-AUS-0000x (car) and INV-00000x (car). Not tried through the settings UI. |
| JG-08 car links never expire | Verified fixed (suite and code) | billing.test.ts:246 passes. Not simulated with a 60-day clock. |
| JG-09 customers shared in event reports | Verified fixed | Car-only online customer absent from `customer_list`, `customer_emails` and `customer_info`. The event customer was still listed. |
| JG-10 mixed-workspace gaps | Not re-tested | UI screens not opened in a browser. The message log stayed empty because the worker was not run. |
| JG-11 lapsed card holds | Verified fixed (suite and code) | `expireLapsedHolds` exists (order-payments.ts:388) and the cars and payments suites pass. |
| JG-12 account enumeration | Verified fixed | Sign-up for an existing and a new email gave the same-shape reply. Magic link unknown/known: 200/200. Password reset unknown/known: same 200 and message. |
| JG-13 ID upload trust | Verified fixed (suite; same logic probed for photos) | kyc.test.ts "uploads are what they claim" passes. The same `sniffMime` and `safeFileName` on car photos: HTML or SVG declared as PNG refused; filename `..\..\evil<script>.html` stored as `evilscript.png`. |
| JG-14 tenant lookup by ref | Verified fixed | `select app_payment_tenant('test','pi_does_not_exist')` as the app role returns NULL. |
| JG-15 sessions after password reset | Verified by config only | `revokeSessionsOnPasswordReset: true` and a 60 s cache are in auth.ts. Not driven end to end. |
| JG-16 test gateway in production | Verified by code only | test-gateway.ts:119 allows it in production only with `PAYMENTS_TEST_MODE=1`. |
| JG-17 `.env.production` in dev checkout | Still open (your call) | `~/Rental_custom/.env.production` is still there (1595 bytes, dated 29 Oct). Contents not read. |
| JG-18 refund idempotency | Verified fixed, minor gap JG-29 | Same key with another amount: "already started with different details". Same key and amount: the same refund returned. |
| JG-19 test timeouts | Verified fixed | Cars suite: 139 tests passed in 26 s, no timeout. |
| JG-20 who verifies IDs | Verified fixed | Permission map: `kyc.verify` is owner, admin and manager. Sales keep `kyc.view`. |
| Info: health and live | Verified fixed | `/api/health` returns only `{"ok":true}`. `/api/live` unauthenticated returns 404. |

## New findings

### High
**JG-21 (security / data leak): an unverified email takes over an existing customer's record on the public booking page.**
- Where: packages/verticals/cars/src/infra/online.ts:141-143 (match by `lower(email)`, no proof of ownership), together with the agreement text built in infra/agreement.ts:22 and shown by the public link.
- Scenario: the attacker types the victim's email with any name on `/book/<ws>`. The booking is created under the victim's customer record. The returned `/q/<token>/booking` link is public, and its agreement says "Renter: <victim's stored name>, <victim's stored phone>, <victim's email>". The attacker can also sign the agreement, and the victim gets a confirmation email they did not ask for. It works against car customers and against event customers of a mixed workspace (the event customer "Eva" got a car order from a stranger).
- Proof: customer "Victoria Realperson, +1 415 555 7777" stored first. An anonymous booking with her email returned an order owned by her customer id. An HTTP GET of the link without a session returned 200 containing "Renter: Victoria Realperson, +14155557777, <email>".
- Fix direction: never reuse an existing customer from an unauthenticated form. Create a separate record, or only send the booking link by email. Keep name and phone off the public agreement view until the mailbox is proven.

**JG-22 (integrity / availability / accounting): anonymous, unverified bookings can lock the fleet and create immutable invoices.**
- Where: online.ts:149-160 and the throttle in apps/web/src/server/actions/online-booking.ts:35 (10 per address per hour).
- Scenario, instant mode: nothing is verified (email, phone, payment, deposit), and the length is only limited to a year.
- Proof: 3 parallel bookings of 365 days for the 3 Economy cars all returned `confirmed`, each with an issued tax invoice of 10,968.00. The next customer then saw `free = 0`. Issued invoices cannot be deleted, so staff must credit each one.
- Request mode: the same, with a 24 h hold (one anonymous request held the only car at once).
- A limit of 10 per address per hour is easily beaten with many addresses.
- Fix direction: confirm the email (code or link) before hold or confirm, cap length and open bookings per email, take a card authorisation for instant bookings, and add the captcha (already an open decision).

### Medium
**JG-23 (robustness / DoS): the public search action has no throttle.** `onlineSearchAction` (online-booking.ts:25) quotes every class (up to 20). One search took 341 ms alone. 60 parallel searches from one address all succeeded and took 10 s. Add a per-address limit and short caching.

**JG-24 (integrity): duplicates.**
- Four parallel bookings with the same new email made 3 customer records (no unique index on `(tenant, lower(email))`, and the lookup is not locked, online.ts:141).
- Resubmitting the same form 3 times made 3 bookings and held 3 cars (no idempotency or dedupe per person and dates).
- Fix direction: advisory lock or unique index on lower(email); one open booking per person and dates.

**JG-25 (security): sign-up race on an unverified account.** `registerStartAction` (apps/web/src/server/actions/auth.ts:57-62) replaces the password of an unconfirmed account. If an attacker re-registers the victim's address with their own password after the victim registered but before the victim types the code, the victim's code (from the newest email) confirms an account whose password the attacker knows. Proved: the replaced password is the one the account accepts. I could not complete the sign-in because the stored codes are hashed. Throttles (5 per address, 5 mails per mailbox per hour) narrow the window but do not close it. Fix direction: apply the new password only when the code is entered.

### Low
- JG-26 (robustness): account lockout can be used against anyone. 5 wrong passwords from any address lock the account for 15 minutes. My probe locked `jordan@demo.tentpole.test` for 15 minutes (QA side effect; "Forgot password" still works). Consider lockout by account plus address, and a captcha.
- JG-27 (privacy): car photos. A removed photo stays downloadable at its public immutable URL (`GET /api/files/<tenant>/<id>` still 200 after `removeVehiclePhoto`, and the file row stays). EXIF (including GPS) is not stripped. HEIC is accepted although browsers cannot show it. The 10 MB per photo limit cannot be reached together with the 12 MB request cap when several photos are sent at once. Isolation held: another tenant's vehicle id gives "Car not found" and creates no file; the same file under another tenant id gives 404; HTML, SVG and oversize files are refused; 12 parallel adds ended at exactly 8 photos.
- JG-28: the files route sets a `sandbox` CSP (apps/web/src/app/api/files/[tenantId]/[fileId]/route.ts), but the response carries the page CSP with a nonce instead (observed header), so the sandbox protection from JG-13 does not reach the browser. `nosniff` and image content types still prevent execution. Check the middleware.
- JG-29: retrying the final, full refund with the same idempotency key returns "Only a completed payment can be refunded" instead of the earlier refund (order-payments.ts:218-226: status and amount are checked before the prior key is looked up). Partial retries work.
- JG-30: booking form quirks. Unknown extra or protection codes are accepted and ignored (priced without them). An email with surrounding spaces is rejected before the trim (online.ts, `onlineBookInput.email`). The throttle also counts bookings that fail validation. The honeypot only reacts to a truthy value, so autofill of "website" silently drops a real booking with a generic error.
- JG-31: `outbox_events` has only the tenant policy, so the events scope sees `cars.ReservationHeld/Confirmed` (booking number, totals, ids; no personal data).

### Info
- `/book/<slug>` is 404 for unknown or event-only workspaces and 200 for a car workspace ("not open yet" when off). That tells a stranger the workspace exists (slugs are public anyway).
- The per-address limits depend on the proxy setup. Hitting the server directly, a rotating left-most `x-forwarded-for` bypassed the booking limit (12 of 12 passed). Behind the real proxy with the right hop count this should hold, so keep the hop setting correct in production.
- Checked and sound: price and total come from the server (extra `price` and `total` fields ignored, quantity 1 to 10, negative quantity refused, online total equals the invoice gross); a 16-year-old non-resident is refused at booking time; foreign class or branch ids are refused; 12 parallel bookings on 3 cars gave exactly 3; overlapping dates refused; an unknown slug through the action is refused; the page sends CSP, frame and HSTS headers; names with HTML or formula text are stored as plain text.

## Not checked
Browser-driven UI (class pages, photo UI, JG-10 screens), real email delivery (worker not run), message and outbox relay output, MFA, real gateways, class-page access for branch-limited members, the 60-day link expiry on a simulated clock, the R2 storage path.

## Cleanup
Every probe tenant and user (`qa-john-*`) and my verification rows were deleted; the final queries returned 0 leftover tenants and 0 users. The vitest suites delete their own data. Throttle counters for my fake addresses remain and expire by themselves. Demo data was not changed. The account `jordan@demo.tentpole.test` was temporarily locked out by my JG-05 probe (see JG-26).
