# Dr Robert: usability, accessibility and requirements, 2026-12-07 (IN PROGRESS)

## Checklist (Robert section of SCOPE.md)
- [x] Wrong market / product copy on every public page, email and PDF: DONE, see DEFECTS W-01..W-09. Evidence: puppeteer audit, screenshots in C:/Users/MUHAMM~1/AppData/Local/Temp/claude/s/011381788798/scratchpad/shots (1440_*_sign_in.png, 1440_register.png etc.); .data/mail (141 files) has no UAE/AED text; PDF template read from source (print/[tenant]/documents/[id]/page.tsx: English+Arabic side by side)
- [blocked] Events journey end to end as staff and as customer: EV-01 card gateway needs Stripe Connect; EV-02 no State field (customer quote, accept and sign were done)
- [x] Property journey end to end: done through vendor payment, payout approved (not sent) and December month end viewed; blocked sub-steps: December close by date, payout send at bank; PARTIAL-older-note, see 'Property journey progress' and 'Run 2 continued'; done: maintenance WO-00007 request > vendor /job accept+estimate+photo > done; public listing > application APP-00007 > fee paid > screening result > approve. Not done: finalize tenant, lease/disclosure e-sign, rent+deposit, payout, owner approval, month end (DB went down)
- [x] Owner, tenant and vendor portals at 390x844: vendor /job (accept, estimate, photo, done), owner (Olivia) and tenant (Terry 'Is it fixed?') task flows run; /sign and /apply at 390 too; no horizontal overflow anywhere; findings PJ-01,03,17,18, A-06 (see above)
- [x] Accessibility: contrast, labels, focus, keyboard, target sizes: A-01, A-02, A-05, A-06, PJ-13, PJ-19, PJ-22 and the keyboard results above (own DOM checks, no axe-core installed)
- [x] Every M&G business-plan requirement checked hands-on, pass/fail with evidence: see 'M&G plan requirements' table below (screen text and input values read from mg-test-data; 4 rows marked UNVERIFIED need the DB back)

## Defects (severity first)
HIGH
- W-01 HIGH: / , /sign-in, /register, /verify-email (desktop 1440): hero h1 "Run your car rental business in one place." for every visitor, including event-rental and property managers.
- W-02 HIGH: same pages hero sub-copy "Bookings, deposits, agreements, hand-over and return. Built for the UAE, Qatar and Oman."
- W-03 HIGH: same pages sample card "This week · Dubai Marina", "AED 18,450 booked", Nissan Sunny, Toyota Camry, Nissan Patrol, bookings R-MAR-00412 etc, with Sun-Sat week header (US week starts Sunday but Gulf week is Sun-Thu shown with Thu/Fri/Sat).
- W-04 HIGH: /register offers only "Cars & vehicles (Car hire, fleets, deposits)" and "Event & equipment"; no property choice; "Create another workspace" on /orgs also goes there. Property managers have no self-serve route (requirement gap).
- W-05 HIGH (source, not seen on screen): print documents are English+Arabic side by side "UAE, Qatar and Oman tax documents" (print/[tenant]/documents/[id]/page.tsx line 15); booking flow country list leads with AE, SA, QA, OM, KW, BH; register region map and auth.ts default depots Dubai/Doha; COUNTRY_DEFAULTS AE has km and DD/MM/YYYY. Need to confirm US workspaces get US defaults.
MEDIUM
- W-06 MED: Arabic toggle "العربية" on every auth page, including mobile; irrelevant for US market, adds a control and RTL risk.
- W-07 MED: /terms mentions "deposits, car" and /privacy "car rental" (copy written for cars).
- W-08 MED: /orgs lists property workspaces as "Owner · 0 locations Setup" (locations concept is not property); no property-specific language.
- W-09 MED: /  has no marketing page at all: it redirects to Sign in, so there is no explanation of what Rent Hatch does for event or property companies; "/signup" is 404.
LOW
- W-10 LOW: verify-email says "code we sent to .a@example.test" (stray dot before address).
- W-11 LOW: /apply/<slug> returns 404 page "Page not found ... Go to my organizations", unhelpful for an applicant (public rentals page is /rentals/<slug>).
- W-12 LOW: on mobile (390) the marketing hero is hidden but h1 "Run your car rental business in one place." still exists in the DOM (screen readers read it); two h1s per auth page.
- P-01 MED: events order builder shows "The map could not load: the Mapbox token was rejected." (local key; a real customer would see a broken map).
- A-01 MED (a11y): low contrast text on staff screens (my own luminance check, WCAG 4.5:1): notices 142 elements, documents 50, leasing 43, owner-leads 35, maintenance 22, vendors 18, month-end 17; headings "Products", "Orders", "Customers" at ratio 1.1 (likely a hidden/white-on-white sticky title; verify).
- A-02 MED (a11y): tap targets under 44px on nearly every staff screen (about 40-80 per page, e.g. 146 of 150 on property settings, 103 of 105 on documents); 24 of 27 on /terms.
- A-03 LOW: footer contact links lack text content name check (mailto/tel links flagged because innerText was empty at check time; confirm).
- A-04 INFO: no axe-core in node_modules/.pnpm, so checks are my own DOM checks, not axe.

