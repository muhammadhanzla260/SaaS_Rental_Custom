# Bounce Rental Solutions (BRS) - study of 2026-11-26

Access: public site, pricing page, features page and signup form SEEN in Chrome. The trial was NOT created. Signup needs a password and confirmation (fields: first name, last name, email, company, contact number, password, confirm). I am not allowed to type passwords, so I stopped at the form. No card is needed (pricing page). Terms of service: I did not find or read a BRS terms page (fetch tool could not reach the domain; the browser did not surface a link); no competitive-use clause was seen. Signup needs the owner to enter a password. Trial would last 30 days from signup (no trial started, nothing to cancel).

Evidence tags: SEEN = I viewed the page myself in Chrome on 2026-11-26. READ = vendor marketing text or a review site, not tested in the product.

## Pricing and packaging (SEEN, dated 2026-11-26, https://bouncerentalsolutions.com/pricing)
| Plan | Monthly | Users | Highlights |
|---|---|---|---|
| Core | $70 | 1 | Website, unlimited products/orders, online booking, quotes, contracts, Stripe/Square, wallets, BNPL, bundles, variants, QuickBooks |
| Growth | $120 | 3 | Adds abandoned-checkout recovery, Lead Center, email (10,000/mo) and text (500/mo) campaigns, route planner and driver tools, chat widget |
| Scale | $200 | 15 | Adds rooftop-level tax, AI chat, landing pages, 30,000 emails, 2,000 texts, priority phone support |

Annual billing saves 10%. No contract, no setup fee. Optional done-for-you migration and website build, one-time $70 (up to 10 items), $120 (up to 75), $200 (up to 150). Third-party listings (READ, undated): Capterra and SaasWorthy list $45-50/mo, Software Advice $70, so old public prices circulate and the vendor has raised them.

## Areas (all READ from the vendor's own feature table unless noted)
| Area | Finding | Score |
|---|---|---|
| Signup/onboarding | Self-service, form SEEN; vendor builds website and migrates data for a fee; 30 days free no card | 4 |
| Inventory | Unlimited products, multiple quantities, parent/child, variants with own stock and price, bundles and packages, blocked dates, vacation mode | 4.5 |
| Pricing rules | Hourly, time-block, duration tiers, daily, nightly, dynamic by day/time, overnight holds, early drop/late pickup, surface fees per product, min/max hours, cleanup buffers, coupons, damage waiver, tips | 4.5 |
| Delivery fees | By ZIP and by Google Maps distance, excluded ZIPs | 4 |
| Online booking | Hosted rental website with 4 templates, custom domain, SEO, date-first booking, real-time availability; core of the product | 5 |
| Contracts | E-sign, rental terms, damage waiver, customer order link; no stated separate liability waiver | 3.5 |
| Payments | Stripe, Square, Apple/Google Pay, Link, Affirm/Afterpay/Klarna, cash/check/Venmo/Zelle, deposits (% or flat), scheduled balance, refunds in-app, card-fee controls | 5 |
| Tax | Flat percent; rooftop lookup only on Scale; tax-exempt flag; sales-tax report | 3.5 |
| Operations | Route planner, drivers/trucks, text routes, load sheets (Growth). Mobile app access listed. No crew checklist/photo proof/GPS ETA seen | 3.5 |
| Money/accounting | QuickBooks sync of orders, customers, payments, refunds, products | 4 |
| Marketing/leads | Pop-ups, Lead Center, campaigns, segmentation, review requests, abandoned-cart (Growth+) | 4 |
| Reports | Sales, source, payment method, tax, tips, customers, products, CSV/PDF | 3.5 |
| Roles/multi-location | Seat-limited users; no roles matrix listed; inventory sync across websites; multi-location not described | 2.5 |
| Integrations | QuickBooks, Stripe, Square, Google Ads/Meta tracking, one-way calendar sync; no API/Zapier listed | 3 |
| Rain policy | Not described | n/a |

## Performance (SEEN, single run each, public pages, Chrome, same machine)
Home page: TTFB 1,377 ms, FCP 1,768 ms, 15 KB transferred, 22 requests. Signup page: TTFB 338 ms, FCP 432 ms, load 1,055 ms, 12 KB, 25 requests. Single runs (not the 5-run median): treat as indicative. Logged-in timing not possible without an account.

## Quality and reviews (READ)
Site claims 9+ years, $25M+ orders processed, hundreds of businesses, 4.9 of 5 (own claim). Capterra reviews are very positive on support and price, several from owners who switched from ERS. Capterra page itself returned 403 to my fetch, so I could not verify counts: https://www.capterra.com/p/146758/Bounce-Rental-Solutions/reviews/

