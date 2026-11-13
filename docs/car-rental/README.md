# Car rental vertical: build tracker

Source plan: "Rent Hatch Car Rental: A–Z Architecture & Plan" (10 Nov 2026, revision 3; owner decisions 13 Nov 2026).
This folder holds the per-phase notes. Work stays local (branch per phase, `cars/phase-cN`) until the owner says push.

## Phases

| Phase | Weeks | Status |
| --- | --- | --- |
| C0 Foundations, security | 1–5 | in progress |
| C1 Fleet, rates, config | 6–9 | not started |
| C2 Booking core, risk | 10–14 | not started |
| C3 Payments, webhooks | 13–16 | not started |
| C4 Drivers, KYC, WhatsApp | 17–20 | not started |
| C5 Offline field app | 21–24 | not started |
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
| 7 | Security baseline in `proxy.ts`: edge rate limits, early 404, nonce CSP, HSTS | see notes | `apps/web/src/proxy.ts` |
| 8 | Database timeouts for the app role | see notes | migration |
| 9 | Currency stored on every money row | see notes | migration |
| 10 | Shared order header: `vertical` + `(tenant_id, id, vertical)` key | see notes | migration |
| 11 | Transactional outbox + one job per workspace | see notes | migration + worker |
| 12 | Approvals inbox | see notes | migration + service + screen |
| 13 | Settings & rules storage with draft / publish | see notes | migration + service |
| 14 | Table-policy check (every table declares RLS) | see notes | `packages/db/scripts/check-policies.ts` |
| 15 | MFA (TOTP) for owners/admins + step-up | todo | better-auth two-factor |
| 16 | Secret key format v2 (key id, rotation) | todo | `packages/db/src/crypto.ts` |
| 17 | i18n + RTL base | todo | |
| 18 | Observability: error tracking, request ids, alerts | todo | |
| 19 | CI: linter, browser tests, migration linter | todo | `.github/workflows/ci.yml` |

Exit criteria (plan): events fully green; a request loop at an unknown path is cut off at the edge and causes no
database calls; existing workspaces work unchanged.
