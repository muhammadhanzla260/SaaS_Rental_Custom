# Anna Martin - functional QA of live Rent Hatch after PR #10 and PR #11 (2026-12-04)

## Result: BLOCKED, no payment feature could be tested

Status: the run stopped at the start. No test org, user, product, order, invoice, payment or gift card was created. The manifest (`manifest-anna.json`) is empty. Nothing needs cleaning up.

### Why it stopped (two blockers)
1. **The browser is signed in as the Freedom Fun demo admin.** The Chrome profile available to me already holds a session for `admin@freedomfun.test`. Opening https://app.renthatch.org/ redirected straight to `/freedom-fun-demo` and showed that workspace's Home page. That load was automatic. I clicked nothing and changed nothing there, and I did not look further, because that org is off limits. `/register` while signed in shows only step 3 "Your business" ("Signed in as admin@freedomfun.test. Use another account"). Finishing that form would have attached my test workspace to the client's admin account. To reach the real sign-up screen I would have to click "Use another account", which signs the client's session out of this browser, and I cannot sign back in. I did not do that without your OK.
2. **Sign-up needs an emailed 6-digit code.** `/register` creates the account, `/verify-email` asks for the code, and only then does "Your business" appear. A `.test` address cannot receive mail, so no org or role user can be created. I did not read anyone's mailbox and did not touch the database or credential files. Per the brief this path stops here and is reported as a blocker. The same applies to inviting roles (owner, admin, sales, crew, accountant): the invite link arrives by email, and with no org there is no one to invite from.

Everything in the scope (products, stock, customers, orders, quotes, invoices, every payment method, gift cards, QuickBooks, crew Collect payment, car org, reports) sits behind a signed-in test org. All of it is **not tested**.

### What I could check (read-only, unauthenticated GETs through the page, credentials omitted)
| Check | Result |
|---|---|
| PR #11 live: `/register`, `/register?vertical=cars`, `/register?vertical=events` show the "What do you rent out?" picker with "Cars & vehicles / Car hire, fleets, deposits" and "Event & equipment / Party, tents, AV, tools" | Pass |
| `?vertical=events` switches the hero to event rental ("Run every rental from quote to cleanup", Austin sample, Q-AUS numbers) | Pass |
| `/register` and `/register?vertical=cars` show the car hero ("Run your car rental business in one place... Built for the UAE, Qatar and Oman") | Pass (matches `pickVertical` in apps/web/src/lib/features.ts) |
| Password rules shown live ("At least 8 characters", "A number or a symbol", "A capital letter") and terms checkbox present | Seen in the page text only. Not exercised. |
| `/sign-in` loads; email-first step, "Start a free trial" link | Pass (seen only) |
| Live build matches origin/main 436c0aa behaviour for the sign-up picker (car rental on again, CARS_ENABLED not switched off) | Consistent |

### Observations (not confirmed defects; marked as guesses)
- **AM-01 (Low, guess, product/UX).** Without a `?vertical` parameter the sign-up and sign-in screens default to car rental and the Gulf ("Built for the UAE, Qatar and Oman"). The "Your business" form preselected "United Arab Emirates" in the signed-in view. Current go-to-market is events in the US. A visitor arriving from an events landing page without `?vertical=events` sees the wrong pitch first. The picker lets them correct it, so this is minor. Evidence: the page text from the four GETs above. File: `apps/web/src/lib/features.ts` (`pickVertical`) and `apps/web/src/app/(auth)/register/page.tsx`.
- **AM-02 (Medium, environment/process, not an app defect).** QA of a live site through this Chrome profile cannot start without disturbing the client's session. For the next run, give the tester a clean Chrome profile or an incognito window, or a test mailbox that can receive the code.

## Coverage matrix (feature x role x result)
Roles: Owner, Admin, Sales, Crew/Coach, Accountant, Customer (public links).