## Takeaway
The closest direct threat to Rent Hatch: a $70 entry price with a website, booking widget, bundles, five payment methods and QuickBooks. Weaker than Rent Hatch on crew operations, pricing-engine depth for events (travel by driving miles, overtime, rain check), roles, audit and tenant isolation.


---
# Update 2026-11-26 (later): hands-on in the owner's signed-in trial

Account: hanzla1286.bouncerentalsolutions.com. Trial started 26 Nov 2026, 30 days, ends about 26 Dec 2026, no card. Screenshot: `shots/brs-dashboard.jpg`. Read-only pass: I created no product, bundle, order or customer, and did NOT make a test booking. Everything below is SEEN unless marked READ.

## SEEN in the product
- Dashboard: counts, month calendar with deliveries/pickups/self-pickup colours, Calendar Sync button, sales at a glance. Banner: 30 days free onboarding with "Book a Tour".
- Left nav: Rentals (categories, items, delivery fee, rental settings), Orders (all orders, route planner, quotes/manual orders, customers, billing, reports, batch print), Leads (all leads, chat widget, popups, banners), Website (general, appearance, content, SEO, checkout settings, analytics), Email (compose, contacts), Texts (customer text templates, your texts, send campaign, inbox, campaign history). Profile menu: team and integrations, billing, support.
- Sample catalog: 11 products in Bounce Houses, Water Slides, Combo Units, Obstacle Courses, Chairs, Party Packages (incl. "Birthday Package" and "Build-Your-Own Party Package", so packages are a real product type).
- Rental settings tabs: Pricing Options (presets: 1 hour, 3 hours, Friday to Sunday, full day), Promo Codes (create/manage), Surfaces (Grass, Pavement, each priced), Checkout Questions (required custom questions: gate codes, stairs, generator), Booking and Availability (delivery/pickup windows, 15/30/60 min increments, max deliveries per slot, advance notice), Dynamic Pricing (date rules; time rules with early delivery fee $50 before 10:00 and late pickup fee $30 after 18:00 pre-set), Vacation Mode (date, weekday and hour blocks).
- Delivery fees: method By Distance or By Zip Code, allow pickup, ZIP restriction message; unlisted ZIPs are rejected at checkout; tax rate per ZIP row. Empty by default.
- Checkout settings: rental agreement editor with checkbox or e-signature; damage waiver (fixed or percent, opt-in or opt-out default); tips; payments (cash, check, card via Stripe or Square, Venmo, Zelle, Cash App, other); promo field show/hide; tax method flat percent or by delivery address (locked: Scale plan); taxable scope; card-fee pass-through; auto-charge balance 0-14 days before event; minimum order; deposit percent or flat on rental price or whole cart.
- Reports: Sales overview, Sales by source, Payment methods, Sales tax, Tips, Customers, Products, Orders, with CSV/PDF and date range. QuickBooks panel: Not connected, toggles for orders, customers, payments, refunds, products.
- Storefront (auto-built): date check ("when is your event"), categories, featured products with prices and Book Now, FAQ incl. rain, cancellation, insurance (placeholder answers). No separate liability waiver setting found.

## SEEN but LOCKED during the trial
Route Planner ("Upgrade to Premium to Activate"), Team and Integrations (staff logins, linked sites, shared items), Leads ("Included with Growth and Scale"), tax by delivery address (Scale). Growth features cannot be tested without paying $120 per month. Owner decision needed: pay one month, or keep those as READ-only.

## Timings (Alexa method: in-page fetch, cache off, 6 requests, median of last 5, HTML only; 11 products, 0 orders, 0 customers: "small data")
| Page | HTML KB | Median ms | Max ms |
|---|---|---|---|
| Dashboard | 56 | 375 | 557 |
| Orders | 54 | 341 | 374 |
| Products | 36 | 324 | 368 |
| Customers | 38 | 364 | 387 |
| Quotes / manual orders | 33 | 333 | 359 |
| Route planner | 42 | 349 | 421 |
| Delivery fees | 42 | 326 | 360 |
| Rental settings | 79 | 378 | 391 |
| Checkout settings | 116 | 342 | 404 |
| Invoices | 35 | 335 | 353 |
| Leads | 32 | 350 | 481 |
| Team | 39 | 337 | 401 |

Admin dashboard navigation timing (single run): TTFB 917 ms, FCP 1,216 ms, load 1,763 ms, 12 KB, 28 requests. Public storefront home (single run): TTFB 3,400 ms, FCP 4,424 ms, load 4,626 ms, 25 requests, probably a cold first visit; not repeated. Not like for like with Rent Hatch (local, no network).

