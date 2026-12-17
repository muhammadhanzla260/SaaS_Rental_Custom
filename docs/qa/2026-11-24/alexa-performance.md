# Performance re-test (Alexa Collins), 2026-11-24

Tests only. No code, git or .env changes. Server: production build on :3010, DB `rental_fix`. Machine shared with 3 other QA agents (8 cores), so absolute numbers are noisy; ratios matter. Real-user probe = fleet calendar page (baseline p50 330 ms) plus a quote action (baseline p50 34 ms), signed in, while junk traffic ran. "rot" = a new client address per request, "single" = one address, "forge" = random leftmost X-Forwarded-For entries with a fixed real client.

## Setup
Throwaway workspaces (all `qa-alexa-*`, owner qa-alexa-owner@example.test):
- qa-alexa-cars: AE, 425 catalog models, 4,000 vehicles (8 photos each, 145 KB PNG), 1,500 customers, ~980 confirmed reservations, online booking instant.
- qa-alexa-us: United States preset, 20 classes, 400 vehicles, online booking instant.
- qa-alexa-mix: cars + events in one workspace, 120 cars, 600 event orders (300 quoted), 800 customers.

## Earlier AC items

| ID | Status | Numbers |
|---|---|---|
| AC-01 real traffic not protected | Partly fixed; remainder is the deliberately deferred edge/shared limiter | Forged leftmost X-Forwarded-For is ignored: 50 connections forging, 60 requests served, 4,554 got 429. Single-address floods at 100 conn: 700-830 req/s of 429, real page p50 2.0-2.4 s (was 3.9-4.6 s). Rotating-address floods still hurt: random paths 653 req/s, real page 7.5 s; slug-shaped paths 1,080 req/s, 4.2 s; bogus action id 2.3 s. Server still queues everything on one event loop. |
| AC-02 sign-up spam | Verified fixed in-app; rotating addresses still open (captcha/firewall deferred) | One address: 5 accounts, rest refused. Honeypot: 0 accounts. Rotating: 245 accounts in 20 s (12/s), real page 3.6 s. 250 confirmation mails written to outbox. |
| AC-03 login brute force | Verified fixed per account; distributed attempts still open | One account, rotating addresses: 5 x 401 then 4,069 x 429 (204 req/s), no hashing, real page 1.07 s. Unknown emails, rotating: 18 attempts/s hashed, real page 4.6 s (was 2.2-4.3 s). |
| AC-04 unknown workspace with session | Verified fixed | 98 req/s at p50 1.0 s (was 25/s at 4.5 s); real page 3.2 s (was 10.3 s). |
| AC-05 bad /q tokens | Improved, partly open | Rotating: 126 req/s p50 754 ms (was 64/s, 1.5 s); real page 2.7 s (was 7.1 s). `.ics` variant 364 req/s. One address: 71 x 404 then 429. Only ~126 req/s, so unknown tokens are not fully answered from memory. |
| AC-06 event calendar month | Verified fixed | 130 ms p50 / 75 KB with 300 open quotes (was 1,000-1,600 ms with 979). Volume differs, not like for like. |
| AC-07 heavy lists, 13 req/s | Payload fixed, ceiling still open | Lists are 50 rows (event orders 47 KB vs 598 KB, customers 117 KB vs 340 KB). 11-page mix ramp: 1 user 7.3 req/s; 10 users 9.3 (p50 1.0 s); 25 users 13.7 (1.7 s); 50 users 14.5 (3.2 s); 100 users 15.9 (7.5 s), 0 errors. Same ~14-16 req/s per process ceiling; app CPU, DB plans are 1-8 ms. |
| AC-08 big bodies | Still open | 5 MB webhook: 413 but RSS 604 to 900 MB. 8 MB to /book: HTTP 500 (487 of 487), RSS 237 to 1,007 MB. 2 MB to sign-in: clean 413. The 12 MB edge cap (packages/core/src/edge.ts:147) is above what Next's proxy layer buffers, so bodies are still read before refusal. |
| AC-09 booking contention | Verified improved | 100 parallel online bookings on a 40-car class: exactly 40 ok, 60 "No car left", 0 non-200, 5.7 s and 7.4 s (was 105 holds in 11.9 s). 160 mixed flows (60 online, 40 staff hold+confirm, 60 event orders) at once: 19.6 s, 160/160 ok (was 120 flows in 21.4 s). |
| AC-10 per-address write limit | Not re-tested | Staff writes are counted per session (proxy.ts). |
| AC-11 slug probing | Verified fixed | Single address: 60 redirects then 429 and a 10-minute block. |
| AC-12 abort log noise | Not re-tested | Log not inspected. |
| AC-13 hold expiry batches | Not re-tested | Job not run. |

