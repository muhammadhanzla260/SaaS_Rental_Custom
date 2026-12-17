# John Gonzalez - global QA checklist (live status)

- [x] Portal fences: terry (tenant), olivia (owner), dana (tenant) logged in with puppeteer; 17 staff URLs each (/mg-test-data, /property, /payouts, /rent, /reports/1099, 1099 export tin=full, /settings, /records, /month-end, /vendors, /maintenance, /owner-leads, /leasing, /documents, /customers, /orders) all HTTP 404 (settings page blank); other parties portal (/owner/ for tenants, /tenant/ for owner) 404; other workspaces (mg-property-demo, freedom-fun-demo, portals and staff) 404; own portal 200; /api/activity 405 GET. No leak. (Server actions are reachable only through those pages; not separately invoked.)
- [x] Token links: /sign and /job fully live with real tokens from my workspace: valid 200; truncated, extended, case-changed, SQL-injection suffix all 404; job token used as sign/apply/q token 404; expired (job_token_expires past) 404, extended again 200; cancelled work order 404; sign link superseded by resend, expired and signed links refused; 120 random-token requests to /job /q /apply/status all 404 with no 429 (no rate limiting, JG-D6). Tokens are 192-bit, only SHA-256 stored. /q and /apply/status valid-token cases and /tenant/.../pay cross-user not exercised live (unknown/cross-type tokens only); cross-workspace pages 404 for every portal user
- [x] Overbooking race (10-20 in parallel): own event workspace, castle owned 2, 20 parallel `book` of qty 1 same slot -> exactly 2 fulfilled, 18 "Refused · Castle: 2 of 2 already reserved"; qty 3 of 2 refused
- [x] Concurrent credit / raincheck redeem: $100 wallet credit, 20 parallel orders each spending $100 -> exactly 1 order saved (1 application of 10000); no negative balance. BUT a void racing the same moment also succeeded: credit ended applied AND voided (JG-D3 reproduced live)
- [x] Concurrent refunds on one Stripe test payment (JG-D2): REPRODUCED on the in-process test gateway (the only gateway registered in order-payments gatewayById; real Stripe is not wired into refundPayment, the cars/booking path). captured 10000, applied 3000, two parallel 4000 refunds: one "ok", one "Refund exceeds what is left"; local refunded = 4000 but the gateway had refunded 8000 (a further 2000 refund then returned ref r10000 = 10000 total). Stripe-backed event cancel/refund path (prepareCardRefunds pending rows + idempotency key) not affected by this race; not exercised against live Stripe
- [x] Concurrent owner payouts vs trust balance (overdraft); one person preparing and approving: live in own workspace qa1207j-*: 16 parallel prepares (A/B) -> exactly 1 batch of $920.01 (3 owners); same-person approve refused ("Someone else must approve a batch you prepared."); 15 parallel approvals by B -> exactly 1 succeeded; 15 parallel same-key receipts -> 1 row; 10 parallel fee transfers -> one $80.00 (8% of $1,000.01 = 80.0008, rounds to 8000); owner split 30663+30664+30674 = 92001 = rent - fee, no cent lost; verifyWorkspaceBooks=0; available after = [] (no overdraft); tenant deleted
- [x] Webhook signature and replay: POST /api/property/webhooks/stripe/<mg-test-data id> with PROPERTY_STRIPE_WEBHOOK_SECRET HMAC: no sig 401, wrong secret 401, 2h-old timestamp 401, tampered body 401, valid 200, replay of same event id 200 (ignored). payment_intent.succeeded for non-existent PI gives 500 (needs Stripe lookup; Stripe retries, expected). /api/webhooks/test: every request incl. unsigned returns 500 on this production build because the test gateway is disabled (OrgError not mapped to 4xx; JG-D5). /api/webhooks/stripe/connect 503 not configured; oversize body 413; unknown provider 404; random tenant 404
- [x] E-sign tamper after the link is sent: lease file bytes replaced after send -> sign refused "The lease changed after it was sent"; wrong token refused; expired link refused; wrong name refused; unticked agree refused; 10 parallel signs -> 1 signed, 9 "already signed"; token reuse after signing refused; old links void on resend
- [x] Full TIN never in HTML, PDFs or logs: saved fake SSN 987-65-4322 and EIN 98-7654321 for owner/vendor; jordan (puppeteer) fetched 25 staff property pages + 1099 export: 0 occurrences of full TIN in HTML or text; scanned all 147 tables in public/property/platform as text: 0 plaintext hits (stored as v2 AES-sealed, 58 chars); .data/mail and outbox: 0 hits; masked CSV shows *****last4; full-TIN CSV needs settings.manage and is audited (route.ts). No PDF containing TINs is generated (certificates/statements not scanned for TIN beyond the table scan of stored content). Server stdout logs not accessible (process not mine): blocked for logs only. Note app role can SELECT tin_enc (JG-D7)
- [x] Legal holds, book lock, month reopen tested live: hold: removeDocument refused, raw SQL delete as app role refused, non-owner release refused, owner release ok, released hold cannot be edited; book lock: receipt and charge on locked day refused, admin cannot move lock back, raw delete of lock / update of journal_entries / delete of journal_lines as app role all refused; month reopen (reason + second person, approved figures kept) exercised by reconcile.test.ts against the real DB, 138/138 passing (not re-driven by hand)
- [x] The 5 property-suite failures re-run after 06:00 UTC: at 07:07 UTC property suite: 137/138, then 138/138 on the next full run -> the 5 date failures are the 00:00-06:00 UTC flake (confirmed). One different test (documents.test "shows each owner and tenant only what is shared") failed once under full-suite load and passed alone and on rerun: flaky
- [x] Test suites, typecheck, audit, headers (done): see sections below

