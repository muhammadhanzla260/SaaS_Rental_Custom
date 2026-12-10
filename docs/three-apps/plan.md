# Three apps: Events, Cars, Property

Source: "Rent Hatch · Three Apps Implementation Plan" (draft for owner sign-off, 8 Dec 2026). This file is the
in-repo record of that plan: the decisions, where the build departs from the PDF and why, and the task list. A
ticked box means done and verified on a local machine. Work that needs hosting accounts (Vercel, Supabase,
Railway, DNS) is marked **owner** and cannot be done locally.

## Decisions

| # | Decision | Status |
|---|----------|--------|
| A1 | Three separate apps: Events, Cars, Property management | owner decided |
| A2 | Three separate databases; no table is shared between them | owner decided |
| A3 | One marketing site, renthatch.org, with a product menu; each entry leads to that product's pages and app | owner decided |
| A4 | Separate code per app; no app imports another app's code | owner decided |
| A5 | Property first; cars stay paused until the owner restarts them | owner decided |
| A6 | One repository: three apps plus shared packages | assumed, awaiting sign-off |
| A7 | app.renthatch.org stays Events; cars.renthatch.org and property.renthatch.org are new | assumed, awaiting sign-off |
| A8 | Separate logins per app | assumed, awaiting sign-off |
| A9 | Shared code in shared packages; each database owns its own copy of the platform tables | assumed, awaiting sign-off |

Owner checklist (PDF §15): A6–A8 sign-off, D1 hosting cost, D2 app owners, D3 legal pages, D4 shared sign-in
later, property Supabase + Vercel projects, DNS for property.renthatch.org.

## Where the build departs from the PDF

