# Anna Martin QA report: coach payroll (feat/coach-payroll), 22 Dec 2026
Fixture coach-qa-efc242 (torn down; verified 0 users, 0 devices left). Screenshots: docs/qa/prs/coach-payroll/shots/anna/
Server note: sign-in/all requests share one IP bucket; three testers triggered 429 for ~10 min (environment, not product).

## Findings
| ID | Sev | Area | Summary |
|---|---|---|---|
| AM-01 | Medium | Settings | Overtime rate field cannot be typed with a decimal (1.75 -> 175, "1.5" -> 15 -> "too big"). payroll-view.tsx l.511 num() re-formats each keystroke and drops the dot. Only paste works. |
| AM-02 | Medium | Settings | Raw validation text shown to owner: "Too small: expected number to be >=50", "Too big: expected number to be <=2000", ">=4", "<=3". Blank/abc radius or max shift gives the same. Not plain language, no field name. |
| AM-03 | Medium | QM-CP-01 confirmed | Device-API event with `at` 40 h old into an APPROVED (and already exported) period created shifts there: approved period went 7h/$140 + 5h to 39h, shift CSV changed, two overlapping 16 h shifts (17:01-09:01 twice) for Sam. Manager edits refuse overlap; the clock path does not. |
| AM-04 | Medium | QM-CP-02 confirmed | `{kind:'enter',regionId:<warehouse>}` with no fix, from anywhere, = "Clocked in automatically at Austin" (no flag). |
| AM-05 | Medium | Payroll OFF while on the clock | Shift stays open; coach loses Hours tab and card (no way to clock out), device clock returns payroll_off and cannot close it. When payroll is re-enabled it auto-closes at the limit (16 h) flagged. |
| AM-06 | Low-Med | Late events | A backdated enter (e.g. 30 h old) opens a shift that closeOverdue auto-closes at 16 h immediately, so the following (queued) exit is "not_open"; result 16 h paid-time shift instead of 1 h. Flagged auto_closed. |
| AM-07 | Low | Pay rates | Rate 0 saves silently ("Pay saved"), no "Missing rate" and no warning. 1000001 gives "Enter a rate and the date it starts" (misleading, cap not stated). Blank/abc: no message at all. |
| AM-08 | Low | Clock card | After one successful clock-in via double click, red banner "You are already clocked in." shows over the On the clock state (second click's refusal). |
| AM-09 | Low | Tap targets | Export CSV buttons, Approve, Reopen, Save pay (tablet) 36 px; Remove phone 32 px; Remove phone has no confirmation. (QM-CP-05 confirmed.) |
| AM-10 | Low | 360 px layout | Period header: next-period chevron wraps under the title; "39h 00m" tile wraps to two lines. |
| AM-11 | Low | CSV | Shifts CSV "Clock out" column has time only (17:01 -> 09:01 next day ambiguous). Export GET marks period "exported" (QM-CP-06 confirmed). |
| AM-12 | Low | Config API | /api/coach-app/config reports clockedIn for a 20 h-old shift (closeOverdue only runs on clock events and portal reads). |
| AM-13 | Info | Weak GPS | Boundary: accuracy exactly 500 m clocks in; 501 = weak GPS message. Negative accuracy accepted. A client can widen the zone by up to 150 m (documented). |

## Coverage
1 Setup/settings: tested; persisted after reload; radius 49/2001/blank/abc refused (AM-02); 50 and 2000 saved. Locations "Payroll clock-in zone" field (area tab, geofenceRadiusM): 50 saved; rest of sweep BLOCKED: untested (location page timeouts, then rate limit).
2a Clock in: pass (away refusal with miles, denied msg, weak GPS, double click = 1 shift; AM-08). 2b out away flagged, none open: pass. 2c enter/exit/event day/no event/both clockOut modes/both manualClockOut/auto off+always: pass. Closeout done via DB row, not through the coach checklist UI (BLOCKED: untested through UI). 2d max shift: pass (auto_closed, 16 h). 2e: 3 h old ok, 50 h too_late, future clamped, garbage 400 plain; at without offset 400.
3 Hours tab: period nav, totals, flags, est. pay, Remove phone (token 401, no confirm): pass. Est. pay hidden when showPayToCoach off: not tested.
4 Roles: owner/admin see; manager/sales 404 page and export 404; manager with payroll.manage sees and exports: pass. Coach /payroll redirects to coach portal, export 404. Read-only support session: BLOCKED: untested.
5 Timesheets: reason<3, end<start, future, >24 h, overlap all refused with plain messages; emoji/quotes/html note saved and shown as text; edit flag shown. Delete/add shift, edit open shift, coach-side edit flag wording: not tested (BLOCKED: untested).
6 Rates: hourly/daily set; effective date, raise does not change earlier period; hand calc 45 h + 5 h week at $20: 40x20 + 5x30 + 5x20 = $1,050.00 (screen $1,050.00), daily 2 days x $150 = $300.00 (screen $300.00): pass. Overtime exempt, per_event, salary, 25.005 rounding: not verified (BLOCKED: untested; 25.005 saved, stored value not inspected).
7 Approve/reopen: current period approve disabled; approve locks; edit/add/delete hidden, rate into locked period refused with locked message; reopen reason needs 3+ chars (button disabled); double approve in two tabs: second gets "This pay period is already approved."; QM-CP-01 = AM-03.
8 CSV: summary and shifts correct, filename fixed, names =1+1 and @SUM(A1) prefixed with '; quotes/newline note: not in an approved period so not seen in export (BLOCKED: untested). Unapproved export: 400 "Unknown pay period".
9 Entry routes: signed-out redirects to sign-in with next and returns: pass. Owner on /coach/slug/hours goes to dashboard. Payroll off: AM-05. No-pin workspace and two warehouses with different radius: BLOCKED: untested.
10 Mobile 360/390/412/768: no horizontal scroll on any payroll/coach screen; small targets AM-09; bottom bar 48 px, nothing clipped in screenshots. Soft keyboard over reason field cannot be emulated headless: BLOCKED: untested.

## Cleanup
Teardown run for coach-qa-efc242 (ok). Extra QA users created by SQL (admin/manager/sales) removed with it (0 users with the suffix). Two coach-qa-* tenants remain (coach-qa-fdc360, coach-qa-03a693): I accidentally ran fixture setup twice, my first output was lost, so fdc360 may be mine or another tester's; not deleted for safety.
