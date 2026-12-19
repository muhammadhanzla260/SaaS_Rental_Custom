# Car rental vertical: build tracker

Source plan: "Rent Hatch Car Rental: A–Z Architecture & Plan" (10 Nov 2026, revision 3; owner decisions 13 Nov 2026).
This folder holds the per-phase notes. Work stays local (branch per phase, `cars/phase-cN`) until the owner says push.

## Phases

| Phase | Weeks | Status |
| --- | --- | --- |
| C0 Foundations, security | 1–5 | done (local; step-up UI moves to C3) |
| C1 Fleet, rates, config | 6–9 | done (local) — impact preview and test mode move to C2/C3 |
| C2 Booking core, risk | 10–14 | done (local) |
| C3 Payments, webhooks | 13–16 | done (local; test gateway — live gateway waits on decision D1) |
| C4 Drivers, KYC, WhatsApp | 17–20 | done (local) — WhatsApp waits on the provider decision |
| C5 Offline field app | 21–24 | in progress |
| C6 Monthly, tolls, fines | 25–28 | not started |
| C7 Billing, pen test | 29–31 | not started |
| C8 Agents (parallel) | 6–31 | not started |
| C9 UAE cell (parallel) | 10–24 | not started |

## C0 checklist

| # | Item | Status | Where |
| --- | --- | --- | --- |
| 1 | Kernel: Money with ISO 4217 exponents, rounding in one place | done | `packages/kernel/src/money.ts` |
| 2 | Kernel: calendars (weekend days per country) | done | `packages/kernel/src/calendar.ts` |
| 3 | Kernel: versioned contracts (commands, queries, events, risk class) | done | `packages/kernel/src/contracts.ts` |
| 4 | Rules evaluator (rules as data, deterministic conflicts) | done | `packages/kernel/src/rules.ts` |
| 5 | Settings registry, six levels, country bounds (stricter only), provenance | done | `packages/kernel/src/settings.ts` |
| 6 | Policy snapshot hash (stable canonical JSON + SHA-256) | done | `packages/kernel/src/snapshot.ts` |
| 7 | Security baseline in `proxy.ts`: edge rate limits, early 404, nonce CSP, HSTS | done | `apps/web/src/proxy.ts`, `packages/edge/src/guard.ts`, `packages/edge/src/proxy.ts` |
| 8 | Database timeouts for the app role (15 s statement, 5 s lock, 30 s idle-in-tx) | done | `0044_platform_foundations.sql` |
| 9 | Currency stored on every money row (trigger fills from the workspace) | done | `0044` |
| 10 | Shared order header: `vertical` (immutable), payer kind, bill-to, `(tenant_id, id, vertical)` key | done | `0044` |
| 11 | Transactional outbox + one job per workspace (reconcile_payments moved) | done | `services/outbox.ts`, `services/workspace-jobs.ts`, worker |
| 12 | Approvals inbox | done | `services/approvals.ts`, `/[tenant]/approvals` |
| 13 | Settings & rules storage with draft / publish / scheduled effective dates | done (service; UI in C1) | `services/settings-store.ts` |
| 14 | Table-policy check (every table declares RLS) | done, in CI | `packages/db/scripts/check-policies.ts` |
| 15 | MFA (TOTP + backup codes) for owners/admins: required in production (`MFA_ENFORCE`), banner in development; sign-in links off for 2FA accounts. Step-up: storage + service only, wired to refunds/exports in C3 | done (step-up partial) | `/account/security`, `server/auth.ts`, `0045_two_factor.sql` |
| 16 | Secret key format v2 (key id, key ring, rotation script, optional column binding) | done | `packages/db/src/crypto.ts`, `scripts/rotate-secrets.ts` |
| 17 | i18n + RTL base: ICU-style messages with fallback, Arabic plurals, en/ar shell catalog (Arabic marked verify), workspace locale sets `dir`; the whole web app moved to logical CSS (213 lines) | done (base; screens translated per phase) | `packages/core/src/i18n.ts` |
| 18 | Observability: request id per request, scrubbed JSON logs, error reference shown to people, server error capture (instrumentation) with optional alert webhook (de-duplicated), `/api/health`. Hosted tracker plugs into `server/log.ts` | done | `server/log.ts`, `instrumentation.ts`, `core/observability.ts` |
| 19 | CI: architecture linter (`scripts/lint-boundaries.mjs`), migration linter (`lint-migrations.ts`), browser job on the production build (security + 2FA passes). TypeScript strict is the general linter; ESLint is not added | done (not yet run on GitHub: nothing is pushed) | `.github/workflows/ci.yml` |

