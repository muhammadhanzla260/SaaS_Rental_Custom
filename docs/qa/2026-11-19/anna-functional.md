# Rent Hatch car rental + event coexistence: functional QA (Anna Martin, 2026-11-19)

Status: PARTIAL (in progress; updated as testing continues). Evidence screenshots: scratchpad/anna/shots.
Test data prefix: "ANNA-QA" (customers) on marina-drive-demo; bookings R-MAR-00001..6 were created by this run (all far future except #3).

## Defects so far

### AM-01 Major: a booking can be created and confirmed with pick-up dates in the past
Steps: /marina-drive-demo/reservations/new, new customer, Economy, pick-up 2020-01-10, return 2020-01-12, Hold car, Confirm.
Expected: refused ("pick-up is in the past") or at least manager-only. Actual: R-MAR-00003 confirmed, invoice/terms locked. Evidence: DB cars.reservations pickup_at 2020-01-10, status confirmed; shots/b2-past_dates.png.

### AM-02 Major: return before pick-up, and absurd dates (year 3000), give a generic 500 "Something went wrong" instead of validation
Steps: counter booking, pick-up 2027-05-10, return 2027-05-08, Hold car. Actual: toast "Something went wrong on our side. Reference: BKGH-9T6E". Year 3000 return: reference 5E9F-AHFX. Same-day, same-time (zero length): reference PEUX-ET33. Expected: field validation message.
Also the quote panel keeps showing the stale previous quote ("Economy 3 days, Allowed, AED 297.00") while the dates are invalid (screenshot b2-return_before_pickup.png). Likely counter-booking.tsx quote effect: on error keeps old `quote`.

### AM-03 Minor: quote panel shows "Allowed" and Hold car enabled for a class with no car left on those dates
Luxury (1 car) already booked 10-13 Apr 2027; a new quote for 12-15 Apr says Allowed, "1 available now" label is not date aware. Only after clicking Hold does a toast say "No car left in this class for these dates." (refusal itself works, no double booking created; back-to-back handling not verified, see below).

### AM-04 Minor: driver age below 16 / non-numeric: quote is not refreshed (stale "Allowed" shown) and the error only appears as a toast after Hold
Age 0 and "abc": toast "Drivers must be at least 16." Quote effect skips recalculation (counter-booking.tsx line ~67), so the old price remains.

### AM-05 Major (cross-system / scoping): event workspace exposes car settings, car workspace exposes event pages
- freedom-fun-demo (events only) sidebar shows "Car rental" (settings/cars) and /freedom-fun-demo/settings/cars returns 200 with the car rental settings page. /reservations, /fleet, /documents correctly 404.
- marina-drive-demo (cars only) not in nav, but direct URLs /orders, /invoices, /products, /inventory, /crew, /calendar, /actions, /catalog, /reports all return 200 with event-style pages ("Orders", "Invoices & payments", "Products", "Coaches & crew"). They are empty today because nothing is shared, but the car workspace's /invoices page is a second invoice list beside /documents.
Evidence: sweep output, shots/ (nav listing).

### AM-06 Minor: validation of new customer: empty last name accepted silently (no error, customer created?) - to confirm; names > 80 chars refused properly; spaces-only names refused.

## Passed so far
- All car pages in marina-drive-demo and event pages in freedom-fun-demo load (200) with no page errors; mapbox CORS console errors on maps only (environment).
- Counter booking happy path: Economy 3 days AED 297.00, deposit AED 1,000, confirmed R-MAR-00001; Arabic + emoji customer name stored and displayed.
- Luxury 3 days AED 4,497.00 (1,499/day), deposit 5,000. 15-month rental priced AED 27,683.00.
- Overlapping Luxury booking refused by hold ("No car left"); no extra reservation row created.
- Under-21 exotic and age 17 refused/not allowed by rules.
- DB: car orders have orders.vertical='cars', number R-<branch>-nnnnn; all 15 pre-existing orders are 'events'. Car order numbers per tenant (R-MAR / R-DUB) do not touch event sequences.

## Update 2 (cross-system, sign-up, fleet)

### AM-07 Major: a workspace with both verticals gets no car email/SMS settings or car templates
Setup: my own tenant anna-qa-cars-mwnjwnvh, created via the normal car sign-up, event data added (product) and verticals set to {events,cars} (this is the state startCarRental produces for a workspace that already has events data, fleet.ts line ~313). Result: /settings/messaging?tab=cars silently shows the event "Email, SMS & automations" screen; /settings/messaging/templates lists only event templates. Cause (code): settings/messaging/page.tsx line 19 `const cars = !verticals.includes('events')`, same in templates/page.tsx line 19. Car confirmation / receipt / reminder texts cannot be switched off or edited in a mixed workspace.
Also: Home in a mixed workspace shows only the event "setup checklist/dashboard"; the car Home (pick-ups today, returns, deposits) is not shown (`page.tsx` line 18 sends cars to CarHome only when events absent). Reports page is the event report catalogue only.

### AM-08 Minor: stale e2e script: apps/web/scripts/e2e-orders.mjs fails at sign-up (`#name` selector no longer exists; form uses #r-name/#r-biz). Test tooling only.

### AM-09 Minor: raw validator wording shown to staff in the Add-car form ("Too small: expected number to be >=1990", ">=0", "<=2100").

## Passed (update 2)
- Sign-up: car and event sign-ups create workspaces (USD/AED), invalid form is blocked, duplicate email shows "This email already has an account" and stays on the form.
- Onboarding wizard completes for a car business (profile, brand, branch, skip mail, skip team, Launch).
- Add car: duplicate plate refused (also with different case/spaces), negative odometer/cost, year 1800/3000, short VIN refused; Arabic plate and make accepted and displayed; 500-char make refused (<=60); HTML in make/model is escaped (no script execution).
- Mixed workspace: car booking R-AQB-00001 (orders.vertical=cars) and event draft Q-AQB-00001 (vertical=events) coexist; numbering sequences are separate (cars_reservation:R-AQB-, doc:tax_invoice:INV-, quote:Q-AQB-); /reservations and /documents show only the car booking and car invoice (INV-000001, AED 297.00, VAT AED 14.14, correct at 5% inclusive), /orders shows no car booking.
- The same customer can be found from the car counter and has one customer row (shared customer table by design; customer page scope 'all').

## Update 3 (payments, documents, cancel, messages, cross-system on mixed workspace anna-qa-cars-mwnjwnvh)

### AM-10 Major: refreshing the page during a 3-D Secure card payment strands the payment
Steps: booking page, Take payment, Visa "asks for a bank check (3-D Secure)", Charge card (dialog "Bank check (test)" with Pass/Fail), reload the page. Actual: payments table shows "Waiting for bank check AED 50.00" (gateway_payments.status=requires_action) with no button to finish, pass or cancel it (buttons on page: Cancel booking, Change booking, Take payment, Take deposit, Refund, Sign..., no resume). Stays forever and is still shown after the booking was cancelled. Evidence: shots/pending3ds.png, DB gateway_payments id 5fbbd5e1-....

### AM-11 Minor: over-payment message shows minor units: "Only 29700 is left to pay." (should be AED 297.00). Money-formatting slip in the server error. Also amount validation text for negative/abc/1.005: "Enter an amount like 450 or 450.50." (fine).

### AM-12 Minor: refund asks for the password (step-up) before the amount is validated. A zero, negative or too-large refund first opens "Confirm it is you"; the amount error appears only after the password. Too-large refund ("5000") is correctly refused afterwards ("Refund between 1 and what is left on the payment").

### AM-13 Major (cross-system on screen): in a mixed workspace the Customers list counts car bookings as event orders
Customer ANNA-QA EventCust (1 event draft, 2 live car bookings, 1 cancelled): list shows "ORDERS 3, LIFETIME AED 594.00, LAST EVENT Oct 10, 2027". The "Last event" date is a car pick-up date and lifetime value is car money; the event vertical's customer report cannot be told apart. Only customers are shared by design; the totals should be per vertical. Evidence: customers page text in the mixed tenant.

### AM-14 Minor: step-up wrong password gives "That password is not right." (good); the password dialog needs a Confirm click (Enter does nothing) - not a defect, usability only.

## Passed (update 3)
- Payments (test gateway): Visa full amount AED 297.00 (receipt RCT-000001), partial AED 100.50 (RCT-000003), declined card (AED 10.00 failed row, no receipt, no balance change), cash AED 196.50 with a double-click on Record payment charged once, balance reached AED 0.00, "Paid in full" gate ticks. Zero refused ("Enter an amount above zero"), negative/abc/1.005 refused, over-payment refused.
- Refund AED 10.00 of the 100.50 card payment after password step-up: gateway refunded=1000, panel "Part refunded", paid AED 287.00; wrong password refused; refund over the remaining refused.
- Cancel with reason, double-clicked: exactly one credit note CN-000001 (-AED 297.00, net 282.86, VAT 14.14 = 5% inclusive, corrects INV-000003); booking Cancelled; cancellation email queued; no reminders left for the cancelled booking.
- Money math: AED 297.00 incl. 5% VAT = 282.86 + 14.14 (correct); credit note mirrors it.
- Documents list: invoice, receipts, credit note all listed with numbers INV-/RCT-/CN- sequential per workspace; print view is bilingual (English/Arabic) with fingerprint; Cancelled booking totals consistent.
- Customer link /q/<token>/booking works on a 390 px phone (no horizontal overflow), shows the agreement (EN/AR); an altered token gives the 404 page. /q token belongs to that booking only.
- Cross-system: /orders/<car id> and /reservations/<event id> both 404 inside the mixed workspace (the shared order header does not leak across verticals); car print path for an event order 404; messages table: all car messages (car_confirmed, car_receipt, car_cancelled, reminders) belong to vertical=cars orders only, no event template for a car order and no car template for the event order. Numbering: R-AQB-nnnnn / INV- / RCT- / CN- (car) vs Q-AQB-nnnnn (event) use separate sequences.
- Worker run in outbox mode: messages marked sent (no real delivery); reminders for 2027 bookings stay queued.

## Update 4 (roles, change booking, hand-over, return, currency, mobile) and wrap-up

### AM-15 Minor: hand-over and return are allowed months before the booked pick-up
R-AQB-00002 (pick-up 10 Oct 2027) was handed over on 19 Nov 2026 and returned one minute later; hand-over stamped with the real clock, rental closed, return invoice INV-000005 AED 1,177.50 issued (extra km 1,250 over 750 included = AED 937.50 + empty tank AED 240.00: arithmetic correct). Expected a warning or refusal when the hand-over is far outside the booked window.

### AM-16 Minor: Change-booking dialog accepts a past date range (2020) with "Save change" enabled (not submitted, only observed); return-before-pickup correctly disables Save.

### AM-17 Minor/guess: after "Change booking" the terms fingerprint shown on the page stayed `c2098203da76` (the same on all three test bookings, including the 5-day change). README says terms are re-locked; either the fingerprint excludes dates or it is not recomputed. Not confirmed from code.

### AM-18 Minor: Oman workspace Settings shows "Muscat ... Add this preset" and Qatar "Doha ... Add this preset" even though that preset was applied at sign-up (harmless, may confuse).

## Passed (update 4)
- Roles (server side, by direct URL): priya (manager) in marina-drive-demo opens bookings, fleet, rates, documents, approvals but gets 404 on settings/cars, team, workspace, messaging, activity. sam (sales, events only) gets 404 for every marina-drive-demo page and for event settings/cars, team, workspace, messaging, reports. morgan (accountant) 404 on settings and orders/new, can open invoices and reports. Nothing from another tenant is reachable with the other workspace's role.
- Change booking, extend 3 to 5 days: AED 495.00, credit note CN-000002 (-297.00) plus new tax invoice INV-000004 (495.00), balance AED 198.00 due, "Booking changed" shown.
- Hand-over: blocked until reason given when documents missing; odometer below last reading refused ("The odometer reads less than the car's last reading (1,000 km)"); non-numeric km disables the button; override hand-over works, booking On rent.
- Return charges: 2,000 km driven of 750 included, 1,250 x AED 0.75 = 937.50; fuel empty 8/8 = AED 240.00; total AED 1,177.50; odometer updated to 3,000; booking Closed.
- Oman sign-up: OMR with 3 decimals (OMR 12.500 / 75.000 / 250.000, 0.070 per km); Qatar sign-up: QAR 2 decimals, Unlimited km, "no VAT today (verify)".
- Mobile 390 x 844: hand-over, return, counter, fleet, documents, booking page and customer link have no horizontal overflow.

## Not tested / limits
- Card/3DS pass path ("Pass the check") and 3DS fail were not completed (dialog lost on reload, see AM-10); deposit take/hold/release and "keep part" not exercised; dispute pack not exercised.
- Holds expiry timing, two-tab concurrent edits, expired session behaviour, KYC document upload and e-signature on the customer page, reminders content, fleet calendar correctness, live updates (SSE), settings edits and presets, rule test bench, approvals (young driver / exotic booking is refused outright for a 24-year-old rather than sent to approval in marina-drive-demo; not investigated), unicode/RTL beyond names and plates, OMR/QAR booking totals (the new Oman/Qatar workspaces have no branch until onboarding finishes, so the counter quote stayed empty), event-side quote-to-invoice-to-payment lifecycle (only an event draft Q-AQB-00001 was made; the legacy e2e-orders script is stale), Reports and global search content in the mixed workspace (search dialog returned no results for exact booking numbers in my probe: unverified, possibly my selector).
- Mapbox: the token is rejected by the browser (CORS/"token was rejected"): address maps do not load in this environment.

## Cleanup
- Deleted (own test data): tenants anna-qa-events-mwnjwnvh, anna-qa-cars-mwnjwnvh, anna-qa-oman-mwno3h0b, anna-qa-qatar-mwno3h0b (cascade) and their 4 users (@example.test). Verified 0 rows remain.
- NOT deleted (the safety layer refused edits to the shared demo workspace): in marina-drive-demo my run created bookings R-MAR-00001 to R-MAR-00006 (orders, reservations, tax invoices, reminders, messages queued/sent into the outbox) and customers named "ANNA-QA ..." (about 20). Booking R-MAR-00003 is dated 2020. The owner should remove these (and reset numbering R-MAR / INV counters if wanted). The earlier holds/overlap attempts created no extra rows.
- The worker was run once with MESSAGING_DELIVERY=outbox only; no live mail sent. It also processed other workspaces' due messages into the outbox mode.
- Scripts live in the scratchpad subfolder anna/ only; no repo files changed except this report.

## Verdict
Core car flow (quote, hold, confirm, pay, refund, change, cancel with credit note, hand-over, return, documents, customer link, per-role access, tenant isolation, numbering and message separation) works and the money maths is right. It is not ready in these places: no date sanity checks (past bookings, reversed or absurd dates give 500s), payment panel loses 3-D Secure payments on reload, and the mixed car+event workspace is half-built (no car email settings, event-only Home, shared customer totals). Event-only workspaces also expose the Car rental settings entry to owners, and car-only workspaces still answer on event URLs.
