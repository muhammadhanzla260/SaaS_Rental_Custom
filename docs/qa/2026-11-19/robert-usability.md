# Rent Hatch car rental: sign-in / sign-up / onboarding usability review

Reviewer: Dr Robert. Date: 2026-11-19. Branch cars/phase-c3, local dev at http://localhost:3000. Tests only; no code changed, nothing committed.
Screenshots: `docs/qa/2026-11-19/robert-shots/` (file names in brackets below).

## Verdict

The owner is right. The screens are visually clean, but the flow is not easy: a Dubai car owner meets a one-page 7-field form, is asked the same "What do you rent?" question twice, then lands in a 6-step event-era wizard (Warehouse, SMTP, Stripe keys, "Ships from", "Bounce house" preview, P0 to P3 jargon) before seeing the product. After setup the home screen is empty with no "add your first car" prompt. The mechanics are sound (fast sign-in, working MFA, good counter booking, no horizontal overflow, 0 axe violations on all auth screens), so this is a content and sequencing problem, not a rebuild.

Scorecard (1-5): auth screens clarity 3.5, sign-up form 3, onboarding 2, first-run guidance 1.5, car vocabulary 2.5, accessibility 4 (auth) / 3 (app), mobile 4, RTL/Arabic 2, counter booking 4.

## Timings and counts (first-time car owner, desktop, scripted typing so real people are slower)

| Task | Result |
| --- | --- |
| Find product | `/` redirects straight to Sign in; no landing or explainer. "Create account" is a tab. |
| Sign-up | 1 screen, 7 inputs + 1 checkbox + 1 submit, about 89 keystrokes, ~10 s scripted. No email verification step at all. |
| Onboarding to launch | 6 steps, one blocked by a required phone number, one blocked by a required branch name/code, step 4 is a mail-server form. Skipping 4 and 5 is possible. |
| Add first car | Fleet > Add car, 3 required fields (make, model, plate) but a 30-field form; 2 clicks, ~5 s. |
| Counter booking | New booking > New customer (4 fields) > Hold car > Confirm: 3 clicks plus typing, ~8 s. Driver name is not copied from the customer. |
| Return sign-in | 2 screens, 2 Enters, ~4.5 s. With MFA, a third screen. |

## Findings (severity: Critical blocks/misleads, High causes abandon, Medium friction, Low polish)

### Sign-up and sign-in

