# Booqable vs Rent Hatch: gaps, strengths, plan (2026-12-02)

Rent Hatch status is taken from `docs/research/rent-hatch-inventory.md` (code-verified by Anna and John) and the 2026-11-26 hands-on. Booqable status is from the owner's trial (see `booqable.md`). Booqable is a general rental tool, not event specific, so some of its strengths are broad and some of its gaps against party-rental needs are real.

## Gap table (Booqable has it, Rent Hatch does not or is weaker)
| Booqable feature | Rent Hatch status | Importance (events buyer) | Size | Fix suggestion |
|---|---|---|---|---|
| Ready-made online booking page, live in minutes, plus embeddable website components | No event booking page (cars only) | Critical | L | Reuse cars `/book/<slug>` for events; date-first search, cart, checkout |
| Public price table ($29-$149/mo) | One "from $20" line | High | S | Publish tiers and add-ons on apps/site |
| Bundles (all plans) | No bundles | High | M | Bundle product type in commerce schema and order builder |
| Variations (size, colour) with own stock | No variants | Medium | M | Variant rows under a product |
| Quantity tracking vs individual (serial/barcode) tracking, with warning that it is permanent | Pooled and serialized exist (Rent Hatch ahead on per-location) | Low | none | Keep; consider making it clearer at creation |
| Temporary stock for sub-rented items, with purchase cost and dates | Only an "allow overbooking" switch | Medium | M | Temporary stock with date range and supplier note |
| Barcode scanning, mobile point of sale (Tap to Pay, paid add-on) | None | Medium | L | Barcode labels and a scan-to-check-out view in the crew portal |
| Payment link and Cash/other plus saved card from a booking | Pay link exists; manual methods exist; Stripe only | Medium | M | Add Square and wallets, partial amounts UI already exists |
| Multiple gateways (Stripe, Adyen, Mollie, PayPal, Square, Teya, Mercado Pago) | Stripe cards only | High | M | Stripe webhook receiver, then Square/PayPal ports |
| Advanced pricing rulesets by day and date; pricing structure templates (hourly with minimum, discount after N days) | Per-mode package price plus overtime; no day-of-week or seasonal rules | High | M | Date-based price rules table; reusable templates |
| Coupons: percent or fixed, dates, specific products or collections, minimum spend, limits, stacking | Coupons exist in code but no screen | High | S | Coupon create/edit screen using these fields |
| Collections and tags on products, customers, bookings | Categories only; customer tags yes | Low | S | Tags on products and orders |
| Customer accounts on the online store (optional or required) | None | Medium | L | Customer login for rebooking and saved cards |
| Custom fields on customers, bookings, products shown on documents and checkout | Fixed fields; some optional | Medium | M | Custom field registry with checkout form builder |
| Editable checkout form | Fixed | Medium | M | Configurable questions (gate code, stairs) |
| Document templates (invoice, contract, quote) with custom CSS, numbering by prefix, due dates | Print views, numbering per location, editable agreement text | Low | S | Template editor |
| Email templates, custom sending address, BCC copy, header and footer | Template editor, own SMTP, BCC: Rent Hatch comparable | none | none | Keep |
| Translations of customer-facing wording | English only for events | Low | M | Locale catalog for quote page |
| Reports: product performance, availability, fulfilment, coupons, customers, documents | 32 reports (Rent Hatch ahead) | none | none | Keep |
| Apps marketplace (20+ apps: route optimisers OptimoRoute, Shipday, Spoke, Google Ads and Analytics, CartStack, Meta) | None | Medium | L | Start with Google Analytics tag, route app handoff, abandoned carts after the booking page exists |
| API access (Grow) | None | Medium | L | Public API and webhooks later |
| Security: 2FA enforcement, new-device email check, IP restrictions | 2FA, lockout; no IP restriction | Low | S | Add optional IP allowlist |
| Ask Bo AI assistant | None | Low | M | Later |
| Free calendar feed (subscribe) | Single-booking `.ics` only | Medium | S | Account-level calendar feed |
| Downtime scheduling | Maintenance status per unit; no date-ranged downtime | Low | S | Date-range blocks |
| Setup checklist "0/11" | Yes, Rent Hatch has a setup checklist | none | none | Keep |

## What Rent Hatch has that Booqable lacks (seen or read)
- Rain check as a first-class cancel outcome (coded credit with expiry), wallet and goodwill credits; Booqable's booking menu offered only cancel and revert.
- Crew portal: 5-phase checklist, required photos, live GPS ETA and "5 minutes away" texts, live crew board. Booqable needs paid apps (Deliveries $9, Shipday, OptimoRoute) and has no checklist.
- Event-specific pricing engine: travel fee by driving miles, overtime blocks, setup surface fees, damage waiver, 30%/50%/full deposit with auto-charge on event day, event-day point of contact.
- Event order builder fields: event type, venue, setup map upload, how heard, salesperson commission.
- Per-location stock and price, unlimited users and locations in the entry price (Booqable charges per extra user and per location).
- 23 automations on a master switch and 32 reports built in; audit log and 8 roles (activity logs are Scale-only at Booqable).
- Typed e-sign with evidence on every plan (Booqable e-signatures need Grow).

## Updated priority plan (merged with the 2026-11-26 plan)
| # | Item | Tier | Size | Why now |
|---|---|---|---|---|
| 1 | Event online booking page and embeddable widget | Must | L | Every competitor incl. Booqable has it at the lowest tier |
| 2 | Coupon screen (reuse Booqable's field set) | Must | S | Code exists |
| 3 | Public pricing table and honest site claims | Must | S | Booqable shows $29 start publicly |
| 4 | Onboarding in owner words; sensible defaults (currency, delivery area) | Must | M | Booqable defaulted currency wrongly; BRS blocked ZIPs: both show first-run traps |
| 5 | Bundles and variants | Must | M | Included in Booqable Start and BRS Core |
| 6 | Date-based price rules and price templates | Next quarter | M | Booqable rulesets, BRS dynamic pricing |
| 7 | Temporary stock for sub-rent with cost and dates | Next quarter | M | Booqable has it; owners sub-rent often |
| 8 | Second gateway (Square/PayPal) and Stripe webhook | Next quarter | M | Booqable lists seven providers |
| 9 | Custom fields and checkout form builder | Next quarter | M | Gate codes, stairs |
| 10 | Account-level calendar feed | Next quarter | S | Cheap, expected |
| 11 | QuickBooks sync, API, webhooks | Next quarter / Later | L | IO, ERS, BRS have QuickBooks; Booqable offers API on Grow |
| 12 | Barcode scan in crew portal | Later | L | Booqable add-on |
| 13 | Customer accounts, translations, apps marketplace, AI assistant | Later | L | Nice to have |
Owner decisions: tiers and add-on model (Booqable shows a per-seat add-on pattern), second gateway, whether to offer a website builder.

## Not tested
Public booking flow (shop domain blocked), mobile at 390 px, contract/quote document output, emailing, bundles, collections, downtime, Zapier/QuickBooks availability, import/export files, reviews and support quality. All need the shop domain approved or further passes.
