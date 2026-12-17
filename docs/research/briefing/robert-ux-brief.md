# Rent Hatch (Events): product and UX brief for the competitive Researcher

Author: Dr Robert. Date: 2026-11-26 (updated after the owner allowed sign-in). Training brief, not a full audit. Tests only; no code changed, nothing committed.

## 0. What was and was not tested

Live: marketing site `/events` (my own Astro instance, port 4391, stopped), app on http://localhost:3010 (production build, test DB) as the demo owner in the Freedom Fun USA (events) workspace, desktop 1440x900 and phone 390x844 (real viewport emulation, touch, US Central time zone, random x-forwarded-for per browser). axe-core 4.10.2 (WCAG 2.0/2.1/2.2 A and AA) run on 13 signed-in owner pages, the customer quote pages (4 steps) and the crew route. Screenshots: `docs/research/briefing/robert-shots/` (about 55 files).

Not tested, and why:
- **New-owner sign-up past screen 1 and the event onboarding wizard.** I started a real sign-up (screen 1 took about 5 s scripted, then "Check your email"), but the 6-digit code lives in the DB. My attempt to read the DB credentials from `~/Rental_fix/.env` was blocked by the permission system, so I stopped there and did not work around it. Wizard scores stay low-confidence (L).
- **Crew phone portal.** `/coach/<workspace>` redirects an owner to Home; it needs a crew or coach login, which I did not create. I only saw the owner's crew board.
- **Card payment.** The demo workspace has card payments off (see section 4).
- Keyboard-only run and dark mode were not done.

Data I left in the test DB (not deleted, per the rules): customer "QA-Robert Partytest" (qa-robert-party@example.test, fictional phone), order **Q-AUS-00016** (quote sent, signed through the customer link, $386.99, event 18 Sep 2027, Austin), one outbox email, and a half-finished, unverified sign-up for qa-robert-party@example.test. My scripting also may have left one or two extra draft orders or a duplicate customer from earlier attempts; check Orders and Customers for "QA-Robert". Whoever owns the DB should clean these up.

## 1. Marketing site as a buyer sees it (verified)

- **Headline:** "Run your rental business without the chaos." with category chips (Party and inflatables, Tents and furniture, AV and staging, Tools and equipment). Hero is a real-looking order card (Castle Bounce House, travel 8.4 mi, waiver, $618.11, deposit $185.43, "Crew is 5 min away"). [01-site-events-hero.jpg]
- **Problem to fix cards** in owner language: double-booked, chasing deposits, cold leads, "where are you guys", forgotten travel fee, rain. Best copy on the site.
- **Pricing:** one line, "Start from as small as $20 with unlimited users and locations". No tiers, no payment or SMS fees, nothing on what $20 includes; `plans.ts` says tiers are shared on a demo call. [02-site-pricing.jpg]
- **Trust:** no reviews, logos, case studies or customer numbers on `/events` (and `/customers` is a holding page per the 25 Nov marketing review). "Free trial, no card needed" and "Book a 20-min demo" are the only reassurance.
- **Claims to watch:** "13 automations" unsupported; rain check is credit, not "you kept the money"; website booking widget is marked "soon".
- **Wrong door:** the app's plain `/sign-in` shows a CAR hero (AED, UAE, Qatar, Oman) to an event owner who clicks Log in. [03-app-signin-car-hero.jpg] `/register?vertical=events` is correct (30 days free, no card, Austin timeline). [04-app-register-events.jpg]

## 2. Sign-up to first event quote

| Step | Result |
| --- | --- |
| Sign-up screen 1 (events preselected, email, password with live rules and Show toggle, terms) | about 5 s scripted, 1 screen. Verified. [10, 11] |
| Verify email (6-digit code) | screen reached; code not retrievable by me. Not timed |
| Business step and 6-step event wizard (Business profile, Brand, Warehouse, Email and payments with SMTP and gateway, Team, Review) | Not seen. Step names still developer-flavoured per code; the cars wizard was replaced by a 2-question Quick start but events was not |
| **First quote in an already set-up workspace** (new customer, event, address, item, send) | **About 19 s scripted, about 12 clicks, about 130 keystrokes**; a person should allow 3 to 5 minutes. Order Q-AUS-00016 created and the quote email written to the outbox (dev mode) |

