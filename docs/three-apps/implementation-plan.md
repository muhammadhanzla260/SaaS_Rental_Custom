# Three apps: implementation plan

Status: **draft for owner sign-off** · 8 Dec 2026

Rent Hatch becomes three products: **Events**, **Cars** and **Property management**. Each one
has its own app and its own database. The marketing site at renthatch.org has one menu with
three entries, and each entry leads to its own app.

This plan says what to build, in what order, and how to move existing data without breaking
events, which is live.

---

## 1. Decisions

### 1.1 Decided by the owner

| # | Decision |
| --- | --- |
| A1 | Three separate apps: Events, Cars, Property management. |
| A2 | Three separate databases. No table is shared between them. |
| A3 | One marketing site, renthatch.org, with a dropdown for each product. Each entry routes to that product's pages and app. |
| A4 | Separate code for each app. No app imports another app's code. |
| A5 | Property is built first. Cars stay paused until the owner restarts them. |

### 1.2 Assumed in this plan (please confirm)

| # | Assumption | Why | Alternative |
| --- | --- | --- | --- |
| A6 | **One repository** with three apps and shared libraries, not three repositories. | A security fix in login, payments or the ledger is made once and ships to all three. Three repos would mean three copies of the same code drifting apart. Each app still has its own folder, build, deploy, database and owners. | Three repos with shared libraries published as private packages. §14 says how to split later; the layout in §3 is built so this stays possible. |
| A7 | Addresses: **app.renthatch.org** stays Events. **cars.renthatch.org** and **property.renthatch.org** are new. | Live events customers, emails, Stripe and QuickBooks links already use app.renthatch.org. Changing it would break them. | events.renthatch.org as an extra name for Events later, with app.renthatch.org kept as a permanent alias. |
| A8 | **Separate logins**: an account in one app is not an account in the others. | Follows from separate databases. A business that uses two products signs up twice. | Shared single sign-on later (§14, decision D4 in §15). Not needed for launch. |
| A9 | Shared code stays in shared libraries, but each app owns its own **copy of the data**: users, workspaces, audit log, settings, outbox and ledger tables exist in each database. | Separate databases with no cross-database calls. | A fourth "accounts" database for logins. Rejected for now: one more thing to run, and it brings back coupling. |

If the owner chooses differently on A6–A8, §14 lists what changes. Most of the plan stays.

---

## 2. Where we are today (main, commit 2829145)

| Area | Today | Problem for three apps |
| --- | --- | --- |
| Web app | `apps/web` serves events and cars from the same `[tenant]` routes. `home-switch.tsx` picks the home page by `tenants.verticals`. | Both products in one app. |
| Database | One Supabase database. Events and platform tables in `public`; car tables in the `cars` schema (migrations 0046–0063). | Both products in one database. |
| Shared tables | `tenants.verticals`, `app_user_tenants()` returns verticals (0059). `customers` is shared; 0060 added car-only customers. | Cars data points at events-owned rows. |
| Migrations | One folder, 0000–0070, one Drizzle journal. Platform, events and cars migrations interleaved. | Cannot run "platform only" on a new database. |
| Services | `packages/db/src/services` mixes platform services (ledger, outbox, approvals, settings, webhooks, identity, audit) and events services. | Platform code cannot be used without pulling in events code. |
| Cars | `packages/verticals/cars` with `contract/ domain/ infra/`, Drizzle schema in `pgSchema('cars')`. | Good shape. It moves almost as is. |
| Worker | `apps/worker`: one process, one crontab, events and cars tasks (`cars_expire_holds`) together. | One worker per app needed. |
| Site | `apps/site` (Astro on Namecheap). `Nav.astro` switches between events and cars; `.htaccess` sends return visitors by the `rh_vertical` cookie. | Needs a third product and three sign-in targets. |
| Property | Planned in `docs/property/`. No property code on main. | Free to start in the new shape. |
| CI | One job: architecture rules, migration rules, migrate, RLS check, typecheck, tests, build, browser checks. | Needs to run once per app and per database. |

---

## 3. Target shape

