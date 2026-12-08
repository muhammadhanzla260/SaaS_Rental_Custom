# Three apps: QA plan (QA Manager, 8 Dec 2026)

Scope: tasks in docs/three-apps/plan.md. Local only. Worktree C:\Users\Muhammad Hanzla\Rental_apps, branch arch/three-apps.
Owner rules: nothing missed; no duplicated code (moves are real moves, no dead shims); events (live) behaviour unchanged.

## 0. Baseline facts (untouched main 2829145)
- Typecheck baseline: C:\Users\Muhammad Hanzla\rh-apps-baseline-typecheck.log ends "9 successful, 9 total", exit 0.
- Test baseline: rh-apps-baseline-test.log was INCOMPLETE when read: last lines show @rental/cars 19 files / 139 tests passed, then @rental/payments just started; no turbo summary, and no web/core/db/kernel/messaging/worker/site results. It is not yet a usable baseline. Re-read when the main session says it finished. Do not rerun the full suite against rental_events while the main session uses it; use a qa3_ database (1.3).
- Events e2e baseline (pass counts per script on main 2829145) does not exist yet. First QA action when a quiet DB is available: run the 1.2 list on a clean main worktree and save counts to docs/qa/three-apps/e2e-baseline.md. All later runs compare to it.

## 1. Standing rules for every task

### 1.1 Gate sequence (QA Manager)
1. Read the whole diff. `git diff -M --stat <prev>..HEAD`: moves must appear as renames (R100 or explained), not add+delete. Prove no leftovers: `git grep -n "<old path / old package name>"` across code, docs, json, yml, CODEOWNERS, turbo.json, tsconfig paths, Vercel/Railway config, scripts returns nothing.
2. `pnpm deps:check` clean. `git diff <prev> -- scripts/boundary-exceptions.json` shows deletions only (list may only shrink; renames of paths in the same commit are the one allowed exception, read them).
3. `pnpm typecheck`.
4. `pnpm --filter @rental/db lint:migrations` (or its successor for each migration folder).
5. Task vitest (below); full `pnpm test` at the end of S1 and S2, in a qa3_ database.
6. `NODE_OPTIONS=--max-old-space-size=8192 pnpm --filter @rental/web build` (apps/events after S1-10) when web code or anything it imports changed; `pnpm site:build` when apps/site changed.
7. No-duplicate proof: for each moved exported symbol `git grep -nE "export (async )?(function|const|class) <name>"` has exactly one hit; `git log --follow` shows history through the move.
8. Dead shims: `git grep -lE "^export \* from '@rental" -- '*.ts'` lists re-export-only files; each needs a reason or BLOCK.

### 1.2 Events regression bar (live product; must pass UNCHANGED, expectations not edited)
- Vitest: @rental/core, @rental/db (and successors platform-db, verticals/events), @rental/kernel, @rental/messaging, @rental/payments, @rental/web, @rental/worker, @rental/site. Any test file edited other than path/import changes is a blocking finding; read each edit.
- Browser e2e on a production build (`next build` + `next start`, own port), fresh qa3_events DB migrated from zero:
  e2e-phase0, e2e-phase1, e2e-phase2a, e2e-phase2b, e2e-phase3, e2e-phase4a, e2e-activity, e2e-payment-options, e2e-r1-payments, e2e-r4-gift-cards, e2e-quickbooks, e2e-c0-security, e2e-c0-mfa, e2e-c5-signup.
  Fixtures: e2e-fixture-2b/4a/r1. Read each script before running.
- Car scripts (still served by events until S5; they guard the shared platform): e2e-c1-cars, c2-booking, c2-live, c3-changes, c3-money, c3-onboarding, c4-agreement, c4-change-approval, c4-kyc, c4-messages, c5-handover, c5-return, c6-online. Run on S1-06, S1-08, S1-09, S1-10 and final.
- Pass = same assertions and counts as e2e-baseline.md. Env: MESSAGING_DELIVERY=outbox, PLATFORM_SMTP_URL blank, @example.test addresses.

