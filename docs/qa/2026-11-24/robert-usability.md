# Rent Hatch re-test: usability, accessibility, public booking page, market readiness

Reviewer: Dr Robert. Date: 2026-11-24. App: http://localhost:3010 (production build, DB `rental_fix`), branch cars/phase-c3 tip 9bfa650. Tests only; no code changed, nothing committed. Screenshots: `docs/qa/2026-11-24/robert-shots/`. Tools: Puppeteer + Chrome, axe-core 4.10.2 (wcag2a/2aa/21a/21aa/22aa tags), random x-forwarded-for per browser context, US time zone (America/Chicago) for the US owner run.

## Verdict

Big step forward. The earlier "event words in a car app" problem is gone, sign-up is 3 short screens, the home page tells a new owner what to do, and a customer can now search, pick a car and book on a phone with no horizontal overflow, 44-px targets and 0 axe violations on the booking steps. A US owner went from the sign-up page to a shareable booking link in about 4 minutes of real clicking, and a customer booked from a phone in about 20 s scripted.

It is not yet ready to sell to US car renters. Three reasons: (1) the product still thinks it is in the Gulf for a US business (UAE preselected for US time zones, UAE hero and AED sample, "Salik" toll fee, Arabic-and-English rental agreement, "licence", "colour", "Petrol", ISO dates, "Yes, resident"); (2) the public page cannot take a card or a deposit, and quotes "plus tax" without any tax or fee set-up, which US competitors treat as basic; (3) an online request is easy to miss: a request I made for a pick-up more than two months ahead appeared in no list the owner sees by default, and Approvals stayed empty.

Scorecard (1-5, earlier score in brackets): auth screens 4.5 (3.5), sign-up 4.5 (3), onboarding 4 (2), first-run guidance 4.5 (1.5), car vocabulary for the US 2.5 (2.5 for Gulf), accessibility 3.5 (3), mobile 4.5 (4), RTL/Arabic 4 (2), public booking page 3.5 (new), US market readiness 2.5. Counter booking not re-tested.

## Timings (first-time US owner, desktop, scripted typing so people are slower)

| Task | Result |
| --- | --- |
| Sign-up screen 1 (cars preselected, email + password + terms) | 1 screen, 2 fields + 1 checkbox + Enter, ~5 s. Live password rules and Show button work. |
| Code screen | 6 digits auto-submit on the last digit. Real person: ~20 s (open mail, copy). |
| Business screen | 4 fields for US (name, your name, phone, city) + country; slug made for you. ~9 s. Country had to be changed by hand (DR-N1). |
| Quick start (first car + how customers pay) | 1 screen, 3 typed fields, make/model have datalists. ~7 s. Lands on Home with 1 of 8 checklist items done. |
| Turn on online booking | Home checklist "Set up" > Settings > Car rental; the row is far down a long list; Change, pick option, Preview impact (took several seconds), Save. ~6 clicks. Card with link, QR, Copy and WhatsApp appears at once. |
| Total, sign-up page to a link that works | about 4 minutes real time, 3 places where a US person hesitates (country, plate placeholder "D 48213", settings row hidden) |
| Customer on phone, search to confirmation | 4 steps, ~20 s scripted. Search itself 0.3 s. |

## Earlier DR items

Legend: Verified fixed / Still open / Regressed / Not re-tested (fix claimed in fixes.md, not exercised this round).

