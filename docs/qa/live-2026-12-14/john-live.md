# John Gonzalez: live QA 15 Dec 2026 (security, isolation, money, integrity)

Status: PART 1 (no sign-up work) DONE. PART 2 (needs sign-ups) WAITING FOR GMAIL: connector still shows muhammad.hanzla@fams.com.
Code reference: origin/main 6aa3395. Targets: renthatch.org, app.renthatch.org, property.renthatch.org.

## Accounts and workspaces I created
None yet. (No sign-ups used; ledger untouched.)

## Section 4 checklist
- [x] Deploy checks (partial): headers, cookies N/A until sign-in, no source maps, /api/health - see D below. Sign-in page structure for PR #19 left to Anna (visual).
- [x] DB (SELECT only): see DB section.
- [ ] Tenant isolation (needs 2+2 workspaces): BLOCKED: untested (needs sign-ups, Gmail)
- [ ] Cross-app cookie / same email in both apps: BLOCKED: untested (needs accounts). /console as anonymous done (app 307 to sign-in, property 404).
- [~] Auth: sign-up route code read; throttle, enumeration, brute force, reset reuse, 2FA need accounts. BLOCKED for live parts.
- [x] Role matrix: code read only (server guards). Live replay BLOCKED (needs invited roles, W3).
- [x] Public tokens: light probes done (D4). Real-token tests (expired, cancelled, cross-tenant) BLOCKED (need data).
- [x] Webhooks and callbacks: done unsigned/forged (D5).
- [ ] Money (manual): BLOCKED: untested (needs workspaces).
- [ ] Input handling (XSS, uploads, CSV): BLOCKED: untested.
- [ ] PII: BLOCKED: untested (property data).
- [x] Wrong-product forging: code read done, live send for missing/garbage/property BLOCKED (needs a verified session); `cars` NOT sent by order of the owner (see JL-01).
- [~] Email auth: SPF/DKIM/DMARC DNS done; mail headers BLOCKED (Gmail).
- [x] Dependencies: audit done; bundle secrets grep done; robots/sitemap/.well-known done.
- [~] F-items: F-21 FIXED on events (POST /api/webhooks/test now 503 "Webhook not configured"); F-62, F-41, F-63 etc need live data.

