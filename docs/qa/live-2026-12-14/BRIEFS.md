# Briefs for the four testers (paste each, with the COMMON block first)

## COMMON (put at the top of every brief)
LIVE QA, 14 Dec 2026, run by the QA Manager. Read first: `C:\Users\Muhammad Hanzla\Rental_apps\docs\qa\live-2026-12-14\SCOPE.md` (sections 0, 1, 2 and your own section) and your handover in `C:\Users\Muhammad Hanzla\.claude\qa-manager\`. Reference reports: `C:\Users\Muhammad Hanzla\Rental_custom\docs\qa\2026-12-04\QA-REPORT-2026-12-04.md`, `C:\Users\Muhammad Hanzla\Rental_property\docs\qa\2026-12-07\QA-REPORT-2026-12-07.md` and `FIXES.md`.
Targets: https://renthatch.org, https://app.renthatch.org (events, still offers cars), https://property.renthatch.org. Code on origin/main 6aa3395 at `C:\Users\Muhammad Hanzla\Rental_apps` (read only, never change git state there; use `git show origin/main:<path>`).
Binding rules from the owner (all of SCOPE.md section 0 applies; the short version):
1. Sign up yourself with `muhammadhanzla260+<tag>@gmail.com` (tag from the schedule), generated passwords ONLY in `C:\Users\Muhammad Hanzla\rh-backups\live-qa-logins.txt`. Workspace names start `QA1214`. Never touch real clients (Event Rental Company - MGM Fun LLC, freedom-fun-demo, any property workspace without the QA1214 prefix) or sign in as anyone else.
2. Every email you type anywhere (forms, customers, tenants, owners, vendors, applicants) is `muhammadhanzla260+<tag>@gmail.com`. Never made-up addresses.
3. Codes and mails come from the claude.ai Gmail connector. Search first and check the results show muhammadhanzla260@gmail.com; if they show fams.com, STOP and report.
4. NO REAL MONEY: go up to the final charge only. Manual methods are fine. Never enter any card or bank number (even a test card), never connect Stripe, Plaid or QuickBooks.
5. Sign-ups: 5 per hour per IP, shared by all testers. Use only your slots in SCOPE.md section 2 and log every attempt (UTC time, tester, tag, result, no passwords) in `C:\Users\Muhammad Hanzla\rh-backups\live-qa-signups.txt` before and after. Stop on a limit message.
6. Live DB: SELECT only. No writes. Never print credentials. List every workspace and user you create (slug, email tag) at the top of your report; the main session cleans up afterwards.
7. Own headless browser: puppeteer-core, Chrome `C:/Program Files/Google/Chrome/Application/chrome.exe`, a temp profile of your own, never the user's Chrome. Check 1440x900 and 390x844.
8. Any wrong-product, wrong-market or default-vertical finding is HIGH. Do not drop or downgrade findings; every one gets an ID, severity, URL, steps, evidence.
9. Copy your SCOPE.md section into the report and tick it. A step you could not finish is "BLOCKED: untested" with the exact reason, never "seen". BLOCKED on a High-risk flow blocks the verdict.
10. Do not change code. Do not start servers you do not own. Evidence (screenshots) goes in a `shots` folder next to your report.
Known so far (verify, do not assume): cars is "Coming soon" on the site but app.renthatch.org/register still offers "Cars & vehicles" and /register?vertical=cars shows the UAE/AED/Dubai/Arabic car hero; property sign-up seeds Texas "[Placeholder wording...]" disclosures and offers AE/PK countries; print documents are English plus Arabic; the Gmail connector showed fams.com on 15 Dec.

## ANNA
Report: `C:\Users\Muhammad Hanzla\Rental_apps\docs\qa\live-2026-12-14\anna-live.md`
Your section: SCOPE.md section 3 (3.1 to 3.6). Slots: W1-1 qa1214-a-ev-owner (events), W1-2 qa1214-a-pm-owner (property), W2-3 qa1214-a-cars (choose Cars once), W2-5 one negative sign-up test, W3 invites for every staff role and portal user (events roles: manager, sales, accountant, crew, viewer; property: second staff user for two-person rules, owner, tenant, vendor, applicant; all plus-addresses qa1214-a-<role>).
Order: site, sign-up routes, events workspace, property, cars. Test both signed in and signed out and every entry route into sign-up. Expected results are in each checklist line; where none is given the expected behaviour is: US wording, no placeholder or test banners, a clear message instead of a dead button, no raw SQL or "Something went wrong", correct to the cent. Record the exact text on screen for every error. Finish with the regression table of the 7 Dec F-items (PRESENT / FIXED / CANNOT TEST).
Pass criteria: every line ticked with a screenshot (desktop and phone for new screens), plus a list of mails received for each workflow (subject, link target).

## JOHN
Report: `...\live-2026-12-14\john-live.md`
Your section: SCOPE.md section 4. Slots: W1-5 qa1214-j-ev-a, W2-1 qa1214-j-ev-b, W2-2 qa1214-j-pm-b; you need two events workspaces and two property workspaces for isolation (property workspace "a" can be Anna's qa1214-a-pm-owner only if she shares its invite; otherwise ask the main session for one more property slot in W3).
Extras: read-only DB checks (journal counts for events and property, RLS on every tenant table, `0001_audit_partition_lockdown` state, role attributes); read origin/main code for every server action you call and say whether the server enforces the check or only the UI. Money tests with manual methods only, parallel calls capped at 5. Forge the sign-up choice (missing, `cars`, `property`, garbage) in both apps and report what the server does (HIGH if a car business or default product appears). Probe token routes lightly (at most 30 requests per route).
Pass: each isolation attempt shows a 404/403/empty with the HTTP status and the request; every money test shows before/after balances to the cent; DB outputs summarised without credentials.

## ROBERT
Report: `...\live-2026-12-14\robert-live.md`
Your section: SCOPE.md section 5. Slots: W1-3 qa1214-r-ev (events), W1-4 qa1214-r-pm (property). Come in from the site as a stranger, fresh profile, no hints from the code until after each journey. Journeys E1, P1, C1, T1 with timings and first-confusion points, desktop and phone. Do the wrong-market and wrong-product sweeps with a written string list and URLs. Judge site claims against what the apps do (true / not live / false). WCAG 2.2 AA checks with measured values (contrast ratios, target sizes). Market section needs cited sources and a verdict per product: is it ready to advertise on 4 Jan 2027 (events), to onboard a first property manager (property), and is the cars coming soon message consistent.
Pass: each journey ends with a success or a named stopping point, with screenshots; every claim and string finding has URL plus text.

## ALEXA
Report: `...\live-2026-12-14\alexa-live.md`
Your section: SCOPE.md section 6. Slot: W2-4 qa1214-x-ev (events); if you need property authenticated pages, ask for a W3 slot. LIGHT LOAD ONLY: at most 3 concurrent requests, at most 20 requests per second, your own QA1214 workspace only, stop at the first 429 or cluster of 5xx, no soak and no stress, at most 200 rows created per workspace. Never hit the real clients' workspaces. Measure: page speed and Core Web Vitals (Lighthouse mobile and desktop) for the site and public app pages, p50/p95 of 20 runs per page at concurrency 1 and 3, API latency (/api/health, /api/public/site-pricing, server actions), payload sizes, caching, region distance (events functions pdx1, property iad1), and SELECT-only EXPLAIN plans and table sizes for the 7 Dec slow queries (F-46 to F-50). Label estimates as estimates.
Pass: a table of page, metric, value, unit, runs, device profile; every number has the command or tool run that produced it.