### 1.3 Environment
- One scratch DB per run on 127.0.0.1:54329 named `qa3_<task>`; migrate from zero; drop afterwards. Never touch other worktrees' databases or stop the server.
- Never print .env (use `grep -o '^NAME=' .env`). Never run migrate.ts / deploy-db.ts against anything but local.

### 1.4 Tester rules
Anna: any UI/flow/route change. John: auth, permissions, money, migrations, RLS, integrations, cross-package secrets/sessions. Robert: any screen or copy a first-time user sees. Alexa: queries, migrations on big tables, per-row calls, build and boot time. BLOCKED on a High flow blocks the task. Reports: C:\Users\Muhammad Hanzla\Rental_apps\docs\qa\three-apps\<task>\<tester>.md. Always desktop 1440x900 and phone 390x844, signed in and signed out, every entry route.

## 2. Per-task plan
REG = the 1.2 bar (unit all + the e2e list named). "none" = tester not needed.

### S1 Shared packages

**S1-01 packages/platform-db (runtime)**, High (DB runtime, crypto, RLS context)
- AUTO: `git diff -M --stat` (crypto.ts and crypto.test.ts are already staged as renames from packages/db/src); `git grep -n "@rental/db" -- apps packages` and justify each importer; `pnpm deps:check`; `pnpm typecheck`; `pnpm --filter @rental/platform-db test`; `pnpm --filter @rental/db test`; web build.
- JOHN: moved crypto byte-identical (similarity 100% except imports); AES-256-GCM and key handling unchanged; tenant-context (RLS GUC/role switch) identical; pool config; no second copy of crypto; the runtime takes its DB URL as input so two apps cannot share a global singleton; no secret logging.
- ANNA: events smoke: sign in, save an SMTP or gateway secret in settings, reload (decrypt path), dashboard loads.
- ROBERT none. ALEXA none (compare boot/pool only if pooling changed).
- REG: unit all; e2e-phase0, phase1, c0-security, payment-options.

**S1-02 Platform schema split**, High (schema, RLS)
- AUTO: drizzle generate on the branch yields NO new migration; fresh `migrate` then `pg_dump --schema-only` diff against a DB built from main 2829145 is empty (tables, columns, indexes, policies, grants, functions); `lint:migrations`; `check-policies.ts`.
- JOHN: every platform table keeps RLS and identical policies; no table defined in two schema folders; table ownership matches A9.
- ANNA/ROBERT/ALEXA none. REG: unit; e2e-phase0..4a.

**S1-03 Platform baseline + two-folder migrator + mark-baseline**, High (production migration path, owner applies by hand)
- AUTO fresh: qa3 DB, run migrator: both folders applied in documented order; tracking table content; schema dump equals main-built DB; second run is a no-op.
- AUTO mark-baseline: restore a main-state populated DB; run mark-baseline: no DDL executed (compare table schema dump, `pg_stat_user_tables` write counters, statement log), row counts unchanged, baseline recorded; then migrator applies only newer migrations. Negative cases: empty DB; DB missing an expected table; run twice; wrong DB name; non-local host (guard). Confirm migrate.ts and deploy-db.ts guards unchanged.
- AUTO: `lint:migrations` covers both folders (breakpoints, safe NOT NULL, RLS on new tables).
- JOHN: the prod journal format (hash/idx) is accepted without re-applying 0001..latest; lock/size analysis; owner command order and rollback written down. BLOCK if mark-baseline can run DDL on a populated DB.
- ANNA/ROBERT none; ALEXA only if baseline adds indexes on big tables. REG: unit; e2e-phase0 on fresh DB.

**S1-04 packages/platform (services)**, High (auth/org/membership, tenant isolation)
- AUTO: renames; no old service path left; consumers use only `contract/` (rule 5); deps:check; db-backed vitest in own DB.
- JOHN: permission checks identical per moved service (100% rename); no service trusts a client-supplied org id; services take db/slot by parameter; no vertical import.
- ANNA: events smoke: sign up, create workspace, invite, change role, remove member, signed in/out. ROBERT none. ALEXA none.
- REG: unit; e2e-phase0, phase1, c0-security, c5-signup.

