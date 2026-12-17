# InflatableOffice (IO) - study of 2026-11-26

Access: public site only. Trial NOT created. The signup form (https://rental.software/signup.php?brand=IO, read via fetch, not walked through) asks for username, password, email, then name, phone, company, country, time zone, plan, an authorised-officer name and email, and a terms checkbox. I cannot enter passwords or accept terms for the owner, so I stopped. It is unclear whether a card is needed: the form says "not billed", the licence says the agreement starts when the first month is paid. Terms (End-User License Agreement, on the signup page): no clause against competitive use or benchmarking found (READ). Nothing to cancel. Needed from owner: a password to use at signup, and a decision on whether to start the free Starter plan.

Tags: SEEN = viewed by me in Chrome; READ = vendor text, fetch summaries or review sites. 2026-11-26.

## Pricing (READ, https://inflatableoffice.com/pricing/)
| Plan | Monthly | Items |
|---|---|---|
| Starter | $0 for 3 years, new customers only (regular $39) | 10 |
| Basic | $124 | 35 |
| Plus | $164 | 100 |
| Elite | $264 | 250, plus $25 per extra 50 |

Add-ons per month: Workers $65, Website and API $39 (included in paid plans), CRM $65, Multi-Location $50, Vendor $65, IO Phone $65. Premium support $39. Payment processing: rates vary by processor (Global, Square, CardConnect, Payjunction). Sales tax added in some localities. Licence: month-to-month, month in progress not refunded, extra processing fees passed through, unpaid for 10 days drops the account to 10 items, no export right beyond what the tool offers.

## Areas (READ unless noted)
| Area | Finding | Score |
|---|---|---|
| Onboarding | Self-signup, optional $39 onboarding; steep learning curve per reviews | 3 |
| Inventory | Multi-location and shared inventory, vendors (add-on, so sub-rent supplier tracking), pricing by area and time of day | 4 |
| Booking/quotes | One-click contracts, online quotes and payments, e-sign | 4 |
| Online store | Website and API module with WordPress themes, real-time inventory, lead forms, SEO packages | 4.5 |
| Payments | Via processors (Global, Square, CardConnect, Payjunction), PayPal and Square listed | 3.5 |
| Operations | Delivery organising tools; Workers add-on (shift, payroll, clock-in) | 3.5 |
| Accounting/integrations | QuickBooks, TaxCloud, Zapier, Google Calendar, Outlook, API | 4.5 |
| CRM/leads | Free basic CRM, paid CRM with follow-ups, phone add-on with texting | 4 |
| Reports | Templates plus custom reports; reviewer complains of no preset sales and tax reports | 3.5 |
| Roles | Via Workers add-on access restrictions | 3 |
| Mobile | Not confirmed from public text | n/a |
| Rain policy, GPS ETA, photo proof | Not found | n/a |

## Performance (SEEN, single run, home page)
TTFB 1,795 ms, FCP 2,524 ms, 37 KB transferred, 33 requests. Slowest of the three public sites. Single run, indicative only.

## Reviews (READ, search snippet 2026-11-26)
Capterra 4.9 from about 75 reviews, ease of use 4.7, support 4.9, 99% positive. Praise: helpful support, own website. Complaints: learning curve, thin preset reports. https://www.capterra.com/p/135628/InflatableOffice/reviews/ . Company claims 20 years and thousands of businesses (marketing, unverified).

## Takeaway
Deepest ecosystem (20 years, add-on modules, QuickBooks, Zapier, TaxCloud) and the best brand trust, but the price climbs fast: $124 for 35 items before add-ons, and common needs (multi-location, CRM, vendors) cost extra. Rent Hatch's "unlimited users and locations from $20" is a strong angle.


---
# Update 2026-11-26 (later): owner's signed-in account

Account "trilogiks" at rental.software/account (opened by the owner). Banner: Premium Onboarding and Support offer until 12/03/2026 (not clicked). Read-only pass, no data created, no timings (single-page app), no screenshot saved.

SEEN:
- Top nav: Dashboard, Events, Logistics, Websites. Events list shows 1 sample lead (Example Organization, Quote, Akron OH, 705.00) with filters (status, event date ranges, amounts) and print/export/report picker.
- Settings map: Company Details, Subscription; Basics (General, Pages/Templates, Email, Referrals, Surfaces, EasyRFID, Venues, Warehouses/Addr); Advanced (Alerts Center, API Keys, API Preferences, Black-Out Dates, Customer Types, Customer Merge Utility, Email Center, Languages, Optional Fields, Packing List Statuses, Positions, Reports, Shifts, Lead Statuses, Surveys and Quizzes, Training, Gift Cards, Safety, Insurance, Vehicles, Workers); Integration (AI Tools, IO Phone, Google Calendar, Analytics Tracking, Online Quoting, QuickBooks, Reviews, Wordpress); Pricing (Delivery Methods, Merchant Services, Payment Options, Payment Types, Automations, Item Prices, Promotions and Fees); Rentals (Categories, Inventory, Maintenance, Display Order, Vendors).
- Subscription page: modules Inventory, Workers, API and Wordpress (API has per-transaction fees), Sales CRM, Vendor (free if IO may market to your vendor list), IO Phone (usage fees), Multi-Locations (extra location costs monthly). Website builds sold as Premium, Elite, Creative. Amounts were blank in my text read; use the pricing-page figures above.
- IO has things Rent Hatch lacks: API keys, gift cards, RFID, packing-list statuses, surveys and quizzes, insurance, vehicles, shifts and positions, customer merge, black-out dates, languages, referrals, maintenance and vendors.

NOT done: item and bundle creation, pricing rules, public booking widget test, contracts and waivers, logistics, reports, mobile. Needed: owner says "continue IO". No payment would start.


---
# Update 3, 2026-11-26: second look at IO (SEEN)

IO hands-on is thinner than BRS: I stopped after the Websites menu and the settings map. Screenshot: `shots/io-websites-menu.jpg`.
- First screen after sign-in is an onboarding modal ("now you have all the tools to begin your setup") plus a "Get Started" bubble with 14 setup guides. Navigation by URL does not work (hash routes return NOT FOUND unless you click the menus), so deep links are not shareable.
- Websites menu shows only one entry: a "Checkout Page" at http://trilogiks. So on the starter account the customer side is a hosted checkout page, not a full booking website. A booking site needs the Website and API module (WordPress theme) or a paid site build (Premium, Elite, Creative). That is a real difference from BRS, where the storefront with date check and cart exists the moment you sign up.
- I did not create an item, bundle, lead or booking; I did not test checkout, logistics, or reports. Needed: owner says "continue IO" and accepts that I will click through the "Get Started" guides and add one item.
