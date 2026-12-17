# Booqable: hands-on study (2026-12-02)

Account: the owner's free trial (workspace "Trilogiks"). Chrome was already signed in, so I never typed the password; none is stored anywhere. Trial: "ends in 14 days" on 2 Dec 2026, so about **16 Dec 2026**. The trial is on the Grow plan (selected on the plans page). No card, no paid app, no upgrade.

Tags: SEEN = I used or viewed it in the account. LOCKED = visible but paid or not available in the trial. READ = vendor text on the plans page or app store. Small data only: 1 customer (the owner), 1 product, 1 booking.

## What I created (test data)
- Product "Test Castle Bounce 15ft": rental product, track quantities, flat fee 150 per day, 2 units of stock (regular stock).
- Booking #1: customer = owner, 17-12-2026 10:00 to 15:00, status Reserved, total 150.00, "Payment due". A pro forma invoice appeared automatically.
- No payment, no email sent, no coupon created, no real customer data.

## Blocked
- **Public online store test booking: not done.** Navigating to trilogiks.booqableshop.com was refused by the browser tool ("domain not allowed"). I did not work around it. Needed: the owner approves that domain in the Chrome extension (or opens the shop and tells me), then I can test the customer flow.
- **Mobile at 390 px: not done** (no viewport emulation available in this session).

## Feature inventory by area

### Plans and pricing (READ, plans page, USD, 2 Dec 2026)
| Plan | Monthly | Yearly (per month) | Highlights |
|---|---|---|---|
| Start | $35 | $29 | Orders, inventory, quotes, contracts, invoices, live availability, bundles, ready-made booking page, website integration, product reports, cross-sell |
| Grow | $87 | $69 | Adds 5 extra users and permissions, e-signatures, downtime scheduling, advanced revenue reports, API access, onboarding |
| Scale | $187 | $149 | Adds 10 extra users, activity logs, extra locations from $29, allow overbooking, enforce 2FA, onboarding |
Add-ons: Website Builder $19/mo (70+ themes, own domain), Mobile Point of Sale $9/mo per team member (pickups, returns, barcode scan, Tap to Pay), Barcodes $9/mo per team member, Deliveries app $9/mo (free in trial). Payments: Stripe in settings; app store has Adyen, Mollie, PayPal, Square, Teya, Mercado Pago (processing fees apply).

### Navigation (SEEN)
Dashboard (Going out / Coming back, Run report, late items, latest notes), Calendar, Bookings, Customers, Inventory, Coupons, Documents, Online store, Apps, Reports, Ask Bo (AI assistant, beta), Scan a barcode, Help, Settings, "Continue setup 0/11" checklist.

### Inventory and products (SEEN)
- Inventory tabs: Products, Bundles, Collections, Downtime. Filters: product type, tax profile, pricing structure template, price ruleset, collections, tags. Import and Export buttons, customisable columns, search.
- New product form: name, image upload, product type (Rental, Sales item, Service), and for rental a tracking method: Track individually (serial or barcode items) or Track quantities. The type and tracking cannot be changed after saving (warned on the form). Pricing: flat fee per period (hour, day, etc.), fixed price, tiered pricing structure, "no price". Variations can be enabled at creation. Validation: the form refuses to save until a product type and tracking method are chosen (message at the bottom, easy to miss).
- Product page tabs: Inventory, Variations, Pricing, Settings, Online store, History, Downtime, Cross-sell. Side panel: tags, barcode, collections, notes, activity logs.
- Add stock dialog: quantity, regular stock or temporary stock (for short-term or sub-rented items), available-from date and time, purchase cost per item, purchase date. This is built-in sub-rent support.
- Pricing tab: pricing methods above, advanced pricing rules (price changes on certain days and dates) through rulesets, "preview pricing".
- Pricing structure templates in settings: charge per hour with minimum, per day with discount after 3 days, week minimum, per week with discount.

### Customers (SEEN)
List with filters (individual or company, marketing subscribed, created date, latest order, tags), import and export, bulk actions. New customer: email, marketing subscription, type, discount percentage, tax profile, custom fields, international phone, addresses.

