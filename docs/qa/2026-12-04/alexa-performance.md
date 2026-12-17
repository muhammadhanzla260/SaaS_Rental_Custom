# Performance QA - Alexa Collins - 2026-12-04

Scope: origin/main 436c0aa (PR #10 payments release 1, gift cards, Gift Cards report, Payment Breakdown, Stripe webhooks, QuickBooks sync job, migrations 0064-0068; PR #11 car rental back on).
Tests only. No code changed, nothing pushed, no git state changed in the shared repo (I used a separate worktree and removed it).

Two environments:
- **LIVE** (https://app.renthatch.org, Vercel + Neon): light measurement only, my own org `qa1204-alexa-events`, at most 5 concurrent users for 25 s. No stress, no webhook calls, no money.
- **LOCAL**: production build of 436c0aa (`next build` + `next start`, one process, port 3030) in a throwaway worktree, against my own throwaway Postgres 17 (port 54339, database `rental_alexa`, not `rental`/`rental_fix`). All load, stress and breaking-point work was done here.

## 1. Setup

Machine: Intel i5-10310U (4 cores / 8 threads), 15.8 GB, Windows 11. It was **shared** with other agents, Chrome and VS Code: machine CPU was 64-100% busy during almost every run, so absolute numbers are pessimistic and noisy; ratios and shapes are the reliable part. One Node process serves everything (as `next start` does); DB pool is the default 20.

Local env: `PAYMENTS_TEST_MODE=1`, `MFA_ENFORCE=warn`, `MESSAGING_DELIVERY=outbox`, `PLATFORM_SMTP_URL` empty, `CLIENT_IP_HEADER=x-test-ip` (so every request can pose as its own client; otherwise per-address rate limits would hide the app's own limits), fresh random secrets. QuickBooks/Intuit was **mocked** in-process (no network). Stripe: webhooks signed with a throwaway signing secret on a throwaway `payment_accounts` row; the Stripe API was never called.

Data volume (one workspace, `freedom-fun-demo` demo data plus bulk volume; rows are bulk-SQL clones of real service-created rows, all columns schema-consistent, `VACUUM ANALYZE` after):

| | small run | large run |
|---|---|---|
| orders | 3,015 | 22,015 |
| payments | 4,370 | 31,742 (about 35% card, 8% gift card) |
| gift cards | 1,369 | 10,168 |
| refunds | 165 | 1,175 |
| customers | 1,506 | 6,006 |
| invoices | 2,479 | 18,058 |

Orders spread from 700 days back to 300 days ahead (about 55% booked, 37% quotes among future ones, 6% cancelled among past ones). Database size about 110 MB. Bulk seeding is not the same as organic data (no per-order audit rows, versions or messages), so list pages that join those are probably a little lighter than reality.

Live setup: signed up through the real sign-up (events, US), read my own 6-digit code SELECT-only, switched on two-step verification (the app requires it for owners), ran onboarding, created 1 product, 1 customer, 1 draft order (330.00), 5 gift cards (paid_by free), redeemed 3 on the order (78.00 total). 3 payment emails were queued to the customer `.test` address and all have status `skipped` (nothing sent). Manifest: `docs/qa/2026-12-04/manifest-alexa.json`.

## 2. Page latency, one user, warm (LOCAL, p50 ms, n=20 after 3 warm-ups)

| page | 3k orders | 22k orders | p95 at 22k | size |
|---|---|---|---|---|
| Home | 55 | 91 | 151 | 64 KB |
| Orders (upcoming) | 89 | 106 | 135 | 137 KB |
| Orders (all) | 146 | 81 | 127 | 125 KB |
| Orders (all, page 50) | 145 | 319 | 755 | 126 KB |
| Orders (search "Alexa77") | 118 | 161 | 229 | 135 KB |
| Customers | 64 | 129 | 157 | 130 KB |
| Invoices & payments | 79 | **302** | 473 | 117 KB |
| Calendar | 87 | **345** | 520 | 153 KB |
| Order detail | 81 | 85 | 119 | 136 KB |
| Gift cards page | 58 | 68 | 77 | 228 KB |
| Customer quote page | 34 | 36 | 43 | 27 KB |
| Report: Payment Breakdown, this month | 54 | 190 | 328 | 77 KB |
| Report: Payment Breakdown, year | 62 | 281 | 410 | 77 KB |
| Report: Payment Breakdown, 2020-2027 | 79 | 275 | 436 | 80 KB |
| Report: Gift Cards, this month | 51 | 87 | 109 | 127 KB |
| Report: Gift Cards, year (8,590 rows) | 404 | **321** | 527 | **397 KB** |
| Report: Gift Cards, 2020-2027 | 287 | 327 | 352 | 400 KB |
| Report: Payments, 2020-2027 | 277 | **576** | 780 | 366 KB |
| Report: Sales overview, year | 84 | 177 | 235 | 104 KB |
| Gift Cards CSV export, all | 35 | 103 | 128 | 810 KB |
| Settings > Payments / Accounting | 31 / 45 | 22 / 22 | 27 / 28 | 51 / 39 KB |

Reading: at 22k orders everything is still under the 300 ms p95 budget for list pages except Invoices, Calendar, Payments report and deep Orders pages. Payment Breakdown grows about 4x going from 3k to 22k orders, so it is the one that scales with order count.

## 3. Load ramp and breaking point (LOCAL, 22k orders, signed in, closed loop)

Mixed realistic page mix (home, orders, orders all, customers, invoices, order detail x3, quote x3, gift cards, Payment Breakdown x2, Gift Cards report, calendar), 15 s per level:

| users | req/s | p50 | p95 | p99 | errors | RSS | DB conns |
|---|---|---|---|---|---|---|---|
| 1 | 7.7 | 98 ms | 304 ms | 390 ms | 0 | 592-712 MB | 8 |
| 10 | 12.4 | 805 ms | 1.2 s | 1.6 s | 0 | 717-871 MB | 20 |
| 25 | 12.6 | 1.7 s | 3.2 s | 4.3 s | 0 | 887-927 MB | 20 |
| 50 | 12.8 | 3.5 s | 5.6 s | 6.3 s | 0 | 754-937 MB | 20 |
| 100 | 12.2 | 7.0 s | 10.4 s | 13.7 s | 0 | 723-966 MB | 20 |
| 200 | 13.2 | 12.5 s | 17.0 s | 22.3 s | 0 | 967-988 MB | 20 |

**Breaking point:** throughput saturates at about **12-13 req/s per process from 10 users onward**; beyond that latency grows linearly with users (about 60 ms per extra concurrent user). Nothing fails (0 errors up to 200 users), it just queues. Cause: one Node event loop at 1.03 cores (measured) plus the 20-connection pool at its cap; the DB itself is not the limit (query times 1-300 ms, see section 8). This is the same ceiling as the 2026-11-24 report (14-16 req/s), a little lower now on a busier machine.

Single-page ramps (p50 ms / req/s):

| page | 1 user | 5 | 10 | 25 | 50 |
|---|---|---|---|---|---|
| Payment Breakdown (year) | 284 / 3.3 | 558 / 8.7 | 899 / 10.5 | 2.2 s / 11.6 | 4.5 s / 10.9 |
| **Gift Cards report (year, 8.6k cards)** | 333 / 2.6 | **2.7 s / 1.8** | 6.0 s / 1.5 | 15.8 s / 1.1 | **28.6 s / 1.3** (p95 37.9 s) |
| Customer quote page | 91 / 6.9 | 675 / 6.6 | - | 2.7 s / 8.6 | 6.2 s / 6.8 |

The Gift Cards report is the worst page by far: about 2 req/s per process, and with 5 users at once it is already at 2.7 s p50. The SQL takes 22 ms; the rest is Node work turning 8,590 rows into a 397 KB page.

Soak: 4 users, 14 x 20 s (4.7 minutes), page mix of 8 pages: 0 errors, RSS 365-402 MB flat after warm-up (started 286 MB), throughput 4.5-8.6 req/s following machine load. No memory growth seen, but 5 minutes is short; a real soak was not run.

Front end (puppeteer, cache off, median of 3, LOCAL): desktop FCP/LCP 0.34 s (quote), 0.48 s (sign-in), 0.65 s (home), 0.8-1.5 s (reports, orders), CLS 0 everywhere. Phone profile (390x844, 4x CPU slowdown, 1.6 Mbps / 150 ms): FCP/LCP 2.2 s (sign-in), 2.3 s (home), 2.5 s (quote), 3.0-3.1 s (reports, gift cards), 4.3 s (order detail), **5.1 s (orders)**. Wire JS per page is 200 KB (sign-in, quote) to 271 KB (orders) and 330 KB (order detail on phone), against the architecture budget of 130 KB shared + 40 KB per route (AC-11).

## 4. Payments, gift cards, webhooks

### Gift card redemption under concurrency (LOCAL, through the real server action over HTTP, staff session)

| test | result | time |
|---|---|---|
| serial, 40 distinct card+order | 40 ok | p50 442 ms, p95 935 ms (1.9/s) |
| 10 / 25 / 50 parallel, distinct | all ok | wall 2.5 s / 7.4 s / 13.3 s (p50 2.4 / 5.7 / 10.9 s, about 3.8/s) |
| one 70.00 card on 40 orders at once | **1 ok, 39 "no balance left"**; card used 7,000 c, 1 redemption row | 8.9 s |
| one order (owed 343.03) with 30 cards at once | **5 ok, 25 "Nothing is owed"**; paid = total exactly | 5.4 s |
| same card + same order x40 | 1 ok, 39 "no balance left" | 6.8 s |
| 2 cards x 2 orders crossing x80 | 2 ok, 34 refused cleanly, **44 got HTTP 429** | 6.4 s |

The last test hit the staff per-session write limit (240 writes/min, my session had made about 235 writes in the previous minute), so it did not exercise the crossing; the 2026-12-02 service-level run covered it (no deadlock). Invariants after all runs: 0 cards where used != sum of redemptions, 0 negative balances, 0 overpaid orders, 0 orders where paid != sum of payments (334 redemptions in the window). No 5xx, no deadlock, no duplicate spend. Correctness is good; cost is the issue (AC-06).

### Staff payment submission (recordInvoicePaymentAction, cash, LOCAL)

Serial 40: p50 674 ms, p95 924 ms. 10 / 25 / 50 parallel on distinct invoices: wall 1.9 / 4.5 / 9.3 s, all ok. Same `requestKey` x20: **1 payment row** (idempotent, good). SQL statements per operation (counted with a statement hook, isolated): record payment 17-20, gift card redemption 26, issue gift card 6, gift card totals 4, balance lookup 4.

Without a `requestKey`, 10 parallel payments of the full amount on one invoice all succeeded: order total 864.89, paid 6,313.67 (AC-07).

### Stripe webhook endpoint `/api/webhooks/stripe/<token>` (LOCAL, valid signatures)

| scenario | conns | req/s | p50 | p95 | result |
|---|---|---|---|---|---|
| new ignored event (customer.created) | 1 / 10 / 50 / 100 | 9 / 22 / 36 / 41 | 52 ms / 292 ms / 1.5 s / 2.3 s | 718 ms / 1.0 s / 1.8 s / 3.1 s | all 200 |
| **replay storm**, same event id | 10 / 50 / 100 | 24 / 35 / 46 | 0.3 s / 1.3 s / 2.0 s | 1.0 / 2.9 / 3.0 s | all 200, all duplicates, nothing re-applied |
| payment_intent.succeeded for already recorded payments | 20 / 100 | 32 / 43 | 0.57 s / 2.2 s | 1.0 s / 3.0 s | all 200 "already recorded" |
| dispute.created on known payments | 20 | 15 | 373 ms | **6.1 s** (p99 13.5 s) | all 200, alerts + audit written |
| charge.refunded (new refund id each) | 20 | 13.5 | 1.2 s | 3.2 s | all 200, refunds recorded |
| bad signature | 50 | 46 | 978 ms | 1.8 s | all 400 |
| unknown token | 50 | 90 | 474 ms | 880 ms | all 404 |
| legacy `/api/webhooks/test` unsigned | 50 | 119 | 345 ms | 812 ms | all 400 |

Serial cost is small (22 ms ignored event, 31 ms payment event, 50 ms dispute). The ceiling is about **35-45 events/s per process**, RSS flat (342-613 MB), 0 errors, replays handled correctly. 2,800 events stored by the end (1.5 MB).

**Per-address limit:** 200 valid signed events in a row from one address: **60 accepted, 140 got 429** (AC-02).

## 5. QuickBooks sync job (LOCAL, mocked Intuit, mock call counted)

Setup: one connected company, sync start 2025-01-01 (18,129 eligible orders, 31,473 eligible payments) and a second run with start 2026-11-01 (3,481 eligible orders, 3,897 payments). The job is `syncQuickBooks`, as the worker runs it, 50 records of each kind per pass.

| pass | sent | skipped | time (mock 0 ms) | mock calls | DB commits |
|---|---|---|---|---|---|
| 1 (first, 2025 start) | 48 invoices (+2 refund receipts) | 102 | 3.3 s | 200 | 468 |
| 2 | 50 | 100 | 3.2 s | 178 | 468 |
| 3, 4 | **0** | 150 | 1.3 s / 0.75 s | 0 | 68 / 112 |
| 2026-11-01 start: pass 1 / 2 / 3 | 51 / 50 / **0** | | 3.5 / 2.4 / 0.6 s | 194 / 194 / 0 | |

With a 300 ms mock Intuit latency, one 48-record pass takes **67.8 s** (200 calls, all serial: about 4 Intuit calls per order: 2 lookups, create customer, create invoice).

**Result: after two passes the job stops.** With start 2026-11-01: 99 invoices created out of 3,481 eligible, **0 payments sent**, then every pass says "Everything is up to date"; a forced pass does nothing either (AC-01). Per-pass cost in steady state is small (0.6-1.4 s, 70-170 DB commits for nothing to send; Intuit is not called).

Worker scheduler (real `runDueJobs` with the three workspace jobs, 504 workspaces, 1,512 due jobs, DB only): 52.9 s, **35 ms per job, 28 jobs/s**, 1 failure (the demo workspace's fake Stripe key, expected). See AC-09.

## 6. LIVE light measurements (own org, 12 serial requests per page, then 5 users for 25 s)

Network floor from my machine: `/api/health` p50 **493 ms** (min 449), `/sign-in` p50 496 ms. Everything below includes that floor, so server time is roughly latency minus 490 ms.

| page / action | cold | p50 | p95 | size |
|---|---|---|---|---|
| Home | 838 | 787 | 1,217 | 65 KB |
| Orders | 895 | 775 | 855 | 43 KB |
| Order detail (draft, 3 gift-card payments) | 1,032 | 934 | 1,185 | 110 KB |
| Customers | 847 | 753 | 1,103 | 46 KB |
| Invoices & payments | 1,070 | 778 | 943 | 43 KB |
| Gift cards | 860 | 756 | 886 | 51 KB |
| Payment Breakdown, this month / year | 898 / 569 | 800 / 804 | 948 / 908 | 62 KB |
| Gift Cards report, year | 813 | 784 | 1,072 | 66 KB |
| Calendar | 1,006 | 799 | 1,171 | 67 KB |
| Settings > Payments / Accounting | 765 / 545 | 772 / 570 | 869 / 866 | 51 / 39 KB |
| Customer quote page (public) | 610 | 621 | 718 | 21 KB |
| Issue gift card (action, n=5) | | 577-881 | | |
| Look up gift card balance (n=3) | | 515-543 | | |
| Staff redeem gift card (n=3) | | 779 / 861 / 975 | | |
| Order money panel (n=5) | | 783-858 | | |
| Save customer / save order | 792 / 798 | | | |

Burst, 5 users, 25 s, mixed pages: 162 requests, **6.5 req/s, p50 772 ms, p95 1,168 ms, max 1,362 ms, 0 errors**. Sign-up steps: register page 3.6 s load, sign-up start to code screen 1.8 s, code to business screen 1.3 s, create workspace 2.3 s.

Front end on live (desktop, median of 2): FCP/LCP 1.7-2.0 s on all staff pages (TTFB 540-650 ms), quote page 2.6 s (TTFB 1.3 s, a cold start), CLS 0. Order detail on desktop pulled **1.6 MB / 83 requests, 1.1 MB of JS**; the phone profile loaded 475 KB for the same page, so about 700 KB extra JS comes in on desktop only (probably the map library; not verified, my local run had no map token). Phone profile numbers on live are noisy (FCP 3.5-5.3 s; LCP not captured on several pages, and two runs showed TTFB of 8-9 s on gift cards and order detail, which looks like a throttled cold start; I did not repeat them to avoid load on a shared site).

**Live vs local:** for the same pages, live p50 is 570-930 ms (floor 490 ms) against local 20-350 ms; the extra is the network distance plus Vercel/Neon, not a different code path. Live data volume is tiny (one order), so it says nothing about large data; section 2 and 3 do.

## 7. Findings

| ID | Severity | Finding |
|---|---|---|
| AC-01 | **High** | QuickBooks sync stops after about 100 invoices and never sends payments or refunds |
| AC-02 | Medium | Stripe webhooks: 60 per minute per address, then HTTP 429 |
| AC-03 | Medium | Payment Breakdown / Payments report scale with total orders |
| AC-04 | Medium | Gift Cards report is unbounded and about 4x more expensive than other reports |
| AC-05 | Medium | One process serves 12-13 pages/s whatever the load (carry-over) |
| AC-06 | Medium | Payment write paths cost 17-26 DB statements |
| AC-07 | Low | Same staff payment submitted in parallel without a request key overpays the order |
| AC-08 | Low | `webhook_events` is never purged |
| AC-09 | Medium (growth) | Worker per-workspace job runner falls behind at about 170 workspaces |
| AC-10 | Low | Dispute/refund webhook tail latency 10-100x serial under 20 parallel events |
| AC-11 | Low | JS payload above the stated budget; desktop order page 1.1 MB JS; phone FCP up to 5 s |

### AC-01 (High) QuickBooks backfill and payment sync stall
- **Evidence (local, mock Intuit):** start date 2026-11-01, 3,481 eligible orders: passes sent 51, 50, 0, 0, 0...; total 99 invoices, **0 payments** (3,897 eligible), then "Everything is up to date". A forced pass sent 0. Same with start 2025-01-01: 95 of 18,129 orders, 0 of 31,473 payments. SQL check: the 50 oldest unsent payments all (50 of 50) belong to orders with no invoice link.
- **Cause (code):** `ordersToSync` (`packages/db/src/services/accounting.ts:161`) takes the 50 oldest-updated orders, and after the first pass only orders updated since `last_sync_at - 1 h`; the rest of a backlog is never visited unless someone edits it. `paymentsToSync`/`refundsToSync` take the 50 oldest unlinked rows; rows whose invoice is missing are "skipped, the next pass sends it" in `quickbooks.ts` but stay unlinked, so the same 50 sit at the head of the queue forever (orders created before the start date, drafts and quotes with a payment, orders whose invoice failed) and nothing behind them is ever sent. "Sync now" calls `syncQuickBooks(..., { force: false })` (`apps/web/src/server/actions/accounting.ts:51`), and even `force` re-reads the same oldest 50.
- **Impact:** at go-live the real client's first balance payment on any order created before the sync start date blocks all later payments from reaching the accountant; more than about 300 order changes in an hour (50 per pass, 1-hour slack) would also be lost. Not visible to the owner (log says "up to date").
- **Fix direction:** keep a cursor (updated_at, id) per record kind and advance it only past rows handled; select payments with an inner join to the invoice link; mark rows older than the start date as permanently skipped; make force/"Sync now" ignore `since`; loop passes within a time budget. Cost per pass is acceptable: 3.3 s for 48 records with a free mock, 68 s with 300 ms Intuit latency (serial calls), so batch within the 10-minute slot.
- **Caveat:** Intuit was mocked and the seed data has many payments on pre-start orders (855 of 3,897), which makes the stall immediate; the logic gaps (since-filter, head-of-line) exist regardless of volume.

### AC-02 (Medium) Webhook rate limit per address
- **Evidence:** 200 valid signed events from one address in 2.9 s: 60 x 200, **140 x 429**.
- **Cause:** `apps/web/src/proxy.ts` counts every unauthenticated POST with `EDGE_LIMITS.write` (60/min per address) before the route verifies the signature. Stripe delivers from a small set of addresses and sends several events per payment (payment_intent.succeeded, charge.succeeded, and so on), so roughly 10 payments a minute across all customers would start refusing events. Stripe retries with backoff and the 15-minute reconcile job fills gaps, so money is not lost, but "payment recorded" arrives late. On Vercel the counter is per instance in memory, so the real effect is softer and unpredictable.
- **Fix direction:** exempt `/api/webhooks/*` from the per-address write limit (the signature is the control) or give it its own large limit; add a cheap negative cache for unknown tokens (404 path costs a DB call at 90 req/s) and check the signature before decrypting secrets.

### AC-03 (Medium) Payment Breakdown and Payments report scale with total orders
- **Evidence:** Payment Breakdown p50 54 ms (3k orders) to 190 ms (this month) / 281 ms (year) at 22k orders; the payments query alone 139 ms (month) / 223 ms (year) EXPLAIN ANALYZE, Payments report 297 ms. Ceiling 11 req/s.
- **Plan (year):** Seq Scan on `orders` (22,015 rows) then 22,015 index probes into `payments_order_idx`, 94,842 buffer hits, 14,328 rows aggregated. "This month" does the same scan.
- **Cause:** the date filter is `(p.received_at AT TIME ZONE coalesce(l.timezone, t.timezone))::date BETWEEN ...`, which no index can use, and the query reaches payments through orders. The planner also estimates 111 orders (actual 22,015) because the row-level-security predicate on `app.location_ids` is opaque to it.
- **Fix:** filter on `p.received_at >= :from AND < :to` (timestamptz bounds computed per location zone or with a small slack plus a second exact filter), add `payments (tenant_id, received_at)`, and avoid joining customers, locations and tenants for the aggregate. Expect roughly linear growth otherwise: about 2 s at 220k orders (estimate).

### AC-04 (Medium) Gift Cards report
- **Evidence:** year view with 8,590 cards: HTML 397 KB, p50 321-404 ms serial but **2.7 s at 5 users, 6 s at 10, 28.6 s at 50**; throughput 1-2.6 req/s. CSV export 810 KB. The SQL is 22 ms (EXPLAIN), so about 300 ms per request is Node work.
- **Cause:** `reports.ts` `gift_cards` builds every row (all cards in the period) and the page serializes them although only 500 are drawn (`PAGE_ROWS`); totals and KPIs are computed in JS over all rows.
- **Fix:** KPIs and totals as SQL aggregates, `LIMIT 500` for the page, stream the CSV. Matters when a business issues thousands of cards a year; today's live data is far below that.
- The Gift Cards page (`/gift-cards`) is 228 KB at 10k cards (list capped at 200, totals in SQL 4 ms): fine.

### AC-05 (Medium, carry-over of AC-07 from 2026-11-24) Per-process ceiling
12-13 page req/s from 10 users upward, p50 = 60 ms x users beyond that, 0 errors to 200 users, one core saturated. On Vercel each request gets its own instance, so this becomes compute cost and cold starts instead of queueing; the unchanged cost per page (about 80 ms of CPU) is what to reduce (lighter pages, fewer round trips).

### AC-06 (Medium) Payment writes are chatty
Record payment 17-20 statements, redeem gift card 26, so about 125-290 ms isolated locally on a free DB, 440-670 ms serial on the busy machine, 3.8-5.4 operations/s at saturation. On Neon every statement is a network round trip: at 5 ms each that is 100-130 ms per payment, at 20 ms (a far region) 400-520 ms (estimate). Live measured 780-975 ms for redeem and 520-880 ms for issue/lookup, with 490 ms of that being my network. Fix direction: fold the repeated order/invoice/message reads into the same statements (invoice sync, `order_versions`, audit, message planning are separate writes), and confirm the Neon pooled endpoint is used.

### AC-07 (Low) Parallel duplicate staff payments overpay
10 parallel `recordInvoicePaymentAction` calls of the full owed amount (605.42) without `requestKey`: all 10 recorded; order total 864.89, paid 6,313.67. With a `requestKey` only one row (20 parallel). The UI sends a key per form, so this needs two forms or a script; the crew "Collect payment" path has a server-side cap (`capToDue`), this one does not. Fix: pass `capToDue` (or warn on overpay) server-side.

### AC-08 (Low) `webhook_events` never purged
Every event with a valid signature is stored (all event types, not only the ones handled), 0.55 KB each, no delete in the worker's housekeeping. About 550 MB per million events (estimate). Fix: purge or partition after 30-90 days; store only handled types.

### AC-09 (Medium, growth) Worker scheduling cap
Per-workspace jobs: `cars_expire_holds` every 60 s, `sync_accounting` every 10 min, `reconcile_payments` every 15 min, so each live workspace needs about 1.17 job runs per minute, including event-only workspaces (they return early after a query). The cron task `workspace_jobs` runs once a minute with `limit: 200`, so it drains at most 200 jobs/minute; demand passes that at about **170 live workspaces** (estimate from the two constants), after which `next_run_at` lags further each minute. Measured cost is 35 ms/job (28 jobs/s serial), so CPU is not the limit, the 200 is. Fix: loop until the claim is empty like the other tasks do, and skip `cars_expire_holds` scheduling for workspaces without cars.

### AC-10 (Low) Dispute / refund webhook tail
At 20 parallel events: dispute p95 6.1 s, p99 13.5 s (serial 50 ms), charge.refunded p95 3.2 s. Ignored events at 10 parallel were 1.0 s p95. I did not isolate the cause; candidates are the single `payment_accounts` row updated by `touchStripeAccount` on every event and the alert/audit/message inserts. Realistic disputes arrive one at a time, so Low.

### AC-11 (Low) Front-end weight
Sign-in and quote pages already ship 200 KB of JS on the wire, staff pages 207-276 KB, order detail 330 KB (phone) and 1.1 MB (live desktop), against the architecture budget of 130 KB shared + 40 KB per route. Phone profile FCP: orders 5.1 s, order detail 4.3 s, reports 3.0-5.0 s, quote 2.5 s. CLS 0 everywhere. Fix direction: split the shared client bundle (per-route islands), load the map library only on screens that show a map.

## 8. Slow queries (EXPLAIN ANALYZE, local, 22k orders / 31.7k payments / 10.2k gift cards, as the app role with RLS)

| query | exec | plan |
|---|---|---|
| Payment Breakdown payments (year) | 223 ms | Seq Scan orders + 22k probes payments_order_idx, 94,842 buffer hits |
| Payment Breakdown payments (month) | 139 ms | same |
| Payments report (all) | 297 ms | same, sort of 31k rows |
| Payment Breakdown refunds (year) | 14 ms | Seq Scan refunds |
| Payment Breakdown gift cards sold | 10 ms | Seq Scan gift_cards |
| Gift Cards report (year, 8,590 rows) | 22 ms | Seq Scan gift_cards, sort |
| Gift card totals (all cards) | 4 ms | Seq Scan |
| Gift card list (200) | 6 ms | Seq Scan + sort (no index on created_at) |
| Gift card lookup by code, FOR UPDATE | 0.4 ms | `gift_cards_code` unique index |
| Orders upcoming page | 29 ms | |
| Orders search (ilike on 4 columns) | 64 ms | Seq Scans (leading wildcard, no trigram index) |
| QuickBooks orders to sync | 28-64 ms | Seq Scan orders (no index on tenant, status, updated_at) |
| QuickBooks payments to sync (50 oldest) | 145 ms | Seq Scan orders + 22k probes, 31,198 rows before the LIMIT; runs every 10 min per connected workspace |
| QuickBooks refunds to sync | 6 ms | |
| webhook record / tenant lookup functions | 6 / 5 ms | definer functions |
| payment lookup by gateway ref | 0.1 ms | unique index |

Index suggestions: `payments (tenant_id, received_at)`, `payments (tenant_id, status, received_at)`; `orders (tenant_id, updated_at) WHERE status IN ('booked','completed','cancelled')` for the sync; `gift_cards (tenant_id, created_at DESC)`; and for the sync, an inner join to the invoice link instead of scanning every order. The gift-card contested path (lock order row then card row, `FOR UPDATE`) behaved with no deadlock and no wrong balance in all runs. Lock waits were not separately sampled.

## 9. Capacity estimate for Vercel + Neon (ESTIMATES, not measured)

- Per page, about 80 ms of CPU (one core / 12.5 req/s) and 6-22 DB round trips. On Vercel each request runs in its own instance, so 100 users clicking every 10 s (10 pages/s) is about 10 concurrent invocations and 100-200 DB transactions/s: no queueing like my single-process test, but a function-time cost of roughly 1 CPU-second per 12 pages.
- Each instance opens up to 20 connections (default pool); with 50 warm instances that is up to 1,000: use the Neon **pooled** endpoint (the code already uses `prepare: false`) or lower `DB_POOL_MAX`.
- Latency: from my location a page is 570-930 ms live, of which about 490 ms is network. Server time is roughly 80-440 ms per page; compare with local 20-350 ms.
- Webhooks: about 40 events/s per instance when saturated, 22-50 ms each when idle; fine, apart from the per-address 429 (AC-02).
- Reports: Payment Breakdown stays under 0.5 s up to about 50k orders and under 3 s at 200k+ if left unchanged (estimate); Gift Cards report needs the fix before a business issues several thousand cards a year.
- Worker: one worker covers about 170 live workspaces for the per-minute jobs (AC-09), then needs the batch fix. QuickBooks: 10-minute pass of 48 records takes 3 s locally, about 68 s against a 300 ms API, so about 6 passes/hour x 50 = 300 records/hour/workspace per kind at the current limit.
- The real client's live data is small; none of the volume problems affect them today. AC-01 can affect them as soon as QuickBooks is switched on.

## 10. Not measured / limits of this run
- Bulk-cloned data, not organic; no per-order versions or messages at volume.
- Machine shared, so single-run numbers vary (the soak shows 4.5-8.6 req/s for the same load).
- No real Stripe, Intuit, or card flow; test gateway and mocks only. Live payment flows measured: gift card issue/lookup/redeem and the order money panel (no card payments, no Stripe webhooks on live).
- Soak only 5 minutes; no SSE, no slow-client tests, no image/photo serving, no car rental workloads (PR #11 only flips the sign-up choice; cars were not load tested here, 2026-11-24 covered them).
- G6 (crossing cards and orders) was cut short by the staff write limit, see section 4.
- Live phone-profile front-end numbers have cold-start noise.

## 11. Cleanup
- Local: stopped my web server (3030) and my Postgres (54339), removed the worktree `Rental_alexa` (database files, build output, secrets file, `node_modules`), logs and helper files in the home folder. Verified the directory is gone and `git worktree list` shows no leftover; the servers on 3000 and 54329 (not mine) were not touched. Test scripts (no secrets) are saved in the session scratchpad `alexa-1204` outside the repo.
- Live: nothing deleted (rules). Everything I created is listed in `docs/qa/2026-12-04/manifest-alexa.json`: org `qa1204-alexa-events`, user `qa1204-alexa@renthatch-qa.test`, 1 customer, 1 product, 1 draft order with 3 gift-card payments, 5 gift cards, 1 location. No SQL writes to the live database (only SELECT on my own rows and my sign-up code). Freedom Fun USA was not touched. No emails were sent (3 queued payment messages are `skipped`).