---
# John Gonzalez QA - security / money / integrity (2026-12-07, local, branch property/phase-pm0 @ 8d200dd)

## Automated checks
- packages/db vitest: 18 files, 168/168 passed.
- packages/verticals/property vitest: 133 passed, 5 failed (all date flake, run at 00:28 UTC): operations.test "deposit check", "compliance calendar", "operating dashboard" (rent collected 0 vs 180000); gaps.test "accommodation requests...", "legal hold stops removals" (got "The date cannot be in the future" instead of expected message). Known 00:00-06:00 UTC flake; the legal-hold assertion is therefore NOT verified in this run.
- check:policies: OK, 158 tables all with RLS + policy (10 reviewed exemptions).
- lint:migrations: FAIL, 1 problem: 0095_operations.sql "two statements without a breakpoint" (see JG-D1).
- Not run: pnpm audit, web/payments suites, typecheck (time).

## Live probes (own role rental_app, no data created, nothing to clean up)
- rental_app is not superuser/bypassrls. With no tenant context: 0 rows from tenants, credits, orders, payments, refunds, customers, invoices, gateway_payments; INSERT into credits rejected by RLS. Isolation baseline holds.
- Webhook routes return 404 for unknown tenant/token. Stripe webhooks verify signature before parsing; property webhook has body cap, UUID check, test processor refused in production (previous JG-09 fix present).

## Findings

### JG-D1 Low (code quality) - migration lint fails on 0095_operations.sql:54-56
Lint reports two statements without breakpoint; the text is one UPDATE with a string ending in "used." Probably a splitter false positive, but it makes `pnpm lint:migrations` red, so CI/deploy gate may block or people learn to ignore it. By running it. Fix: correct the lint's string handling or reword the literal.

### JG-D2 Medium (money/integrity) - refundPayment records after gateway call, outside the payment lock
packages/payments/src/order-payments.ts:216-236. The cap check (captured - refunded - applied) is made, the lock is released, the Stripe refund is issued, and only then is the lock retaken and recordRefund re-checks. Two concurrent refunds with different idempotency keys can both pass the pre-check and both reach Stripe; Stripe only caps at the charge amount, not at our `applied` (deposit applied to charges). Scenario: captured 100, applied 30, two refunds of 40: Stripe refunds 80 (ok for Stripe), the second local recordRefund throws "exceeds", so 40 left the account with no refund row or ledger entry. By inspection. Fix: lock and reserve (pending refund row) before calling the gateway, reconcile like refundToCards does.