### 3.1 Repository layout

```
apps/
  site/               renthatch.org (Astro, unchanged host)
  events/             app.renthatch.org        (today's apps/web, renamed)
  cars/               cars.renthatch.org       (new; car routes move here)
  property/           property.renthatch.org   (new)
  events-worker/      background jobs for Events   (today's apps/worker)
  cars-worker/        background jobs for Cars
  property-worker/    background jobs for Property
packages/
  kernel/             Money, time, rules evaluator. Pure. (exists)
  platform/           Shared contexts as code: settings, outbox, audit, approvals, ledger,
                      files, identity, webhooks, billing. Each has contract/ domain/ app/ infra/.
  platform-db/        Platform tables, the platform migration folder, withTenant(), roles,
                      RLS helpers, the two-folder migrator.
  auth/               better-auth setup, sessions, 2FA, invite flow, sign-in pages as components.
  ui/                 The kit: tokens, components, layout shell, forms, tables, empty states.
  edge/               The request proxy: rate limits, CSP and nonce, 404 shield, request id.
  messaging/          Email, SMS, WhatsApp sending (exists).
  payments/           Stripe flows (exists).
  testing/            Test database helpers, factories for platform rows.
  verticals/
    events/           Events domain + infra (today's packages/core + events parts of packages/db)
    cars/             (exists)
    property/         (new) portfolio, agreements, leasing, leases, receivables, trust,
                      maintenance, compliance
```

### 3.2 What each app owns

| | Events | Cars | Property |
| --- | --- | --- | --- |
| Address | app.renthatch.org | cars.renthatch.org | property.renthatch.org |
| Code | `apps/events`, `packages/verticals/events` | `apps/cars`, `packages/verticals/cars` | `apps/property`, `packages/verticals/property` |
| Database | today's Supabase project | new Supabase project | new Supabase project |
| Migrations | platform folder + `verticals/events/migrations` | platform folder + `verticals/cars/migrations` | platform folder + `verticals/property/migrations` |
| Worker | `events-worker` (Railway) | `cars-worker` | `property-worker` |
| Hosting | Vercel project (existing) | Vercel project (new) | Vercel project (new) |
| File storage | bucket `events-files` (existing) | bucket `cars-files` | bucket `property-files` |
| Outside interfaces | public quote page, coach portal, `/book` | public booking, driver portal | Owner portal, Tenant portal, vendor links |
| Platform console | `/console` in the app | `/console` in the app | `/console` in the app |

### 3.3 Import rules (enforced in CI)

1. An app imports shared packages and its own vertical only. `apps/events` never imports
   `verticals/cars` or `verticals/property`, and so on.
2. A vertical imports `kernel`, `platform` contracts and `platform-db` only. It never imports
   another vertical.
3. Shared packages never import a vertical or an app, and never branch on which product they run
   in. Anything a product must change goes through settings or a slot (an interface the app fills).
4. No relative import leaves a package (`../../packages/...` is refused). Everything goes through
   the package name, so any app can later move to its own repo.
5. Inside a context, outside code imports only `contract/` (unchanged rule).

These replace the `verticals isolated, no vertical branching` step in CI with
dependency-cruiser rules per app (task S0-02).

### 3.4 Database shape

Every database has the same two layers:

| Layer | Schemas | Migrations | Who changes it |
| --- | --- | --- | --- |
| Platform | `public` (tenants, memberships, locations, auth, audit, files, settings, outbox, approvals, webhooks, jobs), `platform` (ledger engine, `platform.post_entries`) | `packages/platform-db/migrations`, journal table `drizzle.__migrations_platform` | Shared. A change here ships to all three databases. |
| Product | `events` (new home for events tables over time), `cars`, `property` | `packages/verticals/<name>/migrations`, journal table `drizzle.__migrations_<name>` | Only that product. |

Rules:

- The migrator runs the platform folder first, then the product folder, on every deploy.
- A platform migration never refers to a product table. A product migration may refer to
  platform tables (for example a composite foreign key to `tenants`).