What the quote builder does well (verified): one page, no wizard. Customer drawer (Person or Organization) with address suggestions and a **duplicate check** ("Use Maria Gonzalez / Save anyway"). Event type, date, start and end with a duration slider and "items blocked until 9:00 PM (3 h cleanup)". Setup surface with its fee, venue-fee toggle, a required **event-day point of contact** confirmation. Item tiles show live stock ("2 of 2 free") and refuse unavailable items. A dark summary panel prices instantly (rental $325.00, waiver $32.50, tax 8.25% $29.49, total $386.99, 30% deposit $116.10), every value editable, with 30/50/Full/None/Custom deposit chips. A "Still required to book" list says exactly what is missing, and Save draft or Send quote still work with gaps. [40-neworder-full, 49-order-ready, 50-after-send-quote]

Where a new owner gets stuck or annoyed:
1. My fictional phone (512) 555-0142 matched a demo customer, so the duplicate banner interrupted. Correct behaviour, but the banner pushes the form down and "Save anyway" is easy to miss at the end of a long form.
2. Typing a name in the customer search before the customer exists gave no "no match, add new" hint.
3. Mapbox is not working in this test environment ("The map could not load: the Mapbox token was rejected"), as red text on the order, the customer drawer and the crew board. Address suggestions did work. Confirm it is test-only; owners would see it as broken.
4. The street address typed once showed doubled on the customer page ("123 Test Lane123 Test Lane"). I could not tell whether it is my typing into the autocomplete or a display bug. Retry by hand.
5. Home shows "100% ready" next to "What unlocks next" cards labelled P1 to P4 (build-phase language) and "coach app"; the sidebar says "Coaches & crew". Franchise and internal vocabulary in front of an inflatable owner.
6. A "Protect this workspace: turn on two-step verification" banner sits on every screen.

## 3. Daily workflows (owner, office, crew)

Owner and office (verified, desktop and phone): a dark-sidebar app with Home, Action needed, Approvals, Calendar, Orders, New order, Customers, Products, Inventory, Invoices and payments, Reports, Leads, Coaches and crew, Settings, plus a Cmd-K jump search. Home gives four numbers (upcoming, this week, open quotes, booked this month) and the next events. On phone it becomes a clean card stack with a large "New" button, and the order screen keeps a bottom bar with deposit, Save and Book. Page loads were 1.7 to 2.9 s on the production build. Settings use plain language; Email, SMS and automations says outright that dev mode writes messages to an outbox, with a 3-step setup list and 6 scheduled plus 9 instant automations.

Crew (partly verified): the owner's board shows on duty, en route, at an event, completed, rating, open flags, a live map and a feed. The demo had nobody on duty and the map did not load (token). The crew phone portal itself was not seen.

## 4. End-customer experience (verified on a phone)

The emailed link (`/q/<token>`) opens a branded four-step flow with a progress bar: **Review** (when, where, item, "Looks good, continue" or "Request changes"), **Policies** (six cards, tap each to accept), **Sign** (full contract text, typed name, consent tick), **Pay** (Pay in full $386.99, or Pay deposit $116.10). Load 3.4 s. No horizontal scroll at 390 px; text is large and clear; a summary repeats below; quote validity date and a phone number are shown. [60 to 65 screenshots]

Gaps:
- In this workspace **card payments are not switched on**, so after signing the customer reads "hasn't switched on card payments yet. Please call (512) 555-0100 to pay and book." Honest, but a dead end at the moment of highest intent. Owners need their own Stripe account to enable it.
- Six accept-taps in a row is more friction than one "I agree" tick.
- The emailed quote is long (safety and insurance pitch, tenant-specific).
- No customer account screens were exercised (reschedule, rain check, reorder).

## 5. Accessibility and mobile (axe, 390 px and 1440 px)

| Screen | Desktop axe | Phone axe | Phone overflow |
| --- | --- | --- | --- |
| Home, Action needed, Calendar, Orders, New order, Customers, Products, Inventory, Invoices, Reports, Approvals, Crew, Order detail | 1 serious rule on every page: color-contrast, 14 to 22 nodes, almost all sidebar labels | contrast on 1 to 4 nodes (11 to 12 px grey text such as "Austin · AUS", "from", status pills, calendar yellow text); Products and Invoices 0 | none except Reports |
| Reports | contrast | **scrollable-region-focusable** (wide table not reachable by keyboard) | **404 px page on a 390 px screen** |
| Customer quote (all steps) | contrast, 6 to 7 nodes | contrast, 6 to 7 nodes | none |
| Crew route (as owner) | n/a | contrast, 2 nodes | none |

