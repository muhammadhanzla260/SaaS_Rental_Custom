# Performance, load and abuse test (Alexa Collins), 2026-11-19

Tests only. No application code, git state or env files were changed. Port 3000 and the main DB (54329) were never loaded.

## 1. Setup
- Throwaway environment: embedded Postgres 17 on port 54330, db `rental_perf` (fresh migrate + seed-demo + seed-c1-cars). Production build served with `next start --port 3005` from the existing `.next` (BUILD_ID newer than all sources). `MESSAGING_DELIVERY=outbox`, SMTP unset, fake `@example.test` addresses only.
- Machine: 8 logical cores, Windows 11, SHARED with other QA agents (vitest, puppeteer, a second `next start` on 3000) during all runs. Absolute numbers are pessimistic and noisy; ratios and failure modes are the useful part. My Node load generator can do about 1,900 req/s against a trivial server, so it is not the limit for the app numbers (the app tops out near 400 req/s on rejected requests).
- Volume: cars workspace 332 vehicles, 3,060+ confirmed reservations (2027-2028), about 4,060 customers; event workspace 2,545 orders (925 draft, 979 quoted, 695 booked), 3,040 customers. 7,149 customers total, 6,120 outbox events, DB 69 MB. (332 vehicles is a mid-size fleet, not thousands.)
- Load tool: own Node closed-loop generator. Each virtual user sends a distinct X-Forwarded-For so the per-IP limiter does not hide server capacity. Server actions were called over HTTP with real `Next-Action` ids.

## 2. Service-layer throughput (seeding, 8 workers)
| Operation | Rate |
|---|---|
| createCustomer | ~270/s |
| holdReservation + confirmReservation | 14.8 pairs/s (3,000 in 203 s) |
| event createOrder (+quote/book) | ~13/s |

## 3. Single-user latency (warm p50, production build)
| Page | KB | cold ms | p50 ms |
|---|---|---|---|
| car dashboard | 40 | 432 | 242 |
| car reservations list | 203 | 147 | 179 |
| fleet list | 148 | 283 | 116 |
| fleet calendar | 84 | 158 | 95-121 |
| car customers | 340 | 227 | 194 |
| documents | 147 | 145 | 132 |
| car invoices / orders / approvals / reports | 34-72 | 57-98 | 40-94 |
| event dashboard | 64 | 107 | 77 |
| event orders | 598 | 468 | 261-437 |
| event customers | 344 | 186 | 102-196 |
| event invoices | 431 | 320 | 139-230 |
| **event calendar, month view (default)** | 73-117 | 1575 | **~1,000-1,600** |
| event calendar, week / day view | 79-83 | - | 79 / 50 |

Server actions (serial, 25 runs): quote 64 ms p50 / 132 p95; customer search 72 / 124; hold 134 / 209; confirm 232 / 277.

## 4. Read-load ramp (10 authenticated pages mixed, zero think time, 20 s per level)
| Users | req/s | p50 ms | p95 ms | p99 ms | errors | RSS MB |
|---|---|---|---|---|---|---|
| 1 | 6.6 | 120 | 445 | 576 | 0 | 568 |
| 10 | 12.0 | 792 | 1,598 | 1,922 | 0 | 801 |
| 50 | 13.1 | 4,122 | 5,166 | 5,380 | 0 | 959 |
| 100 | 13.3 | 9,905 | 11,478 | 13,337 | 0 | 1,116 |
| 200 | 19.8 | 19,032 | 22,434 | 24,504 | 0 | 1,550 |

Throughput plateaus at ~13 req/s for this heavy-page mix from about 10 users; beyond that latency grows linearly (queueing), with no errors and no 5xx. A re-run at 30 users while other work ran gave 6.1 req/s, p50 4.9 s. RSS rose from 180 to 1,550 MB during the ramp and fell back to ~420 MB afterwards (no leak seen, but no multi-hour soak was done).

Root cause: app CPU, not the database. The month calendar costs ~1 s of Node time while its heaviest SQL (open quotes) runs in 6.5 ms (EXPLAIN ANALYZE, bitmap scan on `orders_status_idx`). The DB had 1 active and 11 idle connections after the floods. One Node process is one event loop; the pool is 10 connections per process.

## 5. Concurrency and correctness (real server actions over HTTP)
| Test | Result |
|---|---|
| 105 parallel holds on a class with capacity 45 | exactly 45 ok, 60 "No car left", 0 errors, 0 HTTP 5xx. Wall 11.9 s (p50 9.9 s) |
| 50 more on the full class | 0 ok, 50 sold out |
| Free one car, 50 parallel holds (exit criterion "last car") | **exactly 1 ok**, 49 sold out |
| 40 confirm vs cancel races | 0 non-200; all ended cancelled; 0 active holds left on cancelled bookings; 0 duplicate invoices |
| 60 car hold+confirm and 60 event orders at once | 120/120 ok; 0 duplicate order numbers, 0 duplicate invoice numbers; car numbers `R-MAR-/R-DXB-`, event `Q-AUS-`, never mixed. Wall 21.4 s; car p50 21 s, event p50 15.6 s |
| Same signed webhook event x50 parallel | 1 processed, 49 "already processed" |
| 150 distinct validly-signed events, unknown refs, parallel | all 200, p95 1.1 s |
| Hold-expiry job, 300 stale holds, run during load | 300 expired in 4.4 s in one transaction; 0 active holds left on expired bookings |