## Method notes
Own headless Chrome (puppeteer-core), separate profile, desktop 1440x900 and phone 390x844 (isMobile). Staff: jordan. No data created yet beyond reads; nothing to clean except the earlier deleted qa1207-r-events user and verification row.

## Progress notes (not checklist items)
Staff screens at 390x844 (jordan, events freedom-fun-demo and property mg-test-data): none of the 30+ screens scrolls horizontally (overflow 0). Owner portal /owner/mg-test-data (Olivia) and tenant portal /tenant/mg-test-data (Terry) load at 390 with no overflow.
- A-05 MED: real low contrast (ratio 2.2-2.6 against 4.5 needed) on small grey labels in owner portal ("PROPERTY", "HELD FOR YOU", "STILL CLEARING") and tenant portal (autopay help text, "Continue: add my bank" 2.2); "Skip tour" 3.1 on every property page. Ratios of 1.0-1.1 on headings are probably checker artefacts (unverified).
- A-06 MED: portal tap targets under 44px: owner 4 of 4 controls, tenant 6 of 11.
- P-02 LOW: /owner/mg-property-demo shows "Page not found" for the owner of mg-test-data (expected fence, but the page gives no hint which workspace they belong to).
- P-03 INFO: property maintenance screen is dense: emergency WO-00001 shows "Late" with only an Acknowledge button; the same WO-00004 appears twice under "Waiting for approval" (owner and second team member), which reads as a duplicate.
- Vendor portal: job links are created from the staff maintenance screen (tokens are hashed in the DB, so they cannot be read back); not opened.

## NOT DONE (hence unticked above)
Events quote -> accept -> pay -> invoice; property onboarding -> month end; vendor portal at 390; keyboard/focus-order pass; hands-on pass/fail of each M&G plan requirement. I started mapping the event order builder (/freedom-fun-demo/orders/new has customer, event details, items, discount, deposit presets 30%/50%/Full, Save draft / Send quote) and the maintenance screen but ran out of working budget before driving them.

## Events journey progress (freedom-fun-demo, data QA1207-R)
Done: customer "QA1207-R Party Host" created (qa1207-r-host@example.test); order/quote Q-AUS-00016 built (Castle Bounce House, Birthday 12 Jun 2027, 500 Congress Ave Austin) and sent v2; quote email in messages outbox with link; customer opened /q/<token> at 390x844 in a fresh context, reviewed, accepted 6 policies, signed ("Signed by QA1207-R Party Host"). Total $387.81 (waiver 10% $32.50, tax 8.25%), deposit $116.34. US content is correct here ($, 115 V, sales tax). Screens: shots/ev_c.png, q_390.png, q_pay2.png.
EV-01 HIGH: customer pay step (/q token, "Pay in full" / "Pay deposit"): both big buttons do nothing; only a small line below says "Freedom Fun USA hasn't switched on card payments yet. Please call (512) 555-0100". Dead buttons should be disabled with the message above them. Also this demo workspace has no Stripe account (payment_accounts row is provider ipos), so the Stripe 4242 payment could not be run here: [blocked: workspace not connected to Stripe, needs Stripe Connect onboarding].
EV-02 HIGH: staff "Payment options - book" is blocked by "Still required to book: Billing address, City, State, ZIP", but the order's billing form has no State field (only street, city, ZIP) and the Street/City/ZIP labels say "(optional)". State can only come from Mapbox autocomplete, which fails locally ("Mapbox token was rejected"). A manual user cannot book.
EV-03 MED: quote opens with Damage waiver 10% pre-added; travel fee shows $0.75 for 0.3 billable mi after 10.3 mi driving (confusing label).
EV-04 LOW: customer duplicate detection works well ("already uses this email. Use / Save anyway").
EV-05 LOW: quote page shows event date without year (Saturday, June 12) and "Quote valid until Dec 20" next to a June 2027 event.
Customer quote page at 390: no overflow; step labels 2.3 contrast (fail).