## Concurrency and numbering (mixed workspace)
- Car and event at once: 0 duplicate order numbers, 0 duplicate invoice numbers. Prefixes stayed separate: cars R-DXB-/R-MAR-, events Q-DXB-.
- Last unit: after one cancel, 40 online + 10 staff holds in parallel gave exactly 1 success; active holds equal capacity (40); 0 HTTP errors.

## New findings

| ID | Severity | Finding | Evidence | Cause / fix direction |
|---|---|---|---|---|
| AC2-01 | Medium | Public search is expensive and has no search throttle | Serial 108 ms (6 classes), 171 ms (20 classes); roughly 22 and 44 DB commits per search (upper bound, shared DB). Rotating addresses: 13-18 req/s (6 classes), 8-11 req/s (20 classes); at 50 connections search p50 3.0 s / 5.1 s; real page 0.33 s to 0.8-1.4 s, real action 34 ms to 380-610 ms. One address is capped at 60/min by the anonymous write limit. | `packages/verticals/cars/src/infra/online.ts:94-99`: one quote plus one availability transaction per class, sequential, on every request. Quote all classes in one transaction, cache settings/rates briefly, cache results per (branch, dates, driver), add a search limit in `apps/web/src/server/actions/online-booking.ts:24`. |
| AC2-02 | Medium | Junk public-booking requests hit the DB every time | Unknown slug page 140 req/s (p50 0.7 s, real page 2.8 s); search with unknown slug 312 req/s; honeypot post 191 req/s; invalid post 167 req/s; real page 1.3-2.8 s in each. | `online-booking.ts:11-16,35-39`: `liveTenant` (DB) runs before the honeypot check and has no negative cache. Check honeypot first, negative-cache unknown slugs 30 s, cache live tenants. |
| AC2-03 | Medium | Oversized body to /book returns 500 and balloons memory | 8 MB: 487 x 500, RSS 237 to 1,007 MB at 50 connections. | Edge cap 12 MB for everything (`edge.ts:147`); use a small cap for /book and auth actions, and cap at the host. |
| AC2-04 | Low | Fleet list rows carry the whole photos array | Fleet list 248 KB for 50 cars (~5 KB each); size stays flat from 1,000 to 4,000 cars (paged, good). | `packages/verticals/cars/src/infra/fleet.ts:216-240` selects `photos`; send the cover only. |
| AC2-05 | Info | Photo serving | One 145 KB photo: 34 ms serial; 50 connections 102 req/s (14 MB/s), p50 478 ms; 100 connections p50 1.1 s; headers public immutable, s-maxage 1 year. Fine behind a CDN. | Per-address 1,200/min limit effect on photo-heavy pages was not measured (run interrupted). |

Large fleet (4,000 cars): fleet list 64 ms p50, class page (3,134 cars) 56 ms / 181 KB, vehicle page (8 photos) 33 ms, fleet calendar ~300 ms (slowest), customers (1,500) 71 ms. EXPLAIN ANALYZE: availability count 2.0 ms (seq scan of 4,539 rows), hold overlap 2.2 ms (index-only), fleet list 3.4 ms, search `q` 6.8 ms. Risk only at much larger fleets (no (tenant, plate) index; sorts by plate).

## Capacity (ESTIMATE)
On Vercel each request gets its own instance, so event-loop queueing becomes cost, and the DB pool (20 per instance) needs a pooler. One process here served about 14-16 heavy page req/s, 600-1,000 junk req/s, 10-18 public searches/s, 12-17 online bookings/s on one class.

## Not re-tested
SSE and slow connections, front-end metrics, soak/memory growth, the 10-bookings-per-address-per-hour limit and rotating-address booking spam, AC-10/12/13, photo traffic against the per-address limit.

## Cleanup
Deleted all `qa-alexa-*` workspaces, all `qa-alexa` users, and my 250 mail and 1,458 outbox files under `Rental_fix/.data`. Verified 0 tenants, users and customers left. Worker never run; no databases dropped. Scripts are in the session scratchpad (`scratchpad/r2`).