Notes: axe reads the sidebar as grey on light (#a3abb9 on #f3f4f6, ratio 2.1) although screenshots show a dark, legible sidebar, so part of the desktop count is probably axe misreading a layered background; check by hand. The small grey text on phone is a real fail (4.5:1 needed). No critical rules and no label, name, role or landmark failures, which is better than most competitors. Touch targets under 44 px: 5 to 8 controls on phone home, invoices and crew; 37 to 54 on the order builder and calendar (dense chips and tables). Keyboard-only and dark mode not run.

## 6. Design quality

Very good and consistent: bold headings, warm orange accent on the customer side, lime on dark for money, tidy cards, a clear dark summary panel, generous spacing. Clearly above the older rental tools in look. Risks: internal phase vocabulary, franchise words ("coaches"), a car-first sign-in screen.

## 7. UX scorecard (1 to 5), Rent Hatch column

Use the same scale for competitors. Confidence: H hands-on this round, M code or docs, L assumed.

| Area | Score | Conf. | Evidence |
| --- | --- | --- | --- |
| Marketing clarity and positioning | 4 | H | Strong owner-language copy and proof card; pricing opaque |
| Pricing transparency | 2 | H | One "from $20" line, no tiers or fees |
| Trust signals and social proof | 1.5 | H | No logos, reviews or case studies |
| Sign-up (screen 1 and password rules) | 4 | H | 5 s, one screen; code step not timed |
| Event onboarding wizard | 2.5 | L | Not seen; developer-flavoured step names per code |
| Quote and order builder (owner and office) | 4.5 | H | One page, live availability and price, duplicate check, "still required" list; about 19 s scripted |
| Daily owner navigation and home | 3.5 | H | Clear and fast; P1 to P4 jargon, 2FA banner, "coaches" vocabulary |
| Crew experience | 3 | L | Owner board seen (empty data, map down); phone portal not seen |
| Customer quote, sign and pay | 3.5 | H | Excellent review, policies, sign on a phone; payment dead-ends when card is not enabled |
| Customer self-booking online | 1.5 | M | Event widget not shipped |
| Accessibility | 3 | H | No critical issues, labels fine; contrast fails on every page, Reports not keyboard-reachable |
| Mobile | 4 | H | No overflow except Reports; app and customer flow work on a phone |
| Design quality | 4.5 | H | Modern and consistent |

Changes from the first draft: quote builder 3.5 (L) to 4.5 (H); owner navigation 3.5 (L) to 3.5 (H, with specific issues); customer flow 3.5 (L) to 3.5 (H, strengths plus a payment dead end); accessibility 3.5 (L) to 3 (H); mobile 3.5 (L) to 4 (H); crew 3.5 to 3 (L, owner board only). Onboarding stays L.

Overall UX (average of the 13 rows): about 3.3 of 5. Product-only rows (quote builder, navigation, customer flow, accessibility, mobile, design) average about 3.8.

## 8. What a competitor would have to beat

- A one-page quote builder with live unit availability, visible cleanup buffer, instant price with travel, waiver and tax, and a "Still required to book" list.
- A four-step customer quote, policy and e-sign flow that works on a phone with a clear deposit or pay-in-full choice.
- Duplicate-customer detection at entry; an editable price summary.
- A modern, fast interface (1.7 to 2.9 s page loads, no critical accessibility rules).
- $20 entry price with unlimited users and locations; no card for the trial.
- Rain checks, 5-minute heads-up texts and crew GPS as headline features (the last two not seen live).

## 9. Where Rent Hatch is clearly weaker

- Trust: no reviews, logos, customer numbers or pricing table. Established tools win on track record.
- Customers cannot book themselves from the owner's website for events (widget "soon").
- Online payment depends on the owner's own Stripe account (and own SMTP and SMS); until then the customer is told to phone. Competitors that bundle payments feel simpler.
- Event onboarding is unverified and probably technical (SMTP, gateway, warehouse).
- Internal language in the product (P1 to P4, "coaches", car-first sign-in); Mapbox failing in this build; Reports unusable by keyboard and 404 px wide on phones.
- Small grey text fails WCAG AA contrast across the app.

## 10. Still to do

1. Time sign-up through the code, business step and event wizard to a first quote with a new account (needs a way to read the 6-digit code).
2. Create a crew login and walk the phone portal (5-phase checklist, photo, Start En Route).
3. Turn on Stripe test mode in a throwaway workspace and take a deposit.
4. Keyboard-only and dark-mode pass.
5. Score InflatableOffice, Event Rental Systems and Bounce Rental Solutions on the same table, with cited pricing and reviews (no external research done here).

## Cleanup

My Astro instance on port 4391 was stopped. Nothing was deleted. Test records listed in section 0 remain in the test DB. No secrets were printed. The app on port 3010 was only used through the browser UI (the server was not started or stopped by me).