- DR-01 High. "What do you rent out?" is asked on sign-up and again as step 1 of onboarding. Fix: remove it from onboarding when already chosen; show it as a read-only line "Car rental business (change)". [10-onboard-step1-d]
- DR-02 High. Sign-up asks for business name, workspace URL, owner name, country, email, password, terms on one page. Workspace URL is a technical choice that adds an "Available / Taken" step and produces slugs like `desert-wheels-mwncbx8u`. Fix: split into 2 short screens; auto-generate the URL and hide it behind "Edit address". [01-register-cars-d, 01-register-cars-m]
- DR-03 High. No email verification. Anyone can create a workspace with a mistyped or someone else's email; password reset and invites then fail silently. Fix: send a 6-digit code or link after step 1 and verify before launch (do not block exploring).
- DR-04 High. Password errors appear only on submit; typing "short" shows no inline feedback beyond the generic hint. No show/hide password toggle on sign-up, sign-in, reset. Fix: inline rule list with ticks and an eye toggle (WCAG 3.3.8 friendly). [04-register-short-password-d]
- DR-05 Medium. Duplicate email message says "Sign in, then create the workspace from your organizations" with no link; the form then clears nothing and sign-in does not prefill the email. Fix: inline "Sign in as this email" link to `/sign-in?email=...`. [05-register-existing-email-d]
- DR-06 Medium. Sign-in subtitle "Use the email your workspace invited." and error "Enter the email your workspace invited." are wrong for owners who registered themselves. Fix: "Enter your email."
- DR-07 Medium. Sign-in hero is event-only (Austin, "Bounce house", LED screen, Q-AUS numbers) and the headline "from quote to cleanup" is event language; also shown to people arriving from `?vertical=cars`. Fix: hero follows `vertical`; cars show a fleet calendar with AED. [01-signin-hero-settled-d]
- DR-08 Medium. Sign-in shows a 3-segment progress bar before any step, which on phone leaves a large empty gap under the logo and implies a 3-step process. Fix: remove on the email step. [01-signin-m]
- DR-09 Medium. Sign-in step 2 offers password and magic link equally; "Forgot password?" is a small right-aligned text link (24-px target) and the reset confirmation says "If ... has an account" (good for privacy but gives no resend or "wrong email?" option beyond Back). Fix: make magic link the primary path for owners, keep password secondary, add Resend after 30 s. [07-signin-password-step-d, 33-forgot-sent-d]
- DR-10 Medium. `/reset-password?token=bad` shows the full "Choose a new password" form and only fails on submit; only an explicit error param shows "expired". Fix: validate the token on load. [34-reset-bad-token-d]
- DR-11 Medium. Default country is United States on plain `/register` and the register page opens on Events; cars is only reached by the query string or the radio. A Gulf visitor who arrives without `?vertical=cars` sees "Event & equipment" first with "Austin" examples later. Fix: pick default from locale/IP (AE/QA/OM) and put a landing choice before the form.
- DR-12 Low. Success of "Already registered? Sign in" duplicates the tab switcher (two ways, same result); the "Terms/Privacy" links are 18-px tall inline targets; sign-out is an icon-only 32-px button. Fix: one switch pattern; larger hit areas (WCAG 2.5.8 needs 24 px minimum, 44 recommended).
- DR-13 Low. MFA sign-in code step is good (6-digit, backup code, trust 30 days) but the backup code is accepted only after a link click; no "Resend/Use other method" explanation of time-sync beyond the error. Setup flow (password > QR > code > backup codes) works in 4 clicks. [41-mfa-scan-d, 43-signin-code-step-d]
- DR-14 Medium. The "Protect this workspace: turn on two-step verification" banner is shown on every page for a brand-new owner with no data, competing with first-run tasks. Fix: move into the setup checklist.
- DR-15 Medium. Workspace picker (`/orgs`) does not say Cars vs Events (Doha Drive, Freedom Fun, Marina Drive look the same), has no sign-out or "use another account", and shows only "Owner · 1 location". Fix: vertical badge, last opened, account menu. [60-orgs-picker-d]
- DR-16 Low. After sign-out, browser Back lands on `/sign-in?next=...` correctly (no data leak). Deep link while signed out preserves `next` (good).

### Onboarding wizard (event words leaking into cars)

- DR-17 Critical. Step list still says "Warehouse / Ships from, travel fees" and "Email & payments / SMTP, SMS, gateway" while the page title says "Main branch". Review screen calls the group "Warehouse" in the sidebar; the launch checklist says "Brand, warehouse, team". Source: `ONBOARDING_STEPS` in `packages/core/src/settings.ts`. Fix: step titles keyed by vertical. [11-onboard-s3-d, 15-review-d]
- DR-18 Critical. Live preview panel on every step shows "Bounce house · Sat", "Your quote is ready", "Sign & pay deposit" and "Ships from [CITY]" for a car business. Fix: car preview (a booking confirmation with car, pick-up, deposit). [10-onboard-step1-d]
- DR-19 High. Step 1 placeholders and labels: phone placeholder `+1 (512) 555-0100`, "Tax ID / EIN", "Austin" as branch placeholder, hint "Reminders fire on this clock". Phone is required but not marked required while others say "(optional)"; error only after Continue. Fix: +971 placeholder, "Tax registration number (TRN)", mark required with an asterisk and "(required)".
- DR-20 High. Step 4 is a blocker: default is "My own mail server (SMTP)" preset to smtp.gmail.com with Username and From email required, then Stripe key fields, "Cash, check, Zelle, ACH". Continue fails with "Enter the username" even though the text says "You can finish this later" (a separate "Skip for now" exists). Fix: default to shared sender, one question "How do customers pay?" with Pay at counter / Online card (connect later); move SMTP and SMS to Settings. [13-onboard-after3-d]
- DR-21 High. Step 3 name and code are blank until a city is typed ("Follows the city until you change it"), and the branch name becomes "Dubai, Dubai" in the review. Fix: prefill "Main branch" and a city from the browser time zone; ask for an area, not a street, unless a map is available. Map is blank without a Mapbox key. [11-onboard-s3-d, 12-branch-filled-d]
- DR-22 Medium. Step 2 (Brand) exposes logo size, position, padding, background and shape sliders on first run. Fix: logo upload and colour only; mark the step optional.
- DR-23 Medium. Week starts "Sunday" and sunday-first remains the default for the UAE; date format correctly set to DD/MM/YYYY.
- DR-24 High. Team step: "Add the people who quote, deliver and keep the books", roles "Crew", footer "Coaches are invited later". Fix: "Counter staff, Manager, Accountant" for cars; remove Coaches.
- DR-25 High. Plan cards say "Free during the trial. Prices and billing arrive with self-serve plans (Phase 6)": internal phase language, and Growth is preselected. Fix: "Free for 30 days. No card." and drop the picker until billing exists.
- DR-26 High. Finish screen says "Next, add what you rent. Each stage unlocks the next one." with P0/P1/P2/P3 badges and "Products, prices, inventory, calendar" (event wording); no car-specific "Add your first car" button. Fix: a car checklist with direct buttons. [16-launched-d]
- DR-27 High. New owner home is four zeros and "No pick-ups today": no next step. Fix: "Get ready" card (Add first car, Check rates, Take a test booking, Share booking link). [20-home-d]
- DR-28 Medium. Dubai preset shows an "Oman insurance and NOC" extra in a Dubai counter booking. Fix: filter extras by branch country. [24-new-booking-d]
- DR-29 Medium. Customer-facing self-booking: the only customer page is the post-booking link (`/q/[token]/booking`, documents and signature). There is no public search-and-book page or widget, which GCC competitors ship by default. I could not obtain the link in the UI (the "Copy customer link" button shows only a toast, so a person without clipboard access cannot see it); customer page not visually tested. Fix: show the link in a field with a QR code and WhatsApp share.
- DR-30 Low. Fleet empty state tells the owner to "Add a model, then add your cars" but Add car is the first action and the form is 30 fields; the plate has Plate code and Plate number as separate required-ish fields. Fix: 3-field quick add with "More details" disclosure.
- DR-31 Low. Sticky action bar covers fields on tall steps in full-page captures; on phone the bar sits over "Business phone" while typing. Verify no field is hidden when the keyboard is open.