Correctness held everywhere. Speed under contention is the weak point: 120 parallel booking flows took 21 s (about 5.6 operations/s). Suspects: the per-branch number-sequence row (`app_next_number` updates one row that stays locked until the transaction ends) and the pool of 10; I did not isolate which dominates.

## 6. Abuse and flood tests
A real user probed every ~0.3 s (fleet calendar page plus a quote action). Baseline with no flood: page p50 315-364 ms, action p50 76 ms. Attackers ran closed-loop for 20 s. "rot" = rotating X-Forwarded-For; "single" = one address.

| Flood | Conc. | Attack rate | Responses | Real page p50 | Real action p50 |
|---|---|---|---|---|---|
| random paths, rot | 100 | 213/s | 307 (slug-shaped paths redirect) | 17,278 ms | 3,460 ms |
| unknown workspace, no cookie, rot | 100 | 247/s | 307 | 15,589 | 5,038 |
| unknown workspace WITH session, rot | 100 | 25/s | 404, each takes 4.5 s | 10,265 | 10,376 |
| bogus server-action id, rot | 100 | 148/s | 409 | 21,010 | 86 |
| invalid /q/token, rot | 100 | 64/s | 404 (p50 1.5 s) | 7,081 | 5,238 |
| invalid /q/token/calendar.ics, rot | 100 | 142/s | 404 | 3,823 | 3,259 |
| random paths, single IP | 100 | 409/s | 1,200 x 307 then 6,975 x 429 | 3,860 | 3,223 |
| invalid /q/token, single IP | 100 | 295/s | 96 x 404 then 5,805 x 429 | 4,594 | 3,728 |
| random paths, single IP, low rate | 10 | 359/s | mostly 429 | 414 | 303 |
| fake webhook, bad signature, rot | 50 | 164/s | 400 | 3,750 | 4,130 |
| malformed JSON to sign-in, rot | 50 | 145/s | 400 | 2,409 | 5,251 |
| login brute force, one account, rot | 50 | 20/s | all 401, no lockout, no 429 | 2,820 | 2,291 |
| login unknown emails, rot | 50 | 20/s | 401 | 4,281 | 2,570 |
| sign-up spam, rot | 50 | 19/s | **380 of 380 accounts created** | 2,163 | 2,387 |
| 5 MB body to webhook, rot | 50 | 21/s | 413 | 9,645 | 11,419 |
| 8 MB body to a server action, rot | 50 | 8/s | 200 (error body) | 7,926 | 6,231 |
| anonymous `/`, rot | 50 | 82/s | 307 | 2,901 | 2,461 |
| slow connections (partial headers) | 300 sockets, 25 s | - | all 300 still open | 229 (no impact) | 52 |
| SSE /api/live | 300 streams, 30 s | - | 300/300 opened | 321 (one 5 s outlier) | 53 |

What happened:
- No request failed for the real user (0 errors, no 5xx), but every cheap flood at 100 concurrent connections slowed the real user 10-50x (0.3 s to 3-21 s). The server does not prioritise real traffic; it queues everything on one event loop.
- The edge limiter does not protect capacity. With one address the first 1,200 requests are served, the rest get 429 at ~400 req/s, which still stretches real latency to 3-4 s at 100 connections. At low concurrency (10) the same flood costs little (414 vs 364 ms). Counters are per process and keyed on the client-supplied X-Forwarded-For, so rotating that header (or any exposure without a trusted proxy that overwrites it) bypasses every limit: no rotating-IP row saw a 429.
- Unknown workspace addresses from a signed-in account cost ~4.5 s each; 25 per second saturated the server. The "0 DB calls" goal holds only for paths the proxy classifies as 404; slug-shaped random paths get a 307, and with a session cookie they reach the database.
- Password hashing is the cheapest way to hurt one instance: 20 sign-in attempts per second slowed real traffic to 2-4 s. No per-account lockout or throttle: 400 wrong passwords on one real account in 20 s were all processed.
- Sign-up spam created 380 accounts in 20 s with no captcha or throttle, each with a confirmation email (written to `.data/mail` in outbox mode; in live mode, 380 real emails to arbitrary addresses).
- Large bodies: a 5 MB body to the webhook is rejected 413 but pushed RSS from 421 to 749 MB; 8 MB bodies to a server action pushed it to 1,118 MB. The webhook handler reads the whole body (`request.text()`) before checking its 64 KB limit.
- Slowloris and SSE: 300 half-open requests and 300 authenticated streams had no measurable effect.
- During the SSE run the real probe got 15 HTTP 429 on server actions: the 60 writes per minute per address limit counts every server action, including the counter's live quote. Clerks behind one office address share the 60.
- Recovery: after every flood latency returned to baseline (page p50 315 ms, action 76 ms) without restart. Memory returned from 1,550 MB peak to ~420 MB. DB: 12 connections, no stuck locks.
- The server log shows 153 `uncaughtException: Error: aborted (ECONNRESET)` entries from aborted large requests. The process kept running.