**S1-05 packages/edge**, High if middleware/rate limit/headers
- AUTO: build; no copy left in apps/web; `curl -sI` header diff old main vs new for /, /login, /[tenant], /api/*, /q/<token> (CSP, HSTS, cookies, cache-control identical); matcher lists compared.
- JOHN: rate-limit keys and IP trust (x-forwarded-for) unchanged; no auth bypass from matcher change.
- ANNA: logged-out tenant URL redirects to login with deep link preserved; static assets load. ROBERT none. ALEXA: 200 requests to /login p50/p95 vs baseline.
- REG: e2e-phase0, c0-security.

**S1-06 packages/auth**, HIGH (sessions, cookies, 2FA, tenant isolation)
- AUTO: build; no old auth paths; Set-Cookie before/after for events login identical (name, Path, HttpOnly, Secure, SameSite, Max-Age); config shows per-app cookie prefix and secret (A8).
- JOHN: distinct auth secret env per app, session table per DB, cross-app proof (section 3.5), 2FA unchanged, reset and verification tokens single-use, links built on the right app origin, product choice never defaulted and server-enforced (lessons 2026-12-08).
- ANNA: sign-up via every entry route (landing link, /register direct, "create another workspace", resume, with and without product param), login, logout, 2FA enrol/login, reset (outbox), invite accept, lockout, concurrent sessions, expiry, a member of org A opening org B's URL (no data, no slug existence leak). ROBERT: first-time sign-up/login screens, errors, form accessibility. ALEXA: login/session lookup latency vs baseline.
- REG: full list (auth touches everything).

**S1-07 packages/ui**, Medium
- AUTO: build; no duplicate component files remain in apps/web; `git grep -c dangerouslySetInnerHTML` unchanged.
- ANNA: screenshots of 10 events screens both viewports vs main baseline; `find-overflow.mjs`. ROBERT: focus, contrast, tab order, dialogs, toasts. ALEXA: first-load JS for /login and dashboard vs baseline. JOHN none.
- REG: unit; e2e-phase1, phase2a, phase3.

**S1-08 Messaging/payments slots; Stripe ignores unknown Connect accounts**, HIGH (money, webhooks, messaging)
- AUTO: `pnpm --filter @rental/messaging test`, `@rental/payments test`; neither imports a vertical (rule 3); webhook tests cover known account once, unknown account 2xx and ignored with a log, replay idempotent, bad signature 400.
- JOHN: signature verified BEFORE account lookup; "unknown account" must not skip verification and must not ignore the platform's own events; an event for the other app's account is ignored cleanly (no 500 retry storm); idempotency keys unchanged; no `/100` maths; outbox/email templates and US wording for non-Gulf unchanged.
- ANNA: events payment flow (fake gateway or Stripe test if keys local): invoice, card, refund, deposit, partial pay; quote and invoice messages in outbox. ROBERT/ALEXA none.
- REG: payment-options, r1-payments, r4-gift-cards, quickbooks, phase3, phase4a, c3-money, c4-messages, c2-booking.

**S1-09 packages/verticals/events**, HIGH (biggest move, live product)
- AUTO: every packages/core and events-db file is a rename (R100 or explained); `git grep "@rental/core"` and `"@rental/db"` leave only intended importers; the exceptions entries this ends are deleted; deps:check, typecheck, test, build.
- JOHN: pricing/tax/ledger files byte-identical (hash compare), drizzle events schema empty generate, RLS files identical, migration hashes identical (journal compat), no behaviour edit hidden in the move.
- ANNA: full events smoke (quote to invoice to payment, availability, /q/<token> portal, public booking). ROBERT none. ALEXA: orders, customers, ledger list pages at seeded volume p95 vs main; build time; cold boot.
- REG: everything in 1.2.

**S1-10 Rename apps/web to apps/events, apps/worker to apps/events-worker**, HIGH (operational)
- AUTO: all renames R100; `git grep -nE "apps/(web|worker)|@rental/(web|worker)"` empty in code, CI, turbo.json, docs, CODEOWNERS, exceptions json, scripts (serve.ps1, root package.json), tsconfig, .gitignore. lint-boundaries roleOf updated in the same commit (it only knows `web`/`worker` today, scripts/lint-boundaries.mjs:146) and exceptions paths updated; no stale-exception. Build and start from new path.
- JOHN: CODEOWNERS updated and valid (see QM-S0-01); env var names unchanged; owner steps for Vercel root dir/project and Railway service root, in order; merge cannot break the deploy before the owner switches.
- ANNA: boot from apps/events, log in, 10 routes; start the worker against qa3 DB, one job runs, no errors. ROBERT/ALEXA none.
- REG: build + all e2e.

**S1-11 Worker library**, High (money/messaging jobs)
- AUTO: worker lib tests; job runner exists once; events-worker consumes it; deps:check.
- JOHN: job locking unchanged (SKIP LOCKED or equivalent); two workers 60 s against queued jobs: each side effect exactly once (e.g. one outbox row per message); retries/backoff; each worker binds to ONE DB URL; one failing job does not stop the loop; no secret logging.
- ANNA: queue an email, a reminder, an invoice reminder: each appears once in outbox. ROBERT none. ALEXA: idle CPU and queries/min; throughput on 5,000 queued jobs.
- REG: unit worker; e2e-activity, phase3, phase4a, c4-messages.

**S1-12 Per-app scripts and local databases**, Medium (High for DB safety)
- AUTO: each script reads the right env var and refuses a DB name outside its app prefix (test with a wrong name); create/drop helpers only act on rental_events/rental_property/qa3_; root scripts all run (`dev`, `worker`, `seed:demo`, `db:*`, `site`); `.env.example` per app has names only (`grep -c` for key patterns, never print values).
- JOHN: nothing defaults to production (local host allow-list or explicit flag); seeds touch only their own DB.
- ANNA: follow the documented first-day setup from a clean worktree: create both DBs, migrate, seed, start both apps; every command works as written. ROBERT: read as a new developer. ALEXA none.
- REG: seed-demo then e2e-phase0.

### S6 Operations (local)

**S6-01 CI per app**: AUTO: read ci.yml; YAML parse (actionlint if present); run each job's command locally in order (deps:check, lint:migrations, fresh migrate, typecheck, test, build per app, events e2e); a change in a shared package triggers every app's jobs; postgres service per DB; boundary check is a required job; no secrets. JOHN: secrets use, no `pull_request_target`. Others none.
**S6-03 Secrets per app**: AUTO: names-only `.env.example` per app/worker/site; own DATABASE_URL, auth secret, encryption key names; `git ls-files | grep -i '\.env'` shows examples only; `git grep -nE "(sk_live|sk_test_|whsec_|postgres://[^ ]*:[^ ]*@)"` clean. JOHN: a value encrypted by one app cannot be decrypted by the other if keys differ; cookie secret per app; MESSAGING_DELIVERY outbox and PLATFORM_SMTP_URL blank in examples. Others none.
**S6-06 Runbooks**: AUTO: every command copy-run locally; every referenced path exists. ROBERT: executes each runbook cold (deploy order, migrate by hand, rollback, secret rotation, mark-baseline). JOHN: never tells the owner to run migrate/deploy-db without the guard; includes backup-before-migrate. Anna/Alexa none.

### S2 Property

**S2-01 Property database (local)**, HIGH (new DB, RLS)
- AUTO: build from zero; tables = platform + property only, no events/cars table (diff table lists); RLS enabled and FORCED on every tenant table; `check-policies.ts`; roles/grants match events DB; lint:migrations; events DB schema hash unchanged.
- JOHN: scripted two-org test over every table with org_id (SELECT/INSERT/UPDATE/DELETE across orgs denied; no org setting = zero rows); no RLS-unsafe function in WHERE; STORED generated columns on big tables flagged (0103 lesson).
- ALEXA: EXPLAIN on the 5 hottest property queries at 100k rows. ANNA/ROBERT none.

**S2-02 apps/property**, HIGH (auth, shell)
- AUTO: build, start; deps:check (only shared + verticals/property); `git grep -nE "@rental/(core|cars)" apps/property` empty; events wording grep in UI copy.
- ANNA: sign-up (NO product choice, no path into events/cars), login, logout, workspace, roles matrix, desktop+phone, signed in/out, every entry URL (/, /register, /login, /[tenant], deep links, invite and reset links) with an events session cookie present (must be ignored). ROBERT: first-time owner of 3 units, sign-up to first property; US wording; accessibility. JOHN: every `'use server'` export has a permission check, no client-trusted orgId/role/price, distinct cookie name/secret, tenant isolation, no raw SQL errors. ALEXA: unit/tenant/ledger lists at volume; bundle size.
- REG: confirm `git diff --stat` touches only apps/property and docs.

**S2-03 packages/verticals/property**
- AUTO: deps:check rule 2 (kernel, platform, platform-db, messaging, payments only; a need for ui/auth/edge is a finding for the owner, never an exception); vitest property; money via kernel only; code from phase-pm0 exists once.
- JOHN: ledger/balance/deposit/refund/payout: idempotency, concurrency (two parallel payments on one invoice; two parallel deposit releases: one effect), rounding, double-entry sums to zero, no float. ANNA (after S2-02): charge rent, payment, deposit in/out, refund, owner statement, payout run; partial, overpay, reverse, backdated, month ends, leap day, proration. ALEXA: ledger/balance queries at 100k and 1M rows. ROBERT none.

**S2-04 apps/property-worker**: AUTO: as S1-11 for property DB; started with the events DB URL it must refuse. JOHN: rent due, late fee, reminders, statements run twice same day produce no duplicate charge. ANNA: rent reminder and late fee appear once in outbox. ALEXA: idle load. ROBERT none.
**S2-05 Deploy (owner)**: not testable locally. QA Manager checks the owner's list (env names, build commands, root dirs, migration order) against S6-06.
**S2-06 Bring in phase-pm0 work**: AUTO: file-by-file map source to target, nothing dropped (counts per directory), property migrations (0099-0103+) placed in the property folder and touching no events table, 0103 lock note in the verdict, no property pages left in the events app, all phase-pm0 tests present and green. JOHN: re-review ledger code on arrival. ANNA: phase A-G feature walk, Plaid, /mg-test-data seed. ROBERT: property first-run. ALEXA: lists at volume and 0103 timed on a production-size copy. REG: events unchanged (diff stat).
**S2-07 Property docs**: AUTO: every path, command, port, env name copy-run. ROBERT: reads as a new developer.

### S3 Marketing site

**S3-01 Product menu**: AUTO: `pnpm site:build`, typecheck, deps:check (only the price-demo exception), link list from built HTML. ANNA: menu desktop and phone (hamburger), keyboard, each entry reaches its product page. ROBERT: can a first-time visitor tell which product is theirs in 10 s; per-product copy; menu accessibility (aria, focus, Escape). ALEXA: Lighthouse home (LCP, CLS, JS) vs baseline. JOHN none.
**S3-02 Sign in and Start per product**, HIGH (decides which app a customer gets): AUTO: extract every Sign in / Start href from built HTML, assert each goes to its product's app origin with no default product param that could choose wrongly. ANNA: click every one on every page, signed out and with an events cookie present; property Start never lands in events; events Start still requires an explicit product choice. ROBERT: home to account created, per product. JOHN: open-redirect probes on any next/redirect param (`//evil.example`, `https://evil.example`, `/\evil`); no secrets in links. ALEXA none.
**S3-03 Return visitors and legal pages**: AUTO: /terms and /privacy per product return 200 and match the approved text (hash vs main). ANNA: return visitor with remembered product, cleared, corrupt value (`<script>`), storage disabled, private window: no flash of wrong product, no crash. ROBERT: legal readable on phone. JOHN: stored value validated against allow-list; no XSS; it cannot authenticate anything.
**S3-04 Link check**: AUTO: crawl built site (linkinator if available, else a fetch crawler in scratchpad): internal 200, anchors exist, images load, no localhost/staging, sitemap/robots/canonical per product, no mixed content. ALEXA: Lighthouse per product page.

## 3. FINAL full end-to-end run (once, after everything is built)
Clean worktree of the final commit (record hash); new DBs qa3_events_final and qa3_property_final from zero; own ports; MESSAGING_DELIVERY=outbox; PLATFORM_SMTP_URL blank; @example.test only; Stripe test mode only if keys already local. Evidence per line: command, output summary, screenshot. BLOCKED on any High item blocks release. Owner-only items (Vercel, Railway, Supabase, DNS, Stripe dashboards) are listed as not testable locally.

### 3.1 Static and build
1. `git status` clean; `git log origin/main..HEAD --oneline`; `git diff -M --stat origin/main..HEAD`: moves are renames; list adds/deletes.
2. `pnpm install --frozen-lockfile`; `pnpm deps:check` clean; exceptions json holds only intended entries (site to core, events to cars until S5, worker to cars), none stale.
3. No-duplication audit: zero hits for apps/web, apps/worker, @rental/web, @rental/worker and every other old location; same-basename files reviewed (`git ls-files | xargs -n1 basename | sort | uniq -d`, compare with `git hash-object`); dead shims zero; unused packages listed.
4. `pnpm typecheck`; `pnpm test` (counts vs baseline); lint:migrations for both folders.
5. Builds: events (8 GB heap), property, site, both workers; record first-load JS sizes.
6. New `console.log|debugger|TODO|FIXME` reviewed. Secret scan (sk_live, sk_test_, whsec_, AKIA, private keys, connection strings with passwords) zero; .env untracked.
7. CODEOWNERS: every line exists AND uses syntax GitHub can match (no `[ ]`); branch protection requires code owner review (owner setting).

### 3.2 Databases
1. Fresh two-folder migrate of both DBs; second run no-op; events DB = events + platform tables only; property DB = property + platform only; the overlap is exactly the A9 platform list; no events table name in property DB or vice versa.
2. Equivalence: events DB from zero equals a DB built from main 2829145 (`pg_dump --schema-only` diff empty apart from a documented journal format change).
3. mark-baseline on a populated main-state copy: row counts per table unchanged, no DDL executed, then migrate applies only newer; run twice; half-state DB; empty DB and wrong-name DB refused.
4. Cross-wiring: events app and worker with the property URL fail fast or cannot read property data; likewise property with events URL. Record actual behaviour.
5. RLS per database (query pg_class and pg_policies): every table with org_id has RLS enabled AND forced and policies for all commands; org A session sees zero org B rows for SELECT/INSERT/UPDATE/DELETE; no org setting = zero rows; app role has `rolbypassrls` false and is not owner/superuser; `check-policies.ts` green on both.
6. FK/constraint list as expected; no table created at runtime by app code.

### 3.3 Events app (must be identical)
1. Full 1.2 e2e list on the production build; counts equal baseline.
2. Anna: sign-up (every entry route; product required, never preselected; server refuses a missing choice via direct POST), login/2FA, workspace, catalog, inventory, quote to order to invoice, deposits, payments, refunds, gift cards, calendar, delivery, crew, portal /q/<token>, public booking, all settings tabs, messaging (outbox), QuickBooks screens (graceful without sandbox), roles matrix, desktop+phone, signed in/out, 403/404 pages; screenshots vs main (shots-demo.mjs).
3. John: server-action permission table (every `'use server'` file), money paths (booking-money, webhooks, refunds) idempotent and race-safe, tenant isolation (org A requesting org B ids in every action/route), US wording for non-Gulf, raw SQL errors hidden, rate limits, headers.
4. Robert: first-time events journey from the marketing site to first quote, phone and desktop; WCAG on 6 key screens.
5. Alexa: list pages, ledger/balance queries, dashboard at seeded volume, p50/p95 vs main; worker idle load; build time; cold start.
6. Car pages still served by events behave as before (c1..c6).

### 3.4 Property app
1. All property e2e scripts on the production build against the property DB; phase A-G checklist, Plaid, test-data seed, owner statements, payouts, deposits, maintenance, vendor pay, approvals.
2. Anna: roles matrix, desktop+phone, signed in/out, every entry URL and server-action path, edge cases (partial, overpay, reversal, proration, month end, leap day, timezone boundary, double click, back button, session expiry mid-form, two tabs).
3. John: permission table, tenant isolation on every route, money (ledger sums to zero, idempotency under parallel requests, no float), Connect webhook handling, Plaid secrets encrypted, no events/cars code in the built bundle (`grep -l` the .next server output for event-only strings and @rental/core).
4. Robert: first-time property manager to first unit, rent charge, first payment; copy; accessibility.
5. Alexa: lists, ledger at 100k/1M rows, month-end statement time, worker throughput, big-table migrations timed.
6. No product choice anywhere; sign-up creates a property workspace only.

### 3.5 Auth isolation between apps (John + Anna, High)
Cookies are not port-scoped, so run events, property and site on the same host (localhost) with different ports: that is the real risk case. Repeat on 127.0.0.1.
1. Sign in to events, take the session cookie, send it with curl to property authenticated routes (/[tenant], server-action endpoint, API routes): expect 401 or redirect to property login. Reverse too. Tamper: events cookie value under the property cookie name and vice versa: rejected.
2. Same email in both apps with different passwords: logging in to one does not log into the other; password change in one does not change the other; sessions exist only in their own DB; logout in one leaves the other.
3. Cookie names/prefixes distinct; production config yields host-only cookies (no `Domain=.renthatch.org`); cross-origin POST to the other app is rejected (origin/CSRF check).
4. A token signed with the events secret presented to property: rejected. A value encrypted by one app is not decryptable by the other if keys differ.
5. Invite/reset/verification links in outbox use each app's own base URL.
6. A user who exists only in events cannot open a property workspace by guessing a slug; the 404/redirect does not reveal whether the slug exists.
7. The site's remembered-product storage cannot authenticate anything.

### 3.6 Marketing site
Every page; every product menu path; Sign in and Start per product from every page (desktop+phone, signed out and with each app's cookie present); legal pages; 404; sitemap, robots, canonical; link-check crawl; Lighthouse; price demo equals the events app's price for the same input; no localhost/staging URLs in built HTML.

### 3.7 Workers
Both workers together for 10 minutes against their own DBs with seeded work: each job exactly once; no cross-DB reads (pg_stat_activity per DB); SIGTERM mid-job is graceful; restart resumes; errors logged without secrets.

### 3.8 Migrator and operations rehearsal
Follow the S6-06 runbook literally on local copies: backup, mark-baseline on a prod-like copy, migrate, deploy order, rollback. Time every migration on a production-size copy; record locks (`pg_locks`) for ALTERs on large tables. Output: the ordered command list the owner runs by hand, with expected output.

### 3.9 Boundary check
`pnpm deps:check` clean. Re-run the section 4 probe set against the final tree: each probe still caught, and the S0 gaps (QM-S0-02..05) fixed or accepted by the owner in writing.

### 3.10 Sign-off
Matrix of area x tester x result, all green; list of BLOCKED/untested; owner-only items; 5-minute post-merge live checklist (events login, one quote page, one invoice payment page, /terms, marketing links, worker heartbeat) plus per-app go-live checklists. Verdict APPROVE / APPROVE AFTER TESTS / BLOCK.

## 4. S0 probe set (reusable)
Static, dynamic `import()`, `export * from`, `import type`, .tsx, .mts, .js, .cts, `from` with the specifier on the next line, `import(/* c */ '...')`, `/* c */ import ...` on one line, `require()`, subpath import, relative escape, side-effect import, `const u = 'http://a'; import ...`, vi.mock, app to app, shared to vertical, vertical to vertical, vertical to db, site to vertical, stale exception entry. Create each in a throwaway file, run `node scripts/lint-boundaries.mjs`, delete all, confirm git status.
