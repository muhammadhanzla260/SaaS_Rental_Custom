# PR #16 post-merge check - John Gonzalez (8 Dec 2026)

Target: origin/main 2829145 (fix/signup-vertical merged). Own worktree, own UTF-8 database `qa_john_pr16` (127.0.0.1:54329), production build served on two ports: 3947 with CARS_ENABLED unset (cars on) and 3948 with CARS_ENABLED=false. MESSAGING_DELIVERY=outbox, PLATFORM_SMTP_URL blank, @example.test only. No application code changed.

Method: real server actions called over HTTP with the Next-Action header (crafted POST, no browser), using real signed-in, email-verified sessions made through the app's own sign-up, OTP verify and sign-in.

## Results

| # | Check | Result |
|---|---|---|
| 1 | `pnpm --filter @rental/web typecheck` on main | PASS (clean) |
| 2 | Production `next build` on main | PASS |
| 3 | registerStartAction, cars on: rents missing / "" / "boats" / "CARS" / null / 123 / {} | PASS: all refused, fieldErrors.rents = "Choose what you rent out to continue." No account or mail made. |
| 4 | registerStartAction, cars on: "cars" / "events" | PASS: accepted, href carries the same rents |
| 5 | registerStartAction, cars off: missing | PASS: accepted as events (href rents=events) |
| 6 | registerStartAction, cars off: "cars" | PASS: href rents=events |
| 7 | registerStartAction, cars off: "" / "boats" / "CARS" / null / 123 / {} | PASS: refused with the same plain sentence |
| 8 | registerBusinessAction, cars on: missing / "" / "boats" / "CARS" / null | PASS: refused, no tenant created (DB checked) |
| 9 | registerBusinessAction, cars on: "events" | PASS: tenant created, verticals = [events] |
| 10 | registerBusinessAction, cars on: "cars" with US and no city | PASS: refused ("Enter the city of your first branch.") |
| 11 | registerBusinessAction, cars off: missing | PASS: tenant created, verticals = [events] |
| 12 | registerBusinessAction, cars off: "cars" | PASS: tenant created, verticals = [events] only, no cars |
| 13 | registerBusinessAction, cars off: "" / "boats" / "CARS" / null | PASS: refused, nothing created |
| 14 | registerBusinessAction without a session | PASS: "Your session ended. Sign in to continue." |
| 15 | carQuickStartAction as owner of an events-only tenant (cars on): null car, with car, garbage input | PASS: refused "Car rental is not set up for this workspace."; verticals unchanged; 0 locations |
| 16 | carQuickStartAction as owner, cars off | PASS: refused, same message; nothing changed |
| 17 | chooseRentalTypeAction('cars'), cars off | PASS: refused "Car rental is not available."; nothing changed |
| 18 | chooseRentalTypeAction('cars') as owner of an events-only tenant, cars on | DEVIATES from the brief's expectation (see JG-PR16-01): it succeeds and flips the workspace to cars |
| 19 | chooseRentalTypeAction('events' / 'boats' / missing) | Returns ok with no change; invalid values are not refused (JG-PR16-02, Low) |
| 20 | Cross-tenant: user A calls choose / quickStart with user B's slug | PASS: 404 for both |
| 21 | No raw zod text for `rents` | PASS for `rents`. FAIL for other fields (JG-PR16-03, Low) |

Database leftovers: none. Locations created across the whole run: 0.

## Findings

### JG-PR16-01 (Medium, integrity/authorization) chooseRentalTypeAction('cars') converts an events workspace to cars
File: apps/web/src/server/actions/onboarding.ts:138-148 (service: packages/verticals/cars/src/infra/fleet.ts:307-327).
The action only checks `settings.manage` and `carsEnabled()`. It does not check that the workspace is still in onboarding, and it does not check whether the workspace chose events at sign-up. Scenario: an owner (or an admin) of a workspace that signed up as events, with cars on and no products or orders yet, sends `chooseRentalTypeAction(slug,'cars')`. Proof: the tenant went from verticals=[events] to [cars], the US car preset was applied, and `onboarded_at` stayed null. `carQuickStartAction` then succeeded and launched it (onboarded_at set, verticals=[cars]). Workspaces that already have products or orders keep both verticals (by the SQL), so live event businesses are not wiped, but they gain cars through a crafted call even after going live. This is probably what the wizard's "We rent cars" button is meant to do (wizard.tsx:132), so it may be accepted. If the owner's rule is "the choice made at sign-up is final", add a guard (`ctx.tenant.onboardedAt` set => refuse, or refuse when verticals already holds a choice). Needs a product decision.

### JG-PR16-02 (Low, robustness) chooseRentalTypeAction does not validate `rents`
onboarding.ts:138-141. The argument is only typed. Any value other than 'cars' (including "boats", undefined, "CARS") returns `{ok:true, preset:null}` and does nothing. It is harmless, but it is the same "silently accept a bad choice" pattern the PR removed elsewhere. Parse with `z.enum(['events','cars'])` and refuse anything else.

### JG-PR16-03 (Low, robustness) raw zod messages reach the user for non-`rents` fields
auth.ts:25-31 and 83-91 (startSchema, businessSchema). Crafted input returns text such as "Invalid input: expected string, received undefined" and "Invalid input: expected object, received null" in fieldErrors (password, and the "" key). The UI never sends these shapes, so a normal user cannot see them. No `rents` message leaks raw zod text. Fix: give `password` and the other fields `error:` messages, or map the "" key to a plain sentence.

### Observation (Info)
Account creation by an existing unverified address with a different `rents` still returns the same href shape (no enumeration difference seen for rents).

## Not tested / BLOCKED: untested
- Browser UI behaviour (Anna and Robert own this).
- e2e-c5-signup.mjs (Anna).
- Workspaces that already have products or orders calling chooseRentalTypeAction('cars'): by reading the SQL only, not run.
- Non-owner roles (admin, manager) calling the onboarding actions.
- `pnpm audit` and vitest suites (no package code changed in the PR).

## Cleanup
Servers on 3947 and 3948 stopped (ports free), database `qa_john_pr16` dropped (confirmed 0 rows in pg_database), my worktree `Rental_qa-pr16-john` removed from git worktree list and disk, log files deleted. rental_property, the other worktrees (including Anna's) and git state were not touched. Note: the shared Postgres `rental_app` role password was re-set by `db:migrate` to the same APP_DB_PASSWORD value already in the main .env, so no change in effect.