- RLS, `tenant_id`, composite keys and `withTenant()` are unchanged (CLAUDE.md rule 1).
- Each database has its own `rental_app` role and its own secrets.
- Events tables stay in `public` for now. Moving them to an `events` schema is optional and not
  part of this plan (it would touch every events query for no user gain).

### 3.5 Logins and accounts

- Each app runs its own better-auth with its own `users`, `sessions`, `accounts`,
  `two_factor` tables in its own database.
- Cookies are set without a `Domain` attribute, so a cookie for app.renthatch.org is never sent to
  property.renthatch.org.
- Each app has its own `BETTER_AUTH_SECRET`, OAuth clients (Google), and email sending identity.
- Platform admins are created per database with the existing `platform:admin` script.
- A business on two products has two workspaces and two logins. The workspace picker in each app
  shows that app's workspaces only. `tenants.verticals` stops being used.

### 3.6 Money and outside services

| Service | How it splits |
| --- | --- |
| Stripe (customer payments) | One Rent Hatch Stripe platform account. Each app registers its own webhook endpoint and secret. Connect webhooks reach every endpoint, so each app answers **200 and ignores** events for Connect accounts it does not know. Each app stores only its own tenants' Connect account ids. |
| Stripe (Rent Hatch subscriptions) | Same account. Each app creates its own customers and prices, tagged `metadata.app`. |
| Property payment processor | Chosen in PF-00. Lives only in the property app. |
| QuickBooks | One Intuit app per product (or one app with three redirect URIs). Tokens stored per database. |
| Email / SMS / WhatsApp | Shared provider accounts, separate sending identities and webhook endpoints per app. |
| Redis (rate limits, cache) | One provider; keys prefixed `events:`, `cars:`, `property:`. No tenant data in Redis. |
| Error tracking, logs, uptime | One project per app so alerts go to the right people. |

---

## 4. Phases at a glance

| Phase | What | Effort (1 developer) | Blocks property? |
| --- | --- | --- | --- |
| S0 | Guardrails and decision record | 3 days | Yes |
| S1 | Shared packages: carve platform out of `packages/db` and `apps/web` | 2–3 weeks | Partly: S1-01 to S1-06 only |
| S2 | Property app and database | 1–2 weeks to a deployed empty app | This *is* the property start |
| S3 | Marketing site: three products, three sign-in targets | 1 week | No |
| S4 | Cars app and database, data moved per workspace | 2–3 weeks, when cars restart | No |
| S5 | Events clean-up: remove car code, then drop car tables | 1 week + 30-day wait | No |
| S6 | Operations: CI, hosting, secrets, monitoring, runbooks per app | Runs alongside S1–S4 | S6-01 to S6-04 only |

Critical path to the first property task: **S0 → S1-01…S1-06 → S6-01…S6-04 → S2**. About
**4 weeks**. The rest of S1 runs in parallel with property work.

Effect on the property timeline in `docs/property/dev-plan.md`: the platform tasks in PM0
(outbox, settings, approvals, ledger engine) are now done once in `packages/platform` and
`packages/platform-db` instead of inside one app. Net change: milestone A (money live) moves about
**2 weeks later**, from ≈ week 26 to ≈ week 28, unless a second developer takes S1-07…S1-12.

---

## 5. Phase S0 · Guardrails (3 days)

### [ ] S0-01 · Record the decision
- Add `docs/architecture.md` §"Three apps" pointing to this plan. Record A1–A9.
- **Done when** the owner has signed off §1.2 or recorded different choices.

### [ ] S0-02 · Boundary rules per app
- Add dependency-cruiser with the rules in §3.3. Run it in CI next to the existing architecture
  check.
- Start with the current layout: `apps/web` may import `verticals/cars` (it still serves cars)
  but nothing new may be added to that link. Mark it as a known exception with an end date (S5).
- **Done when** a test import from `verticals/cars` into a new file in `packages/payments` fails CI.
- **Verify** `pnpm deps:check`.

### [ ] S0-03 · Freeze cross-product code
- No new code that reads `tenants.verticals`, `home-switch.tsx` or mixes car and event pages.
  Add a CODEOWNERS entry so changes to these files need review.
