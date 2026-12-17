# Alexa Collins: live speed and low-concurrency latency, 14/15 Dec 2026

Status at last save: PART 1 (signed-out measurements) DONE. PART 2 (signed-in pages, server actions, mail speed) is WAITING FOR GMAIL, see section 8.

Targets: https://renthatch.org (site), https://app.renthatch.org (events), https://property.renthatch.org (property). Code reference origin/main 6aa3395 (read only).

## 0. Created on live (for the cleanup list)
Nothing. No workspace, user, sign-up, form submission or row was created by me. No sign-up slot was used (W2-4 qa1214-x-ev is unused, ledger untouched). The live DB was only read (see section 6).

## 1. Setup and method
- Tester machine: Windows 11 laptop, Node v24.18, Chrome 158.0.8127.108 headless via puppeteer-core and Lighthouse 13.8.0 (own temp profiles under the scratchpad, never the user's Chrome). The machine is outside the US; the Vercel edge that answers me is bom1 (Mumbai). Connection: ordinary broadband, not throttled except where Lighthouse simulates 4G.
- Time of day: 14 Dec 2026 about 20:00 to 21:00 UTC (machine clock), light traffic assumed. All runs from one location, so absolute numbers include about 50 ms (Vercel edge, ICMP average 51 ms) or about 294 ms (site host in Phoenix, ICMP average 294 ms) of pure network round trip.
- Load: HTTP GET only, concurrency 1 then 3, a 150 ms minimum gap per worker (at most about 8 requests/s overall, limit was 20), 20 runs per page per concurrency, no writes, no authentication, stop rule at the first 429 or 5xx cluster (none happened: every response was 200). I deliberately did NOT probe non-existent slugs or tokens (/book, /q, /rentals, /apply, /sign, /job): the proxy blocks an address for 10 minutes after 20 not-found requests per minute (EDGE_LIMITS.notFound) and all testers share one IP.
- Tools and commands (raw output and scripts are in `shots/alexa-raw/`):
  - Latency: `node lat.mjs 20 <urls>` (own script, Node fetch with gzip/br, measures time to headers = TTFB and time to full body; p50/p95/p99 by nearest rank; output `site.jsonl`, `app.jsonl`).
  - Page speed: `node lh.mjs <mobile|desktop> <runs> <urls>` (Lighthouse API, performance + best-practices, default presets: mobile = Moto G class, simulated slow 4G, 4x CPU; desktop = 1350x940 desktop preset). 3 runs for /, /pricing, /cars, 1 run for every other page (median shown where 3 runs). Output `lh.jsonl`, summary `lh_table.txt`.
  - Browser checks: `node net.mjs` (requests per page, hosts, transfer by type, console errors) and `node cls.mjs` (layout-shift sources, LCP element).
  - DB: `node ex.mjs` (EXPLAIN only, inside a READ ONLY transaction, as the app role `rental_app`, no ANALYZE) and `node q.mjs` (catalog SELECTs in a READ ONLY transaction).
  - Headers and sizes: `curl -s -D - -o /dev/null`, `curl -w "%{size_download}"`, `ping -n 3`.
- Local baseline of 7 Dec: only where one exists (listed in section 7); there is none for the site or the sign-in pages.
- Housekeeping note: I ran `git fetch` once in Rental_apps to confirm origin/main (it printed 6aa3395 and changed nothing visible). I made no other git calls except `git show` / `git grep` / `git ls-tree` on origin/main.
- Housekeeping note 2: while listing env var names I printed two secret values from `Rental_custom/.env.production` to my own tool output by mistake (a sed that did not mask them). They went nowhere else (not in this report, not in any file or request). The owner may want to rotate them; I do not consider that required by this QA.

## 2. SCOPE.md section 6 checklist (ticked)
- [x] Site: every sitemap page: TTFB, LCP, CLS, TBT, bytes, requests, caching, compression, mobile and desktop. Sections 3.1 and 3.2. (Videos: none exist, see 3.4.)
- [ ] App pages (events), signed in: workspace home, orders list, order builder, quote page /q/<token>, inventory, calendar, customers, reports. **BLOCKED: untested.** Needs a QA1214 workspace; sign-up needs the emailed code and the Gmail connector still shows muhammad.hanzla@fams.com (checked 14 Dec ~20:10 UTC; re-check result in section 8). Signed-out events pages are done (3.3).
- [ ] App pages (property) signed in and public token pages (rentals, apply, sign, tenant and owner portals). **BLOCKED: untested.** Same reason, plus no property workspace of mine exists and I may not touch real clients' slugs. Property sign-in, register, terms, privacy are done (3.3).
- [x] API latency: /api/health (both apps) and /api/public/site-pricing (headers, who calls it): section 4. Server action timings from the browser network log: **BLOCKED: untested** (needs sign-in).
- [x] Region and DB distance: section 5.
- [x] Queries (SELECT/EXPLAIN only) at current live sizes for F-46 to F-50: section 6.
- [x] Client side: JS per route, console errors, fonts, third-party scripts: section 3.4. (Hydration error on /customers F-44 is a signed-in page: **BLOCKED: untested**.)
- [ ] Mail speed (sign-up code, quote send, tenant invite). **BLOCKED: untested**, Gmail connector shows fams.com.
- [x] Rate limits as a performance feature: read from code only, section 6.4 (no probing).
- [x] Report numbers with units, sample size, time of day, location, and 7 Dec baseline where one exists: sections 1 and 7.

## 3. Results

### 3.1 Site, HTTP latency (signed out, 20 runs at c=1, then 20 at c=3; ms)
"Decoded KB" is the HTML size after decompression. Wire size of the HTML (curl, br) for the biggest pages: /pricing 24.8 KB (decoded 202.7), /features 23.3 (211.7), /cars 26.3 (160.8), /events 28.2 (173.2), /agents 30.0 (253.9), /property 20.8 (114.7), / 10.2 (47.8). gzip-only /pricing 32.3 KB. All pages are served compressed (br). All HTML is `cache-control: public, max-age=0, must-revalidate` with `last-modified`; a conditional GET returns 304 (checked on /pricing).

| Page | decoded KB | c=1 TTFB p50/p95 | c=1 total p50/p95/p99 | c=3 TTFB p50/p95 | c=3 total p50/p95/p99 | c=3 req/s |
|---|---|---|---|---|---|---|
| / | 46.7 | 315/335 | 316/336/1300 | 320/922 | 321/933/953 | 7.6 |
| /pricing | 198 | 315/341 | 326/355/357 | 314/1237 | 326/1293/1508 | 6.5 |
| /features | 206.8 | 317/338 | 324/342/378 | 311/1176 | 322/1180/1218 | 7.1 |
| /cars | 157 | 315/361 | 319/383/400 | 327/1254 | 381/1261/1285 | 6.1 |
| /property | 112 | 317/385 | 321/388/389 | 315/1215 | 317/1220/1257 | 7.0 |
| /about | 110 | 315/397 | 318/403/1490 | 319/1149 | 321/1151/1263 | 6.9 |
| /agents | 247.9 | 322/347 | 333/364/635 | 302/1153 | 313/1161/1163 | 7.4 |
| /blog | 107.5 | 317/330 | 320/356/361 | 306/1162 | 311/1164/1203 | 7.3 |
| /blog/stop-double-booking-bounce-houses | 109.4 | 320/352 | 325/359/405 | 311/1176 | 316/1179/1222 | 7.2 |
| /blog/switching-from-spreadsheets | 109.4 | 314/325 | 317/329/380 | 312/1266 | 315/1271/1283 | 7.1 |
| /careers | 106.1 | 315/326 | 319/328/329 | 313/1178 | 315/1184/1240 | 7.0 |
| /changelog | 109.7 | 314/330 | 319/334/334 | 315/1253 | 319/1256/1292 | 7.0 |
| /contact | 112.6 | 314/329 | 317/331/333 | 312/1161 | 313/1163/1182 | 7.3 |
| /demo | 130.9 | 316/325 | 321/331/333 | 306/1129 | 310/1131/1167 | 7.4 |
| /events | 169.2 | 318/346 | 327/353/355 | 323/1197 | 331/1204/1237 | 6.9 |
| /events/features | 118 | 316/367 | 321/373/380 | 310/1304 | 313/1307/1321 | 7.1 |
| /events/how-it-works | 105.8 | 319/403 | 322/405/418 | 314/1199 | 318/1202/1240 | 7.1 |
| /help | 111 | 315/330 | 319/334/334 | 313/1166 | 315/1168/1247 | 7.0 |
| /integrations | 137 | 314/325 | 319/350/620 | 321/1196 | 330/1199/1282 | 6.5 |
| /legal/acceptable-use | 105 | 314/324 | 318/328/334 | 309/1187 | 311/1196/1214 | 7.3 |
| /legal/cookies | 105.3 | 317/328 | 320/331/337 | 311/1223 | 313/1225/1236 | 7.2 |
| /legal/dpa | 105.2 | 319/326 | 321/331/331 | 303/1154 | 305/1157/1187 | 7.4 |
| /legal/privacy (302 to app) | 0.8 | 308/332 | 308/332/373 | 310/910 | 311/910/937 | 8.0 |
| /legal/terms (302 to app) | 0.8 | 308/327 | 308/327/328 | 312/938 | 312/938/938 | 6.6 |
| /quiz | 139.1 | 316/332 | 321/376/622 | 300/1128 | 303/1133/1151 | 7.6 |
| /security | 112.8 | 318/327 | 322/338/341 | 312/1136 | 314/1138/1208 | 7.1 |

Reading: at c=1 the site answers in 315 ms p50 everywhere, which equals the 294 ms ICMP round trip to the host plus about 20 ms: the server time is negligible, distance is the cost. The c=3 p95 of 0.9 to 1.3 s on every page is the three new TLS connections opened at the start of each c=3 phase (INFERENCE: the p50 is unchanged and only the first 2 to 3 samples of each phase are slow; I did not capture connection timings). No 429, no 5xx, no errors in 1,040 site requests.

### 3.2 Site, Lighthouse (cold cache per run; mobile = 4x CPU + slow 4G simulation; desktop preset)
Columns: perf score, LCP ms, FCP ms, CLS, TBT ms, total transfer KB, requests, JS KB, font KB. `runs` is 3 where marked (median shown; CLS shown as max of the 3 where it differs).

| Page | Mobile perf / LCP / FCP / CLS / TBT | Desktop perf / LCP / FCP / CLS / TBT | KB / req / JS KB / font KB (mobile) | runs m/d |
|---|---|---|---|---|
| / | 88 / 1742 / 1147 / 0.000 / 382 | 80 / 582 / 505 / **0.428** / 14 | 114 / 8 / 5 / 98 | 3/3 |
| /pricing | 90 / 1550 / 1538 / 0.002 / 382 | 99 / 629 / 607 / 0.013 / 9 | 135 / 12 / 10 / 99 | 3/3 |
| /cars | 80 / 2158 / 1937 / 0.002 / 614 | 99 / 798 / 725 / 0.002 / 59 | 130 / 8 / 5 / 98 | 3/3 |
| /about | 84 / 1536 / 1063 / 0.001 / 605 | 98 / 414 / 272 / 0.001 / 96 | 119 / 8 / 5 / 99 | 1/1 |
| /agents | 86 / 1634 / 1305 / 0.004 / 535 | 99 / 532 / 347 / 0.037 / 55 | 134 / 8 / 5 / 99 | 1/1 |
| /blog | 87 / 1565 / 1251 / 0.000 / 501 | 99 / 446 / 415 / 0.001 / 47 | 119 / 9 / 6 / 99 | 1/1 |
| /blog/stop-double-booking-bounce-houses | 88 / 1271 / 1271 / 0.000 / 447 | 99 / 421 / 421 / 0.001 / 66 | 119 / 8 / 5 / 99 | 1/1 |
| /blog/switching-from-spreadsheets | 87 / 1310 / 1310 / 0.000 / 497 | 99 / 448 / 448 / 0.024 / 47 | 119 / 8 / 5 / 99 | 1/1 |
| /careers | 83 / 1655 / 1333 / 0.000 / 648 | 98 / 616 / 566 / 0.001 / 0 | 118 / 8 / 5 / 98 | 1/1 |
| /changelog | 89 / 1595 / 1267 / 0.000 / 421 | 99 / 527 / 438 / 0.001 / 41 | 119 / 8 / 5 / 99 | 1/1 |
| /contact | 88 / 1732 / 1491 / 0.000 / 440 | 97 / 619 / 566 / 0.001 / 70 | 119 / 8 / 5 / 99 | 1/1 |
| /demo | 82 / 2051 / 1516 / 0.001 / 640 | 98 / 533 / 468 / 0.006 / 77 | **1115** / 13 / 8 / 99 | 1/1 |
| /events | 78 / 1874 / 1392 / 0.003 / 935 | 83 / **1877** / 1341 / 0.001 / 126 | 138 / 11 / 9 / 99 | 1/1 |
| /events/features | 77 / 2142 / 1251 / 0.004 / 949 | 98 / 580 / 430 / 0.022 / 91 | 123 / 8 / 5 / 99 | 1/1 |
| /events/how-it-works | 75 / 1904 / 1256 / 0.002 / 1142 | 99 / 506 / 443 / 0.001 / 43 | 126 / 9 / 8 / 99 | 1/1 |
| /features | 77 / 1885 / 1268 / 0.009 / 1038 | 96 / 610 / 417 / 0.009 / 129 | 127 / 8 / 5 / 99 | 1/1 |
| /help | 83 / 1702 / 1344 / 0.000 / 637 | 99 / 414 / 327 / 0.001 / 66 | 119 / 9 / 6 / 99 | 1/1 |
| /integrations | 87 / 1704 / 1490 / **0.155** / 291 | 98 / 625 / 570 / 0.001 / 0 | 122 / 8 / 5 / 98 | 1/1 |
| /legal/acceptable-use | 84 / 1271 / 1271 / 0.000 / 606 | 99 / 557 / 557 / 0.001 / 7 | 118 / 8 / 5 / 98 | 1/1 |
| /legal/cookies | 82 / 1421 / 1421 / 0.001 / 723 | 99 / 328 / 328 / 0.001 / 10 | 118 / 8 / 5 / 99 | 1/1 |
| /legal/dpa | 84 / 1326 / 1326 / 0.000 / 617 | 99 / 474 / 474 / 0.001 / 29 | 118 / 8 / 5 / 98 | 1/1 |
| /legal/privacy (lands on app /privacy) | 74 / 2292 / 2292 / 0.000 / 751 | 90 / 1192 / 1192 / 0.000 / 62 | 308 / 18 / 183 / 92 | 1/1 |
| /legal/terms (lands on app /terms) | 77 / 2123 / 2123 / 0.000 / 864 | 86 / 1407 / 1407 / 0.000 / 57 | 308 / 18 / 183 / 92 | 1/1 |
| /property | 74 / 2242 / 1155 / 0.006 / 1133 | 95 / 618 / 371 / 0.003 / 140 | 203 / 11 / 83 / 99 | 1/1 |
| /quiz | 79 / **2687** / 2199 / 0.008 / 562 | 89 / 1496 / 1257 / 0.001 / 71 | 131 / 12 / 11 / 99 | 1/1 |
| /security | 84 / 1689 / 1159 / 0.000 / 596 | 99 / 572 / 432 / 0.001 / 46 | 120 / 8 / 5 / 99 | 1/1 |

Lighthouse is a lab number; 1-run rows are indicative only (variance seen on the 3-run pages: mobile / perf 79 to 94, TBT 275 to 894 ms).

### 3.3 App public pages (events and property), signed out
HTTP latency (same method as 3.1; the first four are the pages a prospect sees):

| Page | decoded KB | cache-control | edge | c=1 TTFB p50/p95 | c=1 total p50/p95/p99 | c=3 TTFB p50/p95 | c=3 total p50/p95/p99 | c=3 req/s |
|---|---|---|---|---|---|---|---|---|
| app /sign-in | 34.8 | private, no-cache, no-store | MISS, pdx1 | 367/445 | 372/617/710 | 362/482 | 368/505/593 | 7.4 |
| app /register | 41.1 | same | MISS, pdx1 | 364/390 | 376/611/620 | 361/490 | 493/611/728 | 6.0 |
| app /reset-password | 32.5 | same | MISS, pdx1 | 358/378 | 364/381/416 | 363/498 | 367/592/629 | 6.8 |
| app /terms | 44.4 | same | MISS, pdx1 | 364/403 | 585/620/629 | 357/592 | 580/726/855 | 5.6 |
| app /privacy | 41.3 | same | MISS, pdx1 | 357/400 | 372/588/589 | 366/589 | 374/724/897 | 6.0 |
| property /sign-in | 26.9 | same | MISS, iad1 | 331/427 | 334/430/498 | 337/468 | 340/538/558 | 7.5 |
| property /register | 30.2 | same | MISS, iad1 | 320/342 | 324/353/519 | 328/482 | 330/490/593 | 7.7 |
| property /terms | 44.8 | same | MISS, iad1 | 315/383 | 409/556/562 | 323/565 | 497/569/697 | 6.4 |
| property /privacy | 41.7 | same | MISS, iad1 | 313/351 | 352/517/554 | 319/436 | 365/530/672 | 6.4 |

All 20+20 runs, all 200, no 429/5xx. Not measured, with reasons: /verify-email (307 to /register when signed out), /onboarding and /orgs (307 to sign-in, signed-in pages), /q, /book, /invite, /rentals, /apply, /sign, /job, tenant and owner portals (need a real token or slug; not-found probing is blocked by the shared-IP 404 limit). The two `/terms` and `/privacy` pages are static legal text but are rendered on every request (edge MISS, `private, no-store`).

Lighthouse for the app pages (cold, 1 run each; mobile / desktop):

| Page | Mobile perf / LCP / CLS / TBT | Desktop perf / LCP / CLS / TBT | KB / req / JS KB / font KB |
|---|---|---|---|
| app /sign-in | 79 / 1148 / 0.000 / 886 | 100 / 348 / 0.000 / 56 | 338 / 20 / 213 / 92 |
| app /register | 84 / 1270 / 0.000 / 636 | 100 / 432 / 0.000 / 57 | 406 / 23 / 280 / 92 |
| app /reset-password | 77 / 1138 / 0.000 / 1121 | 100 / 351 / 0.000 / 30 | 337 / 20 / 213 / 92 |
| app /terms | 80 / 1171 / 0.000 / 846 | 98 / 329 / 0.000 / 127 | 308 / 17 / 183 / 92 |
| property /sign-in | 80 / 1099 / 0.000 / 693 | 96 / 328 / 0.000 / 85 | 322 / 18 / 206 / 92 |
| property /register | 83 / 1236 / 0.000 / 661 | 99 / 347 / 0.000 / 93 | 325 / 18 / 207 / 92 |
| property /terms | 80 / 1258 / 0.000 / 870 | 100 / 362 / 0.000 / 78 | 295 / 16 / 176 / 92 |

### 3.4 Client side
- JS on the wire (Lighthouse, cold): site 5 KB on most pages (up to 11 KB /quiz, 83 KB /property); apps 176 to 280 KB (events register 280, sign-in/reset 213, terms 183; property sign-in 206, register 207, terms 176). My 7 Dec budget was 130 KB shared + 40 KB per route, so the events register page is over by about 110 KB and every app auth page is over the shared part. Static legal text pages carry the same 176 to 183 KB framework JS.
- Fonts: 2 families (Bricolage Grotesque, Geist), about 98 KB woff2 on every site page and 92 KB on every app page, cached `max-age=31536000, immutable`. The site HTML has no `rel=preload` at all (0 occurrences), so fonts start only after the CSS is parsed. `font-display: swap` with a size-adjusted Arial fallback exists for Bricolage only; Geist falls back to plain Arial.
- Images and video: no `<video>`, `<img>`, `<picture>` or `<iframe>` on 25 of the 26 sitemap pages. Only /demo has video: two tours, `events-tour.mp4` 45.5 MB (4:20, 1920x1080, 60 fps, h264, about 1.4 Mbit/s) and `property-tour.mp4` 46.3 MB (5:53, 1920x1080, 60 fps, about 1.05 Mbit/s), one rendition each (no 720p or phone version, no HLS), `cache-control: public, max-age=604800`, `accept-ranges: bytes`, with a `.vtt` caption file (HTTP 200). The `<video>` has `controls preload="none" playsinline`, no autoplay (paused, readyState 0 in a real browser at 1440x900 and 390x844), posters are lazy `<img>` thumbnails of 40 and 57 KB. Even so, on load without any click Chrome issued range requests (HTTP 206) for both mp4 files (puppeteer, cache disabled, desktop and phone), and Lighthouse counts 869 KB (desktop) and 973 KB (mobile) of media transfer on /demo (see AC-10). Command: `node vid.mjs`, `ffprobe` on the two URLs.
- Third-party scripts: none seen on the site or the app auth pages (net.mjs lists only renthatch.org, app.renthatch.org, property.renthatch.org hosts; no Stripe, Plaid, analytics, map or fonts host). Site /pricing makes 1 cross-origin request to `app.renthatch.org/api/public/site-pricing` on every visit (see 4.2).
- Console: no console errors or warnings and no page errors on any of the 7 pages run through net.mjs (desktop and phone). Hydration error F-44 (/customers): **BLOCKED: untested** (signed in).
- Layout shift: see AC-01.

## 4. API latency
### 4.1 /api/health (the endpoint does `databaseHealth(db)`, i.e. a real DB round trip, body `{"ok":true}`, 11 bytes, `cache-control: no-store`; detail only with HEALTH_TOKEN, which I did not guess)
| Endpoint | c=1 TTFB p50/p95 | c=1 total p50/p95/p99 | c=3 total p50/p95/p99 | function region | runs |
|---|---|---|---|---|---|
| app /api/health | 357/405 | 360/408/438 | 360/504/542 | pdx1 (via bom1 edge) | 20+20 |
| property /api/health | 339/449 | 341/617/1094 | 329/600/688 | iad1 (via bom1 edge) | 20+20 |
First-ever request of my session: app 503 ms, property **1,357 ms** (property cold start, one sample).

### 4.2 /api/public/site-pricing (events app)
`cache-control: public, max-age=60`, `access-control-allow-origin: *`, 4.3 KB decoded, Vercel edge `HIT` on all 40 runs: TTFB p50 106 ms / p95 114 ms (c=1), 106/226 (c=3), 15.7 req/s at c=3. The 106 ms is the floor of one round trip to the bom1 edge from here. The site /pricing page (static Astro on the Phoenix host) fetches it from the browser on every visit (net.mjs: 1 request to app.renthatch.org, CORS open), so every pricing page view is one edge-cached request; the browser also caches it for 60 s. The value is therefore at most 60 s plus the edge TTL behind the real DB; a price change reaches /pricing within about 1 to 2 minutes (estimate).

### 4.3 Server action timings (create customer, send quote, record payment, create lease)
**BLOCKED: untested.** Requires a signed-in QA1214 session.

## 5. Region and distance
- Events functions: pdx1 (`regions: ["pdx1"]` in apps/web/vercel.json on origin/main); observed `x-vercel-id: bom1::pdx1::...` on every response. Events DB: Supabase pooler `aws-1-us-west-2` (Oregon), transaction pooler port 6543, role `rental_app`. Function and DB are in the same region.
- Property functions: iad1 (apps/property has no vercel.json, so this is Vercel's default region, observed `bom1::iad1::...`). Property DB: Supabase pooler `aws-1-us-east-2` (Ohio), same area. Same-region as well, but the region is not pinned in code: if the Vercel project default ever changes, property would move away from its DB without any change in the repo (INFERENCE from the missing file; the project setting itself I cannot see).
- Measured from here: Vercel edge floor 106 ms (cached HIT); dynamic pages and /api/health 330 to 370 ms; so about 230 to 260 ms of every dynamic request is edge-to-region hop plus function plus DB check, versus the 294 ms ICMP round trip to the Phoenix site host. I cannot split edge hop from DB time with the token-less /api/health (as the brief says). From a US visitor the dynamic numbers will be much lower (ESTIMATE, not measured: tens of ms of distance instead of about 230 ms).
- Static vs dynamic: site (static, Phoenix, no CDN, `max-age=0`) 315 ms; app static-looking legal pages 357 to 366 ms and sign-in 367 ms; so the apps' signed-out pages cost about the same as the no-CDN site from here.

## 6. Database (SELECT and EXPLAIN only, role rental_app, READ ONLY transactions; no ANALYZE; no data returned from tenant tables)
### 6.1 Live sizes (pg_stat_user_tables / pg_class, approximate)
- Events DB (public schema): 72 tables, 5.07 MB in total. `tenants` 3 rows, `sessions` 4, `activity_events` about 690 rows (648 kB, the biggest table), `audit_log_default` 363 rows (376 kB), `auth_throttle` 20, `orders`, `payments`, `messages` and every other table report 0 live rows. Live data volume is tiny, so no plan below can show a scaling problem at today's size.
- Property DB: public 36 tables (0.97 MB), platform 20 tables (0.47 MB), property 57 tables (1.33 MB); every table reports 0 live rows.
- App role: not superuser, not bypassrls (rolsuper false, rolbypassrls false). Through the pooler the `default_transaction_read_only` setting is not honoured, so every query was wrapped in `BEGIN READ ONLY` explicitly. No write was possible or attempted.

### 6.2 Plans (EXPLAIN without ANALYZE, a made-up tenant id so no rows exist; plans therefore show shape, not cost)
1. **F-46 property move-out held-deposit lookup** (`moveout.ts heldFor`: ledger_balances join ledger_accounts where `b.subject_id = <lease>`): `Index Scan using ledger_balances_subject on ledger_balances b (Index Cond: tenant_id = ... AND subject_id = ...)` then an index scan on `ledger_accounts_pkey`. No Seq Scan. The 7 Dec fix (generated `subject_id` column + index `ledger_balances_subject (tenant_id, subject_id) WHERE subject_id IS NOT NULL`) is present on live: **F-46 fixed (shape confirmed; cost at volume not measured)**.
2. **F-47 maintenance pending approvals** (`property.work_orders where status in ('open','awaiting_approval') order by created_at`): `Index Scan using work_orders_open (tenant_id, status = ANY)` + Sort. Plan is fine. But the code on origin/main (`pendingApprovals` in infra/maintenance.ts) is still `where a.status = 'pending' order by a.requested_at` with **no LIMIT**, and the maintenance page calls it with `Promise.all([... pendingApprovals(db, tenantId) ...])` and no paging: **F-47 present by code reading**; not measurable on live (0 rows).
3. **F-48 properties list** (`property.properties order by name limit 500`): `Bitmap Heap Scan` via `properties_tenant_id_code_key`, Sort, Limit 500. The page calls `listProperties(db, tenantId)` with no paging argument: **F-48 present by code reading**; not measurable on live.
4. **F-49 events inventory** `app_daily_availability(location, from, days, tz)`: the live function body now contains `least(greatest(p_days, 1), 62)`, i.e. the range is capped at 62 days (the 7 Dec report measured 30 vs 90 days); the plan is `Nested Loop: Index Scan products_category_idx x Function Scan generate_series`, and per product-day it calls `app_capacity()` and `app_reserved_peak()` (per-row function calls, not visible in a plain EXPLAIN). **F-49 partly mitigated (cap 62); per-product-day cost still unmeasured at volume.**
5. **AC-03 (12-04) payments report by date** `where (received_at AT TIME ZONE 'America/Chicago')::date between ...` joined to orders: `Nested Loop: Index Scan orders_tenant_id_id_vertical` then `Index Scan payments_order_idx` with the date test as a **Filter** (not an index condition). The sargable rewrite (`received_at >= from and < to`) plans as `Index Scan using payments_number_idx` with a Filter on `received_at`, because **there is no index on `payments (tenant_id, received_at)`**. Index list of `payments` on live: `payments_gateway_ref`, `payments_number_idx`, `payments_order_idx`, `payments_tenant_id_id_pk`. So the 12-04 suggestion (index + range predicate) is **not applied on live**.
6. **Orders upcoming list** `select * from orders where status in ('quote','booked') order by event_starts_at limit 50`: `Limit -> Index Scan using orders_calendar_idx` (good: ordered by the index, no sort).
7. RLS filters on the events tables include `app.location_ids`, `app.verticals`; on `payments` the location filter is a hashed subplan over orders. Same shape as 12-04; cost at 22k orders was the 12-04 problem, not visible at 0 rows.
- F-50 (daily scheduler 129 s, reminder queue): a worker job, not testable from SELECT on a 0-row database. **BLOCKED: untested.**

### 6.3 Missing-index review (indexes listed from pg_indexes)
- `orders`: tenant+number, tenant+customer, tenant+status+event_starts_at, tenant+event_starts_at (calendar), token hash. Fine for the pages seen.
- `payments`: no `(tenant_id, received_at)` (AC-06 below).
- `customers`: tenant+email, tenant+phone, pk. No index for name search (`ilike` search cannot use an index under RLS anyway, see my 7 Dec notes).
- `ledger_balances`: pkey `(tenant_id, book_id, account_id, dim_key)` and `ledger_balances_subject`. Good.

### 6.4 Rate limits as a performance feature (read from origin/main packages/edge/src/guard.ts; no probing)
`EDGE_LIMITS`: all requests 1,200/min per address (20/s); writes 60/min per address (session writes 240/min); auth 20/min; not-found 20/min then a 10-minute block; customer links (/q/...) 60/min. Counted per server instance (in memory), so on Vercel each warm instance has its own counter and the limits are approximate, not global (read from the file header "Limits are counted per server instance"). Webhook calls come from few provider addresses and use the 60/min write bucket (AC-02 of 12-04 not re-checked, no probing allowed).

## 7. Comparison with the 7 Dec local baselines
- Live sign-in/register p50 about 365 ms and /api/health 357 ms from here, versus my 4 Dec live run "page p50 570-930 ms of which about 490 ms was my network": the same kind of measurement is now lower (different route, different connection; not a like-for-like regression test). No page of the live apps was measured signed in, so no comparison with the large-data baselines (orders 0.5 s, inventory 5.2 to 6.7 s, move-out 6.6 s) is possible.
- Front-end 4 Dec local: phone FCP/LCP 2.2 to 2.5 s sign-in; live mobile Lighthouse sign-in LCP 1.15 s (different tool and preset, not like-for-like).

## 8. Gmail and the sign-up slot
- Check 2 (about 20:45 UTC, `in:inbox`, 1 result): still muhammad.hanzla@fams.com (Jira mail). A search for the last hour returned nothing.
- Check 1: Gmail connector search (`newer_than:1d`, 3 results) at about 20:10 UTC on 14 Dec returned mail for muhammad.hanzla@fams.com (Jira, to muhammad.hanzla@fams.com, `authuser=muhammad.hanzla@fams.com`). Not muhammadhanzla260@gmail.com.
- So I used no sign-up slot, wrote nothing to the sign-ups ledger (it does not exist yet at `rh-backups\live-qa-signups.txt`), and did not create any account.
- Result for the checklist: **WAITING FOR GMAIL** for every signed-in item (events app pages, order builder, quote public page, server actions, mail speed, property signed-in and token pages).

## 9. Findings
Severity scale: High = users or revenue at risk now; Medium = measurable cost for real users or a latent scaling problem; Low = polish. None of these is a wrong-product or wrong-market finding.

| ID | Sev | Finding | Evidence | Fix direction |
|---|---|---|---|---|
| AC-01 | Medium | First visit to the home page on desktop can shift the whole hero block: CLS 0.36 to 0.43 (Lighthouse desktop home: 0.428 in 2 of 3 runs, 0.007 in the third; puppeteer first cold-cache load 0.360 at t=2.8 s, next two warm loads 0.030). Shifted element `DIV.gate` (the home hero card); the LCP element is the `H1.disp` and its time was 2.46 s cold vs 0.73 s warm. Google's "good" is under 0.1. Cause: no font preload on any page (0 `rel=preload`), `font-display: swap`, Geist falls back to Arial without metric override, so the swap moves layout. | `shots/alexa-raw/cls.mjs` output (cold run, sources listed), `lh.jsonl` | Preload the two woff2 files used above the fold; add a size-adjusted fallback for Geist as already done for Bricolage; or `font-display: optional` for the hero font. |
| AC-02 | Medium | The marketing site is one origin on shared hosting in Phoenix with no CDN: TTFB 315 ms p50 from here equals the 294 ms ICMP round trip, HTML `max-age=0, must-revalidate` so every page view goes back to Phoenix (304 revalidation or full body). A Vercel edge hit is 106 ms from the same place. For the 4 Jan ad traffic (US visitors) the distance is much smaller (ESTIMATE, not measured), but any visitor away from Arizona pays the full round trip on every page and every revalidation. | `site.jsonl`, ping, `ipinfo` of 162.254.39.111 (Namecheap, Phoenix AZ), `curl -sI` | Put a CDN in front of the site (Cloudflare or similar) or give the HTML a short `s-maxage`; keep immutable assets as they are. |
| AC-03 | Low | Mobile Total Blocking Time is high for pages with almost no JavaScript: 290 to 1,140 ms (/events/how-it-works 1,142, /property 1,133, /features 1,038, /events/features 949, /events 935) with 5 to 9 KB of JS (/property 83 KB). Mobile scores 74 to 90. LCP is fine (1.1 to 2.3 s) except /quiz 2.69 s and the legal redirect targets. Cause not isolated (candidates: 160 to 250 KB decoded HTML, inline CSS parse, 98 KB fonts, under a 4x CPU slowdown). | `lh_table.txt` | Trace one page in DevTools to see the long tasks; reduce DOM/inline CSS size on /features, /agents, /events. |
| AC-04 | Low | `/legal/terms` and `/legal/privacy` are listed in the sitemap but answer 302 (temporary) to `app.renthatch.org/terms` and `/privacy`. Those app pages are 308 KB / 18 requests / 183 KB JS and mobile LCP 2.1 to 2.3 s, versus 118 KB / 8 requests for the other legal pages (/legal/cookies, /dpa, /acceptable-use stay on the site). Inconsistent: three legal pages on the site, two in the app. | `curl -w "%{http_code} %{redirect_url}"`; `lh_table.txt` rows /legal/terms, /legal/privacy | Use 301 or list the app URLs; or serve these two as static pages like the other legal pages. |
| AC-05 | Low | App auth and legal pages ship 176 to 280 KB of JS (events /register 280 KB; /sign-in 213; /terms 183), over the 130 KB shared + 40 KB route budget I set on 4 Dec; the legal pages are static text with the same framework JS. Signed-out pages are rendered per request (`private, no-store`, edge MISS) even for /terms and /privacy. | `lh_table.txt`, `app.jsonl` | Keep, but make /terms and /privacy statically generated and cacheable; trim the register form bundle. |
| AC-06 | Medium (latent) | The events payments report predicate `(received_at AT TIME ZONE tz)::date BETWEEN ...` cannot use an index and `payments` still has no `(tenant_id, received_at)` index on live (AC-03 of 12-04 not applied). At today's 0 rows it costs nothing; at the 12-04 volume it was 4x worse from 3k to 22k orders. | Section 6.2 item 5, index list in 6.3 | Range predicate on `received_at` plus index `payments (tenant_id, received_at)`, as already advised. |
| AC-07 | Medium (latent) | F-47 (maintenance page loads all pending approvals) and F-48 (properties page no paging) are still unbounded in the code on origin/main 6aa3395. Not measurable on live (0 rows) but the first property manager who imports a few thousand records will hit the 7 Dec symptoms (7.3 MB page, 4.4 s). | Code reading, section 6.2 items 2 and 3 | Page or limit both lists (as done for events lists). |
| AC-08 | Info | Property region is not pinned in the repo (no apps/property/vercel.json); it is iad1 today by default, in step with the Ohio DB. | `git ls-tree origin/main`, observed `x-vercel-id` | Add `regions: ["iad1"]` to the property project. |
| AC-09 | Medium | Cold start after idle: the first request after about 20 minutes without traffic to the two apps took 2.39 s (events /api/health) and 2.13 s (property /api/health), against 0.57 to 0.69 s for the next two requests 3 s apart (same curl, new connection each time, connect+TLS about 0.43 s of it). So a first visitor after a quiet period waits about 1.5 to 1.8 s longer. An earlier first request of my session (shorter idle) was 0.50 s events and 1.36 s property. One cold sample per app per probe, not a distribution. | Section 10 | Keep the sign-in and register routes warm (a cron ping), or accept it; matters most for the first ad click after a quiet hour. |
| AC-10 | Medium | /demo transfers 1,115 KB (mobile) and 1,013 KB (desktop), about 9x the other pages (about 120 KB), before anyone presses play: 869 to 973 KB of that is range requests to the two tour videos (`preload="none"` is set and the player stays paused, yet both mp4 files get 206 responses on load). The videos are 45.5 MB and 46.3 MB, 1080p60, a single rendition, so a phone on mobile data that presses play pulls a 1080p60 stream (about 1.05 to 1.4 Mbit/s, about 40 to 45 MB for a full watch) it cannot show. | `lh.jsonl` (media 973206 / 868778 bytes), `vid.mjs` output, ffprobe | Find what requests the mp4 on load (likely the `data-player` script) and stop it; add a 720p (or 480p) rendition and 30 fps; consider a streaming host. |
| AC-11 | Info (positive) | 1,520 requests (26 site pages and 12 app endpoints x 40) across the site and both apps at c=1 and c=3, about 8 req/s: 0 errors, 0 429, no 5xx; p50 within 3 ms of c=1 on every page; /api/public/site-pricing served from the Vercel edge on all 40 runs. | jsonl files | None. |

(AC-09 depends on section 10, which may add samples.)

## 10. Cold start probes
Command: `curl -s -o /dev/null -w "ttfb=%{time_starttransfer} connect=%{time_connect} tls=%{time_appconnect}" https://<app>/api/health`, three requests 3 s apart, started at 20:52 UTC after the apps had had no traffic from me since about 20:31 UTC (other testers' traffic on the same functions is possible, which would make the cold case look better, not worse).

| App | request 1 TTFB | request 2 | request 3 |
|---|---|---|---|
| events app /api/health (pdx1) | 2,395 ms | 685 ms | 604 ms |
| property app /api/health (iad1) | 2,132 ms | 591 ms | 569 ms |

An earlier, shorter idle: first request of the session 503 ms (events) and 1,357 ms (property).

## 11. Capacity estimate for the planned production setup (ESTIMATES, not measured on production load)
- The signed-out surface is cheap: the site is static, the app pages are small renders. Vercel serverless scales per request, so the per-process 12 to 16 page/s ceiling of my local runs does not apply; cost shows as CPU time (about 80 ms per heavy page measured locally on 7 Dec) and DB round trips.
- DB side (ESTIMATE): Supabase transaction pooler (port 6543) with `prepare: false`; each serverless instance opens up to its pool size; 50 warm instances can exceed the pooler's client limit if `DB_POOL_MAX` is not lowered (my 7 Dec note; I did not check the live setting). Today's live DB is 5 MB and holds 3 events tenants.
- Events heavy pages (inventory, payments report, customers list) were SQL-bound at 22k orders; live has none, so the first large client will show it: the missing payments index (AC-06) and F-49 per-day function calls are the ones to fix before a client with thousands of orders.
- Property heavy pages: F-47/F-48 above; F-46 fixed.
- The 4 Jan ad traffic: the site (Phoenix origin, single host) was fine at 8 req/s here; I did not test above that and will not on live. A shared LiteSpeed host with no CDN is the part to watch under a paid-ads spike (ESTIMATE; the host's capacity is unknown to me).

## 12. Cleanup confirmation
- Nothing created on live, nothing to delete. Live DB: SELECT/EXPLAIN only, READ ONLY transactions, one connection at a time, closed after each query.
- My own processes stopped: Lighthouse/puppeteer Chrome instances launched by me were closed (a few runs hung and were killed by process id). Temp Chrome profiles live under the scratchpad.
- No code, git state, environment files or secrets were changed.