### Accessibility (WCAG 2.2 AA, axe-core 4.10.2, wcag2a/2aa/21/22aa tags)

| Screen | Result |
| --- | --- |
| Sign in, Create account, Reset (desktop, phone, dark preference) | 0 violations |
| Security (MFA) page, code step | 0 violations |
| Onboarding step 1 to 6, desktop | color-contrast (serious, 2 nodes: step-number badge and `.opacity-80` text) |
| Onboarding, phone | button-name (critical): completed-step buttons in the compact stepper are icon-only with no name (3 to 4 nodes per step) |
| Workspace pages (Home, Bookings, Fleet, Invoices, Customers) | color-contrast (serious, 16 to 22 nodes: `.opacity-70` text and the `kbd` hint, rgb(163,171,185) on light) |
| Fleet and Bookings list | aria-allowed-attr (critical, 3 to 5 nodes: filter chips/class cards using unsupported ARIA) |

Other checks: keyboard-only tab order on sign-up is logical and focus rings are visible (2 px outline); skip link exists; field errors are rendered with `role=alert` and focus moves to the first invalid field (good). Gaps: no autocomplete on slug (fine), no show-password control, error summary says "Some fields need attention" with no list. Phone targets under 44 px: Terms/Privacy links (18 px), checkbox (18 px), "Save & finish later" (36 px), "Edit" (24x19), Fleet "Add"/"Take payment" buttons (32 px), sign-out (32 px). Dark mode: the app follows its own theme (html `data-theme=light` under a dark system preference); the auth screens stay light and pass contrast. RTL: forcing `dir=rtl` mirrors the layout correctly (logical CSS), but all copy stays English (Arabic is only a workspace-level catalog, not on auth) and the URL suffix `.renthatch.org` flips to `renthatch.org.` (needs `dir=ltr` on the slug field). [36-register-rtl-m, 35-signin-dark-d]

### Competitor benchmark (limited)

Search results could cover only some of the named products; TSD, RentCentric and Renteon returned nothing usable, so no claims are made about them.

| Product | Sign-up / trial signal | Source |
| --- | --- | --- |
| HQ Rental Software | Free trial, no card required; from $120/month for up to 10 vehicles (listing data, may be stale) | https://www.getapp.com/retail-consumer-services-software/car-rental/p/free-trial |
| RentSyst | Free trial, no card required (listing only) | https://www.getapp.com/retail-consumer-services-software/car-rental/p/free-trial |
| VEVS | 7-day trial, account in under 30 seconds, team helps with setup | https://www.vevs.com/free-trial.php |
| Car Rental Solutions | 14-day trial, no card, personalized onboarding | https://www.carrentalsolutions.com/free-trial.html |
| Booqable | 14-day free trial, no card (vehicles page) | https://booqable.com/industries/vehicles |
| CARS+ (Thermeon) | Free trial listed, pricing on request | https://www.capterra.com/p/10034564/Car-Rental-Software/ |

