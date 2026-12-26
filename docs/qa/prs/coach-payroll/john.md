# John Gonzalez: coach payroll, security / isolation / money integrity

Branch feat/coach-payroll (uncommitted), local only. Date 22 Dec 2026. Two throwaway fixtures (A, B) plus users `qa-john-*@example.test`; all deleted (see Cleanup). Probe scripts were kept outside the repo. No code, git or env changed.

## Verdict
**Do not merge as is.** Tenant isolation, authorization and the device-token API are solid (nothing broke). Two money findings are High and not on the manager's list: an approved period is not frozen against pay-rate changes, and salaried people with no shift are dropped from the totals and the CSV. QM-CP-01 and QM-CP-02 are both proved.

## Automated checks
| Check | Result |
|---|---|
| `pnpm run check:policies` (packages/db) | pass: 88 tables, all with RLS and policy |
| `pnpm run lint:migrations` | pass: 73 migrations, journal in order |
| Journal entry 0073 | idx 73, `when` 1797998400000 is greater than 0072's 1797912119673 |
| `pnpm audit --prod` (root) | 11 (2 critical, 3 high, 6 moderate): cross-spawn, vite, ws, esbuild, astro, css-what, semver. Lockfile and package.json are unchanged by this feature, so all pre-existing, not from payroll |
| `npm audit --omit=dev` (mobile/coach-app) | 13 (2 moderate, 11 high), all expo build tooling (@expo/config-plugins, plist, minimatch). Report only, none ships in the app |
| Unit tests / tsc | not re-run (the QA Manager ran them). My own hand calculations are below |

## Findings

### JG-01 High, money: an approved period can still change, and the CSV is recomputed live
`services/payroll.ts` `setPayRate` l.508 and `deletePayRate` l.521 only call `assertNotLocked` on the rate's own `effectiveFrom`. A rate dated before the approved period (normal: "from 1 Dec") can be deleted or added while the period is locked. `exportPayroll` recomputes from live data and does not read the stored `payroll_periods.totals`.
- Scenario: period 15-21 Dec approved at 16 h x $20 = $320.00, stored totals `totalCents 32000`. Owner deletes the rate dated 2026-12-01 (accepted: "deleted OK (period is approved!)"). Export now shows Pay type empty, Total pay 0.00, Missing rate yes. Owner then adds a rate of $99 dated 12-02 (accepted). Export now shows 3168.00 for the same "approved" period. Stored totals still say 32000.
- Proof: service probe on fixture B (`svc.mts`), real CSV output captured.
- Fix direction: export approved periods from `payroll_periods.totals` (and shifts) rather than live; and refuse any rate change that would alter a locked period (check every approved period at or after the date, not only the date itself).

### JG-02 High, money: a salaried person with no shift or event gets no pay row
`computePayroll` (core/payroll.ts l.192) builds `ids` from shifts, events and the `people` argument. `payrollOverview`, `approvePeriod` and `exportPayroll` pass `people = undefined`. The salary is added only inside the per-person loop.
- Scenario: coach with a $4,000.00 salary rate who has no logged shift in the period. Approve 8-14 Dec: stored totals `[]`. Summary CSV has only the header row, so the salary is never exported or shown. Pay is only produced when he happens to have a shift or event.
- Proof: service probe on B. Output: `salary person, no shifts, approved totals: []` and a header-only CSV.
- Fix direction: pass every member who has a rate (or is current coach/crew) as `people`; add a test.

### JG-03 Medium, money (proves QM-CP-01): clock events land in an approved, locked period
`recordClockEvent` never calls `assertNotLocked`. Proved on a weekly (Tuesday) period 15-21 Dec approved today (22 Dec): a device event with `at` = now - 30 h opened and later closed a shift with `work_date` 2026-12-21, inside the approved period. Shift status `closed` (not `approved`), so it is outside the lock. The summary CSV for the period went from 16 h / $320 (stored approved totals) to 32 h / $640 while stored totals stayed 16 h. Needs a period that ended yesterday, which a weekly period always has on its first day after, and `at` can be up to 48 h old.
- Fix direction: in `recordClockEvent` resolve the work date first and, if the period is approved, return `period_locked` (logged) or tell the manager to add the shift.

