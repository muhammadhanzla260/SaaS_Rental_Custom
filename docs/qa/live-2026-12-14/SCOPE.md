# Live QA 14 Dec 2026: required scope (QA Manager)

Targets: https://renthatch.org (site), https://app.renthatch.org (events app, still carries the car business type), https://property.renthatch.org (property app).
Code reference: origin/main @ 6aa3395 (PRs #17 three-apps, #18 site v7, #19 events auth styles). Deployed commit is not exposed by any endpoint: confirm what is live by behaviour (see "Deploy checks").
Reports go in this folder: anna-live.md, john-live.md, robert-live.md, alexa-live.md. Copy your section below into your report and tick it. Every item ends [x] with evidence (screenshot path, HTTP status, query output) or **BLOCKED: untested** with the exact reason. BLOCKED on a High-risk flow blocks the verdict.

## 0. Binding rules (owner's, for this run)
1. Accounts: sign up on live yourself with `muhammadhanzla260+<tag>@gmail.com`, tag `qa1214-<tester>-<role>` (qa1214-ev-owner, qa1214-pm-owner, qa1214-cars ...). Generated passwords go ONLY in `C:\Users\Muhammad Hanzla\rh-backups\live-qa-logins.txt` (append: tag, app, date; never in reports, logs or screenshots). Workspace names start with `QA1214`. Never touch real clients (Event Rental Company - MGM Fun LLC, freedom-fun-demo, any property workspace not prefixed QA1214, e.g. a Mark and Greg workspace) or their data. Never sign in as anyone else. Never read `~/rh-backups/prod-test-logins.txt`.
2. Every form submission and every test customer/tenant/owner/vendor/applicant/invitee email is `muhammadhanzla260+<tag>@gmail.com`. Never `.test`, `.example` or made-up addresses (live sends real mail and bounces hurt the sender).
3. Email codes and workflow emails are read through the claude.ai Gmail connector (mcp__claude_ai_Gmail__*). Before relying on it, search and confirm results show muhammadhanzla260@gmail.com. If they show fams.com, STOP and report. (QA Manager check at 15 Dec: it still shows muhammad.hanzla@fams.com.)
4. NO REAL MONEY. Go up to the final charge on every payment screen. Manual methods (cash, check, Zelle, Venmo, Cash App, ACH manual) are fine. Never submit a card or bank number (not even a Stripe test card: live is a live account), never connect Stripe, Plaid or QuickBooks. For connect buttons, verify only that the redirect goes to the provider and then go back.
5. Sign-up is limited to 5 per hour per IP and all testers share one IP. Follow the schedule in section 2 and the shared ledger `C:\Users\Muhammad Hanzla\rh-backups\live-qa-signups.txt` (one line per attempt: UTC time, tester, tag, result; no passwords). Failed attempts count: do deliberate negative sign-up tests only in your assigned slot.
6. Live DB: SELECT only, credentials via Rental_apps / rh-backups notes (never print them). No writes. Cleanup is done by the main session at the end, with a backup. List every workspace and user you created in your report (slug, email tag) so cleanup is exact.
7. Own headless browser: puppeteer-core with Chrome at `C:/Program Files/Google/Chrome/Application/chrome.exe`, own temp profile. Never the user's Chrome profile. Desktop 1440x900 and phone 390x844 for every screen.
8. Alexa: light load only (see her section). No stress tests.
9. Any wrong-product, wrong-market or default-vertical finding is HIGH (lesson AM-02). Nothing is dropped silently: every finding gets an ID `<A|J|R|X>L-nn`, severity, URL, steps, evidence.
10. Never send mail or messages to real people. Tenants/owners/vendors in your data are your own plus-addresses.
11. Test every entry route into a flow (links from the site, redirects, emails), signed in and signed out, including "create another workspace" and resume-after-verify.

## 1. Deployed-state facts (read from code and curl, 15 Dec)
- Site: Astro on LiteSpeed, v7 revamp is live (/events/pricing 301 to /pricing?for=events). Pages in sitemap: /, /about, /agents, /blog (2 posts), /careers, /cars, /changelog, /contact, /demo, /events, /events/features, /events/how-it-works, /features, /help (+ /help/<slug>), /integrations, /legal/{acceptable-use,cookies,dpa,privacy,terms}, /pricing, /property, /quiz, /security, /404.
- Events app: /sign-in, /register, /verify-email, /reset-password, /onboarding, /orgs, /<slug>/..., public /q/<token>, /book/<slug>, /coach/<slug>, /invite/<token>, /print/..., /terms, /privacy, /console (platform admin only).
- Property app: /sign-in, /register (email, code, workspace: name, URL, country, time zone), /<slug>/{dashboard,properties,leases,leasing,rent,payouts,month-end,maintenance,vendors,bills,compliance,connections,documents,import,inspections,move-out,notices,onboarding,owner-leads,records,reports,settings}; public /rentals/<slug>[/<listing>|/owners], /apply/<slug>/<listing>, /apply/status/<token>, /sign/<token>, /job/<token>, /owner-invite/<token>, /tenant-invite/<token>, /owner/<slug>, /tenant/<slug>[/pay/<id>], /plaid/oauth, /terms, /privacy.
- Own session cookie per app (`rh-property` prefix): an events login must not open property and the reverse. Two separate databases.
- Observed on live 15 Dec (curl): app.renthatch.org/register offers three choices: "Event & equipment", "Cars & vehicles (Car hire, fleets, deposits)" and a "Property management, early access" link. /register?vertical=cars shows "Run your car rental business... Built for the UAE, Qatar and Oman", AED, Dubai Marina, Arabic toggle. property.renthatch.org/register has an Arabic toggle.
- Cars on the site (/cars) says "Coming soon". The product still lets a visitor create a car business. This is the main conflict to test.

## 2. Sign-up schedule (5 per hour per IP, shared)
Window = 60 minutes from the first sign-up of that window; use the ledger, start a new window only when the oldest of the five is over 60 minutes old. Keep one spare per window for a retry.
| Window | Slot | Tester | Tag | App |
|---|---|---|---|---|
| W1 (start T0) | 1 | Anna | qa1214-a-ev-owner | events |
| W1 | 2 | Anna | qa1214-a-pm-owner | property |
| W1 | 3 | Robert | qa1214-r-ev | events (first-time user journey) |
| W1 | 4 | Robert | qa1214-r-pm | property |
| W1 | 5 | John | qa1214-j-ev-a | events (tenant A) |
| W2 (T0+65 min) | 1 | John | qa1214-j-ev-b | events (tenant B, for isolation) |
| W2 | 2 | John | qa1214-j-pm-b | property (isolation) |
| W2 | 3 | Anna | qa1214-a-cars | events app, choose Cars (what does a prospect get? one attempt only) |
| W2 | 4 | Alexa | qa1214-x-ev | events (her own workspace for page speed) |
| W2 | 5 | spare | | retry or one deliberate negative test (Anna: wrong code, bad email, duplicate slug) |
| W3 (T0+130 min) | 1-5 | spare | | Anna's role/permission invites are not sign-ups through /register, but accepting an invite creates an account: do those in W3 (staff roles: manager, sales, crew, accountant, viewer on events; staff and portal users on property) and note whether invite accept counts against the limit. Alexa second workspace (property) if needed. |
Rule: if the limit is hit, stop, write the time of the 429/limit message in the ledger and wait. Do not use another IP or a VPN.
Hard dependency: every slot needs the emailed code, so nothing starts until the Gmail connector is confirmed on muhammadhanzla260@gmail.com (rule 3). Fallback only if the owner approves it in writing: SELECT the code from the live auth verification table (as was done 4 Dec).

## 3. Anna: functional (every page, button and option)
Do the site and sign-up first, then events, then property, then cars.
### 3.1 Marketing site https://renthatch.org
- [ ] Every page in the sitemap loads (desktop and phone), no console errors, no broken images/video, no 404s from internal links (crawl all links once, list any 4xx/5xx)
- [ ] Header menu: every item and dropdown, per front (events, cars, property, neutral first visit), cookie `rh_vertical` behaviour: a first visit shows a neutral menu; the chosen front persists; no default business
- [ ] Footer links, legal pages (/legal/*), cookie banner (accept, reject, settings), "Pause animations" toggle
- [ ] Home, /events, /events/features, /events/how-it-works, /features, /integrations, /agents, /security, /customers, /about, /careers, /changelog, /blog and both posts, /help and every help article
- [ ] /pricing: every plan, monthly/yearly toggle, vertical switch (?for=events, cars, property), numbers match /api/public/site-pricing, every plan button goes to the right app and right sign-up (events vs property), cars plans say coming soon
- [ ] /events/pricing redirects (301) to /pricing?for=events; old links
- [ ] /property page: every section and button, goes to property.renthatch.org (sign-up and sign-in), copy is US (no UAE/Arabic/AED)
- [ ] /cars: says coming soon on every cars page, any waitlist/notify form works with a +qa1214 address and confirms; no button creates a car business; menu cars entries
- [ ] /quiz: every question path, every result, each result button lands on the right app; the quiz asks the business first
- [ ] /demo and /contact forms: submit once each (QA1214 prefix, plus-address); validation messages; confirmation; check the mail arrives where expected
- [ ] Sign in / Start / Create account buttons on every page: destination per front (events and cars -> app, property -> property app)
- [ ] 404 page, www and http variants, trailing slashes, /sitemap, /robots.txt
### 3.2 Events app: sign-up and sign-in (app.renthatch.org)
- [ ] /sign-in desktop layout (PR #19: desktop split layout, not the phone layout), phone layout, wrong password, empty fields, reset password flow end to end (code or link by mail), Arabic toggle (should a US product show it? record), theme
- [ ] /register entry routes: from the site (events front, neutral, cars front), direct, `?vertical=events`, `?vertical=cars`, none, "Create account" from sign-in, "Create another workspace" when signed in, /sign-up redirect, resume after closing the tab at each step
- [ ] The business choice: required, nothing preselected, server refuses a missing choice (try submitting without it and with a forged value if you can without breaking rules), "Property management" link goes to the property app
- [ ] Password rules, terms checkbox, honeypot field untouched, code step (right, wrong, expired, resend, too many tries), business step (name, URL slug taken/invalid, country, time zone, currency)
- [ ] Cars choice (slot W2-3 only): what screens does a prospect get (hero, onboarding, workspace)? Compare with "coming soon". Record every UAE/Qatar/Oman/AED/Arabic/Dubai/Lahore string
- [ ] Onboarding wizard for events: every step, back/forward, skip, finish; errors marked on the field
### 3.3 Events workspace (as owner of QA1214 workspace; every nav item)
- [ ] Home/Actions/Approvals/Calendar: every tile, link, filter, empty state
- [ ] Customers: create, edit, duplicate (case, spaces, phone formats; F-41), invalid data, search, delete/archive
- [ ] Catalog and Products: create, variants, pricing, images (good image, text file renamed .png, 9 MB image: F-62), archive, archived product addable to new orders?
- [ ] Inventory: stock, units (same label + serial twice, F-65), status changes, availability calendar
- [ ] Order builder (/orders/new): every field, address lookup with Mapbox (F-17 token message, F-19 State field when lookup fails), delivery/travel fee label, damage waiver pre-added (F-20), tax, discounts
- [ ] Quote: send (mail arrives, content, links), customer view /q/<token> signed out on phone and desktop: view, sign, "Request changes" (F-63), decline, expired, cancelled link, wrong token, calendar.ics, print, booking page
- [ ] Quote pay buttons: "Pay deposit"/"Pay in full" when card payments are off or on (F-18): clear message and an alternative? STOP at the card form; never enter a card
- [ ] Manual payments: Zelle, Check, Cash, Venmo, Cash App, ACH manual, QuickBooks payment (offered without QuickBooks? AM-09): record, partial, full, overpay (to wallet?), $5,000 on a small order, two tabs paying the full balance (JG-27), void/delete payment
- [ ] Invoices: list, send, partial, full, void, print; cancelled + refunded order must not stay "Outstanding" (F-35)
- [ ] Cancel order, refunds (manual only), wallet credit, rain checks (issue already expired? F-39; redeem, double redeem, transfer F-40), gift cards (sell, redeem, partial, with deposit, balance display, report)
- [ ] Settings: workspace, locations/tax, team (invite each role, change role, remove), payments (every preset, add/edit/rename/reorder/remove method, validation), messaging (automations, every template, preview, send test to plus-address), accounting (QuickBooks: Connect button only goes to Intuit, do not log in), activity log, cars settings page presence
- [ ] Crew and Coach portal (/crew, /coach/<slug>, orders, account): invite a crew member (plus-address), phone layout, collect payment screen up to the charge
- [ ] Documents, Reports (every report, filter, CSV export, print), Print routes
- [ ] Roles: owner, admin, manager, sales, accountant, crew, viewer: each sees only what they should; direct URL to a forbidden page; accountant can cancel/credit? (JG-07)
- [ ] 2FA setup page /account/security (owner/admin policy), sign out, session after password reset, orgs picker with two workspaces
- [ ] Car pages inside an events workspace: /<slug>/fleet, /fleet/rates, /reservations, /settings/cars, /book/<slug>: must not exist or must say coming soon for an events workspace; same for a workspace that chose events
### 3.4 Property app staff (qa1214-a-pm-owner)
- [ ] Sign-up on property.renthatch.org: email, code, workspace form (country list, time zone, URL), Arabic toggle, wording, entry routes (site /property, pricing, events app link), sign-in, reset password
- [ ] First screens: dashboard, product tour (Skip tour; reopen), empty states, nav items
- [ ] Properties and units: add property, add units, edit, duplicate code (raw SQL error? F-38), import page (/import: CSV template, upload good and bad file)
- [ ] Owners: owner leads (inquiry -> consultation -> proposal -> signed order, skipping stages F-37), owner onboarding (/onboarding, /onboarding/<id>), invite owner (plus-address), owner bank + trusted phone (F-25, F-53, F-56), no real bank number: stop at the field
- [ ] Listings and leasing: create listing, public /rentals/<slug> and /rentals/<slug>/<listing> and /owners (fee sheet F-33, Consumer Protection Notice + IABS F-34), application at /apply/<slug>/<listing> (every field; "People who will live here" F-31; placeholder wording F-29), /apply/status/<token>, application detail (screening, approve, finalize tenant, F-32), $60 fee (F-30: manual "Mark paid", online option)
- [ ] Leases: create, overlapping lease on one unit (F-38), activate, e-sign /sign/<token> (wrong first name F-36, disclosures wording and "test signing" banner F-51, tick boxes size), signed document download, move-in checklist, inspections (+compare)
- [ ] Rent: bill rent (first month auto F-52), pay manually (cash/check/money order), overpay ($0.01 over F-42), returned payment (bogus return code F-43), fees, deposits (/rent/deposits: 2-working-day check, refund before cleared F-38), online rent (/rent/online) up to the card/bank form, never submit
- [ ] Tenant portal /tenant/<slug> and /tenant/<slug>/pay/<id> (invite via mail, plus-address): balance, "You owe" with Pay button (F-07, F-54), documents, maintenance request, phone layout
- [ ] Owner portal /owner/<slug>: statements, documents, bank setup, phone layout; owner-invite link flow
- [ ] Maintenance: new work order (default kind F-28), vendor list by kind, assign vendor (plus-address), approvals (two-person), vendor page /job/<token>: steps in order, photo upload display (F-24, F-27), invoice, mark done; staff photo "Added by" (F-26)
- [ ] Vendors, Bills, Payouts (prepare batch, two-person approval, wording F-58), Month-end (close, reopen with reason + second person), Reports (every report, CSV, PDF, 1099), Compliance, Connections (Plaid, Stripe: stop at provider), Documents, Notices, Records, Move-out, Settings (every setting, team invite, roles)
- [ ] Two-person rules: with a single-person workspace, how does the product tell the owner it needs a second person? (record the exact message)
- [ ] Portal users get 404 on staff pages; staff cannot open another workspace
### 3.5 Cars (coming soon) everywhere
- [ ] Site /cars, nav/footer entries, pricing cars plans, quiz result for cars, demo, help articles on cars, blog: all say coming soon, none promise a live product or UAE-only market
- [ ] Events app /register and /sign-in: any cars wording or option; property app: none
- [ ] Console-free checks: /book/<any-slug> for a non-existent workspace, /<qa-slug>/fleet in an events workspace
### 3.6 Regression of 7 Dec FIXES that can apply to live
F-01, F-10, F-11, F-12, F-13, F-16, F-17, F-18, F-19, F-20, F-35, F-39, F-40, F-41, F-60, F-62, F-63, F-65 (events/shared) and, because property is now live, every property item F-06, F-07, F-14, F-15, F-24 to F-34, F-36 to F-38, F-42, F-43, F-52 to F-54, F-56 to F-59, F-61, F-64. For each: PRESENT / FIXED / CANNOT TEST (reason) with evidence.

## 4. John: security, tenant isolation, money, data integrity
- [ ] Deploy checks: sign-in page structure proves PR #19; /api/health both apps; response headers (CSP, HSTS, frame, referrer, permissions), cookies (HttpOnly, Secure, SameSite, prefix `rh-property` vs events), cache headers on authenticated pages, no source maps
- [ ] DB (SELECT only): events journal count and last `when` (0071 expected: /api/public/site-pricing answers), property journal vs the 36 files in packages/verticals/property/migrations plus platform baseline; `0001_audit_partition_lockdown` applied? (can `rental_app` read audit_log partitions); RLS enabled on every tenant table in both DBs (list tables without RLS); roles (no superuser, no bypassrls). Print no credentials.
- [ ] Tenant isolation with two events workspaces (A, B) and two property workspaces (a, b): change `[tenant]` slug in URLs, ids of orders/customers/invoices/files/quotes/work orders/leases from the other tenant, file URLs `/api/files/<tenantId>/<fileId>` and `/api/kyc`, server actions called with the other tenant's ids (replay with captured payloads), exports (CSV, PDF) cannot return other tenants
- [ ] Cross-app: events session cookie against property and the reverse; same email registered in both apps; platform console `/console` as a normal user (404/redirect), `/console/*` APIs
- [ ] Auth: sign-up throttle (observe, do not exceed beyond the ledger), sign-in rate limit, code brute force (6-digit, tries limit), reset-password token reuse/expiry, enumeration (sign-in and register with existing vs new email give same message?), session after password change, 2FA enforcement for owner/admin, honeypot
- [ ] Role matrix (events): owner, admin, manager, sales, accountant, crew, viewer vs server actions (not only hidden buttons): cancel, refund, credit, payment record, settings, team, payments settings, QuickBooks. Property roles likewise
- [ ] Public tokens: /q, /sign, /job, /apply/status, /owner-invite, /tenant-invite, /invite, /coach: wrong, expired, reused token, token from other tenant, enumeration, rate limit (F-23, light probes only: at most 30 requests per route), cancelled quote actions (JG-23)
- [ ] Webhooks: /api/webhooks/<provider> unsigned and bad signature rejected (F-21: POST /api/webhooks/test returns 500?), /api/property/webhooks/<provider>/<tenant>, /api/webhooks/stripe/connect, /api/quickbooks/callback and /api/stripe/connect/callback with forged state (state key fallback "x", JG-11). Never send anything that could record money
- [ ] Money (manual methods only, in QA1214 workspaces): events payments to the cent after partial, overpay, refund, cancel, wallet, gift card, rain check; parallel requests (same order paid twice from two tabs or two scripted calls of at most 5 in parallel), idempotency, invoice vs ledger vs report agree (F-35, JG-05, JG-06). Property: rent payment, return, fee, deposit, payout, owner statement, month close/reopen, two-person rules, trust ledger sums, overpay, refund races F-02/F-03 only by reading code and a 2-parallel probe with manual methods
- [ ] Input handling: XSS in names/notes/addresses on staff pages, public pages, emails, PDFs; file upload type/size/content check (product image, vendor photo, documents, KYC); CSV injection in exports; raw SQL errors shown to users (F-38) on live; open redirects (`next=`), host header
- [ ] PII: TIN/bank numbers never in HTML, CSV, mail (property); 1099 export content
- [ ] Wrong-product enforcement on the server: forge the sign-up choice (missing, `cars`, `property`, garbage) with the page's server action, in both apps; with `cars` does the events app create a car business? (HIGH)
- [ ] Email: SPF/DKIM/DMARC of the sending domain (DNS lookups), headers of the mails received, links in mails point to the right app and https
- [ ] Dependencies: `pnpm audit --prod` on origin/main (F-09), secrets in client bundles (grep built JS for keys), `robots.txt`/`sitemap`/`.well-known` on each host
- [ ] F-items to re-test: F-02, F-03, F-21, F-22, F-23, F-35, F-36, F-38, F-41, F-42, F-43, F-61, F-62, F-63, F-64 (read code on main + live where manual methods allow)

## 5. Dr Robert: first-time users, copy, accessibility, product judgement
Use fresh browser profiles. Walk as a person who has never seen Rent Hatch, from the site.
- [ ] Journey E1 (event rental owner): site home -> events pages -> pricing -> start free trial -> register -> code -> business -> onboarding -> first product -> first customer -> first quote sent to a plus-address -> customer view -> record a manual payment. Time each step; first point of confusion; can they do it without help; anything "ask your Rent Hatch admin" / technical words (SMTP, webhook, API key, ACH unexplained)
- [ ] Journey P1 (property manager): site /property -> property.renthatch.org register -> workspace -> first property, unit, owner, tenant, lease -> list a home -> receive an application -> bill and record rent. What does an empty account tell them to do next? Is the 2-person rule explained?
- [ ] Journey C1 (car rental owner): site /cars and everything on the way: does every touchpoint say coming soon consistently; is there a way to be told when it launches; can they still start a car business by accident (HIGH)
- [ ] Journey T1 (tenant/applicant/owner/vendor/customer): each public link or portal, signed out, on a phone, from the email they would receive: understandable, one next step, no placeholder wording ("[Placeholder wording: have Texas counsel review before use.]", "Test signing"), no technical words
- [ ] Wrong-market wording sweep (US workspace): AED, UAE, Qatar, Oman, Gulf, Dubai, Lahore, Arabic toggle, VAT, TRN, colour/petrol, ISO dates on: site, both apps' auth pages, onboarding, print documents (F-10), terms/privacy (F-12), emails, property country list (AE/PK offered with Texas wording)
- [ ] Wrong-product sweep: every entry route (site menus, pricing buttons, quiz, /register with and without ?vertical, "Create another workspace") shows the right product and never preselects one
- [ ] Copy and consistency between site, pricing, apps (plan names, limits, prices, "30 days free, no card needed" true?), site claims vs what the app does (features, integrations list: Stripe, QuickBooks, Zelle/Venmo/Cash App, Twilio/Quo, own mail, Plaid): mark each claim true / not live / false. Cars "coming soon" vs sign-up choice
- [ ] Accessibility WCAG 2.2 AA on site and both apps (sign-in, sign-up, a workspace screen, each public/portal page): keyboard order, visible focus, skip link first (F-55), contrast (F-15), tap targets 44 px (F-06, F-16), labels, error text with fields (3.3.1), zoom 200 percent, reduced motion toggle, screen-reader names on the menu, video captions/transcripts
- [ ] Phone 390x844 layouts of each page, no sideways scroll
- [ ] Market judgement: for each product, who is the buyer, is the live offer credible against the competitors you can see, prices, what is missing before the 4 Jan 2027 event-rental ads, and for property what a first manager lacks (Texas wording, fee sheet, payouts setup). Cite sources for market claims
- [ ] F-items to re-test: F-01, F-08, F-10 to F-13, F-15, F-16, F-18, F-20, F-29, F-30, F-33, F-34, F-51, F-55, F-59, F-60

## 6. Alexa: speed and low-concurrency latency (no stress)
Limits: at most 3 concurrent requests, at most 20 requests per second overall, authenticated only in your own QA1214 workspace, never the real clients; stop at the first 429 or 5xx cluster. Data volume you create is capped at about 200 rows per workspace (use forms, CSV import in property /import, or UI) because live cleanup is by hand.
- [ ] Site: every page in the sitemap: TTFB, LCP, CLS, INP/TBT, total bytes, requests, image/video weight, caching headers, compression, mobile (Lighthouse mobile preset, 4x CPU, slow 4G) and desktop; the largest pages (/pricing ~200 KB html, /features, /cars) and videos (do they autoplay on mobile, lazy load?)
- [ ] App pages (events): sign-in, register, verify, onboarding, then workspace home, orders list, order builder, quote public page /q/<token>, inventory (F-49), calendar, customers, reports; cold vs warm, p50 and p95 over 20 runs each at 1 then 3 concurrency
- [ ] App pages (property): sign-in, register, dashboard, properties, leases, rent, maintenance (F-47), move-out (F-46), reports, rentals public page, apply page, sign page, tenant and owner portals: same measures. With about 200 rows only
- [ ] API latency: /api/health (both apps), /api/public/site-pricing (cache headers, called by the site pricing page on every visit?), server action timings from the browser network log for the common actions (create customer, send quote, record payment, create lease)
- [ ] Region and DB distance: Vercel functions at pdx1 (events) and iad1 (property) and edge bom1; measure TTFB from your location for static vs dynamic routes, compare to the DB round trip you can infer from /api/health with HEALTH_TOKEN absent (do not guess the token)
- [ ] Queries (SELECT only on the live DB, EXPLAIN without ANALYZE on writes' read paths): ledger/balance lookups and list pages from the 7 Dec report (F-46 to F-50) at current live table sizes: row counts of the biggest tables, missing indexes (payments tenant_id+received_at, AC-03), `ledger_balances` plan; migration 0103-style rewrites not needed (not live)
- [ ] Client side: JS bundle sizes per route, hydration errors in console (F-44 /customers), images unoptimised, fonts, third-party scripts (Stripe, Plaid, analytics) loading on pages that do not need them
- [ ] Mail speed: time from sign-up submit to code mail arriving (Gmail connector timestamps), from quote send to mail, from tenant invite to mail
- [ ] Rate limits as a performance feature: the 60/min write limit vs webhooks (AC-02) read from code only; no probing of production limits
- [ ] Report numbers with units, sample size, time of day, your location and connection, and the 7 Dec local baseline where one exists
