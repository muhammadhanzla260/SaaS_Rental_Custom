# Rent Hatch performance and scale brief (for the Researcher)

Author: Alexa Collins. Date: 2026-11-26. Read-only brief. Sources: `docs/qa/2026-11-19/alexa-performance.md` (round 1), `docs/qa/2026-11-24/alexa-performance.md` (round 2), and a few single-user timings taken today. No load was run for this brief.

## 1. Read this first: which numbers are comparable

- Rounds 1 and 2 were measured against a PRODUCTION build (`next start`) on a shared 8-core Windows machine, with the database on the same machine (no network hop). Real users on Vercel plus a hosted database will add network time per request (estimate, not measured).
- The extra timings from today (section 3) came from `localhost:3000`, which is a Turbopack DEV server. Dev is much slower than production (5-9 s on the first hit of a page, 0.5-1.6 s warm, against 40-260 ms warm in the production build). Do NOT put the dev numbers in a competitor comparison.
- Rent Hatch has no front-end metrics (LCP, CLS, throttled phone) and no bundle sizes per route. They were never measured. Running the method in section 7 on Rent Hatch staging or a production build creates them.

## 2. Page load times, production build, single user, warm p50 (server time, round 1; about 2,500 event orders and 3,000 customers)

| Screen | HTML KB | Cold ms | Warm p50 ms |
|---|---|---|---|
| Event dashboard | 64 | 107 | 77 |
| Event orders list | 598 (47 after paging fix, round 2) | 468 | 261-437 (round 1) |
| Event customers | 344 (117 after paging fix) | 186 | 102-196 |
| Event invoices | 431 | 320 | 139-230 |
| Event calendar, month view (default) | 73-117 | 1,575 | 1,000-1,600 with 979 open quotes; 130 with 300 open quotes after the fix (round 2, not like for like) |
| Event calendar, week / day | 79-83 | - | 79 / 50 |
| Server action: price a quote | - | - | 64 (p95 132) |
| Server action: customer search | - | - | 72 (p95 124) |
| Cars vertical: fleet list / calendar / dashboard | 84-148 | 158-432 | 95-242 |

Large car fleet (4,000 vehicles, round 2): fleet list 64 ms, class page 56 ms, vehicle page 33 ms, fleet calendar about 300 ms (slowest), customers (1,500) 71 ms. A 145 KB photo: 34 ms serial, served `public, immutable, s-maxage 1 year`, fine behind a CDN.

Customer-facing pages (public booking page `/book/<slug>`, quote link `/q/<token>`): not timed as single-user latency in rounds 1-2. Round 2 measured the search action only: 108 ms serial with 6 vehicle classes, 171 ms with 20 (cars vertical, finding AC2-01). Today on the dev server: `/book/freedom-fun-demo` 0.32-0.41 s (21 KB HTML), `/book/marina-drive-demo` 0.70 s. These are upper bounds. No `/q/<token>` timing exists.

## 3. Extra timings taken today (DEV server, single user, demo owner, Freedom Fun USA events workspace, 6 requests each; first number is the cold compile)

Dashboard 1,325 then 660-950 ms; calendar 8,838 then 790-1,160; orders 6,470 then 530-1,180; customers 1,340 then 490-715; products 5,787 then 730-1,490; inventory 8,050 then 870-1,780; invoices 5,425 then 1,040-1,640; reports 6,614 then 790-1,525; new order form 1,260 then 970-1,490 (120 KB HTML, the heaviest); locations settings 1,014 then 700-1,430. Sign-in API call 2.2 s. HTML sizes 34-120 KB. Use only for the relative weight between screens.

## 4. Behaviour by business size

Realistic US party rental (5-60 units, 1-3 locations, busy Saturdays): far below what was tested (hundreds of products, thousands of customers, 2,500+ orders, 4,000 cars). In production every list and calendar was under a second, DB queries took 1-8 ms. Estimate: 10-20 staff on heavy pages at once is comfortable (10 staff clicking every 2-3 s is about 4 req/s against a 13-16 req/s ceiling). A Saturday of a few hundred online bookings per hour is far below the measured 12-17 online bookings per second on one class. I did not simulate a public-page traffic spike with real data; the public weak spot is search (section 6).

Large business (thousands of orders, 4,000 cars, 7,000 customers): reading is still fine, lists are paged to 50 rows and DB plans are index-only or small scans. The ceiling is CPU on one Node process, not the database: about 13-16 req/s on heavy authenticated pages. 10 users saturate it; at 100 users p50 was 7.5-10 s with zero errors; at 200 users 19 s, memory 1.5 GB, back to 420 MB afterwards. On serverless hosting each request gets its own instance, so this becomes a cost and database-connection question rather than queueing (estimate). A risk at much bigger fleets: no (tenant, plate) index.