## D. Deploy and header facts
- Both apps (Vercel, events fn pdx1, property iad1): CSP with nonce+strict-dynamic, frame-ancestors none, HSTS 2y preload, nosniff, X-Frame DENY, referrer strict-origin-when-cross-origin, COOP, Cache-Control private,no-store on pages. Permissions-Policy events: camera/geolocation self; property: all off. GOOD.
- /api/health both: 200 `{"ok":true}` (no detail without token). Source maps: `.js.map` returns 403. No server secrets values in client bundles (grep for sk_/pk_/whsec_/postgres://: none; the literal name BETTER_AUTH_SECRET appears twice in a bundle, name only).
- /api/auth/sign-up/email: 404 on both (direct sign-up blocked). /api/files random ids: 404. /console: events 307 to sign-in, property 404.
- /api/public/site-pricing live (CORS *, max-age=60) = migration 0071 present.
- Marketing site (LiteSpeed): only nosniff, referrer-policy, X-Frame SAMEORIGIN. No HSTS, no CSP, no Permissions-Policy (JL-04). http to https 301 OK. /.env and /.git/config 403 (fine). robots.txt and sitemap-index OK. /events/pricing 301 to /pricing?for=events OK.
- Apps robots.txt / sitemap.xml 307 to sign-in (no robots at all on the apps; low).

## DB (SELECT only, read-only session, no credentials printed)
Events DB (PostgreSQL 17.11): drizzle journal 71 rows, last `when` 1795329458183 = repo 0071_site_pricing (71 of 71). 3 tenants, 7 users. Property DB (PG 17.12): platform journal 2 of 2 (last 1796753764372 = 0001_audit_partition_lockdown), property journal 35 of 35 (last 1796757873826 = 0034_ledger_subject). Note: brief says 36 files; journal has 35 tags. Property DB has 0 tenants, 0 users before this run.
- Roles: app role `rental_app`: not superuser, not bypassrls, cannot create role/db. Owner `postgres`: bypassrls (Supabase), not superuser.
- RLS: events 105 of 124 tables RLS (non-partition); property 133 of 152. Without RLS in public: users, accounts, sessions, two_factors, verifications (login tables, expected). Tables with tenant_id lacking RLS: events: audit_log_default, audit_log_2026_11 (JL-02); property: none. RLS-on-no-policy (deny all to app role, reached by definer functions): activity_events, auth_throttle, webhook_events, released_slugs, etc. as designed.
- 0001_audit_partition_lockdown: APPLIED in property DB (partitions have RLS, rental_app has no grants: `select count(*) from audit_log_default` as rental_app = permission denied). NOT in events DB: see JL-02.
- Definer functions: all `app_*` in events not executable by PUBLIC. Property: a few definer helpers executable by PUBLIC (platform.reconciled_guard, property.allocation_limits, book_lock_guard, book_lock_change_guard, decided_record_guard, legal_hold_guard, legal_holds_guard, owner_has_batch, owner_has_property); guards are trigger functions (harmless); `owner_has_batch/owner_has_property/allocation_limits` are lookups: low (JL-08).
- Cross-tenant as `rental_app`, no tenant context (events): orders, customers, payments, invoices, files, tenants, webhook_events, auth_throttle all 0 rows (3 tenants exist). RLS holds. Login tables return 7 users/7 accounts/4 sessions (expected, needed to sign in).

## Findings
### JL-01 HIGH (wrong product, by inspection; live send forbidden by owner): `cars` creates a car business on live
apps/web/src/server/actions/auth.ts: `registerBusinessAction` takes `rents` from the client (`z.enum(['events','cars'])`); with CARS_ENABLED unset (live: /register offers Cars) it calls `startCarRental()` and a "Main branch" for AE/QA/OM (Dubai/Doha/Muscat) or a US city. Site says Cars is "Coming soon". Any visitor, or anyone who edits the form, gets a UAE-default car workspace. Fix: set CARS_ENABLED=false on live, or hide the choice and refuse `cars` server-side.
Related (JL-01b, Low): with CARS_ENABLED=false the transform maps ANY value, including missing, to `events` (`RENTS` transform) so the "required, never defaulted" rule is silently off in that switch state. Missing, garbage and `property` values are refused with "Choose what you rent out to continue." while cars is on (by inspection; live send pending). Property app has no choice field and hard-codes verticals ['property'] (extra fields are stripped by zod): GOOD.

### JL-02 MEDIUM (security/integrity, PROVEN): events DB audit partitions open to the app role
As `rental_app` on live events DB: `select count(*) from public.audit_log` = 0 (RLS) but `select count(*) from public.audit_log_default` = 363 rows from all tenants (2026-12-04 to 12-08). Partitions `audit_log_default` and `audit_log_2026_11` have RLS off and full SELECT/INSERT/UPDATE/DELETE for rental_app. Anyone with an SQL injection or a code path naming the partition can read every tenant's audit trail and edit/delete it. The property DB got the fix (platform-db 0001_audit_partition_lockdown); the events migration lineage (packages/db/migrations, 71 files) never did, and `app_ensure_audit_partition` in events DB does not revoke. Also no 2026_12 partition: December rows land in the default partition. Fix: apply the same REVOKE + ENABLE RLS to the events DB and the partition-creating function.

### JL-03 LOW: property workspace creation ignores RESERVED_SLUGS
apps/property/src/server/actions/auth.ts `workspaceSchema.slug` uses its own regex; events uses `slugSchema` which refuses RESERVED_SLUGS. Property accepts `terms`, `privacy`, `rentals`, `apply`, `owner`, `tenant`, `sign`, `job`, `plaid`, `api`, `account`, `sign-in`, `register`, `help`, `admin`. The edge guard 404s reserved slugs, so the owner lands on a dead workspace (and a static route like /terms wins). Slug is then burned. Live test planned in W2-2 (not run).

### JL-04 LOW/MEDIUM: marketing site lacks HSTS, CSP, Permissions-Policy; www has no valid certificate
https://renthatch.org sends only nosniff, referrer-policy, X-Frame SAMEORIGIN. `http://www.renthatch.org` 301s to `https://www.renthatch.org`, whose certificate does not match (curl SEC_E_WRONG_PRINCIPAL): browsers show a full-page warning. Fix: add HSTS/CSP in .htaccess, issue a cert for www or redirect it correctly.

### JL-05 LOW (still open from 4 Dec): no rate limit on token routes
30 requests each to /q/<random>, property /sign, /job, /apply/status: 30 x 404, no 429. 192-bit tokens make guessing infeasible; it is a noise/DoS-cost point only.

### JL-06 LOW: unauthenticated slug oracle
`checkSlugAction` (actions/platform.ts) is callable without a session and unthrottled: lists which workspace addresses exist (3 live ones are client names). Fix: require session or throttle.

### JL-07 LOW (by inspection, not yet live): staff payments still uncapped and unkeyed
`recordPaymentAction` (actions/commerce.ts ~401-420): amount `z.coerce.number()` with no 2-decimal rule, `requestKey` optional, `capToDue` not set (only crew Collect sets it); `orders.ts recordPaymentInTx`. A $5,000 manual payment on a small order is accepted and `paid_cents` exceeds total; double submit without key records twice (JG-16/JG-27/JG-30 open). Method list includes `quickbooks` regardless of connection (AM-09). `moneySchema` in core/commerce.ts `z.coerce.number()` for credit, cancel and goodwill amounts has no cent check (`Math.round(x*100)`). Live proof planned after sign-up.

### JL-08 LOW: property definer lookups executable by PUBLIC
`property.owner_has_batch`, `owner_has_property`, `allocation_limits` have EXECUTE for PUBLIC. Only the app role connects, so impact is low; revoke for hygiene.

### JL-09 INFO: property POST to unknown paths
POST to non-existent routes (e.g. property `/api/webhooks/test`, events `/api/property/webhooks/...`) returns HTTP 200 with the HTML 404 page body (should be 404). Cosmetic, but monitors will not see errors.

### JL-10 INFO: dependency audit (`pnpm audit --prod` on origin/main lockfile)
9 findings: 1 critical + 3 high + 5 moderate. All under apps/site (astro, cross-spawn via @vercel/oidc, ws, css-what via svgo) or dev tooling (esbuild via better-auth>drizzle-kit). None in apps/web or apps/property runtime. Fix: astro >= 7.4.7 and refresh lockfile.

## D5 Webhooks and callbacks (unsigned, forged; nothing can record money)
- events POST /api/webhooks/test: 503 "Webhook not configured" (F-21 FIXED, was 500). /api/webhooks/stripe: 404 Unknown provider. /api/webhooks/stripe/connect: 503 not configured. /api/webhooks/stripe/<random>: 404 Unknown webhook address. /api/webhooks/garbage: 404.
- property POST /api/property/webhooks/{stripe,test}/<zero-uuid>: 404 "No processor connected."
- GET /api/quickbooks/callback?code=x&state=x and /api/stripe/connect/callback with bad state: 307 to `/` without provider call (good). The JG-11 'x' key fallback not testable live; needs a secret read (by inspection open).

## D4 Token probes (light, <=30 per route)
Wrong tokens: /q, /sign, /job, /apply/status 404; /invite, /owner-invite, /tenant-invite show "Invitation unavailable... not valid" (200, friendly). Null byte /q/%00 400 plain text. 300-char token 404. No 500s seen. `?next=` on sign-in (https://evil, //evil) page renders 200 (redirect target after login needs account to test).

## Not checked (so far)
Everything marked BLOCKED above. Cleanup: nothing created; ledger and logins file not touched.

## Next (after Gmail is on muhammadhanzla260@gmail.com)
Slots W1-5 qa1214-j-ev-a, W2-1 qa1214-j-ev-b, W2-2 qa1214-j-pm-b (+ one more property workspace from the main session for isolation).