| Task | PDF | Built | Why |
|------|-----|-------|-----|
| S0-02 | Add dependency-cruiser | The rules of §3.3 were added to the existing `scripts/lint-boundaries.mjs` (rule 6), run by `pnpm deps:check` | The repo already had a boundary checker running in CI; a second tool would check the same imports twice. |
| S0-02 | Verticals import kernel, platform and platform-db only | Verticals may also import `messaging` and `payments` | Cars and property send messages and take payments; after S1-08 both packages are product-free slots. |
| S0-02 | One exception: apps/web → verticals/cars | Every link that exists today is listed per file in `scripts/boundary-exceptions.json` with the task that ends it | A file not on the list cannot add a link, and a listed file that stops importing fails the check until it is removed, so the list only shrinks. |
| S1-01 | Move role switching and test-database helpers | Not moved | Neither exists as code on main; test helpers arrive with `packages/testing`. |
| S1-02 | Events-only columns removed later by an events migration | They stay in the platform baseline and are dropped later by a platform migration | Keeping them makes the live events schema match the baseline exactly; product code other than events must not use them (LEGACY.md). Constraints and policies that point at events tables are left out of the baseline instead. |
| S1-02 | (not in the plan) | Removed drizzle-kit, `drizzle.config.ts` and the stale snapshots | Migrations after 0043 are hand-written; the generator was unused and would have produced wrong diffs. |
| S1-03 | Events folder becomes the product folder | Same, plus `legacyThrough: 0070`: on a fresh events database 0000–0070 run, then the baseline is checked and recorded, never run | 0000–0070 also create the platform tables, so running the baseline first would collide. Production keeps its drizzle journal (`drizzle.__drizzle_migrations`) as the events journal, so nothing re-runs. |
| S1-03 | Schema diff with pg_dump | `mark-baseline` compares catalogs (`packages/platform-db/src/snapshot.ts`) with a saved snapshot of the baseline | Runs anywhere with only the owner URL; pg_dump is only needed to regenerate the baseline (`PG_BIN=… pnpm --filter @rental/db baseline:build`). |
| S1-03 | (QA QM-S1-03-01 to 03) | The snapshot pins `search_path`, records each extension's schema, the owner of tables and functions (relative to the migrating role), `rental_app`'s attributes (no superuser, bypassrls, memberships), logged vs unlogged, and one `partitions:` entry per partitioned table | A pooler or role `search_path` no longer gives false differences; an app role with bypass rights or a definer function handed to another role is refused. |
| S1-03 | (found in QA, not in the plan) | Platform migration `0001_audit_partition_lockdown`: audit_log partitions refuse `rental_app` (grants revoked, RLS on), also for partitions made later | Partitions picked up the owner's default grants: `rental_app` could read every tenant's audit rows, and change or delete them, by naming a partition. This exists in production today (events history). |
| S1-04 | `@rental/db` re-exports the moved services | Every caller (web, worker, cars, payments, db) was pointed at `@rental/platform` in the same change; no re-export | Owner rule: nothing duplicated, nothing kept that is not needed. |
| S1-04 | (not in the plan) | `decideApproval` takes `mayDecide` from the app; outbox subscribers pass `settings` instead of `verticals` | The platform may not know an app's permission matrix or the events/cars order scope. |
| S1-05 | (not in the plan) | `SLUG_RE` and `RESERVED_SLUGS` moved to `@rental/kernel` | Core (slug validation), edge (path classes) and every app need the same rule; edge may not import an events package. |
| S1-05 | (not in the plan) | The "app route can never be a workspace address" test became `checkRoutes`, run when `createProxy` is created | It now covers every app's route list, and a bad list fails the build. |
| S1-06 | (not in the plan) | `PASSWORD_MIN`, `passwordScore`, `PASSWORD_LABELS` moved to `@rental/kernel` | Auth and the events vertical both need the password rule; a vertical may not import auth. |
| S1-06 | (not in the plan) | The sign-in step names live in `@rental/auth` (`describeAuthEvent`); the app stores them (`onEvent`) | Every app logs the same steps; where they are stored stays the app's. |
| S1-06 | (not in the plan) | Deleted `registerSchema` from core | Unused (the register action has its own schema) and it defaulted the product to events, against the rule that the product is never guessed. |
| S1-07 | (not in the plan) | Theme and logo helpers (`themeCss`, `checkAccent`, logo settings) moved from core to `@rental/kernel` | The shared kit, messaging and the events vertical all need them; a shared package may not import a vertical. |
| S1-07 | Nav items from the app | The shell draws `ShellNavItem` (id, label, icon, href, `exact`, `exclude`); events adds permission, role and vertical and filters before passing | The shell had two events nav ids hard-coded; now no product logic is in it. |
| S1-07 | (not in the plan) | Terms and privacy text in `@rental/ui/legal`; each app gives its own intro | One Rent Hatch company, one set of terms for every app. |
| S2-01 | Local database `rental_property` | Local database `rental_apps_property` | `rental_property` on the shared local Postgres belongs to the property worktree (~/Rental_property); hosted it is its own Supabase project, unaffected. |
| S2-02 | (not in the plan) | `ActionResult`, observability (scrub, log lines, alert gate) and the MFA policy moved to `@rental/kernel`; the structured logger to `@rental/platform` (`service` is "property" when `RH_APP=property`); `readUpload` to platform files; `shrinkImage` to `@rental/ui`; the account security screen to `@rental/auth/ui` | The property app needs each of them; moving them keeps one copy. |
| S2-02 | (not in the plan) | `ProxyConfig.csp` adds sources for one app only | Plaid Link (bank feeds) is a property feature: its script, frame and API hosts are allowed in the property app, not in events. |
| S2-02 | (not in the plan) | The property app writes no activity log rows (`run` maps errors and reports them, nothing more) | The activity log is an events table; the property package keeps its own audit trail. |
| S2-06 | Property permissions in core | `packages/verticals/property/src/permissions.ts` holds the worktree matrix (`property.view`, `.manage`, `.money`, `.approve`, `settings.manage`); nothing is grantable | Same rules as the worktree, without touching the events matrix. |
| S2-06 | (left out, events changes found in the worktree) | Not moved: US wording on printed invoices (F-10), `requireAll` on the address field (F-19), Arabic only with the cars pitch (F-11), plain-language zod messages | They change the events app; the owner decides whether they ship there. |
| S6-03 | Separate secrets per app | Plus two guards: `RH_APP` names the app (each app file sets it; `@rental/platform-db/env` loads `.env` or `.env.<app>`, and `assertApp` refuses a mismatch, also a file that names another app); the migrator refuses a database that holds another product's journal | A wrong env file or DATABASE_URL_OWNER can never migrate or run against another product's database (tested: env.test.ts, baseline.test.ts). |

## Import rules (enforced by `pnpm deps:check`)

1. An app imports shared packages and its own vertical only.
2. A vertical imports kernel, platform, platform-db, messaging and payments only, never another vertical.
3. Shared packages never import a vertical or an app.
4. No relative import leaves its package.
5. Outside a context only its `contract/` is imported.

Until S1-09, `packages/core` and `packages/db` count as the events vertical.

## Tasks

### S0 · Guardrails
- [x] S0-01 Record the decision (this file; `docs/architecture.md` §11)
- [x] S0-02 Boundary rules per app (`pnpm deps:check`)
- [x] S0-03 Freeze cross-product code (`.github/CODEOWNERS`)