| ID | Status | Evidence |
| --- | --- | --- |
| DR-01 rent type asked twice | Verified fixed | Asked once on sign-up (radio, cars default); Quick start never asks. [01-register-d] |
| DR-02 one page 7 fields, technical URL | Verified fixed | 3 screens; slug auto-made ("lone-star-car-rentals"), behind "Change". [09-business-form, 10-business-filled] |
| DR-03 no email verification | Verified fixed | 6-digit code, expires 10 min, "Send again in 28 s", "Wrong email?". [03-verify-step] Caveat DR-N6. |
| DR-04 password rules, no eye toggle | Verified fixed | Live "(not yet)/(done)" rules and Show button. [60-register-weak-pw] |
| DR-05 duplicate email dead end | Verified fixed (wart) | No leak: goes to the code screen with "We emailed you a sign-in link instead. Sign in". A bit confusing for a real duplicate. [61-register-duplicate] |
| DR-06 wrong sign-in wording | Verified fixed | "Enter your email to continue", "Welcome back". |
| DR-07 event-only hero | Partly fixed | Cars hero is car-first, events separate, but the cars hero is Gulf-only. DR-N2. |
| DR-08 empty progress bar | Verified fixed | None on email step. [01-signin-m] |
| DR-09 forgot password / resend | Verified fixed | "Forgot password?", "Email me a sign-in link", resend countdown. [07-signin-step2] |
| DR-10 reset token checked late | Verified fixed | `/reset-password?token=bad` says "This link has expired" + "Ask for a new link". [62-reset-bad-token] |
| DR-11 country default | Still open | UAE preselected for every non-Gulf time zone including America/Chicago; phone placeholder +971. Only Dubai, Qatar, Muscat, London, Toronto, Vancouver are mapped in code. DR-N1. |
| DR-12 small hit areas | Mostly fixed | Auth and booking page 44 px. Home checklist buttons 36 px, ticks 28 px (meets 2.5.8 AA 24 px). Skip link 32x16. |
| DR-13 MFA code help | Not re-tested | |
| DR-14 MFA banner everywhere | Verified fixed | No banner on Home; item is in the checklist. [14-home-first] |
| DR-15 workspace picker | Verified fixed | `/orgs`: "Owner · 1 branch", Cars badge, Create another workspace, Use another account, Sign out. [68-orgs] |
| DR-16 sign-out and Back | Not re-tested | |
| DR-17 event words in step names | Verified fixed | 2-question Quick start, "Main branch". |
| DR-18 bounce-house preview | Verified fixed | Gone for cars. |
| DR-19 placeholders, required marks | Partly fixed | Business screen clean, but Quick start plate placeholder "D 48213" (UAE format) in a US business; Add car says "Plate code (optional)". |
| DR-20 mail/Stripe blocker | Verified fixed | At the counter (default) / Online card, "Connect later". [11-after-create] |
| DR-21 branch name/city | Verified fixed | "Main branch, Austin". |
| DR-22 brand sliders | Not re-tested | |
| DR-23 week start (UAE) | Not re-tested | US Sunday-first is correct. |
| DR-24 Crew / Coaches | Verified fixed | Checklist says "Counter staff, a manager and an accountant". |
| DR-25 "Phase 6" plan cards | Verified fixed | "Free for 30 days. No card needed." |
| DR-26 P0-P3 finish screen | Verified fixed | Replaced by the Get-ready checklist. |
| DR-27 empty home | Verified fixed | 8-item checklist with progress and direct buttons; adding a car auto-ticks. [14-home-first] Strong. |
| DR-28 Oman extra in Dubai | Not re-tested | US workspace used. |
| DR-29 public booking page | Fixed (built) | Card with link field, QR, Copy, WhatsApp; page works on phone. New issues below. [34-online-card-1, 40-book-landing-m] |
| DR-30 30-field Add car | Partly fixed | Quick start is 3 fields, but the Add car drawer opens with "More details" already expanded (~32 fields: VIN, engine number, colour, petrol). [80-add-car] |
| DR-31 action bar hides fields | Not re-tested | No overlap seen on screens used. |
| Arabic on auth | Verified fixed | English/Arabic switch, full RTL mirror, email and password stay LTR, lang=ar dir=rtl on the content wrapper (html stays en), 0 axe violations desktop and phone; hero demo card stays English. [64-register-ar-d, 66-register-ar-m] |
| axe: contrast | Still open (smaller) | See Accessibility. |
| axe: aria on chips | Verified fixed | No aria-allowed-attr on Fleet or Bookings. |
| axe: stepper names | Verified fixed by removal | Cars wizard replaced; events wizard not tested. |

Counts: 23 verified fixed, 6 partly fixed or fixed with a wart (DR-05, 07, 12, 19, 29 built, 30), 1 still open (DR-11), 0 regressed, 8 not re-tested (DR-13, 16, 22, 23, 28, 31 and event-wizard items).

## New findings

Severity: Critical blocks or misleads, High loses sales or causes abandon, Medium friction, Low polish.

### US fit (the target market)

