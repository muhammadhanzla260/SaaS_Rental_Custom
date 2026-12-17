# PR #16 post-merge QA (fix/signup-vertical) - QA Manager
Status: ALREADY MERGED and live (main 2829145; PR head dd5e19e). Reviewed as a post-merge check.

## What it changes / risk: HIGH
Sign-up decides which product (events vs cars) a customer gets. 13 files, web only, no migrations.
- "What do you rent out?" required on screen 1 and on the business screen; nothing preselected unless link has ?vertical=.
- Server (startSchema, businessSchema): missing/invalid `rents` refused with "Choose what you rent out to continue."; cars off => always events.
- Choice carried through verify-email?rents=, sign-in, tabs, "wrong email" links.
- chooseRentalTypeAction / carQuickStartAction refuse when cars off / tenant has no cars vertical.
- pickVertical now defaults the hero picture to events (was cars). Reset-password hero neutral.
- e2e-c5-signup.mjs updated.

## Checks (worktree from refs/qa/pr-16, removed after)
- apps/web `npx tsc --noEmit`: clean.
- apps/web `next build` (dummy env): passes. vitest not run (no package code changed).
- Server rule exercised on the exact zod chain: cars on: undefined/""/null/"boats"/"CARS" refused at path rents; "events"/"cars" accepted. Cars off: undefined/"cars"/"events" -> events; garbage still refused. Correct.
- e2e-c5-signup.mjs read, NOT run (needs its own DB + app; left to Anna). No email was sent.

## Findings
- QM-16-01 Medium, no server-side test: nothing tests that registerStartAction/registerBusinessAction refuse a missing/invalid `rents` or that carQuickStartAction/chooseRentalTypeAction refuse when cars are off; the e2e only covers the UI. The core of the fix is unguarded against regression.
- QM-16-02 Low, apps/web/scripts/e2e-phase0.mjs:104-122,272-279: registers via an old single-page form (#r-biz/#r-name); already stale before this PR (not caused by it). Needs rewriting; not blocking.
- QM-16-03 Low, sign-in/page.tsx:17: sign-in with no ?vertical now shows the events hero (was cars). Intended, but car customers see event imagery; copy/visual check only.
- QM-16-04 Low (guess, needs Anna): business-form.tsx: in "Create another workspace" with a link naming no product, country defaults to US and, if user picks cars then a non-car country was chosen, it resets to US silently. Verify country field behaviour.
- QM-16-05 Info: carQuickStartAction guard uses ctx.tenant.verticals; existing car tenants must have 'cars' in verticals (startCarRental sets it). Smoke test on a real car tenant.
- No High/blocking issues found in the diff. No migrations. All entry routes inspected: /register, /sign-up redirect (passes query), orgs "Create another workspace" (/register no param -> asks), email links (/register no param -> asks), landing.ts fallthrough, apps/site SIGN_UP (/register) - all now ask.

## Verdict: OK ON LIVE (no hotfix needed), with follow-ups QM-16-01/02. Anna's local run of the e2e + routes below is still outstanding (UNTESTED in browser by me).

## Tester instructions (LOCAL ONLY, own throwaway DB on 127.0.0.1:54329, never rental_property, MESSAGING_DELIVERY=outbox, PLATFORM_SMTP_URL blank, @example.test emails)
Anna (worktree of dd5e19e / origin/main, own free port, desktop 1440x900 and phone 390x844). Report: docs/qa/prs/PR-16/anna.md
1. Run apps/web/scripts/e2e-c5-signup.mjs; expect all pass.
2. /register with no param, signed out: neither option selected; Continue shows "Choose what you rent out to continue." and stays on /register; error clears on pick.
3. /register?vertical=events and ?vertical=cars: that option preselected. ?vertical=boats and ?vertical=EVENTS: nothing selected.
4. Full path events: pick events, sign up, code from outbox, business screen shows events preselected, finish => onboarding has NO car steps, no "Main branch". Repeat with cars => car onboarding.
5. Resume: sign up with no param choice... start via /sign-in with unverified account (403) => verify-email => /register: choice carried if known, else asked on business screen; try submitting business form without choice => blocked.
6. Signed-in verified user: /orgs "Create another workspace" => /register asks the choice; email link "Create my account" also asks.
7. Tabs Sign in/Create account keep the chosen vertical; hero on /sign-in, /reset-password.
8. CARS_ENABLED=false: no chooser, events workspace only, /register?vertical=cars still makes events.
9. QM-16-04 country behaviour.
John (report john.md): call registerStartAction/registerBusinessAction directly (crafted POST) with rents missing, "", "boats", "cars" while CARS_ENABLED=false; expect refusal / events. Call carQuickStartAction and chooseRentalTypeAction('cars') as owner of an events-only tenant and with cars off; expect refusal, no cars vertical added, no location created. Check no raw zod text leaks.
Robert (robert.md): first-time user on /register cold: is the choice obvious, error wording clear, Arabic copy (chooseRent) reads right, 390px layout.
Alexa: not needed.
Any step not completed = BLOCKED: untested.

## Live smoke checks for the owner (5 min, read-only until the last step)
1. Open app.renthatch.org/register: neither "Event & equipment" nor "Cars" is selected; click Continue with blank form -> choose-what-you-rent message.
2. /register?vertical=events preselects events; /register?vertical=cars preselects cars (if cars enabled on live; live may have CARS_ENABLED unset => no chooser at all, events only: confirm).
3. /sign-in and /reset-password load, pictures show, no errors.
4. Sign in as an existing event business: dashboard, Settings, onboarding unaffected. As an existing car business (if any): car quick-start/settings still work.
5. Only with owner's own throwaway email: one full sign-up as event rental -> onboarding shows event steps, not car steps.
