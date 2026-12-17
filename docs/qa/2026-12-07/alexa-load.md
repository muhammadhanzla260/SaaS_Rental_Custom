# Alexa Collins: load QA, 7 Dec 2026 (own server :3030, own DB alexa_load)

## Checklist
- [x] Event quotes/invoices volume; availability checks under concurrency; large catalogue: 6,115 orders (quote, book, complete) and 418 products created through the services; 20, 50 and 100 parallel bookings of the last unit gave exactly the owned number booked, the rest refused, 0 other errors (tables below)
- [x] Property volume (thousands of units, leases, receipts); rent billing + late-fee batch; month end; statements; reports / 1099: 2,000 units/leases, 9,550 charges, 4,639 receipts; billRentDue 115 s for 1,748 bills; month end for 4,640 bank lines in 20 s; 50 owner statements in 1.9 s; 1,833-line payout batch 16 s + 17 s + 11 s; rent roll report fails at this size (AC-L-01); 1099 0.4 s
- [x] Heavy pages (leasing, move-out, records, maintenance): leasing 0.36 s; records 1.1 s (5.1 s at c=5); maintenance 4.4 s (11.9 s at c=5); move-out 6.6 s (10.3 s at c=5); all measured with EXPLAIN and service timings (AC-L-01, 02, 03, 04)
- [x] Re-check fixes from 2d1e9d6; breaking points with numbers; teardown: all four fixes hold under volume (table below); breaking points listed; teardown confirmed at the end