- **Done when** CODEOWNERS is merged.

---

## 6. Phase S1 · Shared packages (2–3 weeks)

Goal: everything property needs from the platform is importable from shared packages, with no
events code attached. Events keeps working at every step. Each task is one PR, and `pnpm test`
plus the events browser checks pass after each one.

### [ ] S1-01 · `packages/platform-db`: runtime
- Move `withTenant()`, the database client, role switching, `app_enable_tenant_rls` helpers and
  test-database helpers out of `packages/db` into `packages/platform-db`.
- `packages/db` re-exports them so events code does not change in this PR.
- **Done when** `packages/platform-db` builds with no import from `packages/core` or events
  schema files.
- **Verify** `pnpm --filter @rental/platform-db test`, `pnpm test`.

### [ ] S1-02 · Platform schema split
- Move platform tables out of `packages/db/src/schema` into `packages/platform-db/src/schema`:
  `foundations`, `org`, `auth`, `audit`, `platform` (ledger, outbox, approvals, settings),
  `integrations` (webhooks), `messaging` (sending log, templates store), files.
- Events-only tables stay: `commerce`, `gift-cards`, `payment-options`, `coach`, `accounting`
  (QuickBooks mapping), event `money` tables.
- Where a platform table has a column only events uses, leave the column for now and list it in
  `packages/platform-db/LEGACY.md`. It is removed later by an expand/contract migration in the
  events folder.
- **Done when** the platform schema compiles alone and the events schema imports it.

### [ ] S1-03 · Platform migration baseline
- Generate `packages/platform-db/migrations/0000_platform_baseline.sql` from the platform schema:
  every platform table, function (`app_user_tenants`, `app_enable_tenant_rls`, posting function),
  role and grant, as they are after main's 0070.
- Write the two-folder migrator (§3.4): platform folder, then product folder, each with its own
  journal table.
- **Events database**: the baseline must not run there (the tables exist). Add a one-off
  `mark-baseline` command that checks the live schema matches the baseline (schema diff of the
  platform objects must be empty) and then records the baseline as applied. If the diff is not
  empty, it stops and prints the difference.
- Events' existing 0000–0070 folder becomes the events product folder, frozen as history. New
  events migrations continue in it from 0071.
- **Done when** a fresh database migrated with platform baseline + events folder matches a
  database migrated the old way (schema diff empty), and `mark-baseline` succeeds on a copy of
  production.
- **Verify** `pnpm --filter @rental/platform-db test:baseline` (creates both databases and diffs
  them).

> This is the riskiest task in S1. Test `mark-baseline` on a restored production backup before
> running it on production.

### [ ] S1-04 · `packages/platform`: services
- Move platform services out of `packages/db/src/services` into `packages/platform/<context>/`:
  `ledger`, `outbox`, `approvals`, `settings-store`, `workspace-jobs`, `webhooks`, `identity`,
  `issued-documents`, `audit`, `throttle`, `health`.
- Each gets a `contract/` (types, commands, events) and `app/` (handlers).
- Events-only services (`gift-cards`, `payment-options`, `accounting` for QuickBooks, orders,
  inventory) stay with events.
- **Done when** no file in `packages/platform` imports from `packages/core`,
  `packages/verticals/*` or events schema files.

### [ ] S1-05 · `packages/edge`
- Move `apps/web/src/proxy.ts` logic and `@rental/core/edge` into `packages/edge`. The app's
  `proxy.ts` becomes a small file that passes its own route list and limits.
- **Done when** events uses `packages/edge` and its 404 shield and rate-limit tests pass.

### [ ] S1-06 · `packages/auth`
- Move better-auth configuration, session helpers, 2FA, throttle, invite acceptance and the
  `(auth)` pages (as components) into `packages/auth`. The app passes its name, address, brand,
  email sender and database.
- **Done when** events sign-in, sign-up, reset, verify-email, 2FA and invite pass their browser
  checks using `packages/auth`.