### S1 · Shared packages
- [x] S1-01 `packages/platform-db`: runtime (createDb/withTenant generic over the schema, crypto, env)
- [x] S1-02 Platform schema split (`@rental/platform-db/schema`; events-only parts in `packages/platform-db/LEGACY.md`)
- [x] S1-03 Platform migration baseline + two-folder migrator + mark-baseline (local). **Owner:** run `pnpm --filter @rental/db mark-baseline` with `MARK_BASELINE_URL` on a restored production backup, then staging, then production, before the first deploy with this migrator. Pre-flight on that copy (QA): `show search_path`; `select extname, extnamespace::regnamespace from pg_extension` (citext and btree_gist in `public`); `rental_app` has no superuser, bypassrls or memberships; `select count(*), max(created_at) from drizzle.__drizzle_migrations` is 70 and the `when` of 0070; PUBLIC has only USAGE on schema public; one role owns every public table, function and audit partition and it is the role in the owner URL (`select distinct tableowner from pg_tables where schemaname='public'`), because owners are compared relative to the connecting role; then read every difference mark-baseline lists (hand-made indexes or autovacuum settings on platform tables are reported: remove the drift, never edit the baseline). `pnpm db:migrate` on an old events database runs the same check first and stops if it fails. **Owner:** decide when `0001_audit_partition_lockdown` (security fix) reaches production; it runs with the first `db:migrate` after mark-baseline. Order: backup, mark-baseline (or `db:migrate`, which marks first), then 0001; never apply 0001 by hand before marking. It takes a brief lock per audit partition (no data rewritten): run it in a quiet minute
- [x] S1-04 `packages/platform`: services (ledger, outbox, approvals, settings, jobs, webhooks, identity, documents, audit, throttle, health, errors; every caller imports `@rental/platform` directly, no re-export left in `@rental/db`)
- [x] S1-05 `packages/edge`: the guard (path classes, rate limits, CSP, client address) and `createProxy(routes)`; each app passes its own routes, workspace-address rules in `@rental/kernel`
- [x] S1-06 `packages/auth`: `createAuth({ product, baseURL, secret, cookiePrefix, db, mail, onEvent })` and `createAppAuthClient()`; the events app keeps better-auth's cookie names (Set-Cookie before/after in `docs/qa/three-apps/S1-06/`), every other app sets its own prefix and secret (A8); the proxy reads the same prefix
- [x] S1-07 `packages/ui`: kit, shell (side nav, palette, workspace card, logo mark), legal pages, tokens (`@rental/ui/styles.css`), product colours by `data-product`
- [ ] S1-08 Messaging and payments take slots; Stripe ignores unknown Connect accounts
- [ ] S1-09 `packages/verticals/events`
- [ ] S1-10 Rename apps/web → apps/events, apps/worker → apps/events-worker (Vercel/Railway settings: **owner**)
- [ ] S1-11 Worker library
- [ ] S1-12 Per-app scripts and local databases

### S6 · Operations (local parts)
- [x] S6-01 CI per app: `.github/workflows/ci.yml` jobs `changes` (`scripts/ci-affected.mjs`: Turborepo affected packages; files outside packages run everything), `rules` (always), `platform` (platform migrations against every product folder), `events` + `events-browser`, `site`; property jobs arrive with S2. **Owner:** branch protection must require the new job names (`rules`, `events`, `events-browser`, `platform`, `site`) instead of `check` and `browser`; a skipped job counts as passed
- [ ] S6-02 Hosting (**owner**)
- [x] S6-03 Secrets per app, local: `.env.property` (own database, auth secret, encryption key) and the RH_APP guards. Hosted values **owner**
- [ ] S6-04 Domains and DNS (**owner**)

### S2 · Property app and database
- [x] S2-01 Property database, local: `pnpm db:migrate:property` (platform baseline, then `packages/verticals/property/migrations`), `pnpm db:check:property`, CI job `property`. Supabase project **owner**
- [x] S2-02 `apps/property` (port 3002, own cookie prefix `rh-property`, its own sign-up, sign-in, two-step verification page and workspace frame; `pnpm dev:property`, `pnpm build:property`)
- [x] S2-03 `packages/verticals/property` (domain, infra, books, 34 migrations after the parties folder; seeds `pnpm seed:property` and `pnpm seed:property:flows`)
- [ ] S2-04 `apps/property-worker`
- [ ] S2-05 Deploy (**owner**)
- [x] S2-06 Bring in the property work from `property/phase-pm0` (staff screens, owner, tenant, applicant and vendor portals, e-sign, Plaid, processor webhook; addresses lose `/property`; `apps/property/scripts/e2e-property.mjs` 165/165, run in CI after e2e-p1)
- [ ] S2-07 Update the property docs

### S3 · Marketing site
- [ ] S3-01 Product menu with three entries
- [x] S3-02 Sign in and Start per product (start screen: property door and "Property log in" go to `PUBLIC_PROPERTY_APP_URL`, property.renthatch.org; events and cars keep app.renthatch.org)
- [ ] S3-03 Return visitors and legal pages
- [ ] S3-04 Link check

### S6 · Operations (rest)
- [ ] S6-05 Monitoring and backups (**owner**)
- [ ] S6-06 Runbooks

### S4 · Cars app (when cars restart) · S5 · Events clean-up
Not started: waits for the owner to restart cars.
