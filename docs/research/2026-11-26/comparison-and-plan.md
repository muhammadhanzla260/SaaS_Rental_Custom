# Rent Hatch vs three competitors: matrix, gaps, plan (2026-11-26, updated after hands-on)

## How much to trust each column
- Rent Hatch: code-verified (Anna, John briefs) plus my hands-on look at dashboard, new-order screen and timings. I did not create a Rent Hatch order myself (browser guard on token-like data); customer link and crew portal are code-only.
- Bounce Rental Solutions (BRS): SEEN in the owner's trial on Core, including a full test booking (order #11795718875). Growth features (routing, leads, team) are locked in the trial, so those cells are READ from the pricing page.
- InflatableOffice (IO): SEEN partially (settings map, subscription page, Websites menu). Pricing is READ. No item, order or timing tests yet.
- Event Rental Systems (ERS): only admin menu names were SEEN, in a live real-business account, read-only. Everything else READ from the site.
Legend: Y yes, P partial, N no, ? not known. (S) SEEN by me in a product, (R) READ from vendor text or reviews.

## Feature matrix
| Feature | Rent Hatch | InflatableOffice | Event Rental Systems | Bounce Rental Solutions |
|---|---|---|---|---|
| Public price table | N | Y (R) | Y (R) | Y (S) |
| Trial | 30 days, no card | free Starter 10 items, card unclear (R) | none, demo only | 30 days, no card (S) |
| Entry price per month | $20 | $0 (10 items), $124 (35) (R) | $79.95 + $99/yr hosting (R) | $70 (S) |
| Unlimited users/locations in entry price | Y | N (multi-location add-on) | N (Elite $399.95) | N (1 user; team and routing locked) (S) |
| Customer booking site / widget for events | N | P (checkout page on starter; site needs module) (S) | Y (R) | Y, live at signup with date check and cart (S) |
| Time to first online booking | n/a | ? | ? | about 3 min clean, ZIP-rule trap (S) |
| Bundles / packages | N | ? | ? | Y (S) |
| Variants | N | ? | ? | Y (S) |
| Pooled and serialized stock, per location | Y | P (R) | ? | P (units in stock only) (S) |
| Maintenance / out-of-service | Y | Y (menu) (S) | ? | ? |
| Sub-rent / vendors | P (overbook switch) | Y (Vendor module) (S) | ? | ? |
| Travel fee by driving miles | Y | ? | ? | Y (distance via Google) (R) |
| Delivery fee by ZIP | P (served ZIPs, no zone prices) | ? | Y (service areas) (S name) | Y (S); empty by default and blocks all orders until set |
| Overtime blocks | Y | ? | ? | P (early/late fees) (S) |
| Early-drop / late-pickup fees | N | ? | ? | Y (S) |
| Setup surface fees | Y | Y (S name) | Y (S name) | Y (S) |
| Dynamic day/time pricing | N | Y (R) | Y Pro (R) | Y (S) |
| Checkout questions (gate code, stairs) | N | ? | ? | Y (S) |
| Vacation mode / black-out dates | N | Y (black-out) (S name) | ? | Y (S) |
| Coupons creatable in UI | N | Y (S name) | Y (S name) | Y (S) |
| Gift cards | N | Y (S name) | ? | ? |
| Damage waiver | Y | ? | ? | Y, opt-in/out (S) |
| Liability waiver | N | P (safety, insurance menus) (S name) | ? | N seen (S) |
| Rain check / cancel with money outcome | Y | ? | P (loyalty and credit types) (S name) | N (cancel is only a remarks box) (S) |
| E-sign contract | Y (typed name) | Y (R) | Y (R) | P (optional, off by default) (S) |
| Customer order link | Y | Y (R) | Y (R) | Y (S) |
| Deposits + auto-charge balance | Y | ? | ? | Y (S) |
| Payment gateways | Stripe cards only | 4 processors, Square, PayPal (R) | ? | Stripe, Square (S); check/cash only until connected |
| Wallets, BNPL | N | ? | ? | Y (R) |
| Sales tax | P (flat per location) | Y TaxCloud (R) | Y TaxCloud (R) | P flat; address lookup locked to Scale (S) |
| QuickBooks | N | Y (menu) (S name) | Y (R) | Y, panel seen, not connected (S) |
| API / Zapier | N | Y API keys (S name) | ? | N (R) |
| Route planner, load sheets | N | P (R) | Y (R) | Y but locked on trial (S) |
| Crew checklist, photo proof, GPS ETA | Y | ? | P driver app (R) | N seen; "on the way/delivered" texts by driver mark (S) |
| Native mobile app | N | ? | Y (R) | P (R) |
| Automations | Y (23) | Y (R) | Y (R) | Y templates, off by default and locked (S) |
| Leads / abandoned cart | N | Y (S name) | Y CRM (R) | Y but locked on trial (S) |
| Campaigns | N | P | P | Y but locked (S) |
| Reports | 32, CSV/PDF | Y, thin per reviews (R) | ? | 8 report types, CSV/PDF (S) |
| Roles and permissions | Y (8 roles, 19) | P (Workers module) | Y Standard+ (S name) | locked in trial (S) |
| Audit log | Y | ? | ? | ? |
| Multi-location | Y (included) | Y add-on (S) | Elite only (R) | not in Core (R) |
| Data migration service | N | ? | setup fee (R) | Y $70-200 (R); order import button (S) |
| Reviews | none public | 4.9 (about 75) (R) | 4.3 (about 14) (R) | Capterra 5-star testimonials (R) |

