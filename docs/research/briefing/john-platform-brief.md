# Rent Hatch: technical brief for the competitive Researcher

Author: John Gonzalez (QA/security). Date: 2026-11-26. Repo state: `~/Rental_custom`, HEAD 9bfa650 (car-rental branch work, "local until the owner says push").
Method: read-only. Every statement was checked in code, schema or migrations; where only a document or the marketing site says something, it is marked **[claim]**. The README is out of date (it still says "Phase 1 done"); trust this brief over it.

## 1. What it is, in one paragraph
Rent Hatch is a multi-tenant web SaaS ("workspaces") for party/event rental (bounce houses, tents) and, as a second "vertical", car rental. It was built as a rebuild of one customer's Odoo system (FreedomFun USA is tenant #1). It is a single web application used in a browser, not a set of native apps. For the event vertical it is a staff booking app, plus a customer quote/sign/pay page, plus a phone-friendly crew portal.

## 2. Stack and hosting (verified)
| Layer | Fact | Where |
|---|---|---|
| Web app | Next.js 16, React 19, TypeScript, Tailwind; staff app, customer pages, crew portal, platform console | apps/web/package.json |
| Hosting | Vercel (region pdx1 = Portland). The tracker records "production on Vercel" as an owner decision. | apps/web/vercel.json; docs/car-rental/README.md |
| Database | PostgreSQL via Drizzle ORM and 63 SQL migrations. Docs disagree on the provider: README says Supabase, architecture.md says Neon, the marketing site lists Supabase (Oregon). Treat the provider as not confirmed in code. | README.md:68, docs/architecture.md:70, apps/site/src/data/company.ts:23 |
| Background jobs | graphile-worker (job queue inside Postgres) running as a separate always-on process on Railway. Cron: due messages every minute, daily/weekly digests, payment reconciliation, outbox relay, audit-log partitions, housekeeping. | apps/worker/src/index.ts:166, railway.json |
| Marketing site | Astro static site (apps/site): features/integrations/security pages, blog, help. | apps/site |
| Maps | Mapbox (address search, driving distance for travel fees, live crew map). Optional: works with typed addresses if no token. | README.md |
| File storage | Uploads are stored inside the database today (`storage='db'`); object storage (R2/S3) is a column option "until R2 is set up". Marketing says Cloudflare R2. | packages/db/src/schema/org.ts:203 |
| Monorepo | pnpm + Turborepo: web, worker, site; packages core (pricing/rules), db, payments, messaging, kernel, verticals/cars. | package.json |

## 3. Multi-tenancy and isolation (strong, verified)
- Every business table carries `tenant_id`; keys and foreign keys are composite `(tenant_id, id)`, so a row cannot point into another tenant.
- Postgres row-level security (RLS). The app connects as a non-owner role `rental_app`, so RLS always applies; each transaction sets the tenant. A CI script checks that every table declares a policy (packages/db/scripts/check-policies.ts).
- Foreign ids return 404, not 403. Cross-tenant lookups only go through narrow SECURITY DEFINER SQL functions.
- A platform-owner console exists, with support "impersonation" that is audited and read-only.
- My two earlier reports (2026-11-19, 2026-11-24) attacked this with the app's own DB role; isolation held. Open items are in section 11.
- Inside a tenant: a workspace can be events, cars or both; data is separated by "vertical" and by location/branch scope for staff.

## 4. Data model and the money flow (verified)
Main entities (about 54 tables): tenants, memberships (roles), locations (a location = a warehouse/branch with own timezone, tax rate, document prefix), products and categories, inventory pools/units (pooled, serialized, or untracked stock), customers and addresses, orders and order lines, order versions (edit history), reservations (equipment holds), coupons, credits (rain check/wallet/goodwill), signatures (agreement), invoices, payments, refunds, payment methods (saved cards), ledger entries, issued documents, messages/outbox, crew ("coach") checklists/photos/GPS pings, maintenance tickets, approvals, audit_log (monthly partitions).

Flow of a booking:
1. Draft order built in the order builder (pricing engine computes totals; the server recomputes on save; money is integer cents).
2. Quote sent (email link `/q/<token>`); the customer reads it, signs the versioned agreement (typed name, ticks, IP, browser stored; not editable), and pays deposit or full via Stripe.
3. Booking holds equipment; overlapping bookings beyond stock are refused in the database under a lock. Edits are version-checked (optimistic locking).
4. Invoices are derived from the order (deposit + balance, or one full invoice) and re-synced on change; one invoice per order. Balance is due on event day and auto-charged on a saved card by the worker.
5. Cancel outcomes: none, wallet credit, refund, or rain check. Refunds are partial or full, idempotent by key, and go through the payment gateway.
6. Payments carry tips; a payment-confirmation email is sent per payment.
Pricing parity with the Odoo original was tested to the cent on 150 real orders (README; tests in packages/core).