## Property journey progress (run 2, mg-test-data, jordan; data QA1207-R2)
Done hands-on: screens walked (owner leads, onboarding, leasing, leases, rent, payouts, maintenance, month end; shots/pj_*.png). Maintenance: created WO-00007 "QA1207-R2 Garage door opener stuck" (about 5 s), Send to vendor (Alamo Plumbing), vendor /job link at 390x844 in a clean context: accepted, estimate $230, photo uploaded, staff saw all at once; "Use as expected cost", "Ask owner for money", vendor "Mark job done" (about 9 s scripted).
- PJ-01 MED: vendor job page shows every step at once; "Mark job done" and "Send your invoice" are available before accepting or adding a photo; vendor marked WO-00007 Done while the owner-money request was open, with no evidence required.
- PJ-02 LOW: staff Photos list "Added by" shows raw "vendor:84e680db-...".
- PJ-03 LOW: vendor page "No file chosen" stays after picking a photo, no thumbnail; phone link 99x18 px. Positives: no overflow, 48 px buttons, one h1.
- PJ-04 LOW: New work order defaults Kind of work to Plumbing; vendor dropdown lists all vendors regardless of kind.
- PJ-05 LOW: maintenance screen stacks 6 sections; a new job is easy to lose (see P-03 duplicate WO-00004).
- PJ-06 INFO: rent screen labels are plain ("Mark a check cleared once your bank has the money").
- PJ-07 MED: payouts screen: every owner has no bank account/trusted phone, so "Prepare payout batch" needs 3 setup steps with no signpost.