## Timings (Alexa method, same Chrome, single user, small data, indicative)
| Measure | Rent Hatch (local build) | BRS (internet, 12 products) |
|---|---|---|
| Owner dashboard median ms | 126 | 375 |
| Orders list | 124 | 341 |
| Calendar month | 209 | not timed |
| Customers | 108 | 364 |
| New-order form | 169 | 333 (quotes page) |
| Admin dashboard load / FCP | 1,122 / 560 | 1,763 / 1,216 |
| Public storefront first load | no events page | TTFB 3,400, FCP 4,424 (one cold run) |
Not like for like: Rent Hatch has no network hop. IO and ERS owner pages not timed.

## Gap analysis
Competitors ahead: online booking from day one (BRS live in minutes; ERS and IO via a site), bundles, variants, working coupons, dynamic and early/late pricing, checkout questions, vacation and black-out dates, wider payments (Square, wallets, BNPL), QuickBooks, route planning (BRS Growth, ERS), CRM and leads, tax lookup, public prices, reviews, migration help.
Rent Hatch ahead: rain checks and cancel-with-money outcomes (BRS has none), crew portal with photo proof and live ETA, DB-enforced no-overbooking, audit log, 8 roles, 23 automations, 32 reports, multi-location and unlimited users in the entry price, per-order price lock and versions.
Table stakes missing: customer online booking, a published pricing table, QuickBooks, coupon UI, bundles.
Insight from the test: BRS's first-run trap (empty ZIP list blocks every order) and its currency box producing a $0.03 delivery fee show competitor onboarding is also rough. Rent Hatch's weak first run is fixable, not a deal-breaker.

## Where Rent Hatch wins (sales angles)
1. Unlimited users and locations from $20, against BRS $70 with one user and locked tools, IO $124, ERS $79.95 to $399.95.
2. Weather and cancellation done properly (rain check, credit, refund); BRS cancel is a remarks box.
3. Crew app: checklist, photos, "crew is 5 minutes away" texts.
4. Never oversold, with an audit trail.
5. Modern interface; deposit that auto-charges the balance on event day.

## Improvement plan
| # | Item | Why | Size | Touches | Tier |
|---|---|---|---|---|---|
| 1 | Online booking page for events (date check, products, cart, one-page checkout, pay by check or card), built from the cars `/book` flow | 3 of 3 competitors; BRS does it in 3 minutes | L | apps/web/src/app/book, packages/core pricing | Must |
| 2 | Coupon create/edit screen | Code exists, no UI | S | apps/web settings, db coupons | Must |
| 3 | Pricing table and honest site claims | Hidden price; overstated leads/export/passkeys | S | apps/site | Must (owner: tiers) |
| 4 | Event onboarding in owner words; optional Stripe/SMTP; seed a delivery area so first orders are not blocked | Wizard is developer language; BRS ZIP trap shows the risk | M | onboarding wizard, locations | Must |
| 5 | Bundles / packages | BRS has them | M | db commerce schema, order builder | Must |
| 6 | Checkout questions, vacation and black-out dates, early/late fees | Cheap wins seen at BRS | M | rules, booking page | Next quarter |
| 7 | Stripe webhook receiver, then wallets and ACH | Gateway gap | M | packages/payments | Next quarter |
| 8 | QuickBooks Online sync | Table stakes | L | new integration package | Next quarter |
| 9 | ZIP delivery zones with prices; address-based tax | Tax wrong for delivery states | M | core travel, tax | Next quarter |
| 10 | Leads module with instant reply | Marketed, not built | L | new module | Next quarter |
| 11 | Route planner and load sheets | BRS Growth, ERS | L | crew modules | Later |
| 12 | Product CSV import and migration help | Switching cost | M | catalog | Later |
| 13 | Liability waiver, drawn signature, gift cards, survey collection | IO and others | S-M | agreement | Later |
| 14 | Public API, webhooks, Zapier | IO | L | new | Later |