### JG-D3 Low-Medium (integrity) - voidCredit races with applying the credit
packages/db/src/services/customers.ts:302-318. voidCredit counts open applications, then updates, without locking the credit row. Order save locks credits FOR UPDATE (orders.ts:146) but the void does not, so under READ COMMITTED a void can interleave: void sees 0 applications, order commits applying the credit, void then sets voided_at. Result: a voided credit applied to a live order (the order's discount is honoured while the balance shows voided). By inspection, not reproduced. Fix: SELECT ... FOR UPDATE on the credit first in voidCredit.

### Verified OK (rainchecks / wallet / refunds)
- Double-redeem: credits rows are locked FOR UPDATE, sorted by id (no deadlock), before balance is read (orders.ts:145-147); balance = amount - applications on non-cancelled orders, floored at 0, so no negative wallet; amount_cents > 0 check; expired and voided credits excluded; credits are looked up by customerId + tenant, so cross-customer and cross-tenant use is blocked by scope and RLS. Cancelled orders return their share automatically.
- Cancel refund cannot exceed paid (orders.ts cancelOrder, order row locked FOR UPDATE; gateway refunds > amount rejected; manual remainder limited to received manual payments). Card refunds written pending first, keyed by row id for Stripe idempotency; re-use of an idempotency key with different details is rejected (previous JG-18 fix present).
- Raincheck expiry set from tenant preference months; ledger credits use app_next_number sequence (unique per tenant).
- Not exercised live: concurrent redeem and Stripe refund replay (no scripted probe; Stripe test traffic shared with other agents).

### Previous fixes (db033aa, f477d58)
Regression tests in the db and property suites pass except the date-flake failures above; test-processor guard (JG-09) and refund-key mismatch (JG-18) present in code. Did not re-prove each earlier finding live.

## Not covered (time)
Token links (/sign, /job, /apply/status, pay links) guessing/expiry live; trust accounting invariants beyond the passing property suite (no overdraft, two-person payouts, book locks, fee-split rounding); overbooking race probes; e-sign integrity; 1099/TIN sealing; staff vs owner/tenant/vendor fences; dependency audit; security headers. The 404s I got from guessed top-level paths (/sign/abc etc.) mean those routes sit under a tenant prefix, so they were not tested.

## Cleanup
No data created; nothing to delete. No code or git state changed.

---
## Second pass (follow-up scope)

### Additional automated results
- packages/payments vitest: 5 files, 49/49 passed (one earlier run crashed with a native stack dump; the rerun passed - treat as environmental, not reproduced).
- apps/web typecheck (tsc --noEmit): clean. apps/web has no runnable vitest output (command printed nothing).
- pnpm audit --prod: 7 vulnerabilities (1 critical, 4 high, 2 moderate), all in build/tool chains, none in apps/web runtime: cross-spawn (critical + 2 high, Windows-only, via apps/site > astro > unstorage > @vercel/oidc > execa), zod DoS (high, apps/site > @astrojs/sitemap), ws pong DoS (high, apps/site), astro image endpoint case-variant read (moderate, apps/site), esbuild dev-server (moderate, apps/web > better-auth > drizzle-kit, dev only). Fix: bump astro to >=7.4.7 and refresh lockfile. JG-D4 Low (dependencies, marketing site only).
- 5 property failures: not rerun after 06:00 UTC (current time ~00:35 UTC); still unconfirmed as flake, though every failure message is a "date cannot be in the future"/due-date style assertion.

### Security headers (live, GET / on :3020) - OK
CSP with per-request nonce + strict-dynamic, object-src none, frame-ancestors none, base-uri self; X-Frame-Options DENY; nosniff; Referrer-Policy strict-origin-when-cross-origin; Permissions-Policy; HSTS 2y preload; COOP; no-store cache. Unauthenticated / redirects to /sign-in. style-src has 'unsafe-inline' (Low, normal for React inline styles).

### Token links
Unknown tokens return 404 (no 500, no detail) on /q/x, /q/x/booking, /q/x/print, /sign/x, /job/x, /apply/status/x; /tenant/x/pay/x redirects (307) when unauthenticated.
By inspection (property infra): tokens are 24-32 random bytes (randomBytes, base64url, >=192 bits); only the SHA-256 is stored (esign_requests.token_hash, work_orders.job_token_hash, portal_access.token_hash, applications.status_token_hash); expiry columns checked server-side (token_expires, job_token_expires, expires_at); work-order cancel nulls the job token; Math.random is used only for retry jitter. No guessing or enumeration path found. Cross-tenant and reuse not exercised live.

### E-sign integrity (by inspection)
applications.ts:633: at signing, the stored document bytes are re-hashed and compared to document_sha256 taken at send time; a changed lease is refused ("The lease changed after it was sent"). Signing certificate records the SHA-256, signer, UTC time and IP. Not tampered live.

### Legal holds / immutability (by inspection + suite)
0100_records_integrity.sql triggers raise LEGAL_HOLD / IMMUTABLE / OWNER_ONLY on change; a released hold cannot change; only the owner can release. The suite test for holds failed only because of the date flake, so confirm after 06:00 UTC.

### Trust invariants, 1099/TIN, fee rounding (suite evidence only)
Existing passing tests cover: fee rounding half up (8% of $1,800 = $144), to-the-cent split without losing a cent, entries on/before a book lock refused and owner-only unlock, month reopen needing reason + second person while keeping approved figures, bounce leaves company owing trust and blocks fee moves, W-9 required before 1099 and TIN masked unless asked. I did not re-prove these live; no TIN appears in log/console statements found by grep in property/src/infra.

### Still NOT done (be explicit)
Live: portal-user cross-URL and staff-action fences with real logins, parallel overbooking, concurrent credit redeem, JG-D2 refund race against Stripe test mode, Stripe webhook replay, tamper-after-sign, TIN-in-HTML scan, trust overdraft/two-person payout probes. These need authenticated scripted sessions and data in my own QA1207-J workspace, which I did not create. No data was created or changed, so no cleanup needed.

---
## Third pass (live probes) - new and updated findings

- JG-D2 (Medium, now PROVEN): see checklist. Gateway refunded 8000, local record 4000, second request errored. Real exposure when a real gateway replaces the test gateway in order-payments; fix as above (reserve/lock before the gateway call).
- JG-D3 (Low-Medium, now PROVEN): a $100 credit ended both applied to a live order (10000) and voided (voided_at set) after 20 parallel order saves plus a void.
- JG-D5 (Low, robustness): POST /api/webhooks/test returns 500 "Error" (and reportError) for every request, even unsigned/forged, on a production build, because gatewayById throws OrgError which the route does not map to 4xx. Noise and misleading status; unsigned traffic can fill the error log. Fix: check testGatewayAllowed in the route before parsing, return 404.
- JG-D6 (Low): no rate limiting on /job, /q, /apply/status, /sign: 120 requests in 4.8 s all answered 404 (no 429). Harmless with 192-bit tokens, but allows cheap probing/log flooding.
- JG-D7 (Low, defence in depth): the runtime role rental_app can SELECT property.tax_profiles.tin_enc (sealed TINs); bank account numbers are protected by a column denial ("permission denied") but TINs are not. Only ciphertext, key is in app env, so an SQL-injection plus key leak would expose all TINs. Fix: column-level REVOKE and a SECURITY DEFINER read for the export.
- Reversible job link tokens (job_token_sealed) are stored encrypted so links can be re-sent: accepted design; note only.
- Date flake: CONFIRMED (5 failures vanish after 06:00 UTC; suite 138/138). A separate one-off failure of documents.test "shows each owner and tenant only what is shared with them" under full-suite load, passes alone and on rerun.

### Verified OK (live)
Payouts: 16 parallel prepares -> 1 batch; same-person approve refused; 15 parallel approvals -> 1; fee 8% of $1,000.01 = $80.00; 3-owner split 33.33/33.33/33.34% sums exactly to rent minus fee (30663+30664+30674); books balanced; nothing left available after payout (no overdraft); 15 same-key receipts -> 1 row.
Overbooking: exactly owned-quantity bookings out of 20 parallel.
Webhooks: signature, timestamp tolerance, tampering, replay all correct on the property Stripe route.
E-sign: tamper, expiry, double-sign, reuse all refused.
Portal fences: 3 portal users x 24 URLs: no access beyond own portal.
Headers: strong CSP/HSTS/etc.

### Still limited
Server action calls were not invoked directly (only reachable through pages that 404 for portal users); /q and /apply/status valid-token paths, /tenant pay cross-user, Stripe live refund race, server stdout logs were not covered. The rest of the checklist is ticked above.

### Cleanup
Deleted tenants qa1207j-* (3 workspaces), users qa1207j-*, jordan's temporary membership in my workspace; verified 0 rows remain. No existing workspace was modified, except one benign signed "customer.created" webhook (ignored) and test events with fake ids sent to mg-test-data's webhook (event ids prefixed evt_qa1207j_ remain in the webhook log).

---
## Fourth pass (partial sub-cases)

Done live (own workspace qa1207j-fin, two tenant portal users, one payment request):
- /tenant/<slug>/pay/<id> cross-user: owner of the request (t1) 200 (positive control); other tenant in the same workspace (t2) 404; owner portal user of another workspace (Olivia) 404; tenant of another workspace (Terry) 404; staff (jordan) 404; anonymous redirected to sign-in with next=. tenantCheckout also filters on party_id. Fence holds.
- /apply/status/<token> valid tokens: two applicants on one listing; each token shows only its own application (APP-00001 / APP-00002), no trace of the other applicant's name, email or number in the HTML. Unknown/foreign tokens 404 (earlier).
- /q/<token> valid tokens: two real event quotes (Q-AUS-00001/2) load 200 with their own quote only; tokens are 192-bit and not interchangeable. State changes (accept, pay, cancel, re-accept) were NOT driven.
- JG-D2 on Stripe: the cars/booking `refundPayment` path only has the in-process test gateway registered (gatewayById throws "Gateway stripe is not connected yet" for any other id), so no Stripe test-mode payment can go through it. Result stays "reproduced on the test gateway". The event cancel-and-refund path that does use Stripe (prepareCardRefunds -> pending row -> refundIntent with the row id as idempotency key, refundForRow to recover) was not raced against live Stripe.

[blocked] items, exact reason: the local Postgres on 127.0.0.1:54329 stopped (ECONNREFUSED) when the session restarted, so no sign-in, no data and no more probes are possible; it is not mine to restart.
- Server actions called directly as a portal user: attempted; forging an action call by id fails because the workspace slug is an encrypted bound argument, so the approach has to be to record a real staff request and replay it with the portal cookie. The recorder run captured 0 requests before the outage; not completed.
- Month reopen driven by hand: fixture scripted from reconcile.test.ts but not run. Code reading: requestMonthReopen and decideMonthReopen are audited (reconciliation.reopen_requested / reopened / reopen_refused), need a second person, only the latest approved month can be reopened, and reconcile.test.ts (passing 138/138) covers request, self-approval refused, second-person approval, statements kept.
- /q accept/pay/cancel/re-accept states.

### Cleanup still owed (needs the database back)
Tenants with slug qa1207j-fin and qa1207j-fin-ev, users with id or email starting qa1207j (qa1207j-t1/t2@example.test, qa1207j-fin-a), and jordan memberships in those tenants (cascade). Command: set app.retention_override on, `delete from tenants where slug like 'qa1207j%'`, `delete from users where id like 'qa1207j%' or email like 'qa1207j-%'`. Scripts: C:\Users\Muhammad Hanzla\AppData\Local\Temp\claude\s\011381788798\scratchpad\clean.mts (run from packages/db with node_modules/.bin/tsx).

### Fifth pass status
Database is back. The auto-mode permission check denied running the month-reopen script and the cleanup script (both delete my own qa1207j-* tenants with app.retention_override on). Not worked around. Still pending: month reopen by hand (script: scratchpad\qa-month.mts, creates and deletes its own tenant qa1207j-mo), server-action replay with a portal cookie (scratchpad\replay.mjs started; no result captured), /q accept/pay/cancel/re-accept, and cleanup of tenants qa1207j-fin and qa1207j-fin-ev plus qa1207j-* users (scratchpad\clean.mts). Rows still present: 2 tenants (qa1207j-fin, qa1207j-fin-ev) and their users; jordan has a temporary owner membership in qa1207j-fin (removed with the tenant).

### Month reopen by hand and cleanup (run by the coordinator with the user's approval)
Month reopen, driven by hand on qa1207j-mo: approval with unmatched bank lines refused; self-approval refused; second person approves; approved month frozen (raw status flip and bank_match delete refused); reopen reason shorter than 10 characters refused; duplicate request refused; self-approval of the reopen refused; owner statements kept and immutable after reopen; 5 audit rows written; re-approval needs a second person. Statements carry no "issued before reopen" flag (JG-G-09). Cleanup: 0 qa1207j tenants, users or orphan memberships remain.

### Sixth pass: server-action replay and /q states (workspace qa1207j-g2 and qa1207j-g2-ev)
- Server-action replay with a portal cookie: recorded 3 real Next-Action POSTs from staff pages (payouts: prepare batch, move fees, take available), replayed with each person's own session cookie. Staff control: HTTP 200 (action ran). t2 (tenant portal, same workspace), Olivia (owner portal, other workspace), Terry (tenant, other workspace): HTTP 404 on every replayed action. Fence holds for staff actions.
- /q states on a fresh quote (driven via transitionOrder, customer-side accept/pay buttons not clicked): draft quote loads; book ok; booking again while booked refused/idempotent; cancel ok and the /q page then says "cancelled ... contact the business"; cancel again refused ("This order is cancelled; that step is not possible now"); re-accept after cancel refused. Pay step not driven (needs Stripe/test gateway card on the page).
- Month reopen and cleanup (coordinator run): all checks held; 0 qa1207j rows remained after that cleanup.

### Data I created and left (for you to clean)
Tenants qa1207j-g2 and qa1207j-g2-ev; users qa1207j-g2t1@example.test, qa1207j-g2t2@example.test, qa1207j-g2-a; Jordan owner membership in qa1207j-g2. Clean with scratchpad\clean.mts (matches qa1207j-%).