### [ ] S1-07 · `packages/ui`
- Move the kit: tokens, shell (top bar, side nav, workspace picker), forms, tables, dialogs,
  empty states, toasts. The side nav takes its items from the app, not from `verticals`.
- Product colour comes from tokens per app (Events blue, Cars purple, Property green `#0B7A55`
  from `docs/property/website.md`).

### [ ] S1-08 · Messaging and payments clean-up
- `packages/messaging` and `packages/payments` take the database and tenant lookups as slots, so
  they work against any product database.
- Stripe webhook handler: ignore (200) events for unknown Connect accounts (§3.6). Add a test.

### [ ] S1-09 · `packages/verticals/events`
- Move `packages/core` and the events services and schema into `packages/verticals/events`.
  Keep `@rental/core` as a re-export for one release so nothing breaks, then remove it.
- **Verify** `pnpm --filter @rental/core parity` (when the Odoo env file is present) still passes:
  event pricing results must not change (CLAUDE.md rule 2).

### [ ] S1-10 · Rename `apps/web` to `apps/events`, `apps/worker` to `apps/events-worker`
- Update the Vercel project's root directory and Railway service's start command in the same
  change. Keep package names stable until the deploys are confirmed, then rename.
- **Done when** a production deploy from the new folder is green and serves app.renthatch.org.

### [ ] S1-11 · Worker library
- Move the job runner setup, `relay_outbox`, `dispatch_due`, `workspace_jobs`,
  `ensure_partitions`, `housekeeping` into `packages/platform/jobs`. Each worker app lists its
  own tasks and crontab.

### [ ] S1-12 · Per-app scripts
- Root scripts: `dev:events` (port 3000), `dev:cars` (3001), `dev:property` (3002),
  `db:migrate:<app>`, `test:<app>`. `pnpm dev` keeps starting events.
- Local database: one Postgres 17 on port 54329 with three databases `rental_events`,
  `rental_cars`, `rental_property`.

---

## 7. Phase S2 · Property app and database (1–2 weeks to deployed shell)

### [ ] S2-01 · Create the property database
- New Supabase project in the same region as events (Oregon). Separate owner and `rental_app`
  roles and passwords. Point-in-time recovery on.
- Run platform baseline. Empty property migration folder.
- **Verify** `pnpm db:migrate:property` and the RLS check (`every table declares row-level
  security`) against the property database.

### [ ] S2-02 · Create `apps/property`
- Next.js 16 app from the events app's skeleton: `packages/edge` proxy, `packages/auth` pages,
  `packages/ui` shell with the property colour, health route, privacy and terms.
- Routes for the three interfaces from `docs/property/architecture.md` §2.4, now at the root of
  this app:

  | Who | Routes |
  | --- | --- |
  | Broker (staff) | `/[workspace]/…` |
  | Owner portal | `/owner/[workspace]/…` |
  | Tenant portal | `/tenant/[workspace]/…` |
  | Vendor | `/v/[token]` secure links |
  | Platform console | `/console` |

- **Done when** sign-up → create workspace → empty broker home works on a preview deploy.

### [ ] S2-03 · `packages/verticals/property`
- Context folders from `docs/property/architecture.md` §4 with `contract/ domain/ app/ infra/
  tests/`. Migrations folder `packages/verticals/property/migrations`.
- The `property` Postgres schema is created by its first migration.

### [ ] S2-04 · `apps/property-worker`
- Worker with platform jobs only. Property jobs are added by the property tasks.

### [ ] S2-05 · Deploy
- Vercel project `rent-hatch-property`, domain property.renthatch.org, staging at
  staging-property.renthatch.org. Railway service for the worker. Secrets per §9.
- **Done when** staging and production serve the shell, health check is green, and uptime
  monitoring alerts to the property channel.

### [ ] S2-06 · Bring in any property work done elsewhere
- Property code written on other branches or locally against `packages/property` or `apps/web`
  moves into `packages/verticals/property` and `apps/property`. Migrations written for the
  shared database are re-numbered into the property folder. Nothing is merged into `apps/events`.