## 5. Concurrency and double booking (measured, real server actions over HTTP)

- 105 parallel holds on a 45-car class: exactly 45 ok, 60 "No car left", 0 errors. Round 2: 100 parallel online bookings on 40 cars: exactly 40 ok, 60 refused, 0 non-200.
- Last unit: 50 parallel holds on the last car gave exactly 1 success, in both rounds (round 2 mixed 40 online and 10 staff).
- 160 mixed parallel flows (online, staff hold and confirm, event orders): 160/160 ok, 0 duplicate order numbers, 0 duplicate invoice numbers, car and event prefixes never mixed.
- Confirm versus cancel race (40): 0 errors, no stuck holds, no duplicate invoices. Same payment webhook sent 50 times at once: 1 processed, 49 "already processed". Hold-expiry job: 300 stale holds in 4.4 s.
- Caveat: these tests exercised the cars availability engine. I did not run a parallel last-unit test on event-rental inventory (quantity of bounce houses per date) in these two rounds. Do not claim it to a prospect without checking.
- The weak point is speed, not correctness: 120 parallel booking flows took 21 s (round 1), 160 took 19.6 s (round 2), about 8 flows/s on one branch. A single user sees normal latency (hold 134 ms, confirm 232 ms).

## 6. Known limits and what is deferred to launch

- Shared rate limiting and firewall (deliberately deferred): the in-app limiter is per process and per address. Rotating addresses still get through. Rotating-address floods at 100 connections raised the real-user page p50 from about 0.33 s to 2.7-7.5 s depending on flood type, with no errors. Single-address floods now get 429 and hurt less (2 s instead of 4-5 s). Needs a CDN/WAF in front and a shared (Redis-type) limiter at launch.
- Sign-up spam with rotating addresses: 245 accounts in 20 s (captcha/firewall deferred). Login brute force is limited per account (5 tries then 429), but distributed attempts on unknown emails still cost about 18 password hashes per second.
- Large request bodies are read before refusal: 5 MB to the webhook gave 413 but memory rose 604 to 900 MB; 8 MB to `/book` gives HTTP 500 and memory reached 1 GB. Cap at the host.
- Public search has no throttle and costs 22-44 DB commits per search (AC2-01); junk public-booking requests hit the DB (AC2-02). Both medium.
- Not measured at all: front-end metrics (LCP, CLS, phone), bundle size per route, multi-hour soak, payments under load, the worker under load. Round 1 showed 300 slow sockets and 300 live streams had no effect (not re-tested).
- Hosting estimate: on Vercel the DB needs a pooler (20 connections per instance in the code). All capacity numbers are single-process, shared-machine measurements; a dedicated host is probably 1.5-3x faster (estimate).

## 7. Method for the Researcher: repeat on competitor trials, from a browser

Goal: same-shaped numbers for InflatableOffice, Event Rental Systems and Bounce Rental Solutions, using a trial account and Chrome only.

Setup (once per product)
1. Same machine, same network, same browser (Chrome) for every product. Use an Incognito window for logged-out pages, and a normal window with extensions disabled for logged-in pages. Note the time of day.
2. DevTools open, Network tab. Tick "Disable cache" for cold runs; leave cache on for warm runs. Throttling: none for desktop. For the phone profile use device mode (Moto G Power or iPhone), Fast 4G, CPU 4x slowdown.
3. If the trial allows, load realistic data (about 30-60 inventory items, 200 customers, 100 orders). If not, write the volume down and flag the row "small data".