## Setup
Worktree property/phase-pm0 @ 8d200dd. Throwaway DB `alexa_load` (template0, migrated with DATABASE_URL_OWNER override) on 127.0.0.1:54329, own `next start` on :3030 from the existing build (BETTER_AUTH_URL/APP_URL=http://localhost:3030, MFA_ENFORCE=warn, MESSAGING_DELIVERY=outbox, PROPERTY_TEST_PROCESSOR=on). The shared :3020 server and the `rental_property` DB were never loaded or written to. Data was created through the real services (seed-demo, seed-property, then my own scripts); the only direct SQL on my own DB was dating the ledger back to November (immutability trigger switched off for that one statement, in my DB only) so a finished month could be closed, and back-dating work-order deadlines to test escalation.

Machine: 8 cores, 16 GB RAM with only 0.5 to 1.5 GB free during the run (other testers' Chrome used about 6.8 GB), C: 11 GB free before and after. One Postgres instance is shared with the other testers, so all numbers are for a busy, memory-starved machine; a quiet machine will be faster. Express this as "relative cost and shape", not production capacity.

Incident to know about: at about 13:15 the shared embedded Postgres on :54329 stopped (session restart; it was down for everyone). I started it again with `local-postgres.ts` from `Rental_custom` (its data dir; PID 27380). It recovered cleanly and both `rental_property` (178 MB) and `alexa_load` were intact. I left it running because the other testers need it.

### Data volumes
| Item | Count |
|---|---|
| Property: properties = units = leases | 2,000 (1,750 still active after 250 move-outs) |
| Owners / tenants / vendors | 50 / 2,000 / 60 |
| Rent charges / receipts | 9,550 / 4,639 (receipts older than 90 days are refused by design, so Aug and early Sep rent was posted unpaid: heavy arrears, 1,996 rows in the aging report) |
| Work orders / move-outs / complaints / disputes / accommodation / onboarding checklists | 2,500 / 250 / 400 / 400 / 300 / 150 |
| Ledger | 4,639 clearing entries, 13,916 journal entries moved to Nov |
| Events: products / customers / orders | 418 / 4,050 / 6,115 (about 50% quoted, 36% booked, 6% completed) |
| DB size | 155 MB |

### Write-path latency (real services, concurrency 8)
| Operation | n | p50 | p95 | p99 |
|---|---|---|---|---|
| createProperty | 1,900 | 43 ms | 67 | 108 |
| createLease | 1,900 | 65 ms | 139 | 277 |
| postCharge | 7,600 | 23 ms | 38 | 57 |
| recordManualReceipt | 3,420 | 408 ms | 621 | 777 |
| clearReceipt | 4,639 | 357 ms | 994 | - |
| createWorkOrder | 2,500 | 198 ms | 544 | - |
| recordMoveOut | 250 | 34 ms | 40 | - |
| Events createProduct | 380 | 36 ms | 63 | 357 |
| createCustomer | 4,000 | 18 ms | 29 | 37 |
| createOrder (draft quote) | 6,000 | 113 ms | 285 | 446 |
| send_quote | 4,800 | 94 ms | 178 | 264 |
| book (with deposit) | 3,576 | 219 ms | 399 | 563 |
| complete | 596 | 68 ms | 124 | 215 |

Receipt recording (about 15 per second at c=8) and clearing (18 per second) are the slowest writes; both stayed flat as the ledger grew.

## Events
### Availability under concurrency (booking = `app_reserve_inventory`, all in parallel, one tenant, one slot)
| Scenario | Owned | Parallel bookings | Booked | Refused ("already reserved") | Other errors | Wall |
|---|---|---|---|---|---|---|
| Last unit | 1 | 20 | 1 | 19 | 0 | 0.85 s |
| 3 of 3 | 3 | 20 | 3 | 17 | 0 | 0.59 s |
| 2 units per order, 5 owned | 5 | 20 | 2 (4 units) | 18 | 0 | 0.53 s |
| Overlapping windows 9-13, 12-16, 15-19 | 1 | 20 | 1 | 19 | 0 | 0.96 s |
| 50 parallel | 2 | 50 | 2 | 48 | 0 | 1.96 s |
| 100 parallel | 1 | 100 | 1 | 99 | 0 | 1.39 s |

No overbooking, no duplicates, no 500s. During the 6,000-order seed at concurrency 6, 24 bookings were correctly refused because the product was full.

### Pages and services (418 products, 6,115 orders, 4,050 customers)
| Page | c=1 p50 | c=10 p50 / p95 | HTML |
|---|---|---|---|
| orders | 0.5 s | 1.4 s / 3.7 s (c=25 3.0 s, c=50 7.4 s, 6-8 rps) | 140 KB |
| invoices | 0.3 s | 1.0 s / 1.7 s (9.4 rps) | 118 KB |
| customers | 0.5 s | 1.1 s / 1.7 s (8.4 rps) | 127 KB |
| products (catalogue) | 0.4 s | 1.6 s / 2.6 s (5.7 rps) | 715 KB |
| calendar | 1.7 to 2.3 s | - | 205 KB |
| inventory | 5.2 to 6.7 s | c=5: 12.8 s | 1.6 MB |

Service time: listProducts 23 ms (418 rows), listOrders 140 ms (200 rows), orderStats 49 ms, productAvailability for all products 83 ms, inventoryOverview 1.1 s for 30 days and 5.0 s for 90 days (AC-L-04).

## Property
### Batch jobs (2,000 leases)
| Job | Result |
|---|---|
| billRentDue (1,750 active leases, 1,748 bills) | 114.7 s; 2 leases failed ("2 of 1750 leases could not be billed") while 4 workers recorded payments; the next run billed them. Planning alone (nothing to bill) takes 14.1 s |
| Receipts recorded during billing | 1,039 receipts, 0 failed, p50 336 ms, p95 1.3 s, max 3.4 s |
| Duplicate rent charges after 2 runs | 0 |
| chargeLateFees | 4.8 s, 0 charged (late fee is $0 by default, so the run only reads) |
| runPropertySchedule (daily scheduler, nothing new to bill) | 129 s, about 115 s of it in the reminder queue (AC-L-06) |
| escalateRepairs | below, with the fix check |
| clearReceipt, 4,639 receipts | 257 s total, p50 357 ms |
| Month end, November: import 4,640 bank lines (auto-matches all) | 19.9 s |
| prepareReconciliation / approve (second person) | 0.53 s / 0.21 s |
| issueOwnerStatements, 50 owners | 1.9 s; listOwnerStatements 0.02 s |
| Payout batch for 1,833 owner/property lines: prepare / approve (second person) / mark sent | 15.9 s / 16.8 s / 10.8 s; first prepare with no verified owner accounts: 22 s and skipped everything with a clear reason |
| trustSummary | 0.16 s; trust three-way check after payout: 0.16 s |
| Reports (service time) | delinquency 0.48 s (1,996 rows), receipts 0.18 s (4,639), owner_balances 3.5 s to 7.9 s (1,833 rows), income_by_property 0.42 s, work_orders 0.09 s (2,500), trust_three_way 0.15 s, company_income 0.09 s, 1099 list 0.4 s (50 payees), 1099 CSV 0.44 s |
| **Rent roll report, rent roll CSV and PDF** | **fail after 15 s (statement timeout) at 1,750 active leases** (AC-L-01) |

The month cannot be closed before it ends and the ledger is immutable, as designed; to reach the close path I back-dated my own ledger (see Setup).

### Heavy pages (one user, warm; staff login)
| Page | c=1 p50 | c=5 p50 | HTML | Main cost |
|---|---|---|---|---|
| property/move-out | 6.6 s (p95 8.1 s) | 10.3 s | 4.5 MB | listMoveOuts 5.3 s for 200 rows (AC-L-01) |
| property/maintenance | 4.4 s | 11.9 s | 7.3 MB | pendingApprovals returns all 2,071 rows (AC-L-02) |
| property/properties | 2.3 to 6.7 s | - | 3.8 MB | listProperties 0.78 s, capped at 500 of 2,000 (AC-L-03) |
| property/records | 1.1 s | 5.1 s | 3.7 MB | five 200-row lists, services under 60 ms each |
| property/leasing | 0.36 s | - | 0.47 MB | fine |
| property/leases (paged) | 0.54 s | c=10 2.5 s, c=25 6.3 s, c=50 7.1 s (6.3 rps) | 94 KB | |
| property/rent | 0.64 s | - | 0.7 MB | |
| property/payouts | 0.97 s | - | 0.5 MB | |
| property/month-end, reports index | 0.11 s, 0.08 s | - | 0.07 MB | |
| property/dashboard | 0.8 s | c=10 0.76 s / 1.35 s p95 (12 rps) | 61 KB | operatingDashboard 0.51 s, attention 0.46 s, trustSummary 0.23 s |

### Re-check of the fixes from 2d1e9d6 (all pass)
| Fix | Check | Result |
|---|---|---|
| Onboarding list in a fixed number of queries (was 1,140 per view) | listChecklists owner_onboarding, 150 open checklists | 47 to 62 ms; turnover list of 250: 459 to 477 ms. Cost no longer grows per item. The onboarding page with 150 checklists: 0.26 s to 1.2 s at c=1 (busy machine) |
| Move-out evidence/lease pickers in one query | leaseChoices, 1,750 rows | 48 to 122 ms, one query; leaseDocumentChoices 16 ms for 200 leases |
| Daily record alerts skip what was already sent in one query | recordDeadlines with 400 complaints, 400 disputes, 300 accommodations | 44 to 57 ms |
| Repair escalation per job, skip-locked, up to 1,000 per cause per run | 1,500 jobs back-dated past their acknowledge deadline, `acknowledgeWorkOrder` called 200 times during the run | run 1: 25.8 s, 872 escalated (cap of 1,000 per cause per run, 200 were acknowledged meanwhile); run 2: 8.8 s, 860 more; acknowledgements during the run: 200 of 200 succeeded, p50 14 ms, p95 23 ms, max 266 ms; each job alerted once (no repeat alerts) |

Known deferred item AC-G-02 (heavy pages): still open and now measured, see AC-L-01 to AC-L-04.

### Breaking points and sustained load
- Error rate: 0 non-200 responses in every ramp and soak run (c=1 to 50, 1,563 soak requests); server log has no errors.
- Throughput is low and latency climbs fast because every page does its queries per request: the 94 KB paged leases page saturates at about 6 requests per second (c=10 2.5 s, c=50 7.1 s p50); the unpaged heavy pages saturate at about 0.4 to 1 request per second (maintenance c=5: 11.9 s). First breaking point in practice: the heavy pages with 5 or more people on them at once (10 to 13 s each) and the rent roll report (hard failure at 15 s).
- Memory: the :3030 server grew from 295 MB to 939 MB over two 90 s mixed soaks (638 then 925 requests, c=10), then settled at about 880 to 900 MB; no continued growth between the soaks, so a working set rather than a leak.
- Postgres: during a burst of requests at the same time as the other testers, one customers-list request returned HTTP 500 (`53200 out of memory`, "Failed on request of size 80 in memory context MessageContext"), while the machine had about 0.5 GB free (AC-L-05). Later the Postgres process stopped altogether (see incident above).

## Findings
- AC-L-01 (High): correlated subquery per row on `platform.ledger_balances` with `split_part(dim_key,':',4) = lease id`. Used by `listMoveOuts` and the rent roll report. Under the app role (RLS) the plan is `Seq Scan on ledger_balances b ... Rows Removed by Filter: 3602`, loops=20, 14.8 ms per row (EXPLAIN ANALYZE: 298 ms for 20 rows with only 3,600 balance rows, then more after clearing). 200 move-out rows cost 5.3 s; rent roll over 1,750 leases exceeds the 15 s statement timeout and fails (report, CSV and PDF). Cost grows rows times ledger size. Fix direction: one grouped query for the listed lease ids (account 2100 only), or an expression index on `split_part(dim_key, ':', 4)` or a lease-id column on the balance row, and cache the RLS function values.
- AC-L-02 (Medium): maintenance page loads every pending approval (2,071 rows) and renders 7.3 MB in 4.4 s (11.9 s at 5 users). Add a limit and paging.
- AC-L-03 (Medium): properties page sends 3.8 MB for 500 rows and silently caps at 500 of 2,000; needs paging and search.
- AC-L-04 (Medium): events `inventoryOverview` grows faster than linearly with the number of days (30 days 1.1 s, 90 days 5.0 s with 418 products and 6,115 orders); the inventory page takes 5 to 7 s alone and 12.8 s at 5 users.
- AC-L-05 (Medium, environment sensitive): HTTP 500 `53200 out of memory` from Postgres on the customers list during a burst; the query has eight correlated order subqueries per customer row. Treat as a low-memory machine symptom, but the query shape makes it expensive; give each product list a paged, pre-aggregated query.
- AC-L-06 (Medium): the daily scheduler on 2,000 leases takes 129 s even when nothing is billed: the planning step of `billRentDue` takes 14 s (settings read per lease), and about 115 s is spent queueing reminders and notices. A first-of-month run takes 115 s to bill 1,748 leases plus the planning. Fine for a nightly job but it will grow linearly and blocks the next hourly job if they share a worker.
- AC-L-07 (Low): when payments are recorded while rent is billed, 2 of 1,750 lease bills failed with a retry-next-run error (no money lost, 0 duplicates). The run is reported as failed; the cause behind each failure is only kept for the first one.
- AC-L-08 (Info): receipts and clearing are the slowest write path (p50 357 to 408 ms at c=8, about 15 to 18 per second); a day with a few thousand payments is fine.

## Capacity estimate (estimates, not measured on production hardware)
Production is serverless Next.js on Vercel with a pooled Neon Postgres. What I measured: one Node server on a loaded 8-core laptop handled about 6 to 12 requests per second on paged pages and under 1 per second on the heavy pages. Because the heavy pages are database-bound (seconds of SQL per view) rather than CPU-bound in Node, serverless scaling will not help them: each open view holds a database connection for seconds, so a Neon pooler with a few dozen connections would be exhausted by about 10 to 20 people opening move-out, maintenance or the properties list at once. A company with a few hundred units should be comfortable now; at 1,000 to 2,000 units the move-out page, rent roll report, maintenance page and inventory page need the fixes above first. Month end, statements and payouts are fast enough at 2,000 units (under 2 minutes in all).

## Not covered
- Browser metrics (TTFB, LCP, CLS, bundle size per route) were not measured; the pages above are server-side rendered, and the HTML size column shows the heavy ones (3 to 7 MB).
- The public customer quote page (`/q/<token>`) was not load tested: seeded orders have no emailed token and tokens are stored encrypted.
- Card payments (Stripe) and real email were not used; outbox mode only (13,000+ outbox rows created).

## Teardown
Confirmed: my :3030 server (PID 8424) is stopped and nothing listens on 3030; database `alexa_load` is dropped (no longer in pg_database; seeded users, orders, leases and the 13,000 outbox rows went with it); my temporary helper files in packages/db were deleted (git status shows only docs/qa/2026-12-07 as untracked); nothing was added to git; the shared :3020 server still answers and `rental_property` was never written to. Postgres :54329 left running for the other testers.
