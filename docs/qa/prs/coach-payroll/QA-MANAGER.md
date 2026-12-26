# QA Manager: coach payroll (feat/coach-payroll, uncommitted, base origin/main 1131ca3)

Preliminary verdict: **APPROVE AFTER TESTS** (no code blocker found by review; two Medium findings to fix or accept before PR).

## What it changes / risk
- New feature, money-adjacent (wages, approved/locked periods, CSV for paying people) and a new unauthenticated-by-session bearer API (device token). Risk: **High** (money path + tenant isolation + new token auth).
- Migration 0073: 5 new tables (RLS via app_enable_tenant_rls) + SECURITY DEFINER app_coach_device_by_token (search_path pinned, EXECUTE only rental_app). No existing table touched, no rewrite/lock risk. OWNER: apply 0073 by hand on the events DB (after 0072) BEFORE the deploy goes live. Platform DB: nothing.
- Mobile app (mobile/coach-app) is a separate Expo project, not part of the web deploy.

## Checks I ran
- core vitest payroll.test.ts: 18 passed. db vitest services/payroll.test.ts: 15 passed (local DB 54329).
- Not repeated (main session reported green): tsc core/db/web/mobile, lint:migrations, check:policies, next build, e2e-payroll 37 checks x2, expo-doctor.
- Read in full: migration, services/payroll.ts, actions/payroll.ts, coach-app.ts + both routes, export route, native.ts, clock-card.tsx, mobile App.tsx/clock.ts/store.ts/config.ts/app.json, permission/settings diffs.

## Findings
| ID | Sev | Where | Scenario |
|---|---|---|---|
| QM-CP-01 | Medium | services/payroll.ts recordClockEvent (l.130-) | The clock path never calls assertNotLocked. A phone event with `at` up to 48 h old (or a late-synced geofence queue) can open/close a shift whose workDate sits in an APPROVED, possibly already exported period. The shift stays 'open'/'closed' (not 'approved'), totals change after approval and export; reopen/approve audit no longer matches the CSV already sent to payroll. Manager edits are guarded, clock signals are not. Needs: refuse (outcome 'period_locked', logged) or file into the next open period; plus a test. |
| QM-CP-02 | Medium | recordClockEvent, regionId branch (~l.153) | An `enter` with `regionId` and NO fix is given a synthetic fix at the warehouse centre, so the server records "at the warehouse" with zero GPS evidence. Anyone holding a device token (or crafting the API call) can clock in from home with `{kind:'enter',regionId:<warehouse id>}`; the "Clock in switch always checks GPS" rule is only for switch_on. The OS vouching is a client claim. Also `fix.accuracy` is client-sent and widens the zone by up to 150 m. This is the documented "spoofing limit", but the no-fix case is cheaper than it needs to be. Decide: accept and flag these events in the timesheet (flag 'no_gps'), or require a fix. John to prove. |
| QM-CP-03 | Low-Med | portal-chrome.tsx pairing effect + registerCoachDevice | Pairing fires on every layout mount while `pairedSlug !== slug`. If the app rejects the `paired` message (e.g. origin mismatch on a test server) each page load revokes the previous token and mints a new one (device churn, audit spam). Also pairing a second phone of the same platform silently revokes the first (a coach with a personal and a work Android phone loses auto clock-in on one, with no notice on that phone beyond a later 401). Needs a once-per-session guard and a visible "this replaced your other phone" message. |
| QM-CP-04 | Low | flushQueue (mobile clock.ts) | 401 on a queued crossing is treated as consumed (queue.shift) without clearing the pairing; geofences keep running until the next fetchConfig. Minor. Events queued while the token was revoked are lost silently (by design?). |
| QM-CP-05 | Low | payroll-view.tsx l.136-137 | Export links are h-9 (36 px) tap targets, labels at 11 px; below the 44 px mobile minimum. Robert to confirm on 390 px. |
| QM-CP-06 | Low | export/route.ts | GET with a side effect (marks exportedAt, audit). Prefetch/link-preview could flip "exported". Acceptable if permission-gated; note only. |
| QM-CP-07 | Test gap | tests | No automated test for: clock event into a locked period (QM-CP-01), regionId-without-fix (QM-CP-02), /api/coach-app with a revoked device, a device of tenant A used on tenant B data, a member who left (function filters memberships.status='active'), a suspended tenant. e2e only checks "unknown token gets 401". John must exercise these. |
| QM-CP-08 | Info | deploy | The built APK points at live app.renthatch.org, which has no payroll, no /api/coach-app and no pairing bridge until this ships: the APK is inert/untestable on live. Do not hand the APK to coaches before merge + 0073 are live. Android does not restart a swiped-away app for geofence events (known). |
| QM-CP-09 | Info (guess) | api/coach-app/clock | No throttle on the bearer endpoint. Token is 256-bit so guessing is not realistic; abuse is by a legitimate coach (event spam writes time_clock_events rows). Low. |

No wrong-product/defaulted-irreversible issue: payroll is off until enabled; nav entry gated by payroll.manage; money/permission server actions all call requirePermission('payroll.manage') (checked each one); field actions call requireField (coach.portal + not read-only). CSV formula injection is neutralised (csvCell prefixes ' on = + - @ tab CR). Mobile WebView: onMessage requires same-origin and a token regex; other origins open outside the app; originWhitelist includes 'https://*' (nav is still filtered by onShouldStartLoadWithRequest; main-frame only on Android: John to look at iframes/redirects).

## Post-merge check list for live (owner, 5 min)
1. Owner applied 0073 by hand to the events DB before deploy (check `\dt time_*` and `payroll_*`, function app_coach_device_by_token exists).
2. Open app.renthatch.org/<ws>/payroll as owner: page loads, Settings tab shows Payroll OFF by default.
3. Open a coach portal on a phone: no Hours tab / no clock card while payroll is off.
4. Turn payroll on in a test workspace, add a map pin to a warehouse (Settings > Locations), sign in as a coach on the phone: clock card shows, Clock in away from the warehouse is refused with a clear message.
5. GET /api/coach-app/config without a token returns 401 JSON.
6. Install the APK, sign in, confirm the app pairs (Hours tab > phones list shows it) and asks for "Always" location.

## Tester instructions
Full prompts are returned in the QA Manager's reply and copied in files anna.md-style instructions below (see TESTER-PROMPTS.md in this folder).
