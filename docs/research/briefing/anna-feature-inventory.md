# Rent Hatch feature inventory (event / party rental first)

Prepared by Anna Martin, 2026-11-26, as training material for the competitive Researcher. Read-only run: no code, git or data was changed.

## 0. How to read this document

Evidence tags used on every row:

- **[code]** read in the source (path given; paths are relative to `Rental_custom/`).
- **[app]** seen in the running app at http://localhost:3000, signed in as the demo owner (`freedom-fun-demo`, Austin / Dallas / Houston / Phoenix, 12 products, 8 team members). I fetched the server-rendered pages over HTTP (all returned 200) and read their text. I did not click through flows in a browser, so anything about behaviour after a click is **[code]** only.
- **[QA]** from `docs/qa/2026-11-19` or `2026-11-24`.
- **not seen in the running app** means code only.

Completeness scale: **Full** (works end to end in code), **Partial** (works but with a stated gap), **Stub** (UI or schema exists, nothing behind it), **Coming** (explicitly labelled as planned).

Important caveat on QA coverage: both QA rounds were aimed mainly at the car module and at security. The 2026-11-24 functional round (Anna) did **not** re-test the event app, the event onboarding wizard, or any role journey. So "known defects" for events are few because events were barely tested, not because events are clean. The event order builder, quote page, coach portal and reports have no browser-QA defect list.

Marketing site: `apps/site` (an Astro site with a features list of 34 items, an integrations list and an "Events" section) exists in the repo. Several of its claims do not match the app; see section 17.

Product names: the product is called Rent Hatch on the marketing site; the in-app design placeholder name was "Tentpole" (demo logins are `@demo.tentpole.test`). The README is out of date: it says onboarding has 3 steps and that Phase 2 is next; the code has a 6-step wizard and the coach portal (Phase 4) is built.

## 1. Product at a glance