Owner decisions: pricing tiers and what $20 includes; Stripe-only or add Square; positioning against BRS at $70.

## Still not tested
IO items, orders, widget, logistics and reports; ERS beyond menu names (live account, read-only); BRS calendar, sent emails, reports after the booking, route planner, team, mobile at 390 px (resize unreliable); Rent Hatch's own order, customer link and crew portal; competitor Lighthouse LCP and 5-run medians.

## Close-out (owner decision, 2026-11-26)
Research wound up. Owner decision: nothing is paid for, so BRS Growth features (route planner, leads, team, address tax) stay READ from the pricing page. No card is on file anywhere: BRS trial ends about 26 Dec 2026 and lapses on its own; IO is the free Starter plan. The live ERS account was only browsed read-only at menu level and should not be used further without the account holder's consent. Test data left in the BRS trial: product "Test Castle Bounce 15ft", ZIP row 44301, order #11795718875.


---
# Booqable column (added 2026-12-02; details in docs/research/2026-12-02/booqable.md)

Booqable is a general rental tool. (S) = seen in the owner's trial, (R) = read from its plans page or app store.

| Feature | Booqable |
|---|---|
| Public price table | Y (R): Start $35, Grow $87, Scale $187 monthly; $29/$69/$149 yearly |
| Trial | 14 days, Grow features (S) |
| Entry price per month | $29 yearly / $35 monthly (R) |
| Unlimited users/locations in entry price | N: extra users from Grow (5) and Scale (10), extra locations from $29 on Scale (R) |
| Customer booking site / widget | Y: ready-made booking page live at signup, website builder $19 add-on, embeddable components (S settings; shop itself not opened) |
| Bundles / packages | Y from Start (R); Bundles tab (S) |
| Variants | Y (S) |
| Pooled and serialized stock | Y: track individually or by quantity (S) |
| Maintenance / downtime | Y downtime scheduling, Grow (S tab) |
| Sub-rent | Y: temporary stock with cost and dates (S) |
| Travel fee by driving miles | N seen; Deliveries app $9 with distance ranges (R) |
| Delivery fee by ZIP | N seen (distance ranges via app) (R) |
| Overtime blocks | P: pricing structures with minimum periods (S settings) |
| Early/late fees | N seen |
| Setup surface fees | N seen (custom fields/services) |
| Dynamic day/time pricing | Y: pricing rulesets by day and date (S) |
| Checkout questions | Y: editable checkout form with custom fields (S) |
| Vacation / black-out dates | P: operating hours, downtime (S) |
| Coupons creatable in UI | Y, rich fields (S) |
| Gift cards | N seen |
| Damage waiver | P: security deposit; no waiver fee seen (S) |
| Liability waiver | N seen |
| Rain check / cancel with money outcome | N: cancel and revert only (S) |
| E-sign contract | Y on Grow (R); contract document (S) |
| Customer order link | Y (R) |
| Deposits + auto-charge balance | P: security deposit, down payment at checkout, payment link; auto-charge not seen (S) |
| Payment gateways | Stripe in settings; Adyen, Mollie, PayPal, Square, Teya, Mercado Pago in store (S/R) |
| Wallets, BNPL | Via Stripe/providers (R) |
| Sales tax | P: tax profiles per product and customer; no address lookup seen (S) |
| QuickBooks | Not seen in app store (S) |
| API / Zapier | API on Grow (R); Zapier not seen |
| Route planner | Via apps: OptimoRoute, Shipday, Spoke (R) |
| Crew checklist, photo proof, GPS ETA | N |
| Native mobile app | Mobile POS add-on $9 per seat with barcode and Tap to Pay (R) |
| Automations | Email templates and system emails (S); no scheduled sequences seen |
| Leads / abandoned cart | Abandoned carts via CartStack app (R) |
| Reports | 7 report groups (S list) |
| Roles and permissions | Extra users plus permissions on Grow (R) |
| Audit log | Activity logs on Scale (R); per-booking activity log (S) |
| Multi-location | Scale (R) |
| Data migration | Import customers and products (S buttons) |
| Reviews | not researched |

## Excel workbook changes needed (not applied; workbook not edited in this pass)
Add a "Booqable" column to the Feature Matrix sheet using the table above; add the Booqable rows to the Pricing sheet (Start, Grow, Scale, add-ons); add Booqable to the Timings sheet (dashboard FCP 4.6 s, calendar FCP 4.2 s, 110+ requests); append items 6-13 from `booqable-vs-renthatch.md` to the Improvement Plan sheet.