### [ ] S2-07 · Update the property docs
- `docs/property/architecture.md` §2.4 and §4, `docs/property/build/README.md` and
  `docs/property/dev-plan.md`: replace "route groups in the existing web app" with
  `apps/property`, and `packages/property` with `packages/verticals/property`. The reused car
  tasks C0/C3/C4 now point at the shared packages built in S1.

After S2, property work continues exactly as `docs/property/build/README.md` orders it.

---

## 8. Phase S3 · Marketing site (1 week)

Builds on `docs/property/website.md` (W-01 to W-10), which already adds the property pages and
a three-door start screen.

### [ ] S3-01 · One product menu with three entries
- `Nav.astro`: the product switcher lists **Events & equipment**, **Cars & vehicles**,
  **Property management**. Each entry opens that product's marketing pages: `/events`, `/cars`,
  `/property`.
- On each product's pages, the product menu, pricing and buttons are that product's (as today
  for events and cars).

### [ ] S3-02 · Sign in and Start buttons per product
- `lib/site.ts`: `APP_URL` becomes a map:

  ```ts
  export const APP_URL = {
    events: 'https://app.renthatch.org',
    cars: 'https://cars.renthatch.org',
    property: 'https://property.renthatch.org',
  } as const;
  ```

- "Sign in" on a product page goes to that app's `/sign-in`. On shared pages (home, blog, help,
  about) "Sign in" opens a small menu with the three products.
- "Start free" goes to that app's `/sign-up`. Cars shows "Join early access" while paused.

### [ ] S3-03 · Return visitors
- `.htaccess`: the `rh_vertical` cookie rule accepts `events|cars|property`.
- Legal: `/legal/terms` and `/legal/privacy` today redirect to app.renthatch.org. Change them to
  serve the master terms on the site, with a section per product (decision D3). Each app links to
  the site's legal pages.

### [ ] S3-04 · Checks
- Link checker over the built site: every app link points at one of the three addresses and
  returns 200 (or the sign-in page).
- **Verify** `pnpm site:build` and the site's link check script.

---

## 9. Phase S6 · Operations per app (alongside S1–S4)

### [ ] S6-01 · CI per app
- One workflow, a job per app chosen by Turborepo's affected-packages filter: a change to
  `packages/platform-db` runs all three; a change to `apps/property` runs property only.
- Each job: boundary check, migration rules, migrate its database (platform + product folder),
  RLS check, typecheck, tests, build, browser checks.
- Platform migrations are tested against all three product folders in one job, so a platform
  change that breaks one product fails before merge.

### [ ] S6-02 · Hosting
- Vercel: three projects (`rent-hatch-events` existing, `rent-hatch-cars`, `rent-hatch-property`),
  region pdx1, each with "ignored build step" using `turbo-ignore` so unrelated changes do not
  deploy.
- Supabase: three projects. Railway: three worker services.

### [ ] S6-03 · Secrets
- Each app has its own set. Nothing is copied between apps:

  | Secret | Per app |
  | --- | --- |
  | `DATABASE_URL`, `DATABASE_OWNER_URL` | yes |
  | `BETTER_AUTH_SECRET`, encryption keys | yes |
  | Stripe webhook secret | yes (one endpoint each) |
  | Stripe API key | shared platform account; restricted keys per app where possible |
  | OAuth client ids (Google, Intuit) | yes |
  | Storage bucket credentials | yes |
  | Redis | shared, key prefix per app |

- CLAUDE.md rule 7 unchanged: no secrets in code, logs, tests or commits.

### [ ] S6-04 · Domains and DNS
- `cars.renthatch.org`, `property.renthatch.org` and their `staging-` names as CNAMEs to Vercel.
- Email sending: SPF/DKIM for each sending identity.

### [ ] S6-05 · Monitoring and backups
- Error tracking, logs and uptime per app, alerting the right owner.
- Point-in-time recovery on all three databases. A monthly restore test per database.

### [ ] S6-06 · Runbooks
- Per app: deploy, roll back, rotate secrets, restore database, run a platform migration across
  all three (order: staging events, staging cars, staging property, then production the same).

---

## 10. Phase S4 · Cars app and database (when cars restart)