Exit criteria (plan): events fully green; a request loop at an unknown path is cut off at the edge and causes no
database calls; existing workspaces work unchanged.

## How to check C0 locally

1. `cd packages/db && npx tsx scripts/local-postgres.ts` (keep running), then `npx tsx scripts/migrate.ts`
2. Demo data: `npx tsx ../../apps/web/scripts/seed-demo.ts`, then `npx tsx ../../apps/web/scripts/seed-c0-approvals.ts`
3. `cd apps/web && npx next dev --port 3000`, sign in as `jordan@demo.tentpole.test` / `Tentpole-2026!`
4. Automated browser passes: `node apps/web/scripts/e2e-c0-security.mjs` and `node apps/web/scripts/e2e-c0-mfa.mjs`
5. Table policies: `cd packages/db && npx tsx scripts/check-policies.ts`

Worker smoke test locally: `cd apps/worker && MESSAGING_DELIVERY=outbox npx tsx src/index.ts --once` (the outbox
setting keeps it from emailing anyone).

## Found while testing the production build (C0)

- Production pages prefetch every sidebar route: ~40 requests per page view. The general edge limit
  went from 300 to 1,200 a minute per address (a loop is still cut within seconds).
- Zod 4 probes `new Function("")`, which the strict CSP reports on every page; zod runs jitless.
- `upgrade-insecure-requests` is sent only over https, so a local production run works on http.

## C1 checklist

| # | Item | Status | Where |
| --- | --- | --- | --- |
| 1 | Classes, models, vehicles with ownership and cost (owned, leased, investor share, hired in) | done | `cars.vehicle_*`, `/[tenant]/fleet` |
| 2 | Branches (existing locations) and delivery zones (table; zone pricing UI in C2 with delivery bookings) | partial | `cars.delivery_zones` |
| 3 | Extras (caps, tracked stock) and protection plans | done | `/[tenant]/fleet/rates` |
| 4 | Pure rate engine incl. monthly | done | `packages/verticals/cars/src/domain/pricing.ts` |
| 5 | Policies as settings (deposit, release days, grace, mileage, fees) with country legal bounds | done | `domain/settings.ts` |
| 6 | Presets: Dubai standard, Dubai luxury, Monthly UAE, Doha, Muscat (stackable) | done | `domain/presets.ts`, Settings › Car rental |
| 7 | Settings UI with provenance and legal bounds | done | `/[tenant]/settings/cars` |
| 8 | Rule test bench | done | `/[tenant]/settings/cars/test-bench` |
| 9 | Impact preview ("would have affected 37 bookings") | moved to C2 | needs car bookings to measure against |
| 10 | Test mode (test bookings, test gateway, no real messages) | done in C3 (test gateway, test cards, test 3-D Secure) | `packages/payments/src/test-gateway.ts` |
| 11 | Paging and search base | done | keyset paging + search on the fleet list |

Exit: 41 golden quotes (AED + OMR 3-decimal) and reference cases R1–R8 pass; the test bench reproduces
R1, R2, R5 and R6 from published data in the browser (`e2e-c1-cars.mjs`).

Local QA data: `cd packages/db && npx tsx ../../apps/web/scripts/seed-c1-cars.ts` → `/marina-drive-demo`
(same login as the events demo: jordan@demo.tentpole.test).

## C2 checklist

| # | Item | Status | Where |
| --- | --- | --- | --- |
| 1 | Shared-header spike: car booking on `orders` + `cars.reservations`; event code untouched (restrictive vertical policy) | done | `0047`, `withTenant(..., { verticals })` |
| 2 | Availability by class (pooled, advisory lock), specific car (exclusion constraint); model-level booking stored, model capacity in C5 with car assignment | done / partial | `cars.place_hold` |
| 3 | Reservation with parties, gates and readiness checklist | done | `domain/reservation.ts`, booking page |
| 4 | Risk check at hold and confirm; review needs a person; agents can't confirm a review | done | `domain/risk.ts` |
| 5 | Counter builder | done | `/[tenant]/reservations/new` |
| 6 | Fleet calendar | done | `/[tenant]/fleet/calendar` |
| 7 | Live updates (outbox → notify → SSE) | done (Postgres channel locally; Redis in C4/C9) | `/api/live` |
| 8 | One search box for bookings | done | Bookings › search |
| 9 | Impact preview (moved from C1) | done | Settings › Car rental › Preview impact |