## NOT done
Test booking as customer, creating a product and bundle, customer-side contract view, mobile at 390 px (window resize is not reliable in this tool), staff roles (locked), multi-location (not in Core), email/text template content, calendar sync setup. Needed: owner says "continue BRS"; I will book with an @example.test customer and will not connect Stripe, Square or QuickBooks.


---
# Update 3, 2026-11-26: end-to-end test booking on BRS (SEEN)

Test data created in the owner's trial: product "Test Castle Bounce 15ft" ($150, 1 Hour option), one ZIP delivery row (44301), and order #11795718875 for Muhammad Hanzla (owner as test customer, fictional 555-010-0142 phone, fictional address in Akron OH), paid "by check". No card entered. Screenshots: `shots/brs-storefront-date.jpg`, `brs-product-page.jpg`, `brs-checkout-payment.jpg`, `brs-order-confirmed.jpg`, `brs-backoffice-order.jpg`.

## What happened, step by step (friction noted)
1. Create product (owner side), about 12 actions. The form refuses without a category and at least one price option, and it wiped my typed values after the first failed submit. Price option defaults to "1 Hour" at $0.0. The tree shows a Bundle Package yes/no switch, product type Child/Parent, billing type day-based or hourly, setup and breakdown fee, buffer hours after rental, variants, suggested add-ons, per-product surface fees. Photo optional. Result: the product was live on the public site immediately, showing "$150.00" and a no-photo placeholder.
2. Storefront: typed a date (12/17/2026, three weeks out), "Check My Date" shows all products with prices. Open product, pick start 10:00 and end 15:00 from dropdowns, Book Now, toast "Added to cart" with View Cart (toast vanished in about 2 seconds, so I missed it once). Pricing note says "spans 1 item(s), 0 day(s) and 5 hours". Times before 10:00 show "+$50" next to them (the early-delivery fee is visible in the dropdown: good design).
3. Cart then checkout, one page: name, company, email, phone, optional SMS opt-in (with STOP wording), address, state, ZIP, "use billing as delivery", surface choice (Grass or Pavement, priced), order notes, payment (Check or Cash only, since no gateway is connected), terms checkbox, Book now. There was no contract text, e-signature or liability waiver in this flow: those are optional settings (rental agreement and damage waiver are off until the owner switches them on).
4. First attempt failed: "We don't currently deliver to that ZIP code". The delivery table is empty on a new account and unlisted ZIPs are rejected, so a new owner cannot take any online order until ZIP rows are added. This is the biggest first-run trap.
5. Added the ZIP row (fee, tax rate, location, ZIP). I typed 25 into the fee box and the order showed a $0.03 delivery fee: the currency input mangles typed values (my test, probably a masked input). Tax rate 8% became $12.00 on the $150 rental. The delivery fee therefore needs checking by owners after saving.
6. Cart state was lost when I left the page, so the form had to be filled again (about 2 minutes extra).
7. Confirmation page: "Order Confirmed", order reference, items, delivery fee, tax, total $162.03, delivery address. Message: "A representative will review your order". No payment was taken (check).

Time from storefront date entry to confirmation, including the ZIP detour: about 15 minutes of tool actions; a clean second pass would be about 3 minutes and 12 clicks.

## Back office after the booking (SEEN)
- Orders list shows the order with status pipeline New, Reviewed, Deposit Paid, Paid in Full; amount due $162.03; payment type Check; filters (today, next 3/7 days, custom, status), and buttons for Import Historical Orders, Print Loading Sheet, Download All Invoices. Per-order actions: change order, cancel order, quote.
- Order detail: billing and delivery address, surface, pickup flag, payment mode, start and end, line item, discount, tax, delivery fee, tip, grand total; Edit, Print, Copy Customer Order Link, Duplicate Order. There is no visible refund, credit or rain-check action.
- Cancel order screen is only a "Remarks" box and a "Do Not Cancel" button: no refund, credit or reschedule choice. So BRS has no rain-check or cancellation-money workflow on Core. (Look only; I did not cancel.)
- Invoices page: empty for a check order (invoices appear only for card payments or paid invoices, apparently).
- Customer texts: 7 templates (order confirmation, rental reminder, Google review request, order on the way, order delivered, add-on upsell, payment reminder), all OFF by default, and the page is paywalled ("upgrade to Premium to activate"). "On the way" and "delivered" texts fire when a driver marks them, so drivers use a link or app.
- Not checked: the automated emails sent (I did not open the inbox, as asked, and the app shows no sent-mail log that I found), the calendar entry, reports after the booking, route planner (locked), mobile at 390 px.

## Scorecard changes
Online booking 5 (works, fast to set up, but ZIP trap), rain/cancellation 1, contracts 2.5 (optional, off by default, no liability waiver), payments 3 on Core in practice (check/cash until a gateway is connected), onboarding 3.5.