Cars is paused, so this phase waits. It is planned now so nothing done in S1–S3 blocks it.

### [ ] S4-01 · Create the cars database and app
- Same steps as S2-01, S2-02, S2-04, S2-05 for cars.
- Move `packages/verticals/cars/src/infra/schema.ts` tables and migrations 0046, 0047, 0049,
  0052, 0053, 0054, 0057, 0060 (car parts), 0063 into a fresh cars migration folder, written as
  one baseline for the `cars` schema.
- Move the car routes from `apps/events/src/app/[tenant]/` (`fleet/**`, `reservations/**`,
  `settings/cars/**`, `car-home.tsx`) and the car parts of `book/[tenant]` and `customers`,
  `documents` into `apps/cars`.
- Car worker task `cars_expire_holds` moves to `cars-worker`.

### [ ] S4-02 · Shared rows car data depends on
- `customers`: cars gets its own `customers` table in the cars database. Car-only customers (0060)
  and customers used by car reservations are copied. After the move the two copies are separate;
  a change in one app does not change the other (accepted, follows A2).
- KYC files, vehicle photos, agreements: files are copied to the `cars-files` bucket and their
  rows re-pointed.

### [ ] S4-03 · Copy-tenant tool
- Command: `pnpm move-tenant --tenant <slug> --to cars [--dry-run]`.
- Steps, in order:
  1. Put the workspace in maintenance (`assertWritable` refuses writes; banner shown).
  2. Wait for the outbox and job queue for that tenant to drain.
  3. Copy, inside one transaction on the target database: tenant, locations, memberships and the
     users they point at (with password hashes, 2FA secrets and linked accounts), settings,
     customers (S4-02), all `cars.*` rows, payment records and Stripe Connect ids, issued
     documents, audit rows for car records.
  4. Copy files to the new bucket and check every object's size and checksum.
  5. Check: row counts per table match; money totals (charges, payments, deposits held) match to
     the cent; every foreign key resolves.
  6. Mark the tenant `moved_to = 'cars'` in the events database. Events then redirects that
     workspace's car URLs to cars.renthatch.org with a 308 and shows a one-time notice to staff.
  7. Take the workspace out of maintenance in the cars app.
- **Rollback**: events data is not deleted in S4. Clear `moved_to` and the workspace works in
  events again. Any writes made in the cars app after the move are exported first for manual
  re-entry.
- **Done when** a dry run on a restored production backup moves every car workspace with all
  checks green, and a real move of a test workspace works end to end.

### [ ] S4-04 · Customer-facing links
- Old public booking links (`app.renthatch.org/book/<car workspace>`) redirect to
  `cars.renthatch.org/book/<workspace>` permanently.
- Email templates and saved quote links for car workspaces are re-generated with the new address.
- Stripe Connect account settings (return URLs) updated per moved workspace.

### [ ] S4-05 · Users in both products
- A person who is a member of an events workspace and a car workspace ends up with two accounts.
  After the move, send them one email: "Your car workspace now lives at cars.renthatch.org. Sign
  in there with the same email and password." (password hashes were copied, so the same password
  works on the day of the move; they diverge after that).

---

## 11. Phase S5 · Events clean-up (1 week + 30-day wait)

### [ ] S5-01 · Remove car code from events (after every car workspace has moved)
- Delete car routes, `home-switch.tsx`, `car-home.tsx`, car settings, car parts of shared pages,
  the `verticals/cars` dependency of `apps/events`, and the S0-02 exception.
- `app_user_tenants()` stops returning `verticals` (new events migration replaces the function).

### [ ] S5-02 · Drop car data from the events database (30 days after S5-01)
- Take and keep a dated backup of the `cars` schema.
- Events migration: drop the `cars` schema, then (in a later migration) drop `tenants.verticals`
  and car-only customer columns. Expand/contract and `lock_timeout` per CLAUDE.md rule 6.

---

## 12. Testing