Exit criteria, all met: 50 parallel holds for the last car → exactly 1 (DB test); a high-risk booking can't
be confirmed without approval (DB + browser); counter booking for a returning customer 7–13 s (target 90 s);
a change shows on another screen in ~1.0 s (target 2 s).

## C3 checklist

| # | Item | Status | Where |
| --- | --- | --- | --- |
| 1 | Gateway port with capabilities; test gateway (test cards, 3-D Secure, declines) | done | `packages/payments/src/port.ts`, `test-gateway.ts` |
| 2 | Take payment: card (idempotent, forward-only results), cash, bank transfer; receipt for every amount received | done | `order-payments.ts` |
| 3 | Deposit by method: card hold, or charge and refund when a hold would outlast the card's limit; release, keep part | done | `cars/src/infra/billing.ts` |
| 4 | Ledger (double-entry lite): append-only, balance checked at commit, order reconciliation | done | `0050`, `services/ledger.ts` |
| 5 | Webhooks: signed, stored once per event, replays change nothing; dashboard refunds recorded | done | `/api/webhooks/[provider]` |
| 6 | Tax invoices, credit notes and receipts: numbered, hashed, immutable, bilingual (English/Arabic) print | done | `0050`/`0051`, `services/issued-documents.ts`, `/print/[tenant]/documents/[id]` |
| 7 | Invoice issued with the confirmation; credit note on cancel | done | `confirmReservation`, `cancelReservation` |
| 8 | Step-up (password, 10 minutes) for refunds, deposit release/keep and credit notes | done | `server/actions/booking-money.ts` |
| 9 | Booking page payment panel; checklist shows paid in full and deposit secured | done | `/[tenant]/reservations/[id]` |
| 10 | Dispute evidence pack (record-based; photos and signatures join in C4/C5) | done (data; download screen later) | `disputeEvidence()` |
| 11 | Live card gateway (Stripe / GCC gateway) | waiting on decision D1 | — |

Exit: an AED booking's lifecycle (invoice, card + cash, deposit charged and refunded, part refund, cancel
with credit note) reconciles to the minor unit; a replayed webhook changes nothing; issued invoices
cannot be changed even by the owner role (`billing.test.ts`, 8 tests; `e2e-c3-money.mjs` in the browser).

Fixed on the way: confirming a booking dropped extras, protection and discount (the stored quote now
keeps the choices and the VAT terms).


## Booking emails (pulled forward from C4)

| # | Item | Status | Where |
| --- | --- | --- | --- |
| 1 | Booking confirmed (car, pick-up, return, branch, deposit, tax invoice number) | done | `cars/src/infra/messages.ts` |
| 2 | Payment receipt for every payment and deposit (any route: card, 3-D Secure, webhook, cash) | done | `commerce.PaymentReceived.v1` |
| 3 | Booking cancelled (reason, credit note, what happens to the money); none for a hold never confirmed | done | |
| 4 | Sent through the workspace's mail settings via the shared queue (one per key; retries; log) | done | worker `relay_outbox` + `dispatch_due` |
| 5 | Settings screen for car emails (switches, template editing), SMS, WhatsApp | C4 | |

Local QA note: with `MESSAGING_DELIVERY=live` in `.env` the worker really sends (platform SMTP when a
workspace has no mail account). Use `MESSAGING_DELIVERY=outbox` to write emails to `.data/outbox` instead.

## Car booking flow completions (after C3)