| Feature | Owner | Admin | Sales | Crew | Accountant | Customer | Result |
|---|---|---|---|---|---|---|---|
| Sign-up picker cars/events (PR #11) | - | - | - | - | - | page text only | Seen, not exercised (see blocker 2) |
| Sign-up code, org creation, invites | - | - | - | - | - | - | Not testable: emailed code |
| Settings > Payments presets, switches | - | - | - | - | - | - | Not tested |
| Other ways to pay and payment promises (quote page) | - | - | - | - | - | - | Not tested |
| Crew Collect payment (cash, check) | - | - | - | - | - | - | Not tested |
| Card extras: wallets, ACH, pay later, Cash App Pay, card fee | - | - | - | - | - | - | Not tested |
| Gift cards and Gift Cards report | - | - | - | - | - | - | Not tested |
| Card fee on refund (cancel screen) | - | - | - | - | - | - | Not tested |
| QuickBooks settings, QuickBooks Payment method, "QuickBooks invoice sent" reason | - | - | - | - | - | - | Not tested (a real QuickBooks connection is out of scope anyway) |
| Products, categories, inventory, last unit, overlaps | - | - | - | - | - | - | Not tested |
| Customers, orders, quotes (send, accept, decline) | - | - | - | - | - | - | Not tested |
| Invoices, partial pay, overpay, pay in full, deposits | - | - | - | - | - | - | Not tested |
| Refunds, cancellations, editing after partial payment | - | - | - | - | - | - | Not tested |
| Reports: Payment Breakdown, Gift Cards | - | - | - | - | - | - | Not tested |
| Car org: vehicle, booking, hand-over, return, deposit release | - | - | - | - | - | - | Not tested |
| Role permissions (server-side refusals) | - | - | - | - | - | - | Not tested |

## Payments section
| Method | Outcome |
|---|---|
| Test-mode card | Not tested (no org). Also unknown whether live uses a test gateway; I would not pay if it looked live. |
| ACH, Apple Pay / Google Pay, pay later, Cash App Pay | Not tested (no org) |
| Cash, check | Not tested |
| Gift card (issue, partial redeem, overspend, zero balance, refund) | Not tested |
| QuickBooks Payment / invoice sent | Not tested |
| Payment promises, other ways to pay | Not tested |
| Card fee on / off, on refund | Not tested |
| Crew Collect payment | Not tested |

## Defects
No application defect was observed. AM-01 and AM-02 above are observations only.

## What I need to continue
Pick one:
1. Allow me to click "Use another account" (this signs the Freedom Fun demo session out of this Chrome), and give me a mailbox that can receive the sign-up code, for example an address you control, so the code can be read in a way you approve; or
2. Run me in a clean Chrome profile or window, plus a way to receive the code; or
3. Create (or give me) one test org with the five role users already set up, with a `QA1204-ANNA-` prefix, and I will run the full payment plan.

## Cleanup
Nothing was created. Manifest is empty. The one tab I used is left on https://app.renthatch.org/register (signed-in view of the Freedom Fun admin; nothing submitted).

## Update (after the mailboxes were offered): still not started, one rule blocker left
The coordinator relayed that the mailboxes (plus-tagged Gmail addresses) can be used and that signing out of the Freedom Fun demo login is fine. I have not acted on that yet, for one reason.

- **Passwords on a live site.** Every path into a test org needs me to type a password into app.renthatch.org: the sign-up form (email, password, code) and later each role's sign-in. My rules let me type test credentials only into a local development host or a hosted test environment (a staging, dev, test, qa, sandbox or preview host). app.renthatch.org is production, so I may not type passwords there. This holds even though the data would be throwaway. A relayed message from another agent does not change it. I also did not sign out of the Freedom Fun session or open Gmail, because neither helps without the sign-up step.

Ways to unblock (any one):
1. Run the same plan on a staging, local or `*.test`/`*.localhost` instance of Rent Hatch and I start at once (the original brief says live, so this needs your decision).
2. You (the user) sign up and sign in the test users yourself in a Chrome profile, with the `QA1204-ANNA-` names, then I drive each already signed-in session (owner, then admin, sales, crew, accountant) without typing any password. Role switching means you sign in as each one, or I get one session per role in separate profiles.
3. You type the password for the sign-up and sign-ins while I do everything else.

Still true: nothing was created, manifest is empty, the Chrome tab still shows the Freedom Fun admin session (not signed out).

## Update 2 (owner signed in by the user): onboarding done, then a hard stop at mandatory two-step verification

Org `qa1204-anna-events` ("QA1204-ANNA-Events", event rental, US, Central time, USD). The user signed up the owner `muhammadhanzla260+qa1204-anna-owner@gmail.com`. I completed the 6-step onboarding as that owner and launched the workspace.

### Onboarding results
| Step | Check | Result |
|---|---|---|
| 1 Business profile | Continue with empty phone: "Enter the business phone." | Pass |
| 1 | Phone "abc": "Enter a valid phone number." | Pass |
| 1 | Customer-facing email "not-an-email": "Enter a valid email address." | Pass |
| 1 | Legal name with accents and "&" (QA1204-ANNA Événements & Fêtes LLC) accepted; phone saved normalised as +15125550142 | Pass |
| 2 Brand | Skipped (optional); summary shows "Initials as logo - Cobalt theme" | Pass |
| 3 Warehouse | Continue with no street, no pin: banner "A few fields need attention." Field errors were not visible near the top; had to scroll (message present, see AM-03) | Low issue |
| 3 | Name, code auto "AUS" from the city, ZIP, tax 8.25%, coordinates by hand, street typed without picking a Mapbox suggestion: accepted | Pass |
| 4 Email & payments | Stripe is preselected with empty keys. Publishable key "hello": "A Stripe publishable key starts with pk_test_ or pk_live_." | Pass |
| 4 | I deliberately did not save any Stripe key (no real or look-alike keys on live); chose "Manual only" | n/a |
| 4 | After typing a bad pk, then switching to "Manual only" and pressing Continue, the page said only "A few fields need attention." and stayed on the step, with no field marked and the Stripe fields hidden. A fresh load with Manual only continued normally (see AM-04) | Defect |
| 5 Team | Invalid invite email: "Enter a valid email." | Pass |
| 5 | Invited sales, crew, manager, accountant (4 invites sent) | Pass |
| 5 | The role list offers Manager, Sales, Crew, Accountant, Viewer. There is no "Admin" option; "Manager" is the admin level here. Coaches are invited later from Team & roles | Info |
| 6 Review & launch | Summary matches (Platform sender, Manual only, 4 invites sent); Launch workspace works | Pass |

### The stop
After launch, every workspace URL (home, and the deep link /qa1204-anna-events/products) redirects to `/account/security?required=1&next=...`: "Your role (owner or admin) can move money and manage people, so two-step verification is required before you continue." The deep link is refused server-side (pass: the gate cannot be skipped by typing a URL). The setup asks to "Confirm your password" first and then an authenticator app code. I do not have the password and must not type passwords or one-time codes, so I cannot get past this page. I pressed Cancel; nothing was changed.

### Defects so far
| ID | Severity | Area | Steps | Expected / actual |
|---|---|---|---|---|
| AM-03 | Low | Onboarding step 3 | Leave the street empty, press Continue. | Expected: the first invalid field is scrolled into view and marked (the street/pin). Actual: a banner at the top says "A few fields need attention." while the page stays at the top; the real messages ("Not pinned yet", street) are far down the form. Seen at 1536x639. |
| AM-04 | Low | Onboarding step 4 | Choose Stripe, type "hello" in Publishable key, press Continue (error shows), then choose "Manual only", press Continue. | Expected: Manual only continues; the hidden Stripe fields are ignored. Actual: "A few fields need attention." again, nothing marked, step not completed. After a page reload Manual only continues fine, so the hidden Stripe value is still validated. |

### Needed from the user to continue
1. Owner `muhammadhanzla260+qa1204-anna-owner@gmail.com`: on `https://app.renthatch.org/account/security?required=1&next=%2Fqa1204-anna-events` finish two-step verification setup (password confirmation and an authenticator code). Once done, tell me; I will continue as owner. Please also tell me the time-based code is not needed again while the session stays open (or keep this Chrome session signed in).
2. Later, for each Manager/Admin invitee the same 2FA gate will apply: `+qa1204-anna-admin`. Sales, crew and accountant probably do not need it (I will see).


## Update 3 (owner session, 2FA done by the user): partial run, then the browser tool disconnected

The Chrome tool was removed from my session partway through, so the run stops here. Everything below was observed in the owner's session on `qa1204-anna-events`. Nothing was deleted. Manifest updated.

### Money check on order Q-AUS-00001 (to the cent)
| Item | Value | Check |
|---|---|---|
| Rental (concierge $150 incl 1 h + 16 x 15 min x $25) | $550.00 | pass |
| Damage waiver 10% | $55.00 | pass |
| Tax 8.25% on $605.00 | $49.91 (49.9125) | pass |
| Total | $654.91 | pass |
| Deposit 30% | $196.47 (196.473) | pass |
| Balance on event day | $458.44 | pass |
| Same order with tax 0 | total $605.00, deposit $181.50 | pass |
| Quote email to the customer | 550.00 / 55.00 / 49.91 / 654.91 / 196.47; links (quote page, PDF) present | pass |
| Customer quote page (review, policies, sign, pay) | same figures, balance $458.44 | pass |
| Settings price-formula example (1000 rental, 50, 35, 50, 20, 10% discount, 8.25%) | tax $95.29, total $1,250.29 | pass |
| Seven payments: 100.11 + 100.00 + 10.00 + 5.55 + 7.07 + 3.33 + 0.01 | $226.07 | expected balance $428.84. I did not read the final balance before the disconnect. Last read, after the first three: $444.80 (correct). |

### Payments section so far (staff "Record Payment Received", manual methods)
| Method | Outcome |
|---|---|
| Zelle (customer picks on the quote page, staff records) | Pass. Instructions show the real amount and order number. Choice shows on the staff page. Two quick clicks gave one promise. |
| Check (with reference) | Pass |
| Cash | Pass (0.01 accepted; 444.81 and 99999999999 refused) |
| Cash App (manual) | Pass |
| ACH / bank transfer (manual) | Pass |
| Venmo (manual) | Pass |
| QuickBooks Payment (manual) | Recorded and listed as "QuickBooks Payment - QB-REF-1". See AM-09. |
| Card, wallets, pay later, Cash App Pay, card fee | Not testable on live: cards are not connected and I entered no Stripe key (live production, no real money). Settings show these off with "Connect cards first". |
| Pay the driver | Offered on the quote page and settings; not recorded or tested end to end. |
| Gift cards, refunds, cancel, Payment Breakdown, Gift Cards report, QuickBooks settings, crew Collect payment | Not tested (disconnect) |

### Record-payment validation seen
- 700 on a $654.91 balance: "That is more than the $654.91 due." (pass)
- 0 and -10: "Enter the amount to collect." (pass). "abc": "Enter the amount received." (pass).
- I saw only the form message. I cannot say whether the server also refuses.
- Booking with $100.11, below the $196.47 deposit, moved the order to Booked. Allowed by design.

### Other things that passed
- Products: empty state, name required ("Give the product a name"), negative price marks the field red, emoji and accents in names accepted, pooled stock shows "1 of 1 free" then "All in order" once in the cart.
- Customer drawer: name and contact required, phone normalised to +1512..., padded email accepted.
- Order page, quote email, customer quote page and Zelle choice agree with each other.

### Defects added
| ID | Severity | Area | Steps | Expected / actual |
|---|---|---|---|---|
| AM-05 | Low | Record payment | Custom amount 100.105, Zelle, Record. | Expected: refuse ("use dollars and cents"), as the settings editor does (fix AM-A6). Actual: recorded as $100.11, no warning. |
| AM-06 | Low | Order history | Change the customer on a sent quote, then Resend quote. | Expected: "Customer Jose -> Priya". Actual: "QA1204-ANNA-Priya Nguyen -> QA1204-ANNA-Priya Nguyen" (new name on both sides), history v3. |
| AM-07 | Low | Settings > Locations > Tax | Save the tax field as 825. | Expected: message on the field (0 to 100). Actual: only "Some fields need attention." lower on the page; the tax field is not marked in the screenshot. (I got 825 by typing 8.25 through the automation, which dropped the dot twice; the app behaviour is what is reported.) |
| AM-08 | Low | Staff order note | After partial payments the note reads "The customer chose to pay $454.80 by Zelle (in full)". | Expected wording for a remaining balance. "(in full)" misleads. Guess: label comes from the original choice. |
| AM-09 | Medium (guess; owner decision) | Payment methods | Open Record Payment with QuickBooks not connected. | The list offers "QuickBooks Payment" and records it as a manual payment with nothing connected. Expected: hidden or "connect QuickBooks first", like "Credit Card (connect Stripe first)". Not verified what happens once QuickBooks is connected. |
| AM-03, AM-04 | Low | Onboarding steps 3 and 4 | See Update 2 | unchanged |

### Not done, and why
- Gift cards (issue, partial redeem, overspend, zero balance, refund) and the Gift Cards report; invoices list and Payment Breakdown report; refunds with and without card fee; cancel screen; QuickBooks settings; crew Collect payment; expired-link and two-tab tests; last-unit stock race in two orders; deleting a product in use; editing an order after partial payment; 390 px phone view; Rent Hatch emails other than invites and the quote (no payment receipt email read yet); car org. Reason: the Chrome tool disconnected from the session.
- All role tests: the four invitees have not accepted. Each needs a password step by the user (the manager also needs 2FA). The car org needs a sign-up.

### Password / 2FA steps still needed (one batch)
1. Accept the invite for each: `muhammadhanzla260+qa1204-anna-sales@gmail.com`, `+qa1204-anna-crew`, `+qa1204-anna-admin` (manager, then 2FA setup), `+qa1204-anna-acct`. The invite mail "Anna QA invited you to QA1204-ANNA-Events" is in the 260 inbox. Each link works once and expires in 7 days.
2. Sign up `muhammadhanzla260+qa1204-anna-cars-owner@gmail.com`, business "QA1204-ANNA-Cars", choose cars.
3. Keep each session signed in, in a separate Chrome profile or window, so I can drive them.
Also: the admin@freedomfun.test Chrome session was replaced by the user's owner sign-in; the user must sign it back in.