### JG-04 Medium, security (proves QM-CP-02): geofence "enter" with no fix clocks in from anywhere and writes fake GPS
`POST /api/coach-app/clock {"kind":"enter","regionId":"<warehouse id>"}` with no fix, from this script on another network, returned `clocked_in`. The server stores `start_lat/lng` = the warehouse centre, `start_distance_m` 0, `start_accuracy_m` = the zone radius (150), `flags []`, `start_source geofence`, `scheduled true`. The manager sees what looks like a perfect GPS check. On an event day nothing else is needed. A random or another tenant's regionId gives `no_location` (safe).
- Needs: a device token (the coach's own phone token). So a dishonest coach with the token (it is delivered to the page JS at pairing) can clock in from home.
- Fix direction: when the fix is synthesised, store null lat/lng and add a flag such as `no_gps`; or require a real fix for auto clock-in.

### JG-05 Medium, integrity: approve racing a manager "add shift"
`approvePeriod` computes totals, then inserts the period, then marks closed shifts approved. `addShift` checks the lock before the other transaction commits. Run in parallel (`Promise.allSettled`): both succeeded; the new 5 h shift got status `approved` but the period's stored totals are `[]`. Same root as JG-03: no per-tenant lock across approve, edit, add and clock.
- Fix direction: take `pg_advisory_xact_lock` per tenant (or `SELECT ... FOR UPDATE` on a period row) in approve, edit, add, delete and the clock path.

### JG-06 Low-Med, security: client-chosen accuracy widens the zone
`nearestWarehouse` adds `min(accuracy, 150)` to the zone. Sent `switch_on` 290 m from the warehouse with `accuracy:150` and radius 150: accepted ("Clocked in at Austin"). With `accuracy:0` at 400 m it was refused. So a lying client always gets radius + 150 m, and the manager sees only the stored accuracy number, with no flag. Negative accuracy only makes it stricter (harmless). Weak GPS above 500 m is refused (checked, 1e9 gives `weak_gps`).
- What a dishonest coach can claim: any time up to 48 h back (accepted), any position within radius + 150 m, or no position at all via JG-04. What the manager sees: the shift with the source and the events trail; no "unverified" marker.

### JG-07 Low, robustness / info leak (unproven): 409 path returns the raw exception text
`api/coach-app/clock/route.ts` l.31-33 returns `e.message` with status 409 for any thrown error. A non-OrgError (database error) carries the Drizzle `Failed query: ... params: ...` text. A likely trigger is `fix.accuracy` above about 2.1e9 (value goes into an `integer` column; 1e9 passed, I did not get to prove 1e10 because the shared edge limiter blocked me). Also the phone app drops any 4xx/409 from its queue, so the crossing is lost. Same for web: `accuracy` has no upper bound in `toFix`.
- Evidence of the same class that I did prove: an export with malformed dates (`2026-13-45`) passes the regex and throws a `DrizzleQueryError` (route returns an empty 500).
- Fix direction: clamp accuracy to 0..10000 in both entry points; map unknown errors to a generic message; return 5xx for non-OrgError so the app retries.

### JG-08 Low, integrity: `clockSwitchAction` trusts `source` from the client
A web session posting `source:'app'` records a `time_clock_events` row with `source = app` (proved). It muddies the audit trail (the manager thinks it came from the phone).

### JG-09 Low, security: device token never expires; no size limit on the API
`coach_devices` has no expiry; the token only dies on revoke or re-pair. `pairDeviceAction` returns the token into page JavaScript, so any XSS on the portal origin can mint and keep one for that coach for good (it is a bearer with no session). Also a 3 MB JSON body is parsed and answered 200 (no body limit on `/api/coach-app/clock`). Token entropy (256 bit), hash storage and length/format filter are fine.
- Fix direction: sliding expiry (for example 90 days since last seen), cap the body size, keep the token out of any page-reachable state after postMessage (already not stored; verified in `portal-chrome.tsx`).

### JG-10 Low: export route details
GET marks `exportedAt` and writes an audit row (QM-CP-06 confirmed by code; I did not test a prefetch). Date regex lets impossible dates through (500, see JG-07). With `requireApproval` off the range is arbitrary (1990-2099 accepted by code; not run, see "Not checked"). Content-Disposition uses fixed values (safe).

### JG-11 Info, money rules to confirm with Mark (all by design, computed by hand)
- Hourly pay is rounded per shift to the cent: 50 one-minute shifts at $20/h pay $16.50, the exact figure is $16.67.
- Day rate pays the whole day for a 1-minute shift; salary pays the full amount for any period where the person has any shift or event, none otherwise (see JG-02).
- A rate of 25.005 is saved as 2501 cents (round half up on the float; fine).

### JG-12 Low, mobile app (by inspection, `mobile/coach-app`)
- `onShouldStartLoadWithRequest` sends every non-same-origin URL to `Linking.openURL`. On iOS that includes sub-frames, so an iframe or script on the portal could open arbitrary schemes (needs XSS). On Android only the main frame is filtered. `originWhitelist` contains `https://*`.
- `onMessage` is correctly limited to the app origin and a token regex; the `paired` message also checks `msg.origin`. Good.
- Token in SecureStore, AFTER_FIRST_UNLOCK: correct for a background geofence task. No secrets in `app.json` or `eas.json` (EAS project id is not secret). `EXPO_PUBLIC_APP_URL` is only an env at build time; `preview` and `production` in `eas.json` fix it to `https://app.renthatch.org`. There is no guard that `APP_URL` is `https`.
- Android `allowBackup`: not set in `app.json`, so Expo's default (true) applies (guess, not verified in a built manifest). SecureStore keys live in the Keystore and do not restore, so low risk. Consider `android.allowBackup: false`.
- Permissions requested are the needed set (fine, coarse, background, boot). `RECEIVE_BOOT_COMPLETED` is fine for geofence restore.
- QM-CP-04 confirmed by code: 401 on a queued crossing shifts it out; the 409 case also discards it.

### JG-13 Low, migration (by inspection)
- 0073 only adds tables, no lock risk; `app_enable_tenant_rls` on each; indexes are right (`time_shifts_one_open` partial unique held under 20 parallel events: 1 open shift). `end_source` CHECK includes `auto_limit`; every value the code writes is allowed.
- `user_id` FKs are `ON DELETE CASCADE`: deleting a user row deletes that person's wage history and shifts (approved periods keep only the jsonb totals). Consider `RESTRICT` or soft-delete for payroll data.
- No composite FK to `memberships`: the DB lets a rate or a shift exist for a user who is not a member (proved with a direct insert as `rental_app` in tenant A for tenant B's user). The app code checks membership, so this is defence in depth only.
- Not run: apply on a prod-shaped copy after 0072, schema snapshot drift.

## Verified, no defect (proof in brackets)
1. **RLS on the five new tables as `rental_app`** (tenant context A): SELECT, UPDATE, DELETE of B's rows: 0 rows each. INSERT with `tenant_id = B`: denied by policy on all five. No tenant context: 0 rows.
2. **`app_coach_device_by_token`**: revoked device, disabled member, suspended and closed tenant, 3-char and 65-char hash: 0 rows. EXECUTE: PUBLIC false, rental_app true. `SECURITY DEFINER`, `search_path=public`; `rental_app` has no CREATE on public (hijack not possible). An owner-role device row does come back from the SQL function, and `resolveCoachDevice` then drops it: API answers 401 (proved).
3. **Server actions, role matrix over HTTP** (owner, admin, manager, sales, coach, crew, other-tenant owner): settings, rate, delete rate, edit/add/delete shift, history, approve, reopen, revoke phone: owner and admin reach the logic; manager, sales, coach, crew get "Your role cannot do this"; other tenant gets 404. Field actions (pair, clock switch): owner, admin, manager refused "Hours are logged by coaches and crew"; coach works.
4. **Cross-tenant ids from A's owner in A's slug** (B's shift, rate, device, B coach userId): history empty, edit/delete "not found", delete rate "Rate not found", revoke "not paired", setRate/addShift for B user "not in this workspace". B's rows untouched afterwards (9 shifts, 3 devices).
5. **Coach cannot unpair another phone**: the crew's, the owner's and B's device ids all answered "not paired"; still active in the DB.
6. **Device API**: no/garbled/Basic Authorization 401; huge `X-App-Version` and `X-Location-Permission` stored truncated (40 and 20 chars); NaN, 1e999, lat 999, `at` without offset, unknown kind: 400 or "no_location" with no stack; `at` 50 h or 1970: `too_late`; `at` 9999: clamped to now.
7. **Concurrency**: 20 parallel enter/switch_on for one coach: 1 `clocked_in`, 9 `returned`, 10 `already_open`; exactly one open shift. Double approve in parallel: one wins, the other "already approved", one period row.
8. **CSV**: names, emails and notes starting `=`, `+`, `-`, `@`, tab, CR are neutralised with a leading `'`; quotes and newlines escaped; numeric `-5` and full-width `＝` pass (harmless). Midnight shows `00:05` (no 24:xx).
9. **Export route**: owner 409 before approval, manager, coach, sales and other-tenant owner: 404; bad dates 400/500.
10. **Money by hand (core)**: 40 h + 5 h in a week: 40 regular, 5 overtime, $950.00 (matches). Week split over two semimonthly periods: first period 30 h / $600, second 10 regular + 10 overtime = $500, total $1,100 (matches 40 x 20 + 10 x 30). Rounding half up at exact boundaries (450 s at 15-minute step: 15; 449 s: 0). Auto break 5 h with 30 min: 270 min.

## Not checked / BLOCKED: untested
- Read-only support (view) session: not created; code shows `assertWritable` and the export route returning 403 for `readOnly`.
- JG-07 (accuracy 1e10 returns SQL text): BLOCKED: untested. The edge limiter blocked all localhost traffic (see Notes).
- Export with `requireApproval` off and arbitrary range; export `exportedAt` via a prefetch.
- Approve racing edit and racing a clock event (only approve with add shift and double approve).
- WebView iframe, redirect, `intent:` behaviour on a real device; native app build.
- Migration on a prod-shaped copy, schema snapshot drift.
- Time zones and DST, per-event pay with partial periods, two warehouses.

## Notes for the team
- **The shared server's edge limiter blocked 127.0.0.1 for about 10 minutes** (`retry-after: 600`, even `/api/health`) after my burst of probes, including a few unauthenticated workspace-shaped requests. Anna and Dr Robert may have seen 429 around 14:40 to 15:00 local. The throttle is per IP, so one script can lock out the whole test team. Also relevant to production: coaches on the same warehouse Wi-Fi share one IP against the same limiter (limits are generous: 480 writes per minute per IP, so not likely to bite).
- The fixture helper left tenant settings as a JSON array after my own probe script (my script bug, not a product bug): fixtures only.

## Cleanup
Fixtures A and B deleted with `teardown`; my `qa-john-*@example.test` users (admin, manager, sales), their accounts and memberships removed. Verified: 0 tenants, 0 users, 0 shifts and 0 devices left for both fixtures. The shared database was not reset; migrations untouched.

## Top fixes before merge
1. JG-01: export approved periods from the approved snapshot and lock rate changes that reach into approved periods.
2. JG-02: include every salaried member in totals.
3. JG-03 and JG-05: one tenant-level lock and a lock check in the clock path.
4. JG-04: do not synthesise GPS; flag or require a real fix.
5. JG-07: clamp accuracy, generic errors, 5xx for retry.