- Multi-tenant SaaS (Next.js 16 / React 19, PostgreSQL with row-level security, Better Auth, graphile-worker background jobs) for party and event rental. It rebuilds the FreedomFun USA Odoo system; Freedom Fun is tenant one. [code: README.md, docs/architecture.md]
- Two verticals share one login and one customer table: **events** (this document's focus) and **cars**. A workspace can run one or both (`tenants.verticals`). [code: apps/web/src/components/shell/nav.ts]
- Business model baked into the event side: the FreedomFun "party coach" model. A staffed ("Concierge") delivery has a **coach** who runs a 5-phase phone checklist; **pick-up** and **drop-off** are the other two service modes. Prices are per service mode. [code: packages/core/src/commerce.ts SERVICE_MODES, coach.ts]
- Staff app routes: `/<slug>/...`. Public routes: `/q/<token>` (customer quote, sign, pay), `/book/<slug>` (online booking, **cars only**), `/coach/<slug>` (phone portal for coaches and crew), `/register`, `/sign-in`.
- Marketing price signal: "from $20" with no tiers published. [code: apps/site/src/data/plans.ts]. There is no billing or plan UI in the app (`billing.manage` permission exists, "Plans & pricing" nav item is a phase-6 stub). [code: nav.ts]

## 2. Navigation map (what an event owner sees)

Sidebar, in order [app + code: components/shell/nav.ts]: Home, Action needed, Approvals (only if the person may decide approvals), Calendar, Orders, New order, Customers; Products, Inventory; Invoices & payments, Reports; Leads (shown greyed with a "4" phase tag, not clickable), Coaches & crew; Settings: Workspace & brand, Locations, Team & roles, Email & SMS, Activity log. Car-only items (Bookings, Fleet calendar, Fleet, Rates & extras, Invoices & receipts, Car rental settings) appear only in car workspaces. On phone widths the sidebar becomes a hamburger menu (`lg:` breakpoint) [code: app-shell.tsx]; there is no bottom tab bar.

## 3. Feature inventory by area

Each row: what it does, where, completeness, known defects. Rows are numbered F-nn for counting.

### 3.1 Sign-up and onboarding

| # | Feature | Where | Completeness | Notes / defects |
|---|---|---|---|---|
| F-01 | Account creation with email verification code (6 digits, 10 min), password rules meter, terms checkbox, "what do you rent" (events or cars) | `app/(auth)/register`, `server/actions/auth.ts`, `core/settings.ts registerSchema` | Full | Countries offered: US, UK, UAE, Canada, Qatar, Oman. QA DR-N1: country defaults to UAE for US time zones (cars flow; check events). QA AM-N01 High: after one wrong code the correct code is also refused. AM-N08: stray "." before email on the code screen. JG-25: sign-up race on an unverified account. |
| F-02 | Sign-in: two steps (email then password), magic link by email, two-step verification (TOTP, `twoFactor` plugin), forgot/reset password, per-account lockout (5 wrong = 15 min), account security page | `app/(auth)/sign-in`, `account/security`, `server/auth.ts` | Full | JG-26: lockout can be used against anyone (the QA run locked the demo owner for 15 min). **No passkeys** in code although the site lists them (section 17). |
| F-03 | Workspace picker (`/orgs`) for people in several workspaces; invite links with token (`/invite/<token>`) | `app/orgs`, `app/invite/[token]` | Full | [app] `/orgs` lists freedom-fun-demo and marina-drive-demo. |
| F-04 | Onboarding wizard, **6 steps**: Business profile, Brand & theme, Warehouse, Email & payments, Team, Review & launch; "save and finish later", skip steps; live preview of the customer quote page | `app/onboarding/[tenant]/wizard.tsx`, `core/settings.ts ONBOARDING_STEPS`, `server/actions/onboarding.ts` | Full (code) | Not seen in the running app and not browser-tested by QA for events (QA 2026-11-24 "events wizard not tested"). Earlier QA found event wording leaking into the car wizard (fixed per 2026-11-24). |
| F-05 | Region detected, not asked: country from the address, time zone from the map pin (offline lookup), currency and date/distance formats by country | `core/regional.ts`, `geo-tz.ts` | Full | Currencies: USD, GBP, AED, CAD, QAR, OMR. |
| F-06 | Home dashboard with setup checklist (items tick automatically or by hand), upcoming bookings, open quotes | `app/[tenant]/page.tsx`, `home-client.tsx` | Full | [app] 200. |
| F-07 | Platform console (platform owner only): list organisations, create/suspend/close/restore orgs, support impersonation with audit and banner | `app/console`, `server/actions/platform.ts` | Full | Internal tool. "Plans & pricing" and "Users" items are phase-6 stubs. |

### 3.2 Inventory and catalog

| # | Feature | Where | Completeness | Notes / defects |
|---|---|---|---|---|
| F-08 | Products: kind (Rental, Add-on, Service, Fee, Merchandise), name, SKU, description, status (active/draft/archived), category, photo upload (auto-shrunk), icon and tint fallback, taxable flag, "earns commission", suggested add-ons, duplicate product | `app/[tenant]/products`, `products/[id]/product-editor.tsx`, `db/services/catalog.ts`, `schema/commerce.ts products` | Full | [app] 12 products, 7 categories (Bounce houses, Water slides, Outdoor movie, Concessions, Games, Tents & tables, Services & fees), grid and list. |
| F-09 | **Bundles / packages as a product**: none. A "package" in this app means the base price of a rental that includes N hours, not a bundle of items. Suggested add-ons only prompt on the order screen. | n/a | **Not present** | grep for bundle/kit found nothing relevant. Competitor bundles/packages are a gap. |
| F-10 | Per-service-mode prices: staffed (Concierge), pick-up, drop-off; included hours; hourly rate after that, or 15-minute overtime blocks ($25 per 15 min default); minimum booking hours; cleanup/turnaround override | `core/pricing.ts`, product editor | Full | Multi-day rentals charge the package once, whatever the span (documented deliberate rule). |
| F-11 | Per-location base price override (a branch's own price per service mode) | `schema/commerce.ts productLocationPrices`, product editor "Branch price" | Full | |
| F-12 | Stock tracking modes: **Pooled** (identical units counted per location), **Serialized** (each unit has label, serial, status), **Not tracked** (services/fees never run out) | `core/commerce.ts TRACKING` | Full | |
| F-13 | Quantity **per location** (`inventory_pools`: owned, out of service) | `schema/commerce.ts`, product editor stock table | Full | [app] Inventory page shows units per product per day for the next 14 days per location. |
| F-14 | Out of service: pooled count of unavailable units; serialized unit statuses Available / Cleaning / Maintenance / Out of service ("Send to maintenance", "Mark available") | `inventory-view.tsx`, `services/catalog.ts setUnitStatus` | Full | [app] one unit "WS-0031 Maintenance" on the 18 ft water slide, shows 0 free for 14 days. |
| F-15 | **"Sub-rent switch"**: per product per location a toggle **Allow overbooking** lets bookings exceed what you own. That is all it does: there is no supplier, no sub-rent cost, no purchase order, no "who supplies it" record. | `schema/commerce.ts allowOverbooking`, product editor | **Partial** | The researcher should describe it as an overbooking permission, not as sub-rental management. |
| F-16 | Inventory screen: 14-day availability heat grid (all free / some booked / fully booked / none bookable), KPIs (units owned, out Thursday, in maintenance, utilization), unit list with next booking | `app/[tenant]/inventory` | Full | AC-06/AC-07 (perf): list pages ship 340-600 KB of HTML at 2,500 orders; event month calendar ~1-1.6 s at 979 quotes (2026-11-19, may have been fixed since; not re-measured for events). |
| F-17 | Maintenance tickets / damage reports from the coach portal hold units until fixed | `schema/coach.ts maintenanceTickets`, `server/actions/coach.ts createTicketAction/closeTicketAction` | Full (code) | Not seen in the running app. |
| F-18 | Availability engine: booking holds equipment from event start until return plus cleanup buffer (default 180 min, or "next day"); overlap beyond stock refused in the database under a lock; quotes hold nothing unless "Quotes hold inventory" is on (default off) | `db/services/orders.ts`, `catalog.ts productAvailability`; settings `quotesHoldInventory`, `cleanupBufferMinutes`, `cleanupNextDay` | Full | QA 2026-11-19 (John): concurrency tests passed (events and cars). |
| F-19 | Categories: create, rename, delete, order | products page | Full | |
| F-20 | Import of products | n/a | **Not present** (customers import exists; no product import found) | The marketing site says "CSV import ... products and customers in". |
| F-21 | Coupons: percent or fixed, valid-from/until, max uses, active flag; applied by code on the order | table `coupons`, `db/services/orders.ts validateCoupon`, `core/commerce.ts couponSchema` | **Partial** | **No screen or server action creates or edits coupons.** `couponSchema` is defined but unused outside its type; coupons are only inserted by tests. An owner cannot create a coupon code in the UI. The "Coupon Report" exists. Marketing lists "Coupons & discounts" as live. |

### 3.3 Quotes and orders

| # | Feature | Where | Completeness | Notes / defects |
|---|---|---|---|---|
| F-22 | Order builder ("New order"): customer (search or create inline), salesperson, how they heard (13 sources), referred-by, event type (7), date and start/end, multi-day toggle, event address with Mapbox type-ahead and draggable pin, venue name, setup surface, event location fee, event-day point of contact (name, mobile, confirmed tick), items with live availability per product, custom line, setup map upload (image/PDF shared with crew), internal notes, customer note, live summary | `app/[tenant]/orders/builder/*`, `server/actions/commerce.ts` | Full | [app] `/orders/new` renders all of these. The server recomputes totals on save (README). |
| F-23 | Order flow: Draft -> Quote sent -> Booked -> Completed, plus Cancelled and Reopen (to draft); "Booked" requires billing contact, event street, on-site contact name and mobile, confirmed tick (and a salesperson when copied) | `core/commerce.ts ORDER_TRANSITIONS, bookingRequirements`, `services/orders.ts transitionOrder` | Full | |
| F-24 | Edit after booking with version history, optimistic version check (two people cannot overwrite each other), "Order history", "Use today's prices" to refresh a locked price | `orders.ts recordVersion`, `builder/history.tsx`, `core/price-lock.ts` | Full | Each order keeps the price rules (formula, deposit %, travel rates, line prices) it was created with. |
| F-25 | Duplicate order (copy starts with no salesperson) | `duplicateOrderAction` | Full | |
| F-26 | Deposit: default 30% of total; presets 30 / 50 / Full / None / Custom ($ or %); balance due on event day or N days before; auto-charge saved card (default on) | `core/pricing.ts depositDue`, settings `bookingDefaults` | Full | Deposit of 0 or "None" allowed. |
| F-27 | Pricing engine, to the cent: line price = base package for the mode, plus overtime by hourly rate or 15-minute blocks; minimum-hours warning; manual price override per line (permission `orders.override_price`); non-taxable lines | `core/pricing.ts` (417 lines) | Full | README: totals matched 150 recent FreedomFun Odoo orders to the cent; 308 of 317 line prices matched. Unit tests in `pricing.test.ts`. |
| F-28 | **Damage waiver**: % of rental items (default 10%, default on), per-order decline; share of items before discount (default) or after discount (setting) | `core/pricing.ts`, rental rules | Full | Quote page asks the customer to accept or decline it (waiver policy). |
| F-29 | **Travel / delivery fee by distance**: driving miles (Mapbox) from the nearest location with a pin; free miles (default 10), rate per mile staffed ($2.50) and drop-off ($3.00), per-location overrides; pick-up orders pay none; staff can override miles; service radius (default 80) and per-location served ZIP list | `core/travel.ts`, `server/travel.ts`, `server/actions/commerce.ts travelForOrderAction`, locations settings | Full | Falls back to straight-line distance if driving fails (`isDriving` flag). Needs `NEXT_PUBLIC_MAPBOX_TOKEN`; QA's local Mapbox token was rejected so maps did not load there. |
| F-30 | **Overtime**: per-minute ladder in blocks of 5-120 min, price per block; per product hourly rate wins when set | `pricing.ts overtimeBlocksCents` | Full | Overtime is priced at quote time from the booked duration. No after-the-fact overtime charge flow at the event was found. |
| F-31 | **Setup surfaces**: 8 defaults (Grass, Dirt, Indoor, Concrete no charge = free; Asphalt, Concrete, Turf = $35 per item; Drive-in movie asphalt = $100 per item), editable list | `pricing.ts DEFAULT_SETUP_SURFACES`, rental rules | Full | [app] visible in `/orders/new`. |
| F-32 | Event location fee (parks and venues with permits, default $20), misc fees, minimum booking amount | rental rules | Full | |
| F-33 | **Taxes**: one rate per location (default tax rate row) falling back to a workspace default %; per-order tax override (`orders.override_tax`); customer "tax exempt" flag; per-line taxable flag; which fee types are taxed is a setting (default: waiver, setup, travel, other fees taxed) | `schema/org.ts taxRates`, `orders.ts` lines 90-101, `settings pricingFormula.taxOn` | Partial | **One flat rate per location. No multi-rate/jurisdiction stack, no automatic rate lookup by address, no tax reports by jurisdiction** (found no TaxJar/Avalara). |
| F-34 | Discounts: % (of rental items plus selectable parts) or $ (capped), pre-tax or "after tax" (rain-check style); coupon; store credit applied last | `pricing.ts orderSummary`, `pricingFormula` | Full | |
| F-35 | Quote email + customer link, quote expiry (default 14 days, can be never), "request changes", quote going-cold card on the ops board, abandoned-quote report | `server/actions/quote.ts`, messaging | Full | Staff "Copy customer link" also available. |
| F-36 | Document numbering: quote `Q-{LOC}-`, invoice `INV-{YYYY}-`, receipt `PAY-{LOC}-`, with padding, per-location counters; event prefixes may not clash with car formats | `core/settings.ts documentNumberingSchema`, `server/actions/settings.ts saveNumberingAction` | Full | Demo numbers look like `Q-AUS-00010`. JG-07 fixed. |
| F-37 | Orders list with filters (Upcoming, Drafts & quotes, Booked unpaid, etc.), location filter, search | `app/[tenant]/orders` | Full | [app] 200. |
| F-38 | Calendar: month (default), week and day views with equipment lanes, per location; click through to the order | `app/[tenant]/calendar` | Full | Week starts on Sunday or Monday (setting). |
| F-39 | "Action needed" ops board: six columns (Deposit needed, Final payment late, Pre-event call due, Contact not confirmed, Quotes going cold, Refund owed) with one-click actions (pay link, retry charge, mark called, text contact, follow up, refund now, snooze 1 day), KPIs, tomorrow's events | `app/[tenant]/actions`, `db/services/ops.ts` | Full | [app] showed 2 open cards for the demo data. |
| F-40 | Rental agreement text and policy tick-boxes (4 defaults: Weather & payment, Setup & electricity, Adult supervision, Damage waiver) editable per workspace, versioned | settings `agreement` | Full | |
| F-41 | Cancel with money outcome (Nothing paid / Wallet credit / Refund / Rain check), reason list, goodwill credit, notify-customer toggle; reopen cancelled as draft | `cancelOrder`, `builder/cancel-modals.tsx` | Full | |

### 3.4 Rain checks, credits, reschedule

| # | Feature | Where | Completeness | Notes / defects |
|---|---|---|---|---|
| F-42 | **Rain check**: a coded credit (`RC-nnnn`) with an expiry (default valid 12 months, 1-60 setting) created when cancelling for weather; customer email carries the code and expiry | `core/commerce.ts CREDIT_KINDS`, `cancel-modals.tsx`, agreement `rainCheckMonths` | Full | |
| F-43 | Rain check "Reschedule now": move the same order to a new date (new version, same number) | `rescheduleOrder`, `rescheduleOrderAction` | Full | |
| F-44 | Credits: Rain check (RC), Wallet (WC), Goodwill (GW); create, void, apply to a new order; reports "Credits and Rain Checks" | `customers.ts createCredit/voidCredit` | Full | |
| F-45 | Overpayment handling after an edit (refund / wallet / keep) | `resolveOverpayment` | Full | |

### 3.5 Customer portal, online store, contracts

| # | Feature | Where | Completeness | Notes / defects |
|---|---|---|---|---|
| F-46 | **Customer quote page** `/q/<token>`: review quote, request changes, accept policy tick-boxes, **sign by typing full name** (stores agreement version, exact text, IP, timestamp), pay deposit or full or later by card (Stripe hosted fields, 3-D Secure aware), "Book it" when nothing is due, pay the balance after booking, "You're booked" with calendar file (`calendar.ics`) and printable quote/contract | `app/q/[token]`, `quote-flow.tsx`, `server/actions/quote.ts` | Full | Link expires after the event is finished and paid (JG-08 car fix; event links die after a paid event, per JG 2026-11-19). Not seen in the running app (no token fetched). |
| F-47 | Drawn signature pad | `components/signature-pad.tsx` | Full but **cars only** | Event customers type their name. |
| F-48 | **Customer account / login portal** (view all my orders, saved cards, rebook) | n/a | **Not present** | Customers only ever have the per-order link. |
| F-49 | **Online store / booking widget for events** (customer picks items and dates on the owner's site) | n/a | **Not present for events.** `/book/<slug>` exists but returns 404 unless the workspace runs cars (`app/book/[tenant]/page.tsx`). The marketing site lists "Website booking widget" as **soon**; integrations list says nothing about it. | Biggest structural gap for inflatable owners: no way for a customer to see availability and self-book. |
| F-50 | Waivers: the "damage waiver" is a product fee, not a liability waiver. There is **no separate participant/liability waiver form** and no per-guest waivers. The report "Digital Signature & Waiver List" lists agreements signed online with the damage-waiver choice. | `core/agreement.ts`, `reports.ts signatures` | Partial | Researcher: do not equate with Inflatable Office style safety waivers. |
| F-51 | Print views: quote/contract PDF (`/q/<token>/print`), staff invoice and document print routes, report print | `app/print/*`, `app/q/[token]/print` | Full | PDFs are browser print views, not generated files. |

### 3.6 Payments and gateways

| # | Feature | Where | Completeness | Notes / defects |
|---|---|---|---|---|
| F-52 | **Stripe** card payments through the owner's own Stripe account (publishable and secret keys pasted in settings, encrypted), saved cards for the event-day balance, hosted fields, 3-D Secure, refunds, webhooks with signature check, reconciliation job every 15 min that catches payments the app never recorded | `packages/payments/src/stripe.ts, flows.ts`, `api/webhooks/[provider]`, worker `reconcile_payments` | Full | **Card only** (`allowed_payment_method_types: ['card']`). No ACH, no Apple Pay/Google Pay button set up explicitly (may come through Stripe's card wallet), no Stripe Connect onboarding ("Connect in 2 minutes" in the UI is keys, not OAuth). |
| F-53 | **iPOS Pay** option in settings (terminal id field) | `settings.ts PAYMENT_PROVIDERS`, `connect-fields.tsx` | **Stub** | Selectable and stored, but no iPOS gateway adapter exists in `packages/payments/src` (only `stripe.ts` and `test-gateway.ts`); `flows.ts` comment says "iPOS Pay next". A workspace that picks iPOS cannot take a card. |
| F-54 | Manual payments: Cash, Check, Zelle, Venmo, ACH/bank transfer, Other, with reference, optional tip, receipt email; "book without payment" with a reason (mailed check, PO pending...) and expected date | `core/commerce.ts bookingSchema`, `payment-options.tsx` | Full | |
| F-55 | Tips: recorded on a payment, "Collect tip" on the order, "Event Date Tip Report" | `recordTip`, `reports.ts` | Full | |
| F-56 | Auto-charge saved card on event day (or N days before), retry-charge card on the ops board, declined-card emails and texts to customer and office | worker `dispatch_due` + `balanceCharger` | Full | Not seen live. |
| F-57 | Refunds: full or partial to the original card (planned across several payments), manual refunds, "Refund owed" tracking, stale pending refund settle | `orders.ts planRefund/prepareCardRefunds` | Full | Needs `payments.refund` (owner, admin, manager, accountant). |
| F-58 | Gateway reconciliation and "not funded" reports | `reports.ts` | **Partial** | The "Gateway Not Funded List" note says payout sync "arrives with deployment webhooks". |
| F-59 | Test gateway for demos and tests (refused in production unless `PAYMENTS_TEST_MODE=1`) | `test-gateway.ts` | Full | |
| F-60 | Per-location separate payment account ("Use a separate payment account here") | `saveLocationPaymentsAction` | Full (code) | |

### 3.7 Invoices, receipts

| # | Feature | Where | Completeness | Notes / defects |
|---|---|---|---|---|
| F-61 | Invoices & payments screen: Invoices and Payments tabs, KPIs (Outstanding, Overdue, Auto-charges this week, Collected this month), invoice detail with payment schedule (deposit, balance, auto-charge), receipts, email invoice, record payment, PDF, pay link | `app/[tenant]/invoices`, `server/actions/money.ts` | Full | [app] 11 invoices, 6 open for the demo. |
| F-62 | Invoice footer text, branded email and PDF, receipt numbers | brand settings | Full | |
| F-63 | Accounting export / sync (QuickBooks, Xero) | n/a | **Coming** (site integrations list) | CSV of reports is the only export. |

### 3.8 Crew / driver ("coach") portal, delivery

| # | Feature | Where | Completeness | Notes / defects |
|---|---|---|---|---|
| F-64 | Assign coaches and crew to an order (one lead coach named in customer texts), conflict candidates list, coach notes | `builder/coach-card.tsx`, `services/coach.ts setOrderStaff/coachCandidates` | Full | |
| F-65 | Phone portal `/coach/<slug>`: today's jobs, order detail, setup map, contact tap-to-call | `app/coach/[tenant]` | Full (code) | **Not a PWA**: no web manifest or service worker found, so no install or offline. Responsive web only. |
| F-66 | 5-phase checklist with the FreedomFun wording: Pre-Departure (7 items), Load (2 + photo), Arrival (6), Setup & Event Start (1 + photo), Close-Out (6 + photo). Phases unlock in order; saved ticks are final; 100% locks; admin can reopen | `core/coach.ts`, `savePhaseAction` | Full | Wording is FreedomFun-specific (Review Cards, "Warm greeting + welcome script"). Owners cannot edit the checklist items (hard-coded in `core/coach.ts`). |
| F-67 | **Photo proof**: required photo per phase (load, setup, close-out) plus damage photos; auto-shrunk | `uploadPhotoAction`, `coachPhotos` | Full | QA AM-N02 (cars): photos over about 4.5 MB crash the page (server action body limit 4.5 MB vs 10 MB promised). The coach portal uses the same `shrinkImage` helper, so large phone photos are shrunk first; not tested. |
| F-68 | **En route**: unlocks after Pre-Departure and Load are saved; sends **Text 1** (coach name, ETA) to the on-site contact; live GPS pings every 25 s with ETA; **Text 2** when ETA is 5 minutes or less, then tracking stops; "I have arrived"; EVENT START records time, GPS, and minutes early/late versus scheduled | `core/coach.ts`, `services/coach.ts startEnRoute/trackPing/markArrived/eventStart`, `app/coach/[tenant]/gps.ts` | Full | GPS only while en route (browser geolocation, needs the page open). Outlier fixes ignored (accuracy over 500 m, or faster than about 160 km/h). Pings deleted after 90 days (nightly job). Texts need Twilio or Quo configured and the customer opted in; quiet hours move texts (21:00-08:00 default). |
| F-69 | Office live board "Coaches & crew": on duty, en route, at an event, completed today, average coach rating, open flags (damage, gaps, unsigned), live map, per-order phase %, reopen a phase, feed, refreshes every 20 s | `app/[tenant]/crew`, `services/coach-admin.ts` | Full | [app] page renders; no events today in demo so empty. |
| F-70 | Coach rating (checklist completeness, out of 5) and sales-style coach tips report | `coachRating`, reports | Full | |
| F-71 | **Route planning / multi-stop optimisation, load lists, dispatch by driver, route sheets** | n/a | **Not present** | Only single-trip ETA to one event and a straight list of today's jobs. The word "routing" in the brief does not match a feature. |
| F-72 | Pre-event call task ("Mark called"), contact confirmation | ops board | Full | |

### 3.9 Messaging and automations

Exact counts (from `packages/core/src/messaging.ts MESSAGE_TYPES`, 33 entries in the registry):

- **Event workspace: 23 automated message types.** 9 instant customer messages, 7 scheduled customer messages, 7 internal (office) alerts.
- Car-only: 10 more types (never shown in event workspaces).
- Of the 7 scheduled, 6 are on by default (Survey reminder defaults off). The demo workspace's own screen says "6 scheduled · 9 instant" [app], which matches.
- Besides messages, the worker runs eight jobs (section 3.9 table below).

| # | Message type | Group | Channel | When |
|---|---|---|---|---|
| 1 | Quote | instant | email | staff press Send quote; includes review/sign/pay link |
| 2 | Invoice | instant | email | staff press Email invoice |
| 3 | Payment confirmation (partial) | instant | email | payment leaves a balance |
| 4 | Payment confirmation (paid) | instant | email | order paid in full |
| 5 | Booking confirmation | instant | email | booked without a payment |
| 6 | Cancellation | instant | email | cancel, with refund/credit/rain-check details |
| 7 | Card declined | instant | email + SMS | charge fails, with pay-now link |
| 8 | Coach en route (Text 1) | instant | SMS | Start En Route, with ETA |
| 9 | Coach 5 minutes away (Text 2) | instant | SMS | live ETA 5 min or less |
| 10 | Pre-event reminder | scheduled | email | default 3 days before start, 09:00 |
| 11 | Quality check text | scheduled | SMS | default 2 days before, 10:00, to on-site contact |
| 12 | Day-before reminder | scheduled | email | 1 day before, 09:00 |
| 13 | Charge balance | scheduled | charge + email | event day 08:00 (charges saved card, sends receipt) |
| 14 | Review request | scheduled | email | 1 day after end, 10:00 |
| 15 | Thank you + survey | scheduled | email | 2 days after end, 10:00 |
| 16 | Survey reminder | scheduled | email | 7 days after end; **off by default** |
| 17 | Card declined (office) | internal | email | |
| 18 | Last-minute booking | internal | email | booking within 24 h (setting 1-240) of the event |
| 19 | Customer asked for changes | internal | email | from quote page "Request changes" |
| 20 | Damage reported | internal | email | coach damage report at close-out |
| 21 | Card payment needs attention | internal | email | dispute, refund made in Stripe, payment after cancel |
| 22 | Tomorrow's events (daily digest) | internal | email | evening, default 18:00 workspace time |
| 23 | Weekly reports | internal | email | Mondays 08:00, reports set to "Email weekly" |

Scheduled rules are editable per type: channels, days (0-60), before/after, anchor start/end, time. Reminders are skipped for orders booked within 48 h of the event (setting). [code: `core/messaging.ts DEFAULT_SCHEDULES`]

| # | Feature | Where | Completeness | Notes / defects |
|---|---|---|---|---|
| F-73 | Automations master switch: **a new workspace sends nothing until someone turns "live" on** | `messagingSettingsSchema.live` default false | Full | Demo is live [app: "Automations are live"]. |
| F-74 | Mail server: own SMTP (presets Google Workspace, Microsoft 365, Zoho, Other) with test-send, or the shared platform mail service; each location can use its own mail server; reply-to, CC/BCC, alert recipients | `settings/messaging`, `server/actions/messaging.ts` | Full | [app] The demo shows "Not verified - Sign-in was refused", i.e. the demo SMTP login is not valid. |
| F-75 | SMS via **Twilio** or **Quo** (formerly OpenPhone) with your own number; opt-out honoured; quiet hours | `packages/messaging/src/transport.ts` | Full (code) | No other SMS provider. Not seen sending. |
| F-76 | Template editor for 19 templates (8 instant, 7 scheduled, 4 alerts): block builder or upload your own HTML/XML sent exactly as uploaded, 66 merge fields in the registry (about 25 are car-only), preview, send test, restore default, version | `settings/messaging/templates`, `core/email-blocks.ts` | Full | [app] lists them; demo shows "7 edited". The two coach texts, damage report, card-attention alert and weekly report have no row in the template list [app]. |
| F-77 | Message log with resend, retries (default 3), outbox mode for testing | `message log tab`, `db/services/messaging.ts` | Full | |
| F-78 | Per-customer messaging switches (SMS opt-in default true, marketing opt-in default false) | `setCustomerMessagingAction` | Full | Customer profile text still says messages "will be listed here once messaging is on (Phase 2)" (stale copy). |
| F-79 | **Lead capture, lead pipeline, instant reply to inquiries, follow-up on day 1/3/7, reply-time targets** | nav "Leads" greyed with phase tag 4 | **Stub (marked coming in the app; claimed as live on the marketing site)** | No lead table, no inbound form, no auto-reply code. The marketing features list states "Lead pipeline: reply-time targets and automatic follow-ups on day 1, 3 and 7" without a "soon" flag. |
| F-80 | Review requests (day after) with Google review link; thank-you survey email | messaging | Partial | The survey email links to a survey, but **no in-app survey collection exists**; the "Survey Answers" report returns an empty table with a note that collecting answers "arrives with the coach portal (Phase 4)". |
| F-81 | Inbound SMS/email replies, two-way inbox, chat | n/a | **Not present** | |

Background jobs (apps/worker/src/index.ts): dispatch_due (every minute), daily_digest (every 15 min), weekly_reports (every 15 min), workspace_jobs (every minute; incl. reconcile_payments every 15 min per workspace; cars_expire_holds for cars), relay_outbox (every minute), ensure_workspace_jobs, ensure_partitions (nightly), housekeeping (nightly: GPS purge, closed workspaces after 30 days).

### 3.10 Reports (exact: 32)

Registry in `packages/core/src/reports.ts`; screen at `/<slug>/reports` [app, all 32 listed]. Period switch: This month, Last month, Quarter, Year, Custom; location filter; Export CSV, PDF, and **Email weekly** (Monday 08:00). Visible to owner, admin, manager, accountant (`reports.view`; grantable to others).

- **Sales (5):** Sales Overview; Sales Overview by Date Range; Month to Date (vs same days last year); Sales by City; Payment Breakdown List.
- **General (7):** Payments; Receivables (aging, as of today); Credits and Rain Checks; Order List; Cancelled Order List; Coupon Report; Event Date Tip Report.
- **Payment gateway (2):** Gateway Reconciliation; Gateway Not Funded List (partial: payout sync pending).
- **Customers (11):** Survey Answers (empty, stub); Customer Sales; Customer List; Customer Email List; Customer Info List; Digital Signature & Waiver List; All Quotes and Incomplete Orders; Quotes Sent List; Abandoned Quotes Created; Signed Contract Orders; Unsigned Contract Orders.
- **Products (4):** Sales by Category; Sales by Item; Sales Items Inventory (owned vs rented, utilisation); Inventory Usage Totals.
- **Employees (3):** Employee Sales by Payments; Employee Orders; Sales Commission Report (per-person commission rate from Team settings).

Report features F-82 (32 tabular reports with KPI tiles, chart, totals, CSV/PDF/email), F-83 (weekly email of chosen reports). No custom report builder, no dashboards beyond Home and Action needed, no scheduled export other than the weekly email. Known issue: car-only customers leaking into customer reports was fixed (JG-09).

### 3.11 Roles and permissions (exact: 8 roles, 19 permissions)

Source: `packages/core/src/permissions.ts`. Permissions are checked on the server by permission name, not role name. [code] The Team screen shows a read-only matrix of 6 of the 19 permissions [app].

| Permission | owner | admin | manager | sales | coach | crew | accountant | viewer |
|---|---|---|---|---|---|---|---|---|
| orders.view (orders, calendar, inventory) | yes | yes | yes | yes | no | no | yes | yes |
| orders.create | yes | yes | yes | yes | no | no | no | no |
| orders.override_price | yes | yes | yes | no | no | no | no | no |
| orders.override_tax | yes | yes | yes | no | no | no | no | no |
| payments.record | yes | yes | yes | yes | no | no | yes | no |
| payments.refund (refunds, credits) | yes | yes | yes | no | no | no | yes | no |
| customers.manage | yes | yes | yes | yes | no | no | no | no |
| catalog.manage (products, prices, stock) | yes | yes | yes | no | no | no | no | no |
| reports.view | yes | yes | yes | no | no | no | yes | no |
| settings.manage (locations, email) | yes | yes | no | no | no | no | no | no |
| members.manage (invite, remove) | yes | yes | no | no | no | no | no | no |
| billing.manage | yes | no | no | no | no | no | no | no |
| org.delete | yes | no | no | no | no | no | no | no |
| coach.portal (assigned orders only) | no | no | no | no | yes | yes | no | no |
| coach.manage (live map, checklists, reopen, tickets) | yes | yes | yes | no | no | no | no | no |
| approvals.decide | yes | yes | yes | no | no | no | no | no |
| rules.manage (settings and booking rules) | yes | yes | no | no | no | no | no | no |
| kyc.view (driver IDs, logged) | yes | yes | yes | yes | no | no | no | no |
| kyc.verify | yes | yes | yes | no | no | no | no | no |

Role descriptions (in app): Owner (everything incl. billing and delete), Admin (all but billing/delete), Manager (orders, calendar, customers, coaches, reports for their locations), Sales (leads, orders, quotes, customers; earns commission), Coach (runs assigned events on the phone), Crew (sees their jobs, helps load, set up, pack), Accountant (invoices, payments, refunds, reports; read-only orders), Viewer (read-only).

- Nine permissions can be granted to one person on top of their role: orders.create, orders.override_price, orders.override_tax, payments.record, payments.refund, customers.manage, catalog.manage, reports.view, kyc.verify.
- Roles that can be limited to some locations: manager, sales, coach, crew (`membershipLocations`). [app] demo: Priya (manager) AUS+DAL, Sam (sales) AUS, Chris (coach) AUS, Kai (crew) AUS.
- Commission rate per salesperson (demo: Sam 5.00%).
- Coach and crew log in to the phone portal; the six staff roles use the staff app. Invitations by link; the last owner is protected; "disable access" exists [app: Riley Chen Viewer Disabled].
- Notes: `kyc.*` and `approvals.decide` matter only for cars today. The Approvals inbox is fed only by car bookings (`verticals/cars` modify and reservations). There is no event feature that creates an approval.
- QA: role journeys for events were not tested in 2026-11-24. In 2026-11-19 role access was verified by direct URL on car pages (manager, sales, accountant gave 404 on settings), and John verified tenant isolation (404 never 403).

Features F-84 (8 roles, 19 permissions, per-person grants), F-85 (location-scoped access), F-86 (activity log "Who changed what, and when", `/settings/activity`), F-87 (two-step verification, magic link).

### 3.12 Multi-location

| # | Feature | Where | Completeness | Notes |
|---|---|---|---|---|
| F-88 | **Location = warehouse (ship-from)**: name, 2-8 char code (in document numbers), address and pin, time zone from pin, phone, email, tax rate, loading notes for crew, brand pill colour, one primary, pause new orders, own mail server, own payment account, free miles and per-mile rates, served ZIP list (up to 1,000) | `settings/locations`, `core/settings.ts locationSettingsSchema` | Full | [app] 4 locations (Austin, Dallas, Houston, Phoenix paused). |
| F-89 | Per-location stock, per-location branch prices, per-location calendar, filters on reports, ops board, inventory | various | Full | |
| F-90 | Nearest-location selection for travel distance | `core/travel.ts findNearestOrigin` | Full | Limited to straight-line ranking then driving distance for the top few. |
| F-91 | Franchise or multi-tenant parent/child | n/a | Not present | One workspace = one business. |

### 3.13 Customers

| # | Feature | Where | Completeness | Notes |
|---|---|---|---|---|
| F-92 | Customer list with search, duplicate warning on email/phone, individual or organization, secondary phone, billing and saved event addresses (each geocoded), tags (VIP, School, Church, HOA, Corporate, Do not rent; free text), source ("How heard"), referred-by, notes, SMS and marketing opt-in, tax exempt, order history, credits | `app/[tenant]/customers`, `components/customers` | Full | [app] 200. "Do not rent" is a tag only; I did not find code that blocks booking a customer tagged this way (guess, not verified). |
| F-93 | CSV import of customers with column mapping | `customers/import-modal.tsx`, `importCustomersAction` | Full | QA AM-13 (mixed workspace totals) fixed per JG-09 for reports. |

### 3.14 Integrations (real vs coming)

From code and `apps/site/src/data/integrations.ts` (14 listed: 8 Live, 6 Coming):

| Integration | Marketing status | What the code really has |
|---|---|---|
| Stripe | Live | Real (card only), see F-52 |
| Google Workspace, Microsoft 365, Zoho Mail, any SMTP | Live | Real, as SMTP presets with app passwords; no OAuth connection |
| SMS provider | Live | Real for Twilio and Quo only |
| Mapbox | Live | Real: type-ahead, pins, driving distance, live map. Needs a token. |
| CSV import and export | Live | Customers import only; exports are report CSVs. No product import, no order or customer export |
| QuickBooks Online, Xero, Google Calendar, Zapier, API and webhooks | Coming | Nothing in code. (`api/webhooks/[provider]` is an inbound endpoint for payment gateway events, not a customer API.) |
| iPOS Pay | not on the site | Selectable in settings, **no adapter** (stub) |
| Telematics (cars) | Coming | none |

No public API, no outbound webhooks, no website widget, no Google Business, no review-site API (only a pasted review link).

### 3.15 Settings (event workspace)

`/settings/workspace` tabs [app]: **Brand & theme** (logo with three variants and crop/shape/background controls, brand colour with contrast check, sidebar dark/light/brand, corners, default appearance, heading font, email header style, custom domain, review link, social, invoice footer, live preview of the quote page), **Business profile**, **Warehouses** (locations), **Payments**, **Rental rules** (deposit, balance timing, quote validity, cleanup, overtime, event location fee, minimum booking, last-minute hours, max advance months, quotes hold inventory, damage waiver, travel, setup surfaces, tax, price-formula toggles, document numbering), **Agreement**. Other pages: Locations, Team & roles, Email & SMS (3 tabs: Mail server & SMS, Automations & schedules, Message log; plus Templates), Activity log, Account security.

- **Custom domain: Stub.** The field is saved and shown with the hint "used once DNS is verified", but nothing ever sets `customDomainVerified` to true and no code routes or links by domain. [code: organizations.ts line 206 only resets it to false]
- Languages: the staff app is English. The auth pages have an English/Arabic switch; the quote page has no language switch for events. Date and distance formats follow country.
- Terms and Privacy pages are placeholders ("will be published ... before paid plans open (Phase 6)"). [code: app/terms, app/privacy]
- Billing/plan screen: none.

### 3.16 Mobile / phone experience

- Staff app: responsive layout with hamburger sidebar; not an installable PWA; no manifest. Not tested on a phone by me for events. QA 2026-11-24 tested 390 px for the car booking page and customer link only (no sideways scroll there).
- Coach portal: purpose-built phone pages with GPS, camera upload and big buttons (code); the only part designed for a phone-first user.
- Customer quote/sign/pay page: responsive, with step progress; uses stacked cards. Not browser-tested for events by QA.
- Accessibility: car pages and auth were axe-scanned (2026-11-24: contrast and aria problems on fleet, Team & roles); event pages not scanned.

### 3.17 Security and platform facts worth knowing

- Tenant isolation by PostgreSQL row-level security; foreign tenant ids give 404. Verified by John 2026-11-19 and 2026-11-24. [QA]
- Rate limits at the edge proxy (per address), strict CSP, audit log on every state change, GPS retention 90 days, closed workspaces deleted after 30 days.
- 2026-11-24 test totals: kernel 24, core 143, payments 11, messaging 12, db 120, cars 139 passing. [QA John]
- Performance (2026-11-19, 2,545 events orders): event pages p50 about 100-600 ms; month calendar 1-1.6 s; about 13 requests per second per process on heavy list pages; throughput issues under floods (single event loop). Not re-measured for events on 2026-11-24 (the re-test used the car fleet calendar). [QA Alexa]

## 4. Car module (short)

Lives in `packages/verticals/cars`; staff routes under `/<slug>/reservations`, `/fleet/*`, `/documents`, `/settings/cars`; public routes `/book/<slug>` and `/q/<token>/booking`. Demo workspace: `marina-drive-demo`.

- **Fleet**: classes (all standard rental classes plus a US preset), vehicles with up to 8 photos, plate, VIN, odometer, status; fleet calendar; rates and extras per class, rules and a rule test bench; presets per country (UAE, Qatar, Oman, US).
- **Bookings**: counter booking (quote, hold, confirm), change booking (credit note plus new invoice), cancel with credit note, hand-over and return inspections with signature pad, fuel and mileage charges, deposit hold/capture/release on card, age and driver rules, approvals for exceptions.
- **Online booking page** `/book/<slug>`: three modes (off, request with 24 h hold, instant), phone-friendly search, extras, driver details, ID upload, honeypot, throttling. Pays at pick-up only (no card online).
- **Customer link**: bilingual English/Arabic agreement with drawn signature, ID upload.
- **Documents**: tax invoices (INV-), receipts (RCT-), credit notes (CN-), VAT-inclusive money in AED/QAR/OMR (3 decimals for OMR).
- 10 car-only message types (confirmed, receipt, changed, cancelled, handed over, returned, deposit released, review, pick-up and return reminders).
- **Known defects**: AM-N01 (sign-up code), AM-N02 High (photo over about 4.5 MB crashes the page), AM-N03 request mode tells nobody, AM-N04 duplicate plate "D 11111" vs "d11111", AM-N05..N09 minor; JG-21 High (public booking page exposes a customer's name and phone via the booking link when someone enters their email), JG-22 High (anonymous unverified bookings can lock the fleet and create immutable invoices), JG-23..JG-31; Robert DR-N1..N14 (UAE defaults for US users, no online card, Gulf wording; the agreement is not US-ready). Several earlier items (AM-01 to AM-18, JG-01 to JG-20) were fixed per 2026-11-24.

## 5. Known defects that touch the event product (from the QA reports)

Only items I judge relevant to event owners. Event journeys were not re-tested on 2026-11-24.

| ID | Severity | What | Status |
|---|---|---|---|
| AM-N01 | High | Sign-up: after one wrong code the correct one is also refused (shared auth flow, affects events) | Open at 2026-11-24 |
| DR-N1 | High | Country defaults to UAE for US time zones on register | Open (cars preset; check events) |
| AM-05 | Major | Event workspace exposed car settings; car workspace exposed event pages by URL | Fixed per commit b104576 (not re-verified in the browser) |
| AM-13 | Major | Customer list counts car bookings as event orders in mixed workspaces | Reports fixed (JG-09); screen not re-checked |
| AM-N02 | High | Photos over about 4.5 MB crash the page (cars; event product photos and coach photos use a client-side shrink, untested) | Open |
| JG-25 | Medium | Re-registering an unverified email replaces the password (race) | Open |
| JG-26 | Low | Account lockout can lock out any user (demo owner was locked for 15 min) | Open |
| AC-06 | Medium | Event month calendar 1-1.6 s with 979 quotes | Fixed? 2026-11-24 not re-measured for events |
| AC-07 | Medium | Heavy list pages ship 340-600 KB; about 13 requests per second per process | Open |
| JG-28 | Low | Files route sandbox CSP not reaching the browser | Open |
| A11y | Medium | Team & roles page: aria-prohibited-attr (19 nodes); low-contrast secondary text on Fleet, Rates, Settings | Open (2026-11-24, desktop, car workspace) |

I found no browser-QA defect list for: the event order builder, quote sign-and-pay page, coach portal, ops board, reports, messaging templates. Treat them as untested by QA, not as clean.

## 6. Where the product is thin or unfinished (summary for comparison work)

1. **No customer self-booking for events**: no online store, no website widget, no embeddable catalog. `/book/<slug>` is cars only. The marketing site marks "Website booking widget" as soon.
2. **No leads module**: the nav item is a greyed stub; marketing claims a lead pipeline with day 1/3/7 follow-ups as live. No instant reply on inquiries.
3. **No bundles or packages** of multiple items; no per-guest or liability waiver; the "waiver" is a damage-waiver fee.
4. **Coupons cannot be created in the UI** (code exists, no screen).
5. **Payments**: Stripe cards only; iPOS Pay is a stub; no ACH, no Square, no PayPal, no terminals/tap-to-pay; payout sync pending.
6. **Sub-rent** is only an "allow overbooking" switch.
7. **No route optimisation or dispatch**; single-trip ETA texts only; no multi-driver route sheets; the coach checklist wording is fixed (FreedomFun's).
8. **Tax**: one flat rate per location; no jurisdiction stack or address-based lookup.
9. **No accounting sync** (QuickBooks/Xero coming), no API, no webhooks, no Zapier; customers import only.
10. **No survey collection** (report empty), no two-way inbox.
11. **Custom domain** is a stub; **passkeys** not implemented though listed on the site; terms and privacy are placeholders; no billing UI.
12. **No installable PWA** for coaches or staff.
13. Approvals inbox is fed only by the car module.

## 7. Feature count

93 numbered features (F-01 to F-93). Rough split by completeness: about 70 Full, about 9 Partial, 4 Stub (iPOS Pay F-53, Leads F-79, custom domain, survey collection), about 8 Not present or Coming (F-09, F-20, F-48, F-49, F-63, F-71, F-81, F-91). The split is approximate; the 93 count and the other counts (23 automated messages in an event workspace, 32 reports, 8 roles, 19 permissions) are exact.

## 8. Not covered / not seen in the running app

I did not drive the UI in a browser. Not seen in the running app (code only): the onboarding wizard, the customer quote page (no token fetched), the coach portal and its photo and GPS behaviour, checkout with Stripe, template previews, CSV import, product editor interactions, the print/PDF output, any role other than owner, and any phone-width layout. I read server-rendered text of the owner's pages only. Nothing was written to the database: I only signed in once (a session row was created for the demo owner by the normal sign-in call) and requested pages. No data was created, so there is nothing to clean up.
