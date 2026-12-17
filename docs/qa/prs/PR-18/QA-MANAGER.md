# PR 18 (site/v7-revamp -> main), QA Manager, 14 Dec 2026
Head ca50acd. Risk: High (new migration 0071, platform-admin write path, public endpoint, sign-up page change, site that decides the visitor's business).

## Verdict: BLOCK (3 CI-breaking findings, all small), then APPROVE AFTER TESTS

## Checks (own worktree, removed after)
- pnpm deps:check: FAIL, 3 violations (apps/site/src/data/plans.ts:10, apps/site/src/scripts/pricing.ts:6, apps/site/src/data/plans.test.ts:2 import @rental/core; not in scripts/boundary-exceptions.json). CI job "rules".
- property check:policies against rental_apps_property: FAIL: "exemption for missing table site_pricing / site_pricing_history: remove it".
- apps/site pnpm build (npm script): FAIL in a clean checkout, check-videos.mjs: events-tour.mp4 missing (.mp4 are git-ignored). CI job "site" runs pnpm site:build. `astro build` itself: OK, 29 pages.
- tsc --noEmit: core, db, platform-db, auth, ui, apps/web clean. astro check (site): 0 errors. vitest core 117 pass, site 12 pass. db and platform-db lint:migrations OK.
- Migration 0071 on fresh scratch DB (0000-0071 applied, DB dropped afterwards): events check-policies 83 tables, 0 problems. As rental_app: direct SELECT on both tables denied (42501); non-admin set/history denied (42501); admin set OK; array config rejected (22023); anon read returns config + updatedAt. New tables only, no lock risk on existing tables.
- Not done: next build of apps/web, e2e scripts (no e2e covers console/pricing or the sign-up property link).

## Findings
- QM-18-01 (High, blocks CI): boundary rule. Add the three files to scripts/boundary-exceptions.json under the apps/site -> @rental/core entry (or move the types out). CODEOWNER file.
- QM-18-02 (High, blocks CI): packages/platform-db/src/policies.ts:20-21 puts site_pricing* in the shared POLICY_EXEMPT; the property DB has no such tables, so check:policies fails. Pass them as extraExempt from packages/db/scripts/check-policies.ts only (or make the missing-table check skip them).
- QM-18-03 (Medium, blocks CI): apps/site/package.json build runs check-videos.mjs, which needs git-ignored .mp4 files. Skip the guard when CI=true (the guard exists to protect the zip upload from the owner's machine).
- QM-18-04 (Medium): events sign-up (packages/auth start-form.tsx, register/business-form.tsx) now links to property.renthatch.org/register. Property is local only per my notes; if that host is not live, a live event sign-up page shows a dead link. Owner confirms host is live or sets NEXT_PUBLIC_PROPERTY_APP_URL / hides the link until then. Same for site Log in on /property.
- QM-18-05 (Medium): no test for saveSitePricingAction, setSitePricing, or the public route. Behaviour verified by hand above only. Add one DB test (non-admin refused, size cap, history row).
- QM-18-06 (Low): history table has no retention; fine at admin save rates.
- Old journey findings: J-11 resolved (no %EVENTS%/%PROPERTY% in dist). J-08 OPEN (property page links https://app.renthatch.org/terms and /privacy; .htaccess:22 redirects /legal/terms|privacy to app) needs owner decision. J-10 OPEN (cars signIn = SIGN_IN, site.ts:153) needs owner decision. J-12 unverified guess, test on live after deploy (Back after "/" 307). J-13 OPEN: cars page "Private beta / Early-access members" and about "early access" wording still present.
- .htaccess: the old /events/pricing 301 was removed; /events/pricing is now a static meta-refresh page to /pricing?for=events (no crawler 301). Low.

## Migration order for the owner
Apply 0071_site_pricing to the production events DB by hand BEFORE deploying the app (the route falls back to defaults if missing, the console page 500s). Nothing else. Property DB: nothing.

## Tester instructions (dispatch unchanged; local only, site http://localhost:4321 after rebuilding from the PR head, events app :3000 with a platform admin account from the local seed; MESSAGING_DELIVERY=outbox; @example.test addresses; reports to Rental_custom\docs\qa\prs\PR-18\<tester>.md)
See final reply for the Anna, John, Robert, Alexa blocks.

## Post-merge live check (5 min)
1. Owner applied 0071 first. Open app.renthatch.org/console/pricing as platform admin: page loads, shows defaults. Save without changes, confirm "Prices published", history lists one entry.
2. https://app.renthatch.org/api/public/site-pricing returns JSON (200).
3. Upload the new site zip. /?choose=1 shows three doors, no business ticked; pick each and check header, /pricing shows only that business, /events/pricing lands on /pricing?for=events.
4. Phone width 390: menu is the phone menu, no sideways scroll.
5. app.renthatch.org/register: events/cars choice and the property link; property link host is live.
6. Demo page: events video plays, property tour hidden until its .mp4 is uploaded.
7. Terms/Privacy links from /property (J-08 decision).