Takeaway: the market norm is a no-card trial with a very short sign-up and human-assisted setup. Rent Hatch's "Free trial, no card" is on par, but its time-to-first-value (7 fields + 6 setup steps) is longer than "account in under 30 seconds". Estimate (not sourced): a good target is a bookable first car within 5 minutes.

## Proposed redesigned flow (car-first, 4 short screens, then a checklist)

Principles: ask only what is needed to create the account; one question per screen on phone; no technical words; defaults from country; everything else becomes a checklist on Home.

Screen 0. Landing (or hero on Sign in): "Run your car rental business." Buttons: [Start free] [Sign in]. Small link "I rent event equipment".

Screen 1. Create your account (one column)
- Title "Start your free trial". Sub "30 days, no card."
- Email, Password (eye toggle, live rule ticks), [Continue].
- "Continue with Google" optional; "Already have an account? Sign in".
- Error inline under each field; duplicate email shows "You already have an account. Sign in" link.

Screen 2. Verify (can be skipped to explore, required before first customer message)
- "Enter the 6-digit code we sent to you@company.com." 6 boxes, auto-submit, [Resend in 30 s], [Wrong email?].

Screen 3. Your business
- Business name, Your name, Phone (UAE +971 prefilled), Country (UAE/Qatar/Oman, defaulted from locale). Preview line "Your page: desertwheels.renthatch.org (change)".
- Copy: "We set up Dubai car classes, rates and rules for you. You can change them later." Button [Create my workspace].

Screen 4. Quick start (replaces the 6-step wizard, all optional)
- Card "Add your first car": Make, Model, Plate, Daily price (prefilled from class), [Save car]. Link "Skip".
- Card "How will customers pay?": Pay at counter (default) / Online card (connect later).
- Then [Go to my dashboard].

Home (empty state)
- "Get ready to take bookings" checklist with progress: 1 Add your cars, 2 Check your prices, 3 Add your logo and colour, 4 Invite staff, 5 Connect card payments and email, 6 Turn on two-step verification, 7 Share your booking link (QR + WhatsApp). Each row has a button, time estimate and "Skip".
- The MFA banner is removed from the global top bar until go-live.

Returning user
- Sign in: Email > [Continue] > "Email me a link" (primary) or password (secondary, eye toggle) > code if MFA. Remember the last email on the device. Picker shows Cars/Events badge and "Sign out / use another account".
- Expired session: "You were signed out for safety. Sign in to continue" with email prefilled and `next` kept.

Copy fixes: "Warehouse" -> "Branch"; "Crew" -> "Counter staff"; "Ships from" -> "Pick-up from"; remove P0-P3 and "Phase 6"; Tax ID/EIN -> "TRN (tax registration number)".

Arabic: add an English / العربية switch on the auth header; translate the 4 screens first; keep email, URL and phone fields LTR.

## Priority order for the developers

1. Replace event wording and preview in the wizard (DR-17, 18, 19, 24, 25, 26). Small, high visibility.
2. Remove duplicated rent-type question and make step 4 optional by default (DR-01, 20).
3. Empty-home checklist and first-car quick add (DR-27, 30).
4. Sign-up simplification, inline password help, email verification (DR-02, 03, 04, 05).
5. Accessibility fixes: contrast of `.opacity-70` text, aria on filter chips, names for stepper buttons (axe items above).
6. Arabic on auth screens and picker badges (DR-15).

## Limits and cleanup

- Not tested: customer booking page `/q/[token]/booking` visually (link not retrievable in the UI), real email delivery (worker not run), magic link click-through, Arabic content (none exists on auth), screen-reader audio.
- Test data created: user `robert-qa+mwncedlh@example.test` (MFA enabled), workspace `desert-wheels-rentals-mwncedlh` (one car plate 12345, customer "Sami Test", booking R-DUB-00001 confirmed). The app has no self-service delete for accounts or workspaces, and I did not delete rows directly from the shared database. Cleanup is NOT done; please delete these via the console or a SQL script. No dev server was started by me. My helper scripts are in the session scratchpad under `robert/`.