### Bookings, quotes and orders (SEEN)
- List statuses: Draft, Reserved, Started, Returned, Archived, Canceled; payment filters Payment due, Partially paid, Paid, Overpaid, Process deposit; date range, tags, views All / Upcoming / Late / With shortage; metrics (bookings, items ordered, revenue, due).
- New booking: customer search with inline create, custom fields, billing and delivery address, period picker (type date and time), product search with live availability ("2 left"), quantity, per-line charge edit, custom lines, discount, coupon, security deposit (percent of product deposit), tags, notes, activity logs.
- Status flow: Save draft, Reserve, Pickup, Return. The "..." menu has duplicate booking, revert to draft, revert to reserved, picked up, returned, and cancel.
- Documents on a booking: New contract, New quote, Pull sheet; invoices (pro forma until finalised), email sending with history.
- Payments panel: New payment opens a dialog with order amount, security deposit amount, and methods Credit card (saved or other), Payment link, Cash/other. Partial amounts are editable. I did not record a payment.
- Documents area: invoices, contracts, quotes lists with filters (finalised, sent, payment status, due date), metrics.

### Coupons (SEEN, form)
Code, active toggle, percentage or fixed value, specific dates, eligible items (all, specific products, collections), minimum spend, total-use limit, one per customer, stack with customer discount.

### Calendar and planning (SEEN)
Calendar by product, day, week and month views, Check availability, subscribe (calendar feed). Product rows by item. Booking bar for Dec 17 was off-screen; not verified.

### Online store and website (SEEN settings; shop itself blocked)
- Overview: Booking page (live, ready-made store at a booqableshop.com address, connect a domain), Website builder (offline until published; add-on), Website integration (embeddable components for your own website).
- Setup checklist: selectable rental period, product availability, etc. Preferences: customer accounts (optional, required, required to browse), CAPTCHA on registration, email verification.
- Pickup and delivery: default fulfilment pickup or delivery, pickup location selection, delivery countries, delivery address in period picker; real delivery rates need the paid Deliveries app ($9).
- Checkout: editable checkout form with custom fields; payments at checkout: full amount, down payment, security deposit only, or no payment options; terms for amounts due later.
- Cross-sell on product and bundle pages (list or carousel); SEO; translations (documents, cart, checkout, payments, deliveries, errors, signature page).

### Settings (SEEN)
General (company info, address, regional, labels), Pricing (enable or disable pricing, currency with symbol and position; default currency was Pakistani Rupee from the signup region, easy to miss), Taxes (prices include or exclude tax, product tax profiles, customer tax profiles), Rental period (free dates and times, fixed durations, single day; default pick-up 09:00 and return 15:00; operating hours), Payment providers (Stripe plus provider store), Custom fields (customer, booking, product), Locations (one default location, extra locations paid on Scale), Emails (BCC copy, custom sending address, header and footer, system emails, templates), Documents (invoice, contract, quote templates, custom CSS, page size, numbering, invoice due dates), Translations, Security (2FA for all users, email confirmation for new devices, IP restrictions), Account and billing.

### Reports (SEEN, list)
Company performance, Product performance, Availability, Product fulfillment (pickups report), Customer report, Coupon reports, Documents (invoices, contracts, quotes). CSV export on lists.

### Apps (READ from the app store)
accessiBe, Adyen, CartStack (abandoned carts), Deliveries ($9), Elfsight, Google Ads, Google Analytics, LightWidget, an email marketing/CRM app, Mercado Pago, Meta Ads, Mollie, OptimoRoute (route optimiser), PayPal, Refersion, Shipday, Spoke Dispatch, Square, Teya, Weglot. I did not see QuickBooks, Xero or Zapier in the store listing; they may be elsewhere or absent: not confirmed.

## Performance (Alexa method; SEEN, single runs, back office, trial with tiny data)
| Page | TTFB ms | FCP ms | Load ms | Requests |
|---|---|---|---|---|
| Dashboard | 952 | 4,636 | 4,373 | 112 |
| Calendar (month) | 1,531 | 4,216 | 4,405 | 115 |
Booqable is a single-page app with 110+ requests and about 4 seconds to first paint on a nearly empty account. Slower to first paint than Rent Hatch (about 0.56 s locally) and BRS (about 1.2 s); network differences apply. Every list page needs a second wait before data shows (empty text on first read).

## Friction and quality notes
- Strong, polished UI with a setup checklist, video links on most forms and an AI assistant ("Ask Bo").
- Product type and tracking cannot change after saving (warned, but unforgiving).
- Currency defaulted to a region value; the owner has to notice and change it.
- Many forms load after a visible delay; there is no quick-add booking from the dashboard other than "New booking".
- Free trial gives Grow plan features, so some items I saw (e-signatures, API, downtime) become paid on Start.
- Documents (contracts) exist, but e-signature is a Grow feature; liability waivers are not mentioned; no rain-check or credit workflow was seen in the booking menu (cancel only).
- Reviews and support: not researched this pass (public site only for Booqable was out of scope of this account study).