| # | Item | Status | Where |
| --- | --- | --- | --- |
| 1 | Change a booking (dates, class, branches, extras, protection): live price preview, capacity re-taken (sold out refuses, nothing changes), terms re-locked, credit note + new tax invoice, "booking changed" email | done | `infra/modify.ts`, booking page › Change booking |
| 2 | Changes a rule says need a manager are refused with the reason (approval flow for changes later) | partial | |
| 3 | Car Home: pick-ups and returns today with balances, holds and approvals waiting, money to collect this week, deposits to release, expiring car papers, fleet in use | done | `infra/dashboard.ts`, `/[tenant]` |
| 4 | Invoices & receipts list (filter by type, search, older pages, print) | done | `/[tenant]/documents` |
| 5 | Balance owed follows the invoices once invoiced (re-invoicing, credit notes) | done | `owedOf()` |

| 6 | Setup wizard asks "What do you rent?": Cars applies the country preset (UAE, Qatar, Oman) and makes the workspace cars-only; branch step without travel fees; QAR and OMR selectable | done | `startCarRental()`, `/onboarding/[tenant]` |

Fixed on the way: presets and settings with an "Unlimited" value (Doha's mileage) could not be saved (JSON null).

Browser: `e2e-c3-changes.mjs`, `e2e-c3-onboarding.mjs` (seed `seed-c3-onboarding.ts`).

## C4 checklist

| # | Item | Status | Where |
| --- | --- | --- | --- |
| 1 | Driver documents: Emirates ID, passport, UAE / home licence, IDP, visa (+ Qatar, Oman IDs and licences); number encrypted (last 4 shown), photos private | done | `0052`, `infra/kyc.ts` |
| 2 | Verify / reject against the original (reason required); "checked the original" at the counter verifies at once | done | booking page › Drivers & documents |
| 3 | Requirements from the rules met only by verified documents valid through the return date; drivers verified; checklist ticks | done | `domain/kyc.ts`, `getReservation` |
| 4 | Documents reused on the customer's next booking; additional drivers keep theirs on the booking | done | |
| 5 | Photos only through `/api/kyc/...` (kyc.view permission, no-store), every view and number reveal audited; generic file route refuses KYC files | done | |
| 6 | Warnings: age on the document differs from the booking; name does not match | done | |
| 7 | Customer booking page from the email link: booking, documents still needed (photo upload; staff verify), agreement to sign | done | `/q/[token]/booking`, `infra/portal.ts` |
| 8 | Car rental agreement from the locked terms (English, Arabic headings); signed at the counter or from the link; immutable, bound to the exact text; a changed booking is signed again | done | `0053`, `domain/agreement.ts`, `infra/agreement.ts` |
| 9 | Car email settings: Settings › Email & SMS shows Car emails (on/off, edit email / text) instead of event automations; editor offers car fields and a car preview | done | `/settings/messaging?tab=cars` |
| 10 | SMS for confirmed / changed / cancelled bookings (with the booking link) when a provider is connected; receipts email only | done | `infra/messages.ts` |
| 11 | WhatsApp | waiting on decision: provider (Meta Cloud API, Twilio, 360dialog) and approved templates | |
| 13 | Pick-up reminder (day before, branch time) and return reminder (hours before): planned from the booking, moved on change, cancelled with it, filled in at send time (what is still missing, map link, grace); timing in Settings; email + SMS | done | `planReminders`, `registerFieldResolver` |
| 12 | Manager approval for booking changes a rule sends to a manager: request with reasons and totals, booking unchanged until approved, applied (re-checked) on approval | done | `modifyReservation`, `completeApprovedChange`, approvals inbox |

Fixed on the way: the signature pad inside a dialog drew nothing (canvas sized before the dialog opened);
the local database was WIN1252 and could not store Arabic (copied into a UTF-8 database; the old one is
kept as `rental_win1252`).

Browser: `e2e-c4-kyc.mjs`, `e2e-c4-agreement.mjs`, `e2e-c4-messages.mjs`, `e2e-c4-change-approval.mjs`.

## Known issues (local)

- `e2e-c2-live.mjs` occasionally misses its window late in a long run of all suites (passes alone at
  600–800 ms). Ruled out: idle LISTEN connection, re-created workspace, stale workspace id, the client
  listener; notifications do reach the database channel. Next step: server-side logging on `/api/live`.

## Customer messages across the rental

| Message | Trigger | Status |
| --- | --- | --- |
| Booking confirmed / changed / cancelled, payment receipt | booking and payment events | done (C3/C4) |
| Pick-up reminder, return reminder | scheduled from booking times | done (C4) |
| Car handed over / delivered (fuel, km, photos, return details, roadside help, agreement) | hand-over record | done (C5) |
| Car returned (fuel, km, damage, final charges, final invoice) | return record | done (C5) |
| Deposit released | deposit release | done (C5) |
| Driver on the way (delivery / collection) | delivery job | C5 |
| Thank you + review request | after return | done (C5, next day 10:00) |
| Traffic fine / toll charged | fines and Salik billing | C6 |

## Open decisions (owner decides when the product is otherwise ready)

Built behind replaceable ports with test implementations, so nothing waits on these:

| Decision | Today | Port |
| --- | --- | --- |
| Card payment gateway (D1): Stripe, a GCC gateway (e.g. Checkout.com, Network International, Telr, PayTabs), Qatar acquirer | test gateway (test cards, 3-D Secure, declines, webhooks) | `packages/payments/src/port.ts` |
| WhatsApp provider (Meta Cloud API, Twilio, 360dialog) and Meta-approved templates | email + SMS; WhatsApp-shaped messages ready | messaging channel |
| SMS provider for the GCC (Twilio / Quo today; local sender IDs need registration) | Twilio / Quo adapters | `packages/messaging/src/transport.ts` |
| Live updates at scale (Postgres channel today; Redis per region later) | Postgres LISTEN/NOTIFY | `apps/web/src/server/live.ts` |
| Delete the old local WIN1252 database copy `rental_win1252` | kept | local only |
| Captcha on sign-up, sign-in after failures, reset and /book (Cloudflare Turnstile recommended; Vercel BotID, hCaptcha) (QA AC-02). Owner: decide at launch (22 Nov 2026) | honeypot field + 5 sign-ups per address per hour + 5 codes per mailbox per hour | `registerStartAction` |
| Hosting is Vercel (owner, 22 Nov 2026). Vercel Firewall rules + a shared rate-limit store (Upstash Redis recommended) (QA AC-01). Owner: set up at launch | per-process limits in `proxy.ts` + database throttle for auth; client address from `CLIENT_IP_HEADER` / `TRUSTED_PROXY_HOPS` (x-real-ip on Vercel) | `proxy.ts`, `@rental/edge` |
| Car reports (revenue per class, utilisation, deposits) for workspaces running cars | car invoices & receipts list; event reports exclude car-only customers | `/documents` |

## C5 checklist

| # | Item | Status | Where |
| --- | --- | --- | --- |
| 1 | Assign a specific car (same class, available, not booked for overlapping dates; database refuses double assignment) | done | `assignVehicle`, holds exclusion |
| 2 | Hand-over screen for a phone: car, km (not below the last reading), fuel in eighths, photos by angle, existing damage, notes, customer acknowledgement | done | `/reservations/[id]/handover` |
| 3 | Hand-over gate; manager override with a recorded reason | done | `handOver` |
| 4 | Inspections are evidence: immutable, idempotent by client reference (safe retries, offline queue later) | done | `0054` |
| 5 | Booking on rent; car odometer updated; "car handed over" email + text | done | `ReservationHandedOver` |
| 6 | Return screen: km, fuel, photos, new damage with amounts, earlier return time; live charge preview | done | `/reservations/[id]/return` |
| 7a | Return charges (pure, tested): extra km, late hours / days after the grace, fuel per eighth (new setting, preset defaults), priced damage | done | `domain/settlement.ts` |
| 7b | Charges on a return tax invoice; rental closed; car freed and odometer updated; deposit release date moved to the real return | done | `returnCar` |
| 7c | Pay from deposit: captures a hold or applies a charged deposit to the balance (no refund-and-recharge), receipt, ledger | done | `0055`, `applyDeposit`, `payFromDeposit` |
| 7d | Closed bookings still take payment (return charges); no new deposit once the car is back | done | |
| 7e | Extension while on rent: return time / branch only, same car must stay free (refused if booked right after), re-priced and re-invoiced, return reminder moved | done | `modifyReservation` (on rent) |
| 7 | Upgrades into another class at hand-over | later | |
| 8 | Offline: queue inspections on the phone and sync | later | client reference already in place |
| 9 | Customer self-extension from the booking link (needs card payment on the customer page) | later | |

Browser: `e2e-c5-handover.mjs`, `e2e-c5-return.mjs`.

