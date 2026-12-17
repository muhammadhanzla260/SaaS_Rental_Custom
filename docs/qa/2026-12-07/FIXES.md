# Global QA 7 Dec 2026: fixes list

Items held for fixing after QA. Nothing here is fixed yet.

| # | Severity | Area | Problem | Where | Also on live? |
|---|----------|------|---------|-------|---------------|
| F-01 | High | Sign-in / sign-up | Left panel says "Run your car rental business in one place… Built for the UAE, Qatar and Oman", shows a Dubai Marina car calendar in AED and an Arabic toggle. Wrong product and market for US event and property customers (MGM Fun sees it). | apps/web/src/components/auth/split.tsx:45-46 (+ the demo calendar in the same file) | Yes, origin/main |
| F-02 | Medium | Payments (refunds) | Two refunds at once with different idempotency keys can both reach Stripe; the second is never recorded locally (no refund row or ledger entry). JG-D2, found by inspection. | packages/payments/src/order-payments.ts:216-236 | TBC |
| F-03 | Low-Med | Store credit | voidCredit doesn't lock the credit row, so a voided credit can stay applied to a live order. JG-D3. | customers.ts:302-318 | TBC |
| F-04 | Low | Tooling | lint:migrations fails on 0095_operations.sql (likely a statement-splitter false positive). JG-D1. | 0095_operations.sql / lint tool | No (0095 is local only) |
| F-05 | Open | Sign-up | Sign-up code email for qa1207-r-events@example.test was never written to .data/mail. DR-01. | auth.ts sendVerificationOTP / mailAllowed | TBC |
| F-06 | Medium | Tenant portal | Touch targets under 44px (buttons 36px, links 18px, agree box 13px). DR-06. | tenant portal | No (property is local only) |
| F-07 | Medium | Tenant portal | "You owe $1,710" with two Bounced payments and no explanation or next step. DR-07. | tenant portal | No |
| F-08 | Product gap | Sign-up | No self-serve way to get the property product (sign-up offers only cars and events). DR-02. | /register | Yes |
| F-09 | Low | Dependencies | pnpm audit --prod: 1 critical, 4 high, 2 moderate, all in apps/site (astro, cross-spawn, zod, ws) or dev tooling (esbuild via drizzle-kit), none in the apps/web runtime. Bump astro to ≥7.4.7. JG-D4. | apps/site/package.json | Yes |
| F-10 | High | Print documents | Print template is English plus Arabic "UAE, Qatar and Oman"; country defaults and the booking country list lead with Gulf states. W-05 (from source). | app/print/[tenant]/documents/[id]/page.tsx, country lists | Yes |
| F-11 | Medium | Auth pages | Arabic toggle on every auth page. W-06. | components/auth/split.tsx | Yes |
| F-12 | Medium | Legal | /terms mentions "deposits, car"; /privacy mentions "car rental". W-07. | /terms, /privacy | Yes |
| F-13 | Medium | Public site | / has no marketing page; it redirects straight to sign-in. W-09. | app/page.tsx | Yes |
| F-14 | Low | Leasing | /apply/<slug> without a listing returns a bare 404. W-11. | app/apply | No |
| F-15 | Medium | Accessibility | Small grey labels in the owner and tenant portals have contrast 2.2–2.6 (needs 4.5); "Skip tour" is 3.1 on every property page. A-05. | portals, property tour | No |
| F-16 | Medium | Accessibility | Tap targets under 44px on most staff and portal screens (extends F-06). A-02/A-06. | global button/link styles | Yes |
| F-17 | Medium | Events order builder | "The map could not load: the Mapbox token was rejected." P-01. | order builder map / env token | Check live |
| F-18 | High | Events quote (customer) | "Pay in full" / "Pay deposit" do nothing when the workspace has no card gateway; only a small line says card payments are off. The customer needs a clear message and an alternative (pay later, contact us), or the buttons should be hidden. EV-01. | /q/[token] | Yes (live has no Stripe keys) |
| F-19 | High | Events booking (staff) | Booking needs Billing address, City, State and ZIP, but the form has no State field and labels street/city/ZIP "(optional)". State only comes from Mapbox autocomplete, so when Mapbox fails the order can never be booked. EV-02. | order builder billing form | Check live (Mapbox token there?) |
| F-20 | Low | Events quote | Damage waiver pre-added to the quote; confusing travel-fee label; quote date shows no year. EV-03/EV-05. | quote builder / quote page | Yes |
| F-21 | Low | Webhooks | Every POST to /api/webhooks/test returns 500 on the production build (disabled test gateway error not mapped to 4xx), triggering the error reporter. JG-D5. | api/webhooks/[provider] | Yes |
| F-22 | Low | Data protection | Runtime role can read the sealed TIN column; bank account numbers have a column-level permission denial, TINs don't. JG-D7. | property.tax_profiles grants | No (0087 local) |
| F-23 | Low | Rate limiting | No throttle on token routes (/q, /sign, /job, /apply/status); 120 probes in 4.8 s, no 429. Tokens are 192-bit, so minor. JG-D6. | token routes | Yes |
| F-24 | Medium | Vendor job page | Every step shows at once with no order or lock: "Mark job done" and "Send your invoice" are available before accepting and with no photo. WO-00007 was marked done while the owner-money request was still open, with no evidence. PJ-01. | /job/[token] | No (property local) |
| F-25 | Medium | Owner payouts | Every owner shows "No bank account / Trusted phone: None yet", so "Prepare payout batch" can't be used, and nothing says what setup is needed first. PJ-07. | /property payouts | No |
| F-26 | Low | Maintenance photos | Staff photo list shows "Added by: vendor:<uuid>" instead of the vendor name. PJ-02. | maintenance work order | No |
| F-27 | Low | Vendor job page | "No file chosen" stays after a photo is picked, there's no thumbnail, and the phone link is 99x18 px. PJ-03. | /job/[token] | No |
| F-28 | Low | Work orders | New work order defaults the kind to Plumbing, and the vendor list ignores the chosen kind. PJ-04. | new work order form | No |
| F-29 | High | Public application | "[Placeholder wording: have Texas counsel review before use.]" shows twice to applicants (tenant selection criteria, application fee). PJ-08. Needs real wording from counsel (see docs/property/counsel-review.md). | /apply/[slug]/[listing] | No (property local) |
| F-30 | Medium | Applications | Applicant can't pay the $60 fee online (status page says to wait to be told how). Staff "Mark paid" records no method or receipt. PJ-09. | /apply/status, application detail | No |
| F-31 | Low | Application form | "People who will live here" is prefilled with 1, so typing 2 gives 21; "Must be at most 20." doesn't say which field. PJ-10. | /apply form | No |
| F-32 | Low | Applications | After the screening result is saved, the hint still says to enter it. PJ-11. | application detail | No |
| F-33 | Fail (plan) | Owner marketing | M&G plan requires a published one-page fee sheet; only the owner inquiry form exists. | /rentals/<slug>/owners | No |
| F-34 | Partial (plan) | Property setup / compliance | Repair reserve: setting default is $500 but all four homes show $0.00. Consumer Protection Notice and IABS link not visible on the public rentals page (Texas TREC). Maintenance closeout, lease/disclosures and the five-case rehearsal are partly met. | property settings, /rentals/<slug> | No |
| F-35 | High | Events invoices | A cancelled, fully refunded order keeps an open invoice ($83.11, "Part paid, $53.11 left") that still counts in Outstanding ($877.67). AM-03. | order cancel / invoices | Check live |
| F-36 | Medium | E-sign | Lease e-sign accepts any first name with the right surname ("Zed Tenant" signed for "Tina Tenant"). AM-22. | /sign/[token] | No |
| F-37 | Medium | Owner leads | A lead can jump from inquiry straight to "signed" with no consultation or proposal, and a proposal can be issued after signing. AM-20. | owner-leads | No |
| F-38 | Medium | Error handling | Duplicate property code, overlapping lease on one unit, and deposit refund before the deposit cleared return raw SQL errors (tenant ids, params); a non-UUID applicationDetail id gives "Failed query". AM-21/29/34. | property services | No |
| F-39 | Medium | Rain checks | A rain check can be issued already expired (RC-0002 valid until 2020-01-01). AM-13. | rain checks | Check live |
| F-40 | Medium | Credits / refunds | No way to transfer a rain check or wallet credit between customers. Refunds only exist inside cancel: no refund of a single payment or deposit on a live order. AM-14/16. | customers, payments | Yes |
| F-41 | Medium | Customers | Duplicate detection misses case, space and phone-format variants; three customers created with one email. AM-06. | customers | Yes |
| F-42 | Medium | Rent | Online rent of $1,710.01 against a $1,710.00 balance is accepted (overpay). AM-33. | tenant pay | No |
| F-43 | Low | Deposits | 2-working-day deposit check lists a returned money order as on time; returning a payment with a bogus return code succeeds. AM-27/28. | rent/deposits, returns | No |
| F-44 | Low | Misc | Partial refund on cancel leaves the rest "paid" with no outcome (AM-15, question); two people can be on call for the same days (AM-32, question); empty "(mailto:)" in the email footer; hydration error on /customers; sign-up Events choice lost on resume. | various | Some |
| F-45 | Env | Email | PLATFORM_SMTP_URL in Rental_property/.env points at the real smtps relay (trilogiks.com), so account emails (codes, invites) go out for real during local QA instead of to .data/mail. Workspace emails stay "queued" until a worker runs (AM-18). AM-01. | Rental_property/.env | n/a |
| F-46 | High | Performance | Per-row ledger_balances lookup seq-scans under RLS (~15 ms/row): move-out page 6.6 s at 200 rows (10.3 s at 5 users); rent roll report, CSV and PDF fail after 15 s at ~1,750 leases. AC-L-01. | property move-out, reports | No |
| F-47 | Medium | Performance | Maintenance page loads all 2,071 pending approvals, renders 7.3 MB, 4.4 s (11.9 s at 5 users). AC-L-02. | /property/maintenance | No |
| F-48 | Medium | Performance | Properties page sends 3.8 MB for 500 rows and silently caps at 500 of 2,000. AC-L-03. | /property/properties | No |
| F-49 | Medium | Performance | Events inventoryOverview 1.1 s for 30 days, 5.0 s for 90; inventory page 5–7 s (12.8 s at 5 users). AC-L-04. | events inventory | Yes |
| F-50 | Medium | Performance | Daily scheduler takes 129 s even with nothing to bill (≈115 s reminder queue); 2 of 1,750 lease bills failed in a run, billed next run. One customers-list 500 (Postgres out of memory) on the low-RAM machine. AC-L-05/06/07. | worker property_daily, reminders | Partly |
| F-51 | High | Leasing (public) | /sign shows "[Placeholder wording: have Texas counsel review before use.]" under all four disclosures, plus a "Test signing … real e-sign service is still to be chosen" banner (extends F-29). PJ-12. | /sign/[token] | No |
| F-52 | Medium | Rent | First month's rent isn't billed automatically: after a $3,100 payment the move-in checklist said first rent unpaid until staff pressed Bill rent. PJ-14. | lease activation | No |
| F-53 | Medium | Owner bank | If one person adds both the bank account and the trusted phone, the second person has no control to confirm the number ("Add trusted phone" disappears); account stuck. PJ-15. | owner bank setup | No |
| F-54 | Medium | Tenant portal | "You owe $1,689.50 / Pay rent" is text only with no pay button, beside three $30 bounce-fee lines (extends F-07). PJ-18. | tenant portal | No |
| F-55 | Medium | Keyboard | On staff property pages the first Tab stops go to the tour dialog, then the "M&G" header with no visible focus ring; on sign-in "Skip to content" is the last stop instead of the first. PJ-19. | property layout, sign-in | Partly |
| F-56 | Low | Misc property | Sign page tick boxes 13x13 px and Sign button 32 px (PJ-13); bank "Name on the account" not required (PJ-16); repair listed "Fixed" above its own "Is it fixed?" question (PJ-17). | /sign, owner bank, tenant portal | No |
| F-57 | Low (known) | Month reopen | Owner statements issued before a reopen stay with no warning flag (JG-G-09, deferred). Reopen itself verified: reason ≥10 chars, second person, frozen month, audit trail. | reconcile / statements | No |
| F-58 | Low | Payouts | Step 2 says last month must be closed first, yet a batch was prepared and approved. Fix the wording or the rule. PJ-20. | /property payouts | No |
| F-59 | Medium (verify) | Keyboard | /apply: in headless Chrome, Tab alternated between the skip link and the page body and never reached a form field in 14 presses. Might be a headless artefact; confirm in a normal browser. PJ-22. | /apply/[slug]/[listing] | No |
| F-60 | Low | Keyboard | Events order builder: 14 Tabs only get through the sidebar; the form is a long way down. Add a skip-to-form link. PJ-21. | order builder | Yes |
| F-61 | High | Rent (Stripe card) | A declined card (4000 0000 0000 0002) is recorded as a returned ACH receipt: posts a $30 returned-payment fee and sets certified_funds_only, locking the tenant out of online pay. A decline is not a bounce. AM-41. | infra/online.ts / stripe-rent.ts handleProcessorEvent | No |
| F-62 | Medium | Product images | Image upload doesn't check file content (a text file renamed evil.png is stored); a 9 MB image is silently dropped with no error. The vendor photo upload does check content. AM-35/36. | product form upload | Yes |
| F-63 | Medium | Quotes | Customer "Request changes": no confirmation shown, quote stays quote_sent, and the office alert is skipped when no alerts email is set, so the request is lost. AM-38. | /q/[token], notifications | Yes |
| F-64 | Low | Rent (Stripe bank) | An insufficient-funds ACH return is stored as generic_decline (AM-40); the pay page says to pick "Test Institution", which isn't in Stripe's bank list (AM-39). | stripe-rent.ts, tenant stripe-pay | No |
| F-65 | Low | Inventory | Two units with the same label and serial are accepted. AM-37. | inventory units | Yes |

Updates: F-02 (JG-D2) REPRODUCED: captured 10000, applied 3000, two parallel 4000 refunds → gateway refunded 8000, only one recorded locally. F-03 (JG-D3) REPRODUCED: 20 parallel orders + void → one order got the credit, but the credit also ended up voided. Property suite 138/138 after 06:00 UTC: the 5 failures are the known date flake.

More items will be added as the QA reports come in.
