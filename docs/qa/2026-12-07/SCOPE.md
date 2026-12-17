# Global QA 7 Dec 2026: required scope (every item must be covered)

Rules for every agent:
- Hand back only when every item in your section is marked [x] with a result and evidence (screenshot path, query output, HTTP status or test output), or marked [blocked] with the exact external reason (a missing third-party key, for example). "Didn't have data", "didn't sign in" or "out of time" is not a valid block: create the data, sign in and continue.
- Environment: http://localhost:3020 (Rental_property @ 8d200dd), DB 127.0.0.1:54329/rental_property. Staff logins jordan@demo.tentpole.test / alex@demo.tentpole.test, password Tentpole-2026! (local only). Portal users are plus-addresses from apps/web/scripts/seed-property-flows.ts.
- Use your own headless browser (puppeteer-core, Chrome at C:/Program Files/Google/Chrome/Application/chrome.exe), never the shared Chrome profile.
- Account emails go to Rental_property/.data/mail/*.html; workspace emails go to the DB messages outbox. Stripe is in test mode with `stripe listen` running.
- Prefix your data QA1207-<initial>, don't reset existing workspaces, and clean up at the end.
- Copy this checklist into your report and tick it there.

## Anna: functional (every option, use case and edge case)
Events
- [ ] Customers: create, edit, duplicate, invalid data
- [ ] Products / catalogue: create, variants, pricing, images
- [ ] Inventory: stock levels, adjustments, availability calendar
- [ ] Quotes: create, edit, send, check email content, customer view, accept/sign, decline, expire
- [ ] Overbooking: overlapping dates over quantity; record the exact system behaviour
- [ ] Pay a quote: deposit and full, Stripe card 4242, failed card
- [ ] Invoices: send, partial, full, overpay, void
- [ ] Rainchecks: issue, redeem, partial, expiry, double-redeem, transfer
- [ ] Wallets / store credit: top-up, credit from refund/raincheck, spend, split with card, zero balance, history
- [ ] Refunds: full, partial, to card, to wallet, manual, more than paid, after void/cancel, deposit refund
- [ ] Every email workflow checked in the outbox / .data/mail
Property
- [ ] Add property and units; owner; tenant; vendor
- [ ] Owner onboarding and home onboarding
- [ ] Listing, public rentals page, application with $60 fee, screening result entry, approve and finalize tenant
- [ ] Every compliance / disclosure item; every e-sign document via /sign
- [ ] Move-in checklist / inspection
- [ ] Rent billing; pay rent manually, by Stripe bank and by card; security deposit; late/minimum fees; bounce
- [ ] Owner payout with management/broker fee split; owner statements; month end; bank reconciliation; 2-working-day deposit check
- [ ] Maintenance: request → work order → vendor job link accept/estimate → owner approval over limit → vendor completes with photo evidence → tenant "is it fixed?" → staff approval → vendor bill → two-person vendor payment
- [ ] Renewals, move-out, deductions, deposit refund
- [ ] Owner, tenant and vendor portals
- [ ] Compliance calendar, records / legal holds, reports / 1099, settings, roles and permissions
- [ ] Regression of commits 1539578, 2d1e9d6, db033aa

## John: security and data integrity (live probes, not only reading code)
- [ ] Portal fences: each portal user tried on staff URLs/actions and on other parties' portal URLs
- [ ] Token links: guessing, reuse, expiry, cross-tenant (/q, /sign, /job, /apply/status, /tenant/.../pay)
- [ ] Overbooking race (10-20 in parallel)
- [ ] Concurrent credit / raincheck redeem
- [ ] Concurrent refunds on one Stripe test payment (JG-D2 reproduced or disproved)
- [ ] Concurrent owner payouts vs trust balance (overdraft); one person preparing and approving
- [ ] Webhook signature and replay
- [ ] E-sign tamper after the link is sent
- [ ] Full TIN never in HTML, PDFs or logs
- [ ] Legal holds, book lock, month reopen tested live
- [ ] The 5 property-suite failures re-run after 06:00 UTC
- [ ] Test suites, typecheck, audit, headers (done)

## Alexa: load (own server :3030 and own DB)
- [ ] Event quotes/invoices volume; availability checks under concurrency; large catalogue
- [ ] Property volume (thousands of units, leases, receipts); rent billing + late-fee batch; month end; statements; reports / 1099
- [ ] Heavy pages (leasing, move-out, records, maintenance)
- [ ] Re-check fixes from 2d1e9d6; breaking points with numbers; teardown

## Robert: usability, accessibility and requirements
- [ ] Wrong market / product copy on every public page, email and PDF (each its own defect)
- [ ] Events journey end to end as staff and as customer
- [ ] Property journey end to end (onboarding through month end, maintenance with evidence)
- [ ] Owner, tenant and vendor portals at 390x844
- [ ] Accessibility: contrast, labels, focus, keyboard, target sizes
- [ ] Every M&G business-plan requirement checked hands-on, pass/fail with evidence