## 5. Payment gateways (important)
| Gateway | Status | Evidence |
|---|---|---|
| Stripe | **Real, integrated.** Each workspace pastes its own Stripe secret and publishable keys (not Stripe Connect). Uses Payment Element (card numbers never reach the server), PaymentIntents, saved cards, off-session balance charges, refunds. Keys are validated against Stripe; test and live keys cannot be mixed. Live keys are accepted by code; whether any production workspace runs live is not provable from the repo. | packages/payments/src/stripe.ts; apps/web/src/server/stripe-check.ts |
| Built-in "test" gateway | Simulator for demos and tests; blocked in production unless `PAYMENTS_TEST_MODE=1`. | packages/payments/src/test-gateway.ts |
| iPOS Pay | **Planned only.** The DB allows the value `ipos` and there is a terminal-id column and form field, but there is no iPOS client code. | schema/commerce.ts:558; payments/flows.ts:3 |
| PayPal, Square, Authorize.net, ACH, card-reader/terminal | Not present. (Stripe's Payment Element may offer wallets if enabled on the Stripe account; not verified.) | no code |
| Manual payments | Cash, check, purchase order recorded by staff. | payments.gateway = 'manual' |

Important gap: the inbound webhook route `/api/webhooks/[provider]` only accepts provider `test` (`PROVIDERS = new Set(['test'])`). There is no Stripe webhook handler anywhere (no Stripe signature verification code). For Stripe, payment truth comes from reading the PaymentIntent back from Stripe and a worker reconcile job, not from Stripe pushing events. Disputes/chargebacks and delayed payment outcomes are therefore not received automatically.
Tracker note: car-rental C3 is "done (local; test gateway, live gateway waits on decision D1)".

## 6. Messaging channels
| Channel | Real provider? | Notes |
|---|---|---|
| Email | Real via SMTP (nodemailer). Each workspace (or location) uses its own SMTP (Gmail/M365/Zoho/any); platform mail uses `PLATFORM_SMTP_URL`. Connection-test UI. No SendGrid/Postmark/SES API integration; no bounce/open tracking found. | packages/messaging/src/transport.ts |
| SMS | Real: Twilio REST and Quo (OpenPhone) REST, using the customer's own account and number. Quiet hours supported. No US 10DLC or STOP opt-out handling found (not searched exhaustively). | transport.ts |
| WhatsApp | **Not implemented.** Only mentions in car UI/share links; tracker says "WhatsApp waits on the provider decision". | grep; docs/car-rental/README.md |
| Development mode | `MESSAGING_DELIVERY=outbox` writes messages to files; outbox is the default outside production, live in production. New workspaces start with automations off. | transport.ts:12 |

Reminders/automations are scheduled per location time zone, idempotent (unique key per message), with editable HTML templates.

## 7. Integrations and APIs: real vs "coming"
The site's own integrations page (apps/site/src/data/integrations.ts) is honest and matches the code.
- **Live:** Stripe; SMTP email (Google Workspace, Microsoft 365, Zoho, any); SMS (Twilio, Quo); Mapbox; CSV import (customers only) and CSV report export; a `.ics` "add to calendar" file for a single booking (`/q/<token>/calendar.ics`).
- **Coming (no code found):** QuickBooks Online, Xero, Google Calendar sync, Zapier, public REST API and outbound webhooks, telematics/GPS trackers.
- Inbound payment webhook: test provider only (section 5). No outbound webhooks, no API keys, no `/api/v1`.
- Marketing claims that run ahead of the code: "CSV import & export ... take everything out" is broader than reality. Import in the UI is customers only (a catalog import exists only as a one-off script for the first tenant); export is the on-screen reports (32) as CSV; there is no full-data export. "Lead pipeline with follow-ups on day 1, 3, 7" appears in the site feature list, but the schema has no leads table (architecture lists leads as Phase 4). "Website booking widget" is marked soon. A public `/book/<workspace>` online booking page exists for CARS only.

## 8. Security and compliance posture
Verified in code:
- Auth: Better Auth; email + password with emailed-code verification, password reset, magic link (disabled for accounts with 2FA), sessions in Postgres (60 s cache, revoked on password reset), per-account and per-address lockout (5 failures, 15 min), anti-enumeration answers.
- MFA: TOTP authenticator + 10 backup codes. Enforcement for owners/admins is a production default (`MFA_ENFORCE`, "on" in production). Passkeys not enabled.
- Roles: owner, admin, manager, sales, coach, crew, accountant, viewer; permission matrix plus per-person grants; checked server-side.
- Audit log: every state change writes `audit_log` (monthly partitions, insert-only for the app role), visible in Settings > Activity log; platform audit as well.
- Secrets: SMTP/SMS/gateway secrets encrypted at rest (AES-256-GCM, key ring, rotation script).
- Edge: nonce CSP, HSTS, rate limits in `proxy.ts`, 64 KB webhook cap. Rate limits are per process; a shared store and captcha are explicitly "to do at launch".
- PCI scope: card data goes browser-to-Stripe via hosted Payment Element; the server stores only ids, brand, last 4. That is a minimal (SAQ A style) scope for Stripe flows. No PCI attestation document is in the repo.
- Privacy: the privacy policy promises GDPR/UK GDPR/US-state rights and a DPA, but there is **no deletion/erasure or anonymisation function** in code (only customer-address removal). Issued invoices are immutable by design. Treat "GDPR-type deletion" as a manual support process today.
- Backups: the site says "nightly backups, stored separately" **[claim]**; nothing in the repo configures backups (they would be the database host's). Not verifiable.
- Certifications (SOC 2, ISO 27001): none. Penetration test is a planned tracker phase (C7).
- Data residency: US (Oregon) per site; Vercel pdx1.

## 9. Localisation and tax
- Currency: each workspace has a currency (default USD); money is integer minor units with ISO 4217 exponents (kernel/money.ts). Region is detected from the business address (country, time zone from the map pin, date/distance formats). All countries, currencies and time zones are selectable.
- Languages: supported locales are en-US, en-AE, ar-AE, ar-QA, ar-OM, with right-to-left support. No Spanish or other US-market languages. Completeness of non-English catalogs was not verified.
- Market focus: US first (FreedomFun), with Gulf (UAE/Qatar/Oman) design in the car vertical.
- **US sales tax readiness: basic.** Tax is one flat percentage per location (`tax_rates`, default per location) on a taxable base. There are a per-line taxable flag and a customer tax-exempt flag. There is no destination/ZIP/county/city rate lookup, no multi-jurisdiction split on the invoice, no Avalara/TaxJar, no exemption-certificate storage, and no sales-tax filing report found. Tax follows the warehouse location's rate, which is wrong for delivery-based states.
- Time zones/DST: event times are wall-clock in the location's IANA zone, stored as UTC; reminders are computed per location.

## 10. Limits that matter to a buyer
- Import/migration: customers CSV import in the UI only. No UI import for products, orders or history; the Odoo migration is a custom script. No competitor-migration tool.
- Data export: report CSVs only; no full export, no export API.
- Offline: no PWA manifest or service worker; the crew portal is a mobile web page; the "offline field app" is tracker phase C5 (in progress, cars). Needs signal.
- Mobile apps: none native. Staff app is responsive web (down to 360 px).
- Self-serve billing/subscriptions: not built (Phase 6: billing, Stripe Connect, custom domains, API). Custom domains/white-label: not built (colour and logo branding only).
- Website booking for event rentals: not live (cars only). Customers can pay on the quote page.
- Documents: invoices, receipts and agreements are print pages ("Print or save as PDF" via the browser); no server-made PDF attachments.
- Operations: one Railway worker, per-process rate limits, files in the database, a health endpoint. Load results are in the Alexa reports, not summarised here.

## 11. Open security items from my reports (as of 2026-11-24)
All 20 items from the 11-19 report were verified fixed except JG-17 (a `.env.production` file left in a dev checkout, owner's call). The newer public car booking page had two High findings (JG-21 data leak via a guessed email; JG-22 anonymous year-long bookings creating invoices), plus Medium JG-23 to JG-25 (unthrottled search, duplicate customers, sign-up race). Whether they were fixed after 11-24 was not re-checked for this brief. Dependency audit (11-24): 3 findings, all in the marketing site, not the app runtime.

## 12. Honest strengths vs weaknesses against a US rental SaaS buyer
Strengths
1. Real database-level tenant isolation and a serious audit trail; better security engineering than most small rental vendors.
2. Pricing engine with deposits, taxable/non-taxable lines, coupons, overtime, travel by driving distance; tested to the cent against real orders.
3. Database-enforced no-overbooking, versioned order edits, idempotent payments, messages and refunds.
4. Stripe per workspace with saved cards and automatic event-day balance charging; versioned e-signed agreement with evidence.
5. Own SMTP/SMS accounts, location-aware reminders, crew portal with checklist, photos and GPS ETA.
6. Rain check, wallet credit and cancel-outcome money logic.
7. MFA, encrypted secrets, auth rate limiting.

Weaknesses (what a US buyer will notice)
1. One live card gateway (Stripe); no Stripe webhook receiver; no ACH, PayPal, Square or card-reader flow. iPOS Pay is planned only.
2. No QuickBooks/Xero; no API, Zapier or outbound webhooks. All "coming".
3. US sales tax is a flat per-location rate; no ZIP/destination lookup, exemption certificates or filing reports.
4. No customer-facing online booking/cart checkout for event rentals, a core expectation in this category.
5. No lead pipeline, no WhatsApp, no US SMS compliance features found, no email deliverability tracking.
6. No migration tools, export limited to report CSV, no deletion/erasure tool, no verifiable backup setup, no compliance certifications.
7. No PWA/offline, no native apps, no custom domain/white-label, no self-serve subscription billing, PDFs only via browser print.
8. Maturity: the car vertical is local/unpushed; docs disagree on the database provider; a single tenant (FreedomFun) is the production reference.

## 13. What I could not check
Production configuration (live Stripe keys, MFA_ENFORCE value, backup schedule, database host), whether post-11-24 fixes landed, translation completeness, real email/SMS delivery, and any competitor facts (this brief covers Rent Hatch only). No code, data or git state was changed.