Pages to time (the same 8 per product)
1. Public booking page (customer storefront or "book online"), logged out.
2. Public quote or invoice link a customer receives (open it from the email or the order's share link), logged out.
3. Customer pay or sign page if there is one (do not pay), logged out.
4. Owner dashboard after login.
5. Orders / bookings list.
6. Calendar, month view (Rent Hatch's slowest page historically).
7. Customers list.
8. New order form, then the action "add one item and see price and availability update".

How to measure each page
- Navigation timing: after the page loads, paste this into the Console and record ttfb, fcp, load, transferKB:

```js
(() => { const n = performance.getEntriesByType('navigation')[0]; const f = performance.getEntriesByName('first-contentful-paint')[0]; return { ttfb: Math.round(n.responseStart), fcp: Math.round(f ? f.startTime : NaN), load: Math.round(n.loadEventEnd), transferKB: Math.round(n.transferSize / 1024) }; })()
```

- LCP and CLS: Lighthouse panel, Navigation mode, Performance category only, one Mobile run and one Desktop run, for the three public pages (rows 1-3). For logged-in pages, use Lighthouse if it keeps you signed in; otherwise use the Performance panel, record a reload, and read the LCP marker and the Layout Shifts lane.
- Page weight and request count: the Network tab status bar (requests, transferred).
- Action latency (row 8): click the action and read the Waiting (TTFB) time of its single fetch request in the Network tab.

How many runs
- One throwaway run (the cold start is slow everywhere), then 5 timed runs per page per condition (cold = hard reload with cache disabled, warm = normal reload). Record the MEDIAN as p50 and the worst as max; do not average. Do all pages of one product in one sitting (about 30 minutes) and repeat the first page at the end to check drift. If 5 runs differ by more than 2x, add 5 more and note "noisy".
- Phone profile: 3 runs, rows 1-3 and the dashboard only.

Record per cell: median TTFB ms, median load ms, LCP ms (public pages), CLS, transferred KB, request count, plus notes: "small data", logged in or out, server region or CDN seen in response headers (`server`, `x-vercel-id`, `cf-ray`), and any spinner that delays useful content.

Do NOT run automated load or scripts against competitor sites or submit real payments. Single-user clicks only, as in a normal trial.

Capacity cannot be measured from a trial. Record what their documentation or support says. The one browser-visible test: open the same item and date in two windows (staff and public page, or two staff users), book the last unit in both within seconds, and note whether the second gets a clear "no longer available" message or a double booking.

## 8. Ready-to-fill table (Rent Hatch filled; competitors blank)

Rent Hatch values are server-side times from my production-build tests (single user, warm p50, database next to the app), not browser navigation timing. "n/m" means never measured. For a fair comparison, have the Researcher measure Rent Hatch with the section 7 method on staging too.

| Measure | Rent Hatch (events workspace) | InflatableOffice | Event Rental Systems | Bounce Rental Solutions |
|---|---|---|---|---|
| Data volume used | about 2,500 orders, 3,000 customers (round 1); 300 quotes, 800 customers (round 2) | | | |
| 1. Public booking page load (ms) | n/m in production; dev server 320-700, 21 KB HTML | | | |
| 1. Public booking page LCP / CLS | n/m / n/m | | | |
| 1. Availability search action (ms) | 108 (6 classes), 171 (20 classes), cars vertical | | | |
| 2. Customer quote link load (ms) | n/m | | | |
| 3. Customer pay / sign page load (ms) | n/m | | | |
| 4. Owner dashboard, warm (ms) | 77 | | | |
| 4. Owner dashboard, cold (ms) | 107 | | | |
| 5. Orders list, warm (ms) | 261-437 (598 KB); paged 47 KB in round 2 | | | |
| 6. Calendar month view, warm (ms) | 1,000-1,600 (979 quotes); 130 (300 quotes, after fix) | | | |
| 6. Calendar week / day (ms) | 79 / 50 | | | |
| 7. Customers list, warm (ms) | 102-196 (117 KB paged) | | | |
| 8. Quote price action (ms) | 64 p50, 132 p95 | | | |
| 8. Customer search action (ms) | 72 p50, 124 p95 | | | |
| Typical owner page weight (KB HTML) | 34-120 | | | |
| Phone (Fast 4G, 4x CPU) LCP, public page | n/m | | | |
| Last-unit double-booking test | exactly 1 winner of 50 parallel (cars); event inventory not tested | | | |
| Heavy-page throughput per server process | about 13-16 req/s (shared machine) | n/a | n/a | n/a |
| Stated or observed rate limits | 60 writes/min and 1,200 requests/min per address; shared limiter and firewall deferred to launch | | | |
| Server region / CDN seen | n/a | | | |

## 9. Honest summary for a comparison

- Strong: correctness under contention (no oversell, no duplicate numbers), fast reads in the production build (tens to a few hundred ms), recovery after floods without restart.
- Weak or unproven: one-process CPU ceiling for heavy pages (13-16 req/s), the month calendar was slow with many open quotes (about 130 ms at 300 quotes after the fix), booking under heavy contention (about 8 flows/s), no LCP or phone data, public search cost, protection against many-address abuse (deferred to CDN/WAF plus a shared limiter).
- No competitor number exists yet; every competitor cell in section 8 stays blank until measured.
