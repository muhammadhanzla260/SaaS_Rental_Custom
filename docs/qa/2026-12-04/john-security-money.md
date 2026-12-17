# John Gonzalez: security and money integrity audit, 4 Dec 2026

Scope: origin/main 436c0aa (PR #10 payments release 1 and 2, Stripe webhooks, gift cards, promises, crew collect, card-fee refund choice, QuickBooks Online, migrations 0064-0068; PR #11 cars back on). Live site https://app.renthatch.org (production, no real money). No code was changed, nothing was pushed, nothing was written to the live database with SQL. The live database was only read with SELECT inside read-only transactions, to read the sign-up code hash for my own two test logins and to check results.

I read the new code from a `git archive` of origin/main (the working tree in ~/Rental_custom has someone else's uncommitted activity-log work, which I did not touch). Tests ran against a throwaway database `rental_john` on the local Postgres (dropped at the end), never the live database.

## 1. Summary

| Severity | Count |
|---|---|
| Critical | 0 |
| High | 0 |
| Medium | 7 |
| Low | 9 |
| Info | 4 |

No way to take money, read another business's data, or move money across businesses was found. The money core is sound: two businesses cannot see each other, gift cards and credits cannot be double-spent under parallel load, cancel and refund races pay out once, crew collect cannot over-collect, webhook and OAuth gates held. The real problems sit at the edges: the QuickBooks sync (duplicates and stalls), a refunded card payment that can be booked again, a report and invoice screens that disagree with the ledger after refunds, and an accountant role that can do more than its description says.

Top findings: JG-01 (refunded intent booked and counted as paid), JG-02 (QuickBooks duplicates), JG-03 (QuickBooks stall), JG-05 (Payment Breakdown understated by gift-card refunds), JG-06 (cancelled and refunded orders keep open or paid invoices), JG-07 (accountant can cancel orders and mint credit), JG-04 (QuickBooks Payment method pushed twice).

Not testable live without real money: every Stripe path (Connect, card payment, refund, webhooks with a valid signature) and QuickBooks. Production has no Stripe platform keys, no Stripe Connect webhook secret, no QuickBooks keys and no test-gateway webhook secret (all answer "not configured", see section 5). Those paths were proved with the real code and a real (local) database plus a fake Stripe and a fake QuickBooks, which is stated on each finding.

## 2. Automated checks (local, throwaway database)

| Check | Result |
|---|---|
| Type check (tsc --noEmit): core, kernel, payments, messaging, cars, web, worker, db | all clean |
| packages/core vitest | 150/150 |
| packages/kernel vitest | 24/24 |
| packages/payments vitest | 30/30 (5 files) |
| packages/messaging vitest | 12/12 |
| packages/verticals/cars vitest | 139/139 (19 files) |
| packages/db vitest | 149/149 (15 files), run twice |
| apps/web, apps/worker | no test scripts |
| db check:policies | OK: 80 tables have row-level security and a policy (10 reviewed exemptions) |
| db lint:migrations | OK: 69 migrations, journal in order |
| lint-boundaries | OK |
| `pnpm audit --prod` | 6 findings: 1 critical, 3 high, 2 moderate. All the critical and high ones are transitive packages of the Astro marketing site (apps/site): cross-spawn (Windows batch files only), ws, zod in @astrojs/sitemap. The two moderates are esbuild's dev server (via drizzle-kit, dev only) and Astro's image endpoint (apps/site). Nothing here runs in apps/web at request time. See JG-19. |

A first run of the cars suite had 5 failures ("untranslatable character" on an arrow in an approvals row). Cause: my scratch database had been created in Windows-1252; recreated as UTF-8 (as local-postgres.ts does for `rental`) and all 139 passed. Not a code defect, but a developer trap (JG-20).

## 3. Findings

### JG-01  Medium  money/integrity  A refunded card payment can later be booked and counted as paid
File: packages/payments/src/flows.ts, `finishCardPayment` (about line 165-190), `bookOrRefund` (line 45-58), `settleIntent`, `reconcileStripe`.
What: when the stock is gone at the moment the customer pays, `bookOrRefund` refunds the whole intent and tells the customer "refunded in full". Stripe keeps that PaymentIntent in status `succeeded`, and nothing is written locally (no payment, no tombstone). The 15-minute `reconcileStripe` job (and any Stripe webhook retry) then finds a `succeeded` intent with no local payment and runs `settleIntent -> finishCardPayment` again. If the unit has since become free (another booking cancelled) the order is booked and the full payment is recorded, although the money was already refunded.
Proof (local, real database, fake Stripe at the HTTP layer): deposit intent for $132.00 on an order whose only unit was taken. Result 1: `ok:false "Your card was refunded in full"`, order draft, paid 0, 1 refund call to Stripe. Then the other booking was cancelled and `settleIntent` ran for the same intent. Result 2: `ok:true, booked:true`, order **booked**, **paid=13200, payments=1**, still only 1 refund call. The customer holds a booking for free and the books say the deposit is in.
Impact: lost deposit or full payment, a confirmed booking, and the event-day auto-charge only collects total minus the phantom deposit. Needs a stock conflict plus the unit freeing up within 72 hours, but the second step is automatic.
Fix: read the intent's refund state (`latest_charge.refunded` / `amount_refunded`) in `readIntent` and refuse to settle refunded intents; or record the refused payment plus its refund so `findGatewayPayment` is true next time.

### JG-02  Medium  money  QuickBooks sync has no mutual exclusion: duplicate invoices, payments and customers
File: packages/payments/src/quickbooks.ts `syncQuickBooks`; apps/web/src/server/actions/accounting.ts `syncQuickbooksNowAction`; apps/worker/src/index.ts job `sync_accounting`.
What: the worker job is claimed per workspace, but the "Sync now" button runs `syncQuickBooks` directly, with no lease or lock. Each pass reads the links first and writes a link only after QuickBooks has answered, so two overlapping passes both create everything. QuickBooks requests carry no `requestid` either, so a crash or timeout between create and `saveLink` also duplicates on the next pass.
Proof (local, fake QuickBooks with 40 ms latency, one booked order with one payment): three concurrent `syncQuickBooks` calls created **3 invoices, 3 payments, 3 customers, 17 items** (should be 1, 1, 1, 6). A fourth sequential pass was then "Everything is up to date".
Impact: the owner's books show every sale twice (a double click on "Sync now", or a click during the 10-minute cron). Duplicate payments applied to duplicate invoices are painful to unwind.
Fix: take a per-workspace advisory lock or a "sync running" lease in `syncQuickBooks`; send QuickBooks `requestid` (idempotency) on every create; `saveLink` before the next step where possible.

### JG-03  Medium  robustness/money  QuickBooks payments and refunds that cannot be linked are re-read forever and can block the queue
File: packages/db/src/services/accounting.ts `paymentsToSync`, `refundsToSync`; quickbooks.ts payment/refund loops (`if (!inv) { out.skipped++; continue; }`, `if (!custLink) ...skipped`).
What: a payment whose order has no invoice link (the order was created before the sync start date, or its invoice failed) is "skipped" but no link is stored, so the same row is selected first (oldest first, limit 50) on every pass.
Proof (local, fake QuickBooks, batch limit 2): two orders created before the start date received payments today. Pass 1: 2 sent, 1 skipped; passes 2 and 3: "Everything is up to date", `skipped=3`, and the two payments (Q-AUS-00001 $50, Q-AUS-00002 $50) were never sent. With the default limit of 50, fifty such rows hold the first 50 slots and every newer payment is starved while the owner reads "Everything is up to date".
Fix: store a "skipped (no invoice)" link like the gift-card case does, or filter `paymentsToSync` to orders that have an invoice link; surface "N payments waiting" instead of "up to date".

### JG-04  Medium (needs a product answer)  money  "QuickBooks Payment" method is sent to QuickBooks as a second payment
File: quickbooks.ts payment loop and `METHOD_NAMES`; migration 0068 adds the method for FreedomFun's workflow ("paid through a QuickBooks invoice").
What: `paymentsToSync` has no filter on method, so a payment staff record as "QuickBooks Payment" (the customer already paid through QuickBooks' own pay link) is created again in QuickBooks, applied to the invoice that Rent Hatch created.
Evidence: by inspection (no live QuickBooks). If the intended meaning is "already in QuickBooks", these rows should be marked skipped, as gift cards without an account are.
Fix: skip method `quickbooks` in the sync (store a link with remote id `skipped`) or ask the owner.

### JG-05  Medium  money/reporting  Payment Breakdown "Net" is understated by every gift-card refund
File: packages/db/src/services/reports.ts `payment_breakdown` (about lines 143-170).
What: gift-card payments are correctly left out of "new money" (the money came in when the card was sold), but refunds that went back onto a gift card are subtracted in full (`Refunds` row, `Refunded`, `Net`). Nothing left the till when a card balance was restored.
Proof (live, my org A, this month, CSV export): cash 323.00 received, gift cards sold 70.00, refunds -218.25 (includes RF-0004, $50.00, method gift_card), total shown **174.75**. Cash refunds were 168.25, so the cash-and-card-sale net is 323.00 + 70.00 - 168.25 = **224.75**. Off by exactly the $50.00 gift-card refund.
Fix: leave refunds with method `gift_card` out of the outflow (or list them as "returned to gift cards, not paid out").

### JG-06  Medium  integrity  Cancelling with a full refund leaves the invoice open or paid
File: packages/db/src/services/money.ts `syncInvoices` (the not-booked branch: `inv.status !== 'void' && inv.paidCents === 0` is false when the invoice still shows the old paid amount), cancelOrder in orders.ts.
Proof (live, org A, DB read-back):
- Q-QAA-00006: order cancelled, order paid 0, refunded $60.00 -> invoice **open**, amount $108.25, paid $60.00.
- Q-QAA-00011: cancelled, refunded $25.00 -> invoice open, paid $25.00.
- Q-QAA-00008: cancelled, refunded $108.25 -> invoice **paid** $108.25.
The Invoices screen "Outstanding" figure is built from status open/overdue: $313.25 outstanding, of which **$131.50 belongs to cancelled orders**. Those open invoices also age into "overdue".
Impact: wrong receivables, wrong dunning view, and the QuickBooks sync later tries to void an invoice that has a linked payment (cancelled with paid 0 -> `qbo.void`), which QuickBooks refuses; it is retried every pass.
Fix: on cancel, set the invoice to void (or paid = amount actually kept) whenever the order's paid amount is 0, regardless of the old paid value.

### JG-07  Medium  security/authorization  Accountant can cancel orders, email the customer and mint unlimited credit
File: apps/web/src/server/actions/commerce.ts `cancelOrderAction` (permission `payments.refund` when outcome is not "none"), `createCreditAction`, `resolveOverpaymentAction`, `issueGiftCardAction`; packages/core/src/permissions.ts (accountant: "Invoices, payments, refunds and reports. Read-only orders.").
Proof (live, org A, my accountant user): cancelled a booked order (Q-QAA-00011) with a $25.00 refund **plus a $500.00 goodwill credit** (GW-0001, no cap beyond $1,000,000, no second person, no password step-up). The same user can issue free gift cards (JG-05 of 2 Dec only blocks `sales`). Sales was correctly refused. The cars side asks for a fresh password (step-up) before refunds; the event side asks for nothing.
Impact: a bookkeeper (or a stolen accountant login) changes order status, releases stock, emails the customer and creates spendable credit. Credit is value: it pays orders later.
Fix: require `orders.create` (or a new `orders.cancel`) to cancel, cap credits and goodwill per role or send above-limit ones through approvals, and apply the same step-up on event refunds.

### JG-08  Low  money  A fee-only refund made in the Stripe dashboard reopens a balance
File: packages/db/src/services/money.ts `recordGatewayRefund`, stripe-events.ts `charge.refunded`.
Proof (local real database, signed-event handling): payment $100.00 plus $3.00 card fee; a $3.00 refund made in Stripe: order paid went 10000 -> **9700**, invoice paid -> open 9700/10000. The refund is applied to the order amount first, only the excess over the order amount is treated as fee.
Impact: the customer is shown $3.00 owing and, with a saved card and auto-charge on, can be charged it on the event day.
Fix: when a refund is smaller than the card fee, treat it as fee; or compare against the payment's recorded `fee_cents`.

### JG-09  Low  integrity  Refund "back on the gift card" can land on a card that has expired or been voided
File: packages/db/src/services/gift-cards.ts `restoreGiftCardTx`.
Evidence: by inspection. The balance is restored whatever the card's state; staff see "back on the gift card". The customer cannot use it, and staff cannot choose cash because gift-card payments are forced back onto the card.
Fix: warn staff, or allow a wallet credit or cash for expired and voided cards.

### JG-10  Low  security  CARS_ENABLED=false does not stop an existing events business from adding car rental
File: apps/web/src/server/actions/onboarding.ts `chooseRentalTypeAction` (and `carQuickStartAction`): no `carsEnabled()` check. Only the sign-up schemas, `/book/[tenant]` and `online-booking.ts` read the switch.
Evidence: by inspection (production has cars on, so the switch could not be flipped to prove it). The brief says the switch means "no new car rental business can be created".
Fix: gate both actions (and `startCarRental`) on `carsEnabled()`.

### JG-11  Low  robustness  QuickBooks OAuth state is signed with the key "x" if both secrets are missing
File: quickbooks.ts `stateKey` (`... || 'x'`). The Stripe Connect version throws instead. In production BETTER_AUTH_SECRET is set, so this is a misconfiguration trap: anyone could then forge a state. Fix: throw like connect.ts.

### JG-12  Low  money  No amount-versus-due check when a card payment is recorded
Files: flows.ts `finishCardPayment` (customer), `settleStaffCard` (staff).
`startCardPayment` and `checkStaffCard` check the amount, but the intent is trusted when it comes back. Two tabs (a deposit intent and a pay-in-full intent) or two staff intents can both succeed and the order is overpaid; staff must then run "resolve overpayment". Fix: check the due amount again in the transaction in `recordGatewayPayment`, or flag the order.

### JG-13  Low  robustness  A refund event that arrives before its payment is marked processed and lost until the reconcile job
Proof (local): `charge.refunded` for a payment not recorded yet -> result "no new refunds", event stored as processed, Stripe will not resend; the later payment shows paid 10000 until the 15-minute reconcile re-reads Stripe (within 72 hours). Fix: return 500 (not processed) when the payment is unknown but the refund is real, or log "payment not found".

### JG-14  Low  integrity  A pending card refund is reused even if the new request asks for another amount
File: orders.ts `prepareCardRefunds` (`if (open.length) return rows`). After a failed cancel the retry with a different refund amount reuses the old pending rows, and `cancelOrder` then rejects ("card refunds are more than the refund amount") until the hour-old row is settled by the reconciler. By inspection.

### JG-15  Low  security  Cars "instant" online booking confirms with no payment or deposit
File: packages/verticals/cars/src/infra/online.ts. Anonymous visitors (10 bookings per address per hour) can hold or confirm cars in instant branches with no card, and the limit is per address. An attacker with many addresses can block a fleet. Fix: require a deposit or a verified phone/email for instant mode. By inspection.

### JG-16  Low  money  Staff payments have no duplicate protection unless the screen sends a key
Proof (live): 10 parallel `recordPaymentAction` calls with the same `requestKey` made 1 payment (correct); 10 without a key made 10 payments. Overpayment up to $1,000,000 is accepted by design and a draft order accepts payments. Cars use idempotency keys throughout. Make the key mandatory.

### JG-17  Info  Payment numbers are not unique
Every payment of an order is numbered with the order's number (live: four payments all "Q-QAA-00010"), also in receipts and QuickBooks `PaymentRefNum`. Refunds are unique (RF-nnnn). Accountants cannot cite one receipt. Choose a per-payment suffix.

### JG-18  Info  Secrets are encrypted but not bound to their row
`encryptSecret` supports an AAD context but no caller passes one, so a ciphertext copied between rows (needs database write access) would decrypt. Format v2 with key id and AES-256-GCM random IV is good. Keys, tokens and webhook secrets are never returned to the browser: `getIntegrations` returns `hasSecret` flags only; QuickBooks tokens are decrypted only on the server.

### JG-19  Info  Dependency audit
See section 2. Fix: update zod/ws/cross-spawn/astro in apps/site; esbuild via drizzle-kit is dev only.

### JG-20  Info  Developer trap
Cars tests need a UTF-8 database; on a Windows-1252 database 5 tests fail with error 22P05 for the "→" in approvals text.

## 4. Money-integrity section: reconciliation results (live, my two test businesses)

Method: read-only SQL on my own rows after the test runs (table below), per order `orders.paid_cents` against `sum(received payments) - sum(refunds done, pending, owed) - overpayment moved to wallet`.

| Check | Result |
|---|---|
| Orders: paid_cents = payments - refunds - overpay wallet | 11 of 11 orders reconciled (A: 10, B: 1) at the time of the check (a further 7 orders were created afterwards by the race tests, see below) |
| Gift cards: balance = initial - redeemed + restored | all cards consistent. Card GC-BBU7-RD24 ($50): redeemed on one order, refunded back, balance 5000 again |
| Credits | 1 wallet credit applied to exactly 1 of 5 parallel orders (credit_applications total 5000 of 5000) |
| Invoices vs orders | **mismatch after refund-cancel** (JG-06): Q-QAA-00006 open 108.25/paid 60.00, Q-QAA-00011 open/paid 25.00, Q-QAA-00008 paid 108.25, all with order paid 0 and refunds equal to what was paid. $131.50 of the $313.25 "Outstanding" is on cancelled orders |
| Payment Breakdown report vs ledger | **mismatch** (JG-05): 174.75 shown vs 224.75 from the ledger; all other lines (cash 323.00, gift cards sold 70.00, refunds 218.25) match the database |
| Payments report, Receivables report, Gift Cards report | spot-checked against the database and agree (receivables list only booked orders: 107.25 + 7.25 + 67.25 = 181.75) |
| Rounding | order $100.00 plus 8.25 percent tax = 10825 cents, deposit 30 percent = 3248 cents; $0.004 is refused ("Enter the amount received"); 10.005 for crew is refused ("Use dollars and cents"); card fee uses `Math.round(cents x percent / 100)` and was reviewed, not run live (no Stripe) |

Concurrency proofs on live (my org A only, 8 to 16 parallel requests each):
- 10 parallel staff payments, same `requestKey`: 1 payment recorded (paid +2000). Without key: 10 payments (JG-16).
- 16 parallel redemptions of one $50 gift card over 4 orders (4 each): 1 success, 15 "no balance", card balance 0, payment total 5000, redemptions 5000.
- 2 cards x 4 calls on one order: card 1 used 100.00, card 2 used 8.25, order paid exactly 10825 (no overpay).
- 8 parallel cancels with refund on one booked order: 1 success, 1 refund row RF-0001 of $60.00, 7 refused ("more than was paid" or "already cancelled"), paid 0.
- 7 parallel "resolve overpayment" calls (3 refund, 3 wallet, 1 keep) on a $11.75 overpayment: exactly one wallet credit of $11.75 was created, paid set to total, no refund row and no second credit.
- 6 parallel crew collects of $40 against $107.25 due: exactly 2 recorded; 5 parallel with one request key: one payment; coach on an unassigned order: "This order is not assigned to you"; coach calling the staff record-payment action: refused.
- 5 parallel orders each applying the same $50 wallet credit: 1 applied, 4 "no longer available".
- Cancel with refund on an order paid by gift card: refund row method `gift_card`, card balance restored (the 2 Dec JG-02 fix holds).

Stripe webhook behaviour (local, real code and database; signing helpers from the Stripe SDK; existing suite also 30/30):
- Replay of the same event id: first "1 refund(s) recorded", second "already processed".
- Three concurrent events carrying the same refund id: 1 recorded, 2 "no new refunds".
- Out of order (refund before payment): lost until reconcile (JG-13). Refund larger than the payment: clamped to the payment, order paid 0, no negative paid (the 2 Dec JG-01 fix holds).
- Forged signature, wrong signing secret, old timestamp: rejected with 400 (library check, plus the existing tests); wrong account: events apply only to the tenant owning the token or Connect account id and `payment_intent.succeeded` also requires the intent's own `tenant_id` metadata.

## 5. Security checks that passed (live unless stated)

- Tenant isolation, action layer, live: from org A's session, 20 calls against org B's order, invoice, customer, gift-card code and slug (record payment, quote link, redeem, check, cancel, resolve overpayment, create credit, record invoice payment, email invoice, auto-charge, order money, staff card start, update order, order for a B customer, order in a B location) all answered "not found" or a 404 page. Org B's rows were identical before and after (paid 100, version 3, gift card balance 2000, no credits). B's session against A's slug: 404.
- Tenant isolation, database layer, local: with the app role `rental_app`, no tenant context sees 0 rows of 18 money tables; with A's context there are 0 foreign rows; cross-tenant UPDATE and DELETE touch 0 rows; INSERT for another tenant is blocked by policy; the two SECURITY DEFINER lookups return only tenant_id and account_id. `check:policies` passes for all 80 tables.
- Roles on every money endpoint, live (owner, sales, accountant, viewer, manager, coach, probed with invalid arguments so the permission check answers first). Record payment, tip, redeem, issue card, staff card: owner/manager/sales/accountant; viewer and coach refused. Refund, credit, void gift card, overpayment refund or wallet: owner/manager/accountant; sales refused. Free gift card: sales refused ("can sell but not give away"), accountant and manager allowed. Payment settings, Connect, QuickBooks: owner only (manager, accountant, sales refused). Coach: only the coach-portal collect, on assigned orders. Sales cannot cancel with money. JG-07 shows the accountant exception.
- Customer links: 192-bit random token (24 random bytes), stored hashed and encrypted; unknown links answered from a one-minute negative cache. Quote actions need the signature before paying, promising or redeeming. Gift-card guessing on the quote page: 10 tries, then "Too many tries" for 60 minutes, still blocked with spoofed `x-forwarded-for`, `x-real-ip` and `x-rh-client-ip` headers (Vercel overwrites them). Wrong or disabled payment options for a promise are refused; promise amount is computed from the order, not the client.
- Amount tampering, live: negative, zero, 0.004, NaN, text, 1e7, negative tip, unknown method, bad request key: all refused; `[5]` and "5e0" coerce to 5 (harmless). Gift cards: 0.005, 10000.01, -5, text, past date, bad payer all refused; "1,000" and "12.50" accepted correctly. Crew collect: negative, zero, fractions, over-due, text all refused.
- OAuth, live and code: Stripe Connect and QuickBooks callbacks answer 307 to `/` on a bad or missing state and never call the provider; POST gives 405. State is an HMAC (timing-safe compare, 10 minutes, bound to tenant, user and slug, nonce stored once, signed-in user must still have settings access). Not exercised with a real provider (not configured here).
- Webhook endpoints, live: Connect webhook 503 "not configured", unknown per-account token 404, the test-gateway webhook 503, unknown provider 404; GET 405. Size limits 256 KB and 64 KB (code).
- Two-step verification is required for owner and admin before any staff page (redirect to security setup on first use); sign-up cannot be done through the raw auth route (404 on `/api/auth/sign-up/email`).
- Logs: structured logger scrubs secrets and identifiers; no card numbers reach the server (Stripe Payment Element); audit rows store brand and last 4 only.
- CSV export neutralises formulas (`csvCell`); the files route needs membership for private files and refuses KYC files.
- Secrets: API keys, webhook secrets and QuickBooks tokens are AES-256-GCM encrypted (key id and random IV), never returned to pages (see JG-18).

## 6. Proved live versus only in code

Proved live (my own two businesses): payment tampering, gift-card, credit and cancel and overpayment and crew-collect races, cross-tenant action probes, role matrix, customer-link throttle and spoofing, webhook and OAuth gate responses, reconciliation of orders, gift cards, invoices and reports (JG-05, JG-06, JG-07, JG-16, JG-17).

Proved locally with the real code and a real local database: JG-01 (fake Stripe at the HTTP layer), JG-02 and JG-03 (fake QuickBooks), JG-08 and JG-13 (signed events), RLS at the database role level, all automated suites.

By inspection only: JG-04, JG-09, JG-10, JG-11, JG-12, JG-14, JG-15, JG-18, card-fee arithmetic (`cardFeeCents`), the Stripe `refundToCards` fee-refund path (reviewed: the fee goes back only when a refund covers the whole payment, once per refund row with an idempotency key, so refunding the fee twice is not possible), car-side gateway payments (refund races and the test gateway; cars suite 139/139 only; the test gateway is refused in production unless PAYMENTS_TEST_MODE=1).

## 7. Not checked

Any real Stripe (Connect OAuth, intents, refunds, valid-signature webhooks), QuickBooks OAuth and API, the order-builder UI and product form (multipart server actions were not driven; orders used custom lines, so no product stock was involved), live car reservations and money (no car business was created; cars vertical isolation relied on policies and the cars suite), email delivery, load or DoS, browser XSS, session handling beyond what the roles test needed. Production scanners were not used.

I also attempted one unauthenticated request to the public page of the existing Freedom Fun business while checking the car-booking switch; the harness blocked it before it left my machine, so nothing was sent. No other request touched that business.

## 8. Cleanup

Everything created lives in two businesses and 7 logins (full list in manifest-john.json): qa1204-john-a (owner plus sales, accountant, coach, viewer and manager users) and qa1204-john-b (owner), 18 orders, 27 payments, 5 refunds, 3 credits, 16 gift cards, 2 customers, 7 invoices. Per instructions nothing was deleted on live; central cleanup should delete the two tenants (cascades) and the users. My local scratch database `rental_john` was dropped, the local read-only clone `~/john-src` removed. The probe scripts and test cookies sit in ~/john-scratch (outside the repo). I did not touch git state.

---

# Functional gaps (for Anna)

Added 4 Dec 2026 after Anna lost her browser. Same rules as above: live site, only my own businesses (qa1204-john-a events, qa1204-john-b events, qa1204-john-c cars, all prefixed QA1204-JOHN), no real money, no deletes, at most 16 parallel requests, SELECT-only on the live database. I drove the product and car screens in a real headless Chrome and everything else through the app's own server actions. New items are in manifest-john.json (third business, a product, a vehicle, 3 car bookings, one archived product, and a note that automations were switched on in org A and the car deposit method set to "none" in org C).

Counts for this section (JG-21 to JG-38): High 1, Medium 5, Low 9, Info 2 (JG-33 is not used).

## Results at a glance

| # | Topic | Result |
|---|---|---|
| 1 | Last unit of stock | OK. 4 parallel booking calls on 2 orders for the only unit: exactly 1 booked, the other refused. Overlaps and back-to-back slots refused (cleanup buffer works). |
| 2 | Archive or delete a product on a booked order | Archive works; the booked order keeps its lines and totals. There is no delete. See JG-28. |
| 3 | Edit after partial payment | OK to the cent (table below). One oddity: JG-29. |
| 4 | Two tabs, same balance; expired or cancelled link | Staff side: both payments accepted, order overpaid (JG-27). Customer promise side OK. Cancelled and unknown links: friendly page but actions fail with a generic error (JG-23). Expired quote link not testable live (shortest validity is 1 day). |
| 5 | Emails | Queued receipts have correct amounts, balance and links. Findings JG-24, JG-25, JG-26, JG-37. |
| 6 | Accountant | JG-32. Server refuses every catalog and customer write. |
| 7 | Car rental flow | Works end to end except the deposit (JG-21) and time zone (JG-22). |
| 8 | AM-05, AM-09, server-side amount checks | AM-05 confirmed (JG-30), AM-09 confirmed (JG-31). Zero, negative and non-numbers refused server-side; overpay and payment on a draft order accepted (JG-27). |

## 1. Last unit of stock (events, org A, product "QA1204-JOHN-Last Unit Castle", owned = 1)

Orders were saved as drafts (a quote holds nothing) and then booked in parallel with a $5 manual payment, which is the real booking path.

| Attempt | Result |
|---|---|
| Q-QAA-00018 and Q-QAA-00019, same 14:00-18:00 slot, 4 booking calls in parallel | 1 booked (00019); the other refused: "1 of 1 already reserved for this time"; repeat calls on the booked one: "already booked" |
| Q-QAA-00020, 17:00-21:00 (overlaps the tail) | refused |
| 21:00-23:00 the same day (Q-QAA-00022), and the next day (Q-QAA-00021) | booked |
| 18:00-19:00, 18:30-19:30, 19:00-20:00, 20:30-21:30 | all refused (cleanup time before and after) |
| Edit a booked order to move it onto the taken slot | refused, order unchanged |

No double booking. The refused draft stays a draft with no payment taken.

## 3. Edit after a partial payment (org A, 8.25 percent tax, deposit 30 percent)

Order Q-QAA-00027, custom lines. Expected values were worked out by hand, not read from the app.

| Step | Expected | App (cents) |
|---|---|---|
| Draft: $100.00 + 3 x $33.33 | subtotal 199.99, tax 16.50, total 216.49, deposit 64.95 | total 21649, tax 1650, deposit 6495 |
| Book with $40.00 | paid 4000, invoice open 40.00 of 216.49 | same |
| Add 7 x $19.99 | subtotal 339.92, tax 28.04, total 367.96, deposit 110.39 | total 36796, tax 2804, deposit 11039, invoice 4000/36796 |
| Remove two lines (keep 99.99) | tax 8.25, total 108.24, deposit 32.47 | total 10824, tax 825, deposit 3247 |
| Shrink to $10.00 (below the $40.00 paid) | total 10.83, overpaid 29.17 | total 1083, overpaid 2917 reported, invoice "paid 1083/1083" |
| Tax overridden to 0 | total 10.00 | total 1000, deposit 300 |
| Catalog product, 10 percent discount before tax, $450.00 line | discount 45.00, tax 33.41, total 438.41 | 4500, 3341, 43841 |

Invoice amount, paid amount and due date followed the order every time. The overpayment after shrinking is reported and is handled by the resolve-overpayment action tested earlier.

## 4. Two tabs paying the same balance

- Balance $103.25 due. Two staff tabs each record $103.25 with their own request key: both recorded, order paid $211.50 of $108.25 (the order page shows the overpayment notice). The same request key in two tabs gives one payment (JG-16). See JG-27.
- Customer promises and staff payments cross correctly. A promise of $107.25 (cash) became $87.25 after a staff $20; after a staff $40 recorded in parallel with the customer choosing again, exactly one pending promise for the remaining $47.25 stood and the old one was marked replaced.
- Cancelled order, customer link: the page shows "cancelled / not valid" (200) but every action (promise, book, redeem gift card, pay, sign) answers a generic error with a reference. An unknown or malformed token does the same (JG-23).
- Expired quote link: the code blocks sign, pay and promise after the date (by inspection); I could not move time forward on live.

## 5. Emails (read from the message log, SELECT only)

Everything the app queued for org A: payment confirmations (partial and paid in full), cancellations, office alerts and change requests.
- Payment confirmation bodies have the right amount, method, remaining balance, event date and time (9:00 AM to 1:00 PM EST for 14:00 to 18:00 UTC) and working links (quote page, agreement PDF). The summary matches the order (for example $108.25, tax $8.25, deposit $32.48, payment history).
- JG-24: cancellation emails were skipped as "Automations are off" although the cancel screen's "notify customer" is on by default.
- JG-25: the cancellation email says "Refund of $70.00" for $30.00 returned onto a gift card plus $40.00 handed back in cash.
- JG-26: method shows as "Gift_card"; an empty mailto link appears when the business has no email.
- A gift card issued with a recipient email: no email is ever sent (there is no code path); the code must be passed on by hand.
- Office alerts ("payment promised", "change request") were skipped with "No alerts email set". New businesses start with no alerts address, so nobody is told about customer promises or change requests until one is set.

## 6. Accountant (qa1204-john-accountant-a)

Menu: Home, Action needed, Calendar, Orders, Customers, Products, Inventory, Invoices and payments, Gift cards, Reports. Home shows the full "Get ready to take bookings" checklist with Manage, Connect, Choose, Review and Add buttons; they go to settings pages that answer 404 for the accountant. Server side:
- Refused ("Your role cannot do this"): set setup item, product status, duplicate product, add unit, save customer, import customers.
- Product pages open; New product shows 4 editable inputs but no Save button. Nothing can be saved.
- Allowed, and worth reviewing: cancel an order with refund and goodwill credit, free gift cards, record payments, resolve overpayment (JG-07 above).
- Orders, Calendar and Action needed are read-only for it.

## 7. Car rental flow (org C, sign-up with Cars)

| Step | Result |
|---|---|
| Sign-up as Cars (US, Austin) | Business created, branch "Main branch, Austin", 20 US classes, USD, sales tax rate 0 (the US preset has none). Home checklist 1 of 8. |
| Add a car | Created through the fleet action: Mitsubishi Mirage QA1204J, Economy, 12,000 km. |
| Booking | Hold then confirm: R-AUS-00001, 3 days at $45 = $135.00, deposit $200. A second booking with only one car in the class: "No car left in this class for these dates." |
| Payment (cash) | Negative, text, 3 decimals, 1e3 refused ("Enter an amount like 450 or 450.50"); 0: "Enter an amount above zero"; $99,999 on a $135.00 booking: "Only USD 135.00 is left to pay". 4 parallel same key: 1 payment. 6 parallel distinct keys for the last $35: 1 recorded, 5 "already paid". Receipts RCT-000001 to 5. The car side never overpays. |
| Deposit | Fails (JG-21). |
| Agreement | Signed at the counter (typed name and signature). |
| Hand over | Needs agreement, deposit, car. Odometer 11,000 on a car that read 12,000: refused. Pick-up 50 days away: refused with no way to enter a reason in the screen (JG-35). A booking starting in 40 minutes: handed over with 6 photos, odometer 12,000, fuel 1/2; status "On rent". |
| Return | 350 km (unlimited) and fuel back 2/8 lower: $20.00 return charge on INV-000004; paid; booking "closed". |
| Refunds | Without a fresh password: refused. Wrong password: refused. 4 parallel $100 refunds on a $146.25 payment: 1 ok. Same key three times for $10: one refund. More than is left: refused. Payment ended "partially refunded 110.00". |
| Cancel a confirmed booking paid $90 | Credit note CN-000001; the page says "The customer has paid $90.00 more than they owe after the credit note; refund it below." Refunding $90 marked the payment refunded. Ledger balances to the cent (till 56.25 = 146.25 + 20.00 - 110.00 on R-AUS-00003). |
| Deposit release | Not testable live because of JG-21. |

DR-09 wording check (Robert): still present. The cars Settings > Payments screen reads "Pay on the quote page, save the card, charge the balance on event day", "Customers pay by card on the quote page", "Pay the driver on delivery... when the order arrives" and "What customers can choose at checkout". The business form still defaults the country to United Arab Emirates for a browser set to New York time, and the page says "Built for the UAE, Qatar and Oman" while offering United States. The quick start asks only "At the counter / Online card". See JG-36.

## 8. Anna's AM-05 and AM-09, and server-side amount checks

- AM-05 confirmed: 100.105 is recorded as $100.11 with no warning (JG-30).
- AM-09 confirmed: method "QuickBooks Payment" is accepted by the server with no QuickBooks connection (org A has none) (JG-31).
- The server refuses: 0, negative, text, NaN, 1e7 (over $1,000,000), negative tip, unknown method, malformed request key.
- The server accepts: overpay ($5,000.00 on a $108.25 order, paid became $5,001.00), payment on a draft order, and the array [5] as 5.

## New findings

### JG-21  High  functional/integrity  A security deposit cannot be taken on a car booking in production
File: packages/verticals/cars/src/infra/billing.ts `secureDeposit` (`const gw = gatewayById('test')` runs even for cash).
Proof (live, R-AUS-00001): the screen "Take deposit" then "Record cash deposit", and the action with method cash or card, answer "Card payments are not switched on yet. Take cash or a bank transfer for now." The message tells the user to do what they just did. The test gateway is refused in production unless PAYMENTS_TEST_MODE=1.
Impact: every car booking with a deposit (the US preset is $200, "card_hold") fails the hand-over checklist item "Deposit secured". Deposit release, keep and pay-from-deposit cannot be used either. Workarounds: set the deposit method to "none" (new bookings only; existing ones keep the locked $200) or a manager override at hand-over (not exercised).
Fix: look up the gateway only for card payments; record cash and bank-transfer deposits with the manual gateway.

### JG-22  Medium  functional  Car booking times are shown in the workspace time zone, not the branch
Proof (live): a pick-up stored as 15:00 UTC at a New York branch (10:00 local) shows as "9:00 AM" on the booking, hand-over and return pages. The workspace time zone is America/Chicago (sign-up ignored the New York device zone) and the branch is America/New_York. Events use the branch zone correctly (email "9:00 AM to 1:00 PM EST" for 14:00 to 18:00 UTC).
Impact: customers and counter staff see pick-up and "due back" an hour off for any branch outside the workspace zone.
Fix: format with the pick-up branch's zone; set the workspace zone from the device zone at sign-up.

### JG-23  Medium  robustness  Customer-link actions on a cancelled, unknown or malformed link return "Something went wrong" and log an error
File: apps/web/src/server/actions/quote.ts `safe` and `load`, apps/web/src/server/actions/run.ts. `load` throws an error marked `expected`, but `run()` (inside `safe`) catches every error that is not an OrgError first, so the friendly branch never runs.
Proof (live): on a cancelled order's link and on made-up tokens, every action (promise, book, redeem, pay, sign) returns "Something went wrong on our side. Please try again. Reference: XXXX-XXXX", and each call is reported as an error. The page itself shows the cancelled text but still shows the event address and contact name of a cancelled order to anyone with the link.
Impact: customers with an old link get a scary error, support gets references for nothing, and anyone can make error reports with garbage tokens (the alert gate de-duplicates for 5 minutes).
Fix: throw OrgError (or ActionError) in `load`.

### JG-24  Medium  functional  Cancellation (and refund) email silently not sent while "Automations" are off
Proof (live): five cancellations in org A each queued the customer email as "skipped: Automations are off", with the cancel screen's "notify customer" on by default. After switching automations on, the next cancellation queued normally. New businesses start with automations off and no alerts email.
Impact: the customer is never told about a refund and staff believe they were.
Fix: send staff-pressed notifications regardless of the automation switch (like receipts), or show "not sent: automations are off" on the cancel result.

### JG-25  Low  money wording  Cancellation email lumps a gift-card refund into "Refund of $70.00"
Proof: an order paid $40.00 cash plus $30.00 gift card, cancelled with a $70.00 refund, produced a $30.00 gift_card refund (balance restored) and a $40.00 cash refund; the email says "Refund of $70.00." with no breakdown. Fix: list each part.

### JG-26  Low  Receipt email cosmetics
The method shows as "Gift_card"; an empty mailto link is rendered when the business has no email address. Fix: label map; hide the link.

### JG-27  Medium  money  Staff manual payments are not capped: two tabs, or one typo, overpay
Proof (live): two tabs each recorded the full $103.25 balance with their own request keys: paid $211.50 of $108.25. $5,000.00 recorded on a $108.25 order. A payment is accepted on a draft (unbooked) order. The cars side does the opposite and is strict ("Only USD 35.00 is left to pay"; 6 parallel payments: 1 recorded).
Fix: cap staff payments at the amount due (with an explicit "record overpayment" choice), checked under the order lock as crew collect does.

### JG-28  Low  integrity  Archived products can still be added to new orders (server side)
Proof (live): after archiving "QA1204-JOHN-Last Unit Castle", saving a new order with it and duplicating a booked order both succeeded at full price. The order screen hides archived products, so only a crafted request or a duplicate gets there. Existing booked orders keep their lines. Fix: refuse archived product ids for new lines in `priceOrder`.

### JG-29  Low  functional  A discount silently applies $0 to custom (manual-price) lines
Proof (live): a 33.33 percent, $16.665 amount or 10 percent-after-tax discount on an order made only of custom lines is stored but applies $0 (discount_cents 0, total unchanged). The same discount on a catalog line applied correctly. Fix: apply it, or tell the user custom lines are not discounted.

### JG-30  Low  money  AM-05 confirmed: a half cent is rounded inconsistently and silently
Proof (live, record payment): 100.105 gives 10011, 33.335 gives 3334, 2.675 gives 268, 0.005 gives 1 cent, but 1.005 gives 100 and 0.145 gives 14 (floating-point Math.round(x*100)). A tip of 0.005 gives 1 cent. Gift cards and crew collect already refuse more than two decimals. Fix: refuse more than two decimals in the three payment schemas.

### JG-31  Medium (owner decision)  AM-09 confirmed: "QuickBooks Payment" is accepted with QuickBooks not connected
Proof (live): record payment with method quickbooks on org A (no accounting connection) succeeded. With QuickBooks connected it is also sent as a second payment (JG-04).

### JG-32  Low  UX/authorization  Accountant sees setup buttons that lead to 404 pages
See section 6. The server side is correctly closed; the dead ends are the finding. Fix: hide checklist items the role cannot act on.

### JG-34  Low  money presentation  Car quote shows a $200 deposit when the method is "none", and extras are charged by calendar day
Proof (live): with the deposit method "none", new bookings still print "Deposit $200.00" on the quote while the money panel says "This booking needs no deposit". A GPS extra on a 2-day-plus-1-hour rental was charged 3 days ($45.00) beside "Rental · 2 days" and an $11.25 late-return line. Fix: deposit zero for "none"; show the day rule.

### JG-35  Low  functional  No way to enter a reason for an early car hand-over in the screen
Proof (live): hand-over of a booking 50 days ahead returns "Not ready for hand-over: pick-up time (booked for ...)". The "Reason to hand over now" box only appears when checklist items are open; with the checklist complete there is no field, although the server accepts an override with a reason.

### JG-36  Low  wording  DR-09 still present (cars owners see event wording, UAE default)
See section 7. Fix as Robert wrote: per-vertical wording, the same presets in the car quick start, US country from a US browser zone.

### JG-37  Info  Live outgoing mail is real: .test addresses bounce
Every confirmation to the QA customer address was attempted over SMTP and bounced ("550 ... could not find"), staying "queued" with the error. Harmless here, but repeated bounces hurt the sender's reputation; use outbox mode for any further QA.

### JG-38  Info  Staff cannot resend a cancellation or refund notice
There is no resend for cancellation emails (only quotes and invoices); see JG-24.

## Cleanup note for this section

I created one more business (qa1204-john-c, cars) with a vehicle, 3 reservations, car payments, 1 archived product, about 25 more orders and about 40 more queued messages. Nothing was deleted. Automations are now ON in org A and the car deposit method is "none" in org C; delete the businesses rather than restoring settings.