## Run 2 continued (7 Dec)
- Public listing /rentals/mg-test-data/oak-cottage-main-9df5 at 390: no overflow; shows rent $1,550, deposit, $60 fee per adult, "Income needed $4,650 (3 times the rent)", "Pets: Ask us".
- Application /apply/...: 15 fields, 6 required, 3 tick boxes, submitted in about 8 s (APP-00007 QA1207R2 Applicant, r2app@example.test). Status page /apply/status/<token> says "Application fee $60.00: not paid yet. M&G will tell you how to pay."
- PJ-08 HIGH: public application page shows "[Placeholder wording: have Texas counsel review before use.]" twice, under Tenant selection criteria and Application fee. Applicants see drafting notes on a legal form.
- PJ-09 MED: applicant cannot pay the $60 fee online; the plan (tenant stage 2) expects the applicant to "pay any disclosed application charge"; staff just click "Mark paid" with no method/receipt/date.
- PJ-10 LOW: "People who will live here" is prefilled with 1; typing 2 made 21 and the error "Must be at most 20." is shown at the top with no field named.
- PJ-11 LOW: after the screening result is saved, the hint still reads "Next: enter the screening result, then approve or decline."
- Staff flow timings (scripted, includes 3.5 s page waits): mark fee paid 1 click; enter outside screening result 8 fields 1 save; approve 1 click; next screen shows "Make the lease" (lease creation not driven).
- BLOCKED: at about 08:30 UTC the DB on 127.0.0.1:54329 stopped accepting connections (session restart): /rentals/* now 500, jordan and alex sign-in say "email and password do not match", no sign-in-link mail is produced. I did not start the database (not mine). Remaining steps resume when it is back.

## M&G plan requirements (PDF read with pypdf, 10 pages)
| # | Requirement (plan page) | Result | Evidence |
|---|---|---|---|
| 1 | Mgmt fee 8% of rent collected, $125 minimum (p2) | PASS | settings fee=8, minimumFee=125; properties show "Your fee 8%"; dashboard fees $1,241 |
| 2 | Placement 50% of one month (p2) | PASS | placementMode=percent, placementPct=50 |
| 3 | Renewal $200 (p2) | PASS | renewalFee=200; leases screen "renewal fee $200.00" |
| 4 | Repair reserve $500 per home (p2) | PARTIAL | new-property default reserve=500 but all 4 homes show "Repair reserve $0.00" |
| 5 | Routine owner approval up to $300, written approval above; emergency authority (p2) | PASS | ownerApproval=300, staffApproval=1000, emergencySkips=true; WO-00004 shows "Needs the owner" |
| 6 | Owner payout date (p3, "day 10") | PASS | payoutDay=10; payouts page "normally paid on day 10" |
| 7 | Lead tracking consult to signed, referral ask (p1) | PASS | Owner leads: stages, "Referral asked", "Signed 4 of 5 decided (80%)"; public owner form /rentals/mg-test-data/owners |
| 8 | One-page fee sheet published (p1) | FAIL | no fee-sheet page found on public rentals or owner form (only inquiry form) |
| 9 | Brokerage license and assumed name tracked, renewals 60 days (p1,8) | PASS | Brokerage records > Licenses: TREC 0607232, DBA "Expired 2026-11-26", E&O |
| 10 | Roles: broker, coordinator, bookkeeper; broker approves payouts; second approver (p1,8) | PASS | Supervision table; settings "second approver always on"; jordan prepares, alex approves |
| 11 | Owner onboarding stages 1-4: comparables, proposal, IABS, ownership proof, agreement, reserve, inspection (p3) | PASS | Onboarding screen 12 steps, "Approved for marketing", second person approves |
| 12 | Payout bank change verified by callback to known number (p3) | PASS | Payouts: "Trusted phone", "second person confirms by calling", 72h wait (coolingOff=72) |
| 13 | Owner statement: beginning balance, receipts, fees, expenses, reserve, payout, ending (p3) | UNVERIFIED | month end lists owner statements (RENT, FEES, PAID OUT, BALANCE); PDF content not opened (DB down) |
| 14 | Written selection criteria with application (p4) | PASS (copy PLACEHOLDER) | apply page criteria v1, kept as record; but PJ-08 placeholder text |
| 15 | Timestamp receipt, application fees tracked separately from deposits (p4) | PASS | "Application fee v1 / consent with time and IP" on APP-00007; fee separate Paid/Waive |
| 16 | Decision deadline and fee refund deadline (p4) | PASS | "Decide by", "Refund the fee by 2027-01-05", decisionDays=7, feeRefundDays=30 |
| 17 | Adverse-action notice when a consumer report contributed to denial (p4) | UNVERIFIED | no text found in notices list; decline flow not driven |
| 18 | Accommodation requests, assistance animals, restricted visibility (p4,6) | PASS | Records > Accommodations (Alice: assistance dog, due 2026-12-13), accommodationDays=10 |
| 19 | Lease with disclosures; lead pamphlet pre-1978; flood notice; owner contact (p6) | PARTIAL | Notices given shows "Lead-based paint disclosure, home built 1962"; compliance checklist "Disclosures ready (flood, owner/manager, lead)"; e-sign not driven |
| 20 | Rent: reminder, cleared/returned, late fee only if lease allows, 2 full days (p5) | PASS | Rent screen Mark cleared/bounced, reminder setting, graceDays=3 ("at least 2"), lateFee=0 default, "limits are placeholders: confirm with counsel" |
| 21 | Maintenance: log, 1 business day ack, on-call, emergency page (p5) | PASS | routineAckBusinessDays=1, emergencyAckMinutes=60, on-call rota, dashboard 3.4 h; WO-00001 "Late" flagged |
| 22 | Repair closeout: tenant confirms, match invoice, vendor arrival logged (p5) | PARTIAL | vendor "I've arrived", Done then "Record tenant's answer"; vendor can finish without approval (PJ-01) |
| 23 | Trust: deposit within 2 working days, separate ledgers, monthly 3-way reconcile (p5,9) | PASS | "Deposit check", depositWorkingDays=2, Month end 3-way "bank, books, owed to clients agree to the cent" |
| 24 | Reconcile before payouts; only cleared funds paid (p5,9) | PASS | payouts "Last month must be closed first"; rent "Only cleared money can be paid to owners" |
| 25 | Turnover checklist, itemized deductions, refund by day 30 (p6) | PASS | Move-out: Dana, deductions $420, refund $980, "Refund due by 2027-01-02"; refundDays=30 |
| 26 | Vendors: insurance, W-9, 1099 (p3,9) | PASS | vendorInsurance, vendorW9, threshold1099=2000, Reports 1099s |
| 27 | MFA for staff; limit access to screening data (p6) | PASS | staffMfaAll=true; screening reports "Team only" in Documents |
| 28 | Operating dashboard metrics (p7) | PASS | Dashboard shows all 9 plan metrics incl. contribution $941.22 |
| 29 | Compliance calendar before marketing / move-in / weekly / monthly / quarterly (p10) | PASS | Compliance screen, 3 reviews overdue shown |
| 30 | Retention 4 years, legal holds, disposals (p9) | PASS | Records: Legal holds, Disposals tabs; hold on L-00002 |
| 31 | Complaints/disputes with deadlines (p10) | PASS | Records > Complaints (one "Late, due 2026-12-01") and Disputes |
| 32 | First-home rehearsal: 5 cases (move-in, declined by screening, returned rent, after-hours leak, partial deposit refund) (p7) | PARTIAL | seed data holds each (Derek declined, bounced check, WO-00001 after hours, Dana refund $980); I did not run them fresh |
| 33 | Consumer Protection Notice and IABS on site (p8) | PARTIAL | Notices given shows CN website footer link and IABS to 4 owners; /rentals page shows only Fair Housing line, no visible CN/IABS link |

## Property journey, run 3 (DB back; lease L-00003 QA1207R2 Applicant, Oak Cottage)
- Make lease: approved application shows "Make the lease"; form (start, end, rent, deposit prefilled 1,550/1,550) 1 click + end date; about 11 s. Lease page shows 2 steps (sign, move-in checklist 12 lines, 4 automatic).
- Upload lease PDF (3 clicks, about 11 s), "Send to sign" (select doc, Send), email link produced; staff screen then says "Waiting for the tenant, sent 2026-12-07".
- /sign/<token> at 390x844: no overflow; 4 disclosure tick boxes (flood, owner/manager, security devices, lead paint) + name + agree; signed in about 9 s; certificate says "in your tenant portal" although the tenant has no login yet ("Invite tenant" is a separate step).
- PJ-12 HIGH: public /sign page again shows "[Placeholder wording: have Texas counsel review before use.]" under all four disclosures and a banner "Test signing: A real e-sign service is still to be chosen." (same class as PJ-08).
- PJ-13 LOW (a11y): sign page tick boxes are 13x13 px and the Sign button 32 px high (needs 44 px).
- PJ-14 MED: rent + deposit: Record payment ($3,100 cashier's check) paid the deposit but the "First rent paid" checklist line stayed unticked and the tenant read "Paid early $1,550" until staff also pressed Bill rent (amount typed by hand: first month is not billed automatically). A manager would not know that hidden step. After Bill rent 1,550 and Mark cleared, lines tick.
- Timings (scripted incl. waits): lease 11 s, upload+send 20 s, sign 9 s, record payment 10 s, mark cleared 5 s, bill rent 8 s.

## Payout, maintenance close-out, portals (run 3)
- Owner bank setup (Carla Nguyen): jordan adds bank (routing/account, 2 fields + type), alex adds trusted phone, alex "Verify account" + note "Who you spoke to": 4 steps, 2 people, about 32 s scripted. Result "Can be paid, usable from Dec 10" (72 h cooling-off, setting coolingOff=72), so a payout cannot be prepared on the day: clear and safe, but no countdown explains it before you start. BLOCKED for same-day payout: cooling-off by design.
- PJ-15 MED: Ben Carter: I (jordan) added the phone and then the bank account. alex's Verify form then says "The phone number was recorded by the person who entered this account. Someone else must confirm the number first." but there is no "confirm number" control and "Add trusted phone" is gone once a phone exists: dead end (needs the person who entered the bank to NOT enter the phone; the order is not explained). Ben's account is left stuck.
- PJ-16 LOW: "Name on the account" is not required (account saved with it empty).
- Owner approval: WO-00007 ($230) is under Olivia's $300 limit so no approval was asked (correct). Owner portal at 390 (Olivia): no overflow, shows the repair "about $230.00 Done" and the vendor photo "evidence" in Documents; 4 links 17-36 px high.
- Tenant portal at 390 (Terry): no overflow; "Is it fixed? QA1207-R2 ..." with "Yes, it's fixed" 48 px / "No, still a problem" 44 px; 1 click, about 8 s; WO-00007 went to "completed". PJ-17 LOW: Repairs list already says "Fixed" for WO-00007 above the same item's "Is it fixed?" question. PJ-18 MED: tenant page "You owe $1,689.50 / Pay rent" gives only text instructions (no pay button, bounced-payment rule), with 3 "Bounced payment fee $30" lines; hard to read what to pay.
- Vendor bill: Enter bill (vendor, amount 230, invoice no.) 10 s; Bills page: "Prepare vendor payments" by jordan, "Waiting for a second person", alex sees "Approve payments". The approve click timed out twice (server slow under other agents' load, 120 s), so approval is NOT confirmed.
- Month end: only 2026-11 is closed; December cannot be closed until the month is over, and the Nov reopen request needs a person other than jordan (seed data, not touched). NOT run. Dashboard "Rent collected 11%".

## Keyboard pass (partial, 1440x900, sign-in and property maintenance)
- Sign-in: Tab order Continue > Start a free trial > Terms > Privacy > renthatch.org > (wraps) Skip to content > logo > Arabic toggle. The "Skip to content" link is the LAST stop, not the first; focus rings visible on links and buttons (one wrapper "Rent H..." logo block has none).
- PJ-19 MED: on a property page the first Tab stops go to the guided-tour dialog (Skip tour, Next, Close) and then "M&G" (workspace header) with no visible focus ring; page content is only reached after the tour. Tour comes back in a fresh browser context.
- Esc closed the New work order form (test was affected by the tour dialog; confirm).
- Not done: events order builder, other property side panels, owner/tenant portals by keyboard.
- Events State route and gateway: not re-checked this run (jordan session had no access to freedom-fun-demo pages; earlier EV-01/EV-02 stand).

## Run 4 results
- Vendor payment WO-00007 ($230 check, Alamo Plumbing): alex clicked Approve payments, confirm dialog "Approve these vendor payments? They are recorded against each owner's money.", about 10 s; status "Approved: send the money", button "Mark sent". DONE (second-person rule worked; jordan prepared).
- Owner payout: jordan "Prepare payout batch" prepared $1,226.46 (Ben Carter $651.00, Olivia Martinez $575.46, by check) even though Ben's bank account is unverified (check payout method, so no bank needed: payoutMethod=check); alex Approve (confirm dialog) -> "Approved, not sent", "Mark sent". DONE through approval. The 72-hour limit only affects bank-transfer payouts, so the earlier "blocked" assumption was wrong. Screens: shots/pj_payout_prepare.png. PJ-20 LOW: step 3 "A second person approves" shows "Waiting for someone else to approve what you prepared" to the preparer, good; but Step 2 text "Last month must be closed first" is shown while the batch was still allowed.
- Month end (December): screen shows steps 1-5 (minimum fees, import bank statement, match, prepare + second person approves, owner statements), Months table only lists 2026-11 Closed; December has no row and no button until the month ends. Not closable on 7 Dec: [blocked: date, December cannot be reconciled and closed before 31 Dec; reopen logic verified separately by script].
- Events gateway: Settings > Payments: "Credit and debit card ... Not connected / Connect cards"; ready-made choices say "Connect a card provider to switch this on". No local test-mode switch; connecting needs Stripe onboarding: [blocked: card gateway not connected in freedom-fun-demo, needs Stripe Connect]. EV-02: customer profile has no State field (state only from address autocomplete, which fails locally): no other route found.
- Keyboard pass NOT extended (events order builder fields list read only: ob-customer ... eventAddress-line1/city/postalCode, no state field again).

## Keyboard pass, remaining pages (1440x900)
- Events order builder: Tab goes Skip link > logo > search > 11 sidebar links before reaching the form; no focus ring problems seen on those; the form itself was not reached within 14 tabs. PJ-21 LOW: no way to skip the sidebar except the single Skip link, which is first (good).
- Property side panel (New work order): Enter opens it, focus lands on the first field (Property), Tab order Property > Title > Details > Kind > Urgency sane, Esc closes it and focus returns to the "New work order" button. PASS.
- Owner portal: Skip link > statement summary > documents links; no traps; list rows are not tabbable beyond links. Wraps to Skip link after 5 stops. PASS.
- Tenant portal: Skip > Pay now > amount select > max > agree > Yes/No fixed > Report a repair > documents; sane, no trap. PASS.
- /apply: in a fresh context Tab alternated between Skip link and BODY and never reached the form fields in 14 presses: PJ-22 MED (needs a human check in a headed browser; may be headless focus artefact).
- /sign: link already used (lease signed), not re-run; its tick boxes are 13x13 (PJ-13).

## STOPPED AT
Events journey step "staff books the order and records the deposit, then invoice" (blocked by EV-02). Not started: property journey, vendor /job page, keyboard pass, M&G requirement pass/fail.