## 7. Breaking points (this shared machine)
- Heavy authenticated pages: saturation ~13 req/s per process (about 10 users); latency then doubles with every doubling of users; no errors up to 200 users at 25 s latency.
- Cheap rejected requests (429/307/404): ~400 req/s per process.
- Sign-in or sign-up: ~20 per second per process before real users suffer.
- Contended booking writes (one branch): ~5-9 holds per second.

## 8. Findings, ranked
| ID | Severity | Finding | Fix direction |
|---|---|---|---|
| AC-01 | High | Real traffic is not protected from floods: one Node process serves everything; 100 junk connections slow a real user 10-50x. The in-process limiter is bypassed by spoofing X-Forwarded-For and does not reduce the cost of the 429s | WAF/CDN limits in front; trust X-Forwarded-For only from the known proxy (last trusted hop); several instances; shared limiter (Redis, planned for C4) |
| AC-02 | High | Sign-up has no throttle or captcha: 380 accounts and 380 confirmation emails in 20 s | Per-address and per-domain limits, captcha, email-send caps |
| AC-03 | High | Login brute force: no per-account lockout or backoff; hashing is CPU heavy and slows all users at 20/s | Per-account and per-address throttle before hashing, progressive delay |
| AC-04 | Medium | Unknown-workspace requests with a session cost ~4.5 s each, saturating at 25/s | Cache membership and slug lookups, negative-cache unknown slugs |
| AC-05 | Medium | Invalid `/q/[token]` requests hit the DB each (p50 1.5 s under flood) | Reject by length/format before the query, negative cache, tighter limit on `/q/` |
| AC-06 | Medium | Event calendar month view ~1-1.6 s with 979 quotes; it loads up to 2,000 open quotes with line items every time (DB part 6 ms; the rest is app CPU and per-order Intl formatting) | Bound the query to the grid, count in SQL, cache Intl formatters |
| AC-07 | Medium | ~13 req/s per process ceiling on heavy list pages; lists ship 340-600 KB of HTML (event orders 598 KB, invoices 431 KB, customers 340 KB) | Server-side paging, smaller payloads |
| AC-08 | Medium | Large bodies are buffered before rejection (RSS +330 to +700 MB from 50 parallel 5-8 MB bodies) | Cap size at the edge; check Content-Length before `request.text()` |
| AC-09 | Medium | Booking under contention is slow: 120 parallel flows in 21 s, 105 parallel holds on one class 11.9 s (correct, but slow). Suspects: single number-sequence row lock, pool of 10 | Allocate numbers late or outside the long transaction, larger pool, measure lock waits |
| AC-10 | Low | 60 POSTs per minute per address counts the live quote; offices behind one address share it | Exempt read-like actions or key limits on the session |
| AC-11 | Low | Slug-shaped random paths get a 307, not a cached 404, so they never trigger the not-found block | Count and block repeated unauthenticated slug probes |
| AC-12 | Low | `uncaughtException: aborted` log noise on client aborts | Handle aborted requests quietly |
| AC-13 | Low | Hold expiry runs all stale holds in one transaction (300 in 4.4 s) | Process in chunks of ~50 |

Positive results: no oversell (45 of 45; exactly 1 of 50 for the last car), no duplicate numbers or invoices across both verticals under load, idempotent webhooks, clean recovery without restart, SSE and slow connections harmless.

## 9. Capacity estimate (ESTIMATES, not measured)
The machine was shared, so per-process numbers are probably 1.5-3x pessimistic against a dedicated host. On serverless each concurrent request gets its own instance, so single-event-loop queueing becomes scaling and cost, and the DB pool (10 per process) becomes the limit: a pooler is required. The in-memory limiter is per instance and therefore weak there. Rough guide: 10-20 staff on heavy pages at once is comfortable; dozens of clerks booking on one branch at the same moment would meet the number-sequence contention.

## 10. Not done
- No multi-hour soak (memory watched over about 10 minutes of load).
- No front-end metrics (LCP/CLS, throttled phone) and no bundle size per route.
- Payments under load (pay, deposits) and modify races beyond confirm-versus-cancel were not run; the test gateway keeps state in process memory. The worker was not run.

## 11. Cleanup
Stopped my web server (3005) and Postgres (54330); deleted the throwaway data directory, so database `rental_perf` no longer exists. The 380 sign-up confirmation mail files my spam test wrote into `.data/mail` were deleted (51 other files left). Port 3000 and DB 54329 were still running and untouched. `git status` shows only the untracked `docs/qa/` and `.vscode/`. I briefly added two links in `apps/web/node_modules` by mistake and removed them.
