# Rent Hatch feature inventory (events first)

Refreshed 2026-11-26 by the Researcher. Baseline = the four briefs in `docs/research/briefing/` (Anna features, John platform, Robert UX, Alexa performance), each verified against code by its author, plus my own hands-on checks on the production build at http://localhost:3010 (workspace Freedom Fun USA, signed in as the demo owner).

## Hands-on status (what I SAW myself, 2026-11-26)
- Signed in (email step, password step, workspace picker listing 3 workspaces). Home dashboard renders ("Good to go", 1 upcoming booking, 3 open quotes, 4 locations). Banner nags to turn on two-step verification. Screenshot: `2026-11-26/shots/rh-home.jpg`.
- New order screen read in full: customer search or new, salesperson, 13 "how heard" sources, 7 event types, date/start/end with duration slider and cleanup buffer shown ("items blocked until 9 PM, 3 h cleanup"), address with map pin, 8 setup surfaces with fees, event-day contact with confirm tick, item grid with live "2 of 2 free" availability per product, custom line, setup map upload, notes, summary (waiver %, travel, discount %/$, coupon CODE box, tax % 8.25, deposit presets 30/50/Full/None/Custom, balance due on event day), Save draft / Send quote / Payment options. Screenshot: `shots/rh-new-order.jpg`.
- All 11 staff pages returned 200 (dashboard, orders, calendar, customers, new order, products, inventory, invoices, reports, action needed, crew board).
- NOT done by me: creating a product, quote, order or deposit, the customer quote link and the crew portal. Reason: opening an order page to find its customer link was blocked by the browser tool's guard on token-like data ("Cookie/query string data"); I did not work around it. Those rows stay code-verified only (Anna/John). I created no data and deleted nothing.

## Rent Hatch timings, same method as Alexa's brief (production build, port 3010, same machine, Chrome, single user)
In-page fetch, cache off, 6 requests per page, first dropped, median of 5 (server TTFB, HTML only). Small seed data (about 12 products, a handful of orders). Not a browser render time.

| Page | HTML KB | TTFB p50 ms | Max ms |
|---|---|---|---|
| Dashboard | 58 | 126 | 242 |
| Orders list | 44 | 124 | 139 |
| Calendar (month) | 73 | 209 | 227 |
| Customers | 53 | 108 | 127 |
| New order form | 104 | 169 | 200 |
| Products | 69 | 110 | 118 |
| Inventory | 85 | 129 | 182 |
| Invoices | 65 | 96 | 116 |
| Reports | 81 | 81 | 97 |
| Action needed | 52 | 110 | 114 |
| Crew board | 46 | 91 | 95 |

Browser navigation timing, dashboard, one warm load: TTFB 163 ms, FCP 560 ms, load 1,122 ms, 13 KB transferred (HTML compressed), 42 sub-requests. Single runs only: noisy. No Lighthouse LCP/CLS run (not available through my tools).

## Feature areas (counts verified by Anna)
93 features (about 70 full, 9 partial, 4 stubs, 8 absent); 23 event automations; 32 reports; 8 roles, 19 permissions.

| Area | Present | Gaps |
|---|---|---|
| Onboarding | 6-step wizard, regional auto-detect, setup checklist | Developer wording (SMTP, gateway); events wizard never browser-tested |
| Catalog | Products with kinds, photos, per-mode pricing, per-location price, pooled/serialized/untracked stock, per-location quantities, maintenance status, categories, duplicate | No bundles/packages, no product import, no variants, sub-rent is only an "allow overbooking" switch |
| Quote/order | Order builder, live availability, DB-enforced no-overbook, versions, price lock, duplicate, deposit presets, waiver, travel by driving miles, overtime, surfaces, location fee, discounts, tax per location | No coupon creation UI, flat tax per location (taxed at warehouse rate), no zone/ZIP delivery pricing, no dynamic day-of-week pricing |
| Weather | Rain check codes, reschedule, wallet and goodwill credit, cancel with money outcome | Credit, not cash (site copy overstates) |
| Customer side | Quote page: sign (typed name), pay deposit/full, calendar file, print | No online store or booking widget for events, no customer account, no liability waiver, no drawn signature for events |
| Payments | Stripe (own keys, saved cards, event-day auto-charge, refunds), manual methods, tips | Cards only, no Stripe webhook receiver, iPOS stub, no Square/PayPal/ACH/BNPL/wallet button, no terminal |
| Operations | Crew portal with 5-phase checklist, photo proof, GPS ETA texts, live crew board, maintenance tickets | No route planner or load sheets, checklist wording fixed, not a PWA |
| Messaging | 23 automations, 19 editable templates, own SMTP, Twilio/Quo SMS | No leads module (stub, site overstates), no two-way inbox, no survey collection, no campaigns |
| Reports | 32 reports, CSV/PDF/weekly email | No custom builder, no sales-tax-by-jurisdiction |
| Team | 8 roles, 19 permissions, per-location access, audit log, 2FA | Approvals only fed by cars |
| Integrations | Stripe, SMTP, Twilio/Quo, Mapbox, customers CSV import | No QuickBooks/Xero, API, webhooks, Zapier, calendar sync |
| Pricing/packaging | "From $20", unlimited users and locations, 30 days free no card | No tier table, no billing UI, no public proof |

Open facts to keep fresh: Stripe webhook route accepts only the test provider (John); marketing overstates leads pipeline, CSV export, passkeys.