- DR-N1 High. Country defaults to UAE for US time zones; phone placeholder and error say +971. The rules preset follows the country, so a US owner who does not notice gets the wrong country set up. Recommend: map all America/* zones, default to US when the zone is not Gulf, keep the choice visible.
- DR-N2 High. Sign-in and sign-up hero for cars is Gulf-only: "Built for the UAE, Qatar and Oman", "Dubai Marina", "AED 18,450", UAE-style plates. A US prospect sees a product for someone else. Recommend: hero by locale (US sample in USD) or neutral copy.
- DR-N3 High. The customer agreement (`/q/<token>/booking`) is bilingual English/Arabic, mentions "Salik" tolls, "kilometres", "licence", "(no VAT)", and shows the city twice ("Main branch, Austin, Austin"). A US renter and lawyer will not accept it. Recommend: US agreement template (miles, tolls and tickets, CDW/LDW wording, venue left to the owner); Arabic only for Gulf workspaces. [46-customer-docs-m]
- DR-N4 High. No sales tax or rental fees. Booking page says "plus tax", settings show VAT 0% "Set by the country", "Prices include VAT: UAE shows VAT-inclusive", and "Admin fee per toll $5.95, added to each Salik/Darb crossing" in a US workspace. US renters expect state and local tax, vehicle license fee, airport fees. Recommend: tax and fee lines per branch, shown in the quote.
- DR-N5 Medium. British and Gulf wording in a US build: "Driving licence from", "Colour", "Petrol", "Estate / wagon", "Chassis number (VIN)", "Plate code", "You live here: Yes, resident" on the public form; dates shown as `2027-03-10 10:00` on booking steps and agreement while the rest of the app uses US format. Recommend: locale-aware copy and dates.
- DR-N6 Medium. Verify screen has a stray full stop before the email ("sent to .qa-robert-us1@example.test"). In one run a correct code typed after a wrong one was rejected (the same code worked on a clean attempt), so a wrong guess may burn the code; if intended, say "request a new code". Needs a developer check.

### Public booking page (customer, phone)

- DR-N7 High. No card, deposit hold or payment online: "You pay at pick-up. No card is needed now." US shoppers and competitors expect a card to guarantee the car; no-show risk falls on the owner. Recommend: optional card on file or prepay/deposit at booking per class.
- DR-N8 High. The car step lists all 20 classes. Classes with no car appear as greyed "Fully booked for these dates / Not available" cards, so a one-car business shows 19 dead cards; the phone page is about 16,500 px tall, and "fully booked" is untrue for an empty class. Recommend: hide classes with zero cars, collapse sold-out ones. [41-book-cars-req-m]
- DR-N9 High. Owner visibility of online requests: a request for 10-13 Mar 2027 (R-AUS-00001) was absent from Bookings (window is "a week ago to two months ahead"), from the "Waiting for approval" filter, and Approvals said "Nothing is waiting for you". It exists (found by searching the number) and holds the only Camry. No customer or owner email appeared in the dev mail folder for the booking (worker may be off; unverified). Recommend: every request lands in Approvals and Home "To do" whatever the date, plus an owner notification.
- DR-N10 Medium. Instant mode confirmed at once (R-AUS-00003, "We emailed you the details") with no documents required by the preset ("No documents are required for this driver by the current rules") and no payment. Most US operators require a driver license photo before hand-over. Recommend: US preset requiring a license upload.
- DR-N11 Medium. Step pill "1 When..." truncated on phone; time inputs clip "10:00 AM" at 390 px; business phone unformatted (+15125550142); no logo (initials only); extras checkboxes are 18 px (row tap area not verified). [40-book-landing-m]
- DR-N12 Medium. The online-booking switch is a row far down Settings > Car rental; the card above says "set Online booking below" with no link, sits above the page title and is wider than the content column. Preview impact takes several seconds and Save is disabled meanwhile. Recommend: put the three-way choice inside the card.
- DR-N13 Low. The link shows `http://localhost...` here (expected locally). Copy and the WhatsApp share (wa.me, no recipient) work. Confirm the production domain is short enough for a printed QR.
- DR-N14 Low. Fleet is 20 class cards, drawn as one of 4 grey silhouettes, before the car list; with one car the list is below the fold. Collapse empty classes. Class pages and photo fallbacks work.

### Accessibility (WCAG 2.2 AA)

axe results. Sidebar "contrast" hits seen with default motion were a fade-in animation (gone with reduced motion), so are not counted.

| Page | Result |
| --- | --- |
| Sign in, Create account, Verify, Business, Reset, Arabic versions (desktop, phone) | 0 violations |
| Quick start, Home, Bookings, Documents, Workspace, Locations, Messaging, Activity | 0 violations |
| Public booking: search, extras, driver, done (phone) | 0 violations |
| Public booking: car list (phone) | color-contrast serious, 76 nodes: greyed unavailable cards (#9399a3 on #fafbfb, 2.76:1) |
| Fleet, Rates, Settings > Car rental | color-contrast serious, 27-40 nodes: secondary text #9aa2af on white (2.57:1) |
| Fleet calendar | same colour, 301 nodes; phone also scrollable-region-focusable (serious) |
| Team & roles | aria-prohibited-attr serious, 19 nodes (aria-label on span ticks); phone also scrollable-region-focusable |
| Customer agreement page | 1 node contrast (12 px footer text 2.33:1) |
| Dark theme, Rates | same contrast problem (3.35:1) |

- DR-N15 Medium. One token (`fg-3` #9aa2af) causes nearly all remaining contrast failures; darkening to about #6b7280 (about 4.8:1 on white) fixes most; fix the greyed cards separately. Estimate: one CSS change.
- DR-N16 Medium. Team table: aria-label on non-interactive spans (19 nodes); focusless scroll regions on Fleet calendar and Team (phone). Add role="img" or hidden text, and tabindex=0 on the scrollers.
- Keyboard: register tab order is logical, 2 px visible outline everywhere tested, skip link present. Error banner is plain text with no field list (unchanged). The honeypot is off-screen, aria-hidden, tabindex -1 (correct).
- Screen-reader names: checklist ticks are named ("Mark ... done"), "Open menu" named, Arabic wrapper carries lang=ar. No real screen-reader audio tested.
- Phone: no horizontal overflow on 14 workspace pages, booking steps or Arabic pages.

## Market readiness vs US competitors

Sources are search listings and vendor pages; prices are as listed and may be stale; some are vendor-authored. Estimates are labelled.

| Product | What the listing says | Source |
| --- | --- | --- |
| RentalPilot | Fleet-size tiers, one monthly fee, no per-booking charges; about $79 base for first 15 vehicles | https://www.capterra.com/p/10047125/RentalPilot/ |
| RentingPal | EUR 2 per car per month, EUR 20 minimum, free trial | https://www.capterra.com/p/10046988/RentingPal/ |
| Rentclic | Starter $29 flat per month up to 10 vehicles; $54 and $83 tiers | https://www.capterra.com/p/10049130/Rentclic/ |
| Rental Car Manager | $120 per user per month | https://www.capterra.com/p/92385/Rental-Car-Manager/ |
| RentGuruz | Aimed at US/Canada auto rental; pricing on request | https://www.capterra.com/p/176548/RentGuruz/ |
| Rent Centric | No clear public pricing; reviews call it better for larger operators | https://www.getapp.com/rental-software/a/rent-centric |
| Navotar | Pricing on request, no free plan | https://www.softwareadvice.com/car-rental/navotar-profile/ |
| HQ Rental Software, RentSyst, VEVS, Car Rental Solutions, Booqable, CARS+ | Trial and price signals from my 19 Nov report | https://www.getapp.com/retail-consumer-services-software/car-rental/p/free-trial , https://www.vevs.com/free-trial.php , https://www.carrentalsolutions.com/free-trial.html , https://booqable.com/industries/vehicles |

Reading: small-fleet pricing is transparent and low (about $29 to $80 a month for 10 to 15 cars, or about EUR 2 to 3 per car), and a free trial plus an online booking page is the norm. Rent Hatch's strengths: fast setup, the Get-ready checklist, 20 US classes with "or similar" rules, US-style protection extras (LDW, SLI, PAI, toll pass, prepaid fuel) and an owner-set request/instant switch. Gaps: online payment or deposit, sales tax and fees, a US agreement, a license-upload rule, and (not found on the product) accounting, telematics and payment integrations and reviews.

Positioning to test (estimate): "Booking page and counter app for independent US rental owners with 5 to 50 cars (Turo hosts going direct, specialty, exotic and truck rental)", flat price about $49 for up to 10 cars and about $99 for up to 30, 30-day trial without a card, online booking in every plan. Go-to-market: Turo and Facebook-group owners, a "move your regulars to your own link" QR flow, and the WhatsApp/QR share already built. Gulf as a second market once the US text is separated.

Risks: US tax and insurance rules vary by state (owners configure, no legal advice implied); card payments need Stripe Connect and disputes; no card on file drives no-shows; support load for non-technical owners; confirmation-email deliverability (not verified; the worker did not queue customer mail in my run).

## Priorities for the developers

1. US locale pass: country default from time zone, hero, agreement, tax and fees, spelling and dates (DR-N1 to N5).
2. Public page: hide classes with no cars, Approvals and owner notice for every request, optional card/deposit, license upload rule (DR-N7 to N10).
3. One contrast token and the two small ARIA fixes (DR-N15, N16).
4. Put the online-booking switch inside the share card (DR-N12).

## Limits and cleanup

Not tested: real email delivery, card payments (none offered), screen-reader audio, events wizard, MFA setup page, hand-over and return, the Gulf demo workspace. Online booking was tried only on a one-car workspace.

Test data I created and left in place, because the app has no self-service delete and I did not touch the database directly: user `qa-robert-us1@example.test`, workspace `lone-star-car-rentals` (one car TX-ABC1234), customers `qa-robert-cust1` to `cust4` at `@example.test`, bookings R-AUS-00001 to 00004 (pick-ups Dec 2026 and Mar 2027; online booking left on "instant"). Please delete via console or SQL. I started no server; port 3010 was the shared one and I did not stop it. My scripts are in my session scratchpad.