| Level | What | Where |
| --- | --- | --- |
| Boundaries | Import rules §3.3 | dependency-cruiser in CI |
| Platform baseline | Fresh migrate equals old migrate (schema diff empty) | S1-03 test, every PR touching `platform-db` |
| Platform on every product | Platform migrations + each product folder migrate cleanly | CI job per product |
| RLS | Every table in every database has RLS; cross-tenant read returns nothing | Existing RLS check, run per database |
| Events unchanged | `pnpm test`, events browser checks, `@rental/core parity` | Every S1 PR |
| Auth isolation | A session cookie from one app is rejected by the others | Browser check in S2 and S4 |
| Stripe | Each app ignores Connect events for unknown accounts and processes its own | Payments package tests |
| Data move | Dry run on production backup: counts, money totals, foreign keys, files | S4-03 |
| Site | Every app link resolves | S3-04 |

---

## 13. Risks

| Risk | Effect | What reduces it |
| --- | --- | --- |
| Platform baseline does not match the live events schema | Events migrations break on deploy | `mark-baseline` diffs before recording; tried on a production backup first (S1-03) |
| Moving `packages/db` files breaks events in a subtle way | Live customers hit errors | One move per PR, re-exports first, full events browser checks on every PR, deploy to staging first |
| A platform migration works on one database and fails on another | Partial rollout | CI migrates all three; runbook order staging → production, one database at a time |
| Stripe webhook sent to the wrong app processes a payment twice or not at all | Money errors | Each app stores only its own Connect ids and ignores others; idempotency keys unchanged |
| Users in two products confused by two logins | Support load | One clear email at move time; sign-in page says which product it is |
| Three of everything costs more to run | Monthly bill | Two new Supabase projects and Vercel projects, one more worker each. Ask hosting for current prices before S2-01 |
| Property work done elsewhere was written for the shared app | Rework | S2-06 moves it; agree with whoever is writing it now to target `apps/property` from today |
| Separate repos chosen instead of A6 | Shared fixes made three times | Layout keeps each app extractable (§3.3 rule 4); see §14 |

---

## 14. If the owner chooses differently

| Choice | What changes in this plan |
| --- | --- |
| Three repositories (instead of A6) | Do S0–S2 in this repo first. Then: publish `kernel`, `platform`, `platform-db`, `auth`, `ui`, `edge`, `messaging`, `payments` as private packages (GitHub Packages) with versions; split each app out with `git filter-repo` keeping its history; each repo pins shared package versions and has a weekly update job. Extra cost: every shared fix needs a release and three upgrade PRs. |
| events.renthatch.org (instead of A7) | Add it as a second domain on the events Vercel project. Keep app.renthatch.org forever as an alias; never redirect webhook URLs. |
| Shared sign-in (instead of A8) | Add a fourth small identity service later (one login, three apps trust it). Each app keeps its own users table linked by identity id. Not needed for launch; does not change S1–S5. |

---

## 15. Owner checklist

- [ ] Confirm A6 (one repository), A7 (addresses), A8 (separate logins).
- [ ] D1: approve the extra monthly hosting cost for two Supabase projects, two Vercel projects
      and two worker services.
- [ ] D2: who owns each app (alerts, support, release approval).
- [ ] D3: legal pages on the site with a section per product, or separate terms per app.
- [ ] D4: shared sign-in later, yes or no (not needed now).
- [ ] Create the property Supabase project and Vercel project, or grant access to create them.
- [ ] DNS: add `property.renthatch.org` and `staging-property.renthatch.org`.
- [ ] Tell whoever is building property locally to target `apps/property` and
      `packages/verticals/property` from now on.

---

## 16. Order of work, in one list

1. S0-01 → S0-03 (decision, boundaries, freeze)
2. S1-01 → S1-06 (runtime, schema, baseline, services, edge, auth)
3. S6-01 → S6-04 (CI per app, hosting, secrets, DNS for property)
4. S2-01 → S2-07 (property database, app, worker, deploy, docs) → **property build starts**
5. In parallel with property: S1-07 → S1-12, S3-01 → S3-04, S6-05 → S6-06
6. When cars restart: S4-01 → S4-05, then S5-01, then S5-02 after 30 days
