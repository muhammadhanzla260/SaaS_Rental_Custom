# Dr Robert: usability + accessibility review of live Rent Hatch (4 Dec 2026)

Site: https://app.renthatch.org (origin/main 436c0aa = PR #10 payments release 1 + PR #11 sign-up asks cars or events).
Persona: a first-time US party/inflatable rental owner (ads from Jan 2027); secondary: a US car-rental owner.
Method: my own headless Chromium (Playwright) at 1440x900 and 390x844 (touch), axe-core 4 (WCAG 2.0/2.1/2.2 A and AA tags), keyboard Tab sweep, manual contrast maths. I did not use the shared Chrome (Anna's session). No money, no card, no gateway key entered. Nothing live was connected: card payments, Connect with Stripe and QuickBooks are all unavailable on this server (see DR-01), so every customer payment was an "I'll pay by..." promise, a gift card, or a staff-recorded payment. Screenshots: `docs/qa/2026-12-04/robert-shots/`. Data created: see `manifest-robert.json`.

## Verdict

**Not ready for Jan 2027 ads as a "payments are easy" product. Ready as a "quote, sign, pay-by-Zelle/cash and track it" product after six fixes.**

What is genuinely good: the owner's "How do you get paid?" screen is the clearest payments setup I have seen in this category (four ready-made choices, a switch per method, plain "quick check" sentences, {amount}/{order} placeholders, no jargon on the main path). With nothing connected an owner can offer Zelle, Venmo, Cash App, cash, check, bank transfer, pay-the-driver and "Other" in about 2 minutes, and the customer sees them on the quote's pay step with the owner's own wording and the exact amount and order number filled in. The customer flow (Review, Policies, Sign, Pay) is short, readable, 390px-clean (no sideways scroll on any page), has visible focus, and axe finds only contrast issues on it.

What blocks the design rule "setup is very easy and works with nothing connected":
1. The first thing a new owner sees after onboarding is that customers have **no way to pay** (the customer is told to phone). Nothing is on by default. (DR-02)
2. "Connect with Stripe" does not exist on the live server; cards need pasted API keys, while onboarding promises "Connect in 2 minutes". (DR-01)
3. The owner is **never told** a customer chose Zelle/Cash App/etc. (the alert email is skipped when no alerts address is set, and none is asked for). (DR-03)
4. Gift card plus deposit gives the customer a **wrong balance** on the pay page. (DR-04)
5. Booking can be blocked by a "State" requirement that has no field. (DR-05)
6. Cars owners get event wording on payments and a binary "counter or card" question. (DR-09)

Scorecard (0 to 5, 5 best): first-run clarity 3.5, payment setup (offline) 4.5, payment setup (cards) 1.5, customer pay page desktop 4, customer pay page mobile 3.5, error messages 2.5, owner follow-up after a promise 1.5, accessibility of customer pages 3, accessibility of owner screens 3.5, cars-owner experience 2.5. Overall 3.0 of 5.

## 1. Tasks, steps and times

Times: "script" = wall time measured in my automation (server and page responsiveness, no human think time); "est." = my estimate for a first-time human, labelled as an estimate.

| Task | Screens / clicks | Measured (script) | Est. first-time human |
|---|---|---|---|
| Events sign-up: email + password + terms, 6-digit code (read from DB, SELECT-only), business form, create workspace | 3 screens (email, code, business), about 12 inputs/clicks | register to code screen 6 to 11 s; code to business form about 6 s; create workspace 8 s | 2 to 3 min (plus waiting for the real email) |
| Onboarding wizard, 6 steps (profile, brand, warehouse, email and payments, team, review and launch) | 6 screens, "optional" on most | launch click to done 6 s | 4 to 8 min (warehouse step needs a street pick, a code and a tax rate; see DR-12) |
| Mandatory two-step verification (owner role) | 4 screens (required notice, password, QR, backup codes) then "I saved them" | about 10 s | 3 to 5 min (needs an authenticator app on the phone) |
| First product (name, 3 service-mode prices, 6 included hours, 2 owned) | 1 form, 3 tabs touched, 1 save | save about 4 s | 2 to 3 min |
| First quote sent (customer, event, address, item, Send quote) | 1 long form + a customer drawer, about 25 inputs | Send quote 4.5 s | 4 to 6 min |
| Customer: open link, review, agree to 4 policies, sign, pay step (desktop) | 4 steps, 1 + 4 + 2 + 1 taps | quote first load 5 to 10 s | 1.5 to 2.5 min |
| Customer: choose a method and confirm | 2 taps (method, "I'll pay by X") | n/a | 15 to 30 s |
| Owner: set up Zelle/Venmo/Cash App/bank/other via "Everything" preset | 1 preset click + 5 text fields + 5 saves + 5 switches | n/a | 3 to 5 min (the preset leaves 5 methods off and asks for placeholders to be replaced) |
| Owner: record the payment and book | order page, "Payment options", method, amount, "Record" | about 17 s | 1 min |
| Owner: cancel with refund | 1 modal, reason + choice + confirm | about 6 s | 1 min |
| Cars sign-up through quick start | same 3 screens + a 1-screen quick start, plus mandatory 2FA | create workspace 10 s | 4 to 6 min |

## 2. Findings

Severity: Critical (blocks the main job), High (customer or owner loses money, trust or a booking), Medium (confusion, rework), Low (polish).

### Payments and money

**DR-01 (High) Connect with Stripe is not available live; copy promises it.**
Screens: onboarding step 4, Settings > Payments, Settings > Workspace & brand > Payments.
Owner experiences: onboarding says "Stripe: Cards and wallets. Connect in 2 minutes." and pre-selects it, but the card box shows only "Publishable key / Secret key (use sk_test_ until you go live)". Settings > Payments shows "Connect cards" which leads to the same two key fields in a different part of settings (Workspace & brand > Payments tab, which also has a webhook address and signing secret to paste into Stripe's developer pages). The "Connect with Stripe" button (code: `connect.ready`) never renders. `.env.production` on this machine has empty STRIPE_CONNECT_CLIENT_ID and platform key, consistent with what the live UI shows. A bounce-house owner will not know what a secret key or webhook is; this is exactly the first failure the payments study predicted. Accounting shows "QuickBooks is not set up on this server yet. Ask your Rent Hatch admin to add the QuickBooks app keys." Owners ARE the customer of the SaaS; there is no admin to ask. That is a dead end shown to every owner.
Fix: do not ship ads until Connect is configured on live, or hide the cards promise and the QuickBooks card behind the flag. Change the onboarding Stripe tile to "Cards: connect after launch, takes 2 minutes" and make "Manual only" the zero-friction pre-selected default. Put "Advanced: API keys" only behind Connect. Replace "Ask your Rent Hatch admin" with "Coming soon" or hide it. Make "Connect cards" go to Settings > Payments, not a second, different payments page.

**DR-02 (High) With nothing connected, customers hit a dead end by default.**
Screen: customer pay step; Settings > Payments.
Experience: after onboarding, nothing is switched on. The customer, after signing, reads "QA1204-ROBERT-Events Party Rentals hasn't switched on card payments yet. Please call (512) 555-0100 to pay and book." There is no method to pick, and the "Everything"/"Cash" presets are opt-in. The owner sees this only in the small quick-check card on the payments page ("Customers have no way to pay on the quote page yet. They are told to call you."), not at the moment of sending the first quote (the order screen and "Send quote" give no warning). Onboarding review says "Messaging & payments: Platform sender · Stripe", suggesting payments are done when they are not.
Fix: seed the account with one safe default (for example "Pay the driver / pay on delivery" or "Cash or check", editable, clearly shown) so a first quote can always be paid. If not, block "Send quote" with an inline "Customers cannot pay yet. Turn on a way to pay (1 click)" action. Change the review summary to "Cards: not connected. Customers will pay by: none yet".

**DR-03 (High) The owner is not told when a customer promises to pay offline.**
Screens: owner notifications, order page, Home.
Evidence: after the customer tapped "I'll pay by Zelle", then switched to Cash App, the database shows two `payment_alert` messages to the office with status `skipped`, reason "No alerts email set". The new owner is never asked for an alerts address (onboarding has "Customer-facing email (optional)" only). The only trace is a blue note at the top of the order page (works well: "The customer chose to pay $165.00 by Cash App (in full). Record the payment when it arrives and this note clears itself.") and nothing on Home/Action needed (it still showed "All clear" with 0 open when a quote was unpaid and a promise was pending, before I booked). The customer was told "will confirm your booking when the payment arrives", so a silent owner means an unconfirmed paying customer.
Fix: default the alert address to the owner's sign-in email; add promised-payment orders to "Action needed" ("Customer says they paid by Zelle. Confirm?"); show the same count on the Orders list.

**DR-04 (High) Gift card with a deposit shows a wrong balance and total.**
Screen: customer pay step with a gift card applied.
Evidence (order Q-AUS-00002, total $165.00, $25.00 gift card): "Pay in full $140.00" (correct); "Pay deposit $49.50 ... The balance of $140.00 is due on the event day" and summary "Balance of $140.00 on the event day, or pay $140.00 in full." Deposit $49.50 plus balance $140.00 is $189.50, more than the $165.00 order. The summary also has no "Gift card -$25.00" line, and "Total" still says $165.00. After the card was applied the owner order page correctly shows the gift card as a $25.00 payment.
Fix: after a gift card, recompute: remaining $140.00, deposit min($49.50, remaining), balance remaining minus deposit ($90.50). Add a "Gift card" line to the summary. Add a test.

**DR-05 (Medium to High) "Still required to book: Billing address, City, State, ZIP" with no State field.**
Screen: owner order page, Edit billing.
Evidence: the order's billing form has street, city, ZIP (and Mapbox pick) but no State input; after I typed city and ZIP by hand the list still demanded State (and Billing address). It cleared only after picking a Mapbox street suggestion. Without a Mapbox match (new subdivision, typo, offline) an owner cannot book. The same state field exists in the "Add customer" drawer, so the data model has it. A first-time owner also hits this wall when the customer is "optional address". Booking is the money step, so this is expensive.
Fix: add State to the billing form, or derive it from ZIP; label the requirement "Pick the billing address (start typing the street)".

**DR-06 (Medium) Raw email-server error shown to the owner after "Send quote".**
Evidence: toast "Quote marked as sent; email queued (Can't send mail - all recipients were rejected: 550-The mail server could not deliver mail to 550-qa1204-robert-cust@renthatch-qa.test. The account or domain may not exist, 550 they may be blacklisted, or missing the proper dns entries.)". The cause here is my .test address, but a real typo gives the same wall of text; the message is long, the toast disappears, and the DB keeps the message `queued` with that error. The status chip stays "Quote sent".
Fix: "We couldn't email this customer: check the address. You can copy the quote link instead" with a persistent banner and a "Copy link" button on the order.

**DR-07 (Medium) Gift card entry: errors vanish.**
Screen: customer pay step, "Have a gift card?".
Evidence: an invalid code shows only a transient dark toast "No gift card with that code." which overlaps the method list on mobile; there is no inline error text beside the field (WCAG 3.3.1, 4.1.3). A successful code changes numbers but shows no confirmation sentence ("Gift card GC-... applied: -$25.00").
Fix: inline `role="alert"` message under the input; inline success line; keep the input value.

**DR-08 (Medium) Mobile pay step: choice and its instructions are far apart.**
Screen: customer pay step at 390px.
Evidence (c14-m-Zelle-selected.png): eight full-width 56px method tiles are stacked; after tapping "Zelle" the highlighted tile is at the top and the instruction text plus the "I'll pay by Zelle" button are below the seventh tile, off screen. A customer sees nothing happen. After the promise the confirmation card replaces the list (good). 
Fix: render the instructions and button directly under the selected tile (accordion) or scroll to them; two-column tiles on phones.

**DR-09 (Medium) Cars owners see event wording and a thin payments question.**
Screens: cars onboarding quick start; cars Settings > Payments.
Evidence: quick start asks "How will customers pay? At the counter / Online card" only. Settings > Payments for a car business reads "Pay on the quote page, save the card, charge the balance on event day", "Pay the driver on delivery". Sign-up defaults to Cars (the default radio) with country United Arab Emirates, so a US car owner must notice the country select; the first branch is "Main branch, Dubai" and phone placeholder. The public booking page says "Online booking is not open yet. Call us on +15125550100" until set up, with no link to set it up from the page (expected). The home checklist is helpful (8 steps, test booking).
Fix: use "reservation / pick-up" wording per vertical; offer the same presets in the cars quick start; default country from browser time zone for US zones (currently only Gulf zones map).

**DR-10 (Low to Medium) Customer cannot copy or open the payment target.**
Evidence: "Send $49.50 by Zelle to qa1204-zelle@... Put Q-AUS-00001 in the note." is plain text. On a phone the customer must select text. 
Fix: "Copy email" and "Copy amount" buttons; Venmo and Cash App deep links (`venmo.com/handle`, `cash.app/$tag`) when the template contains a handle.

**DR-11 (Low) Preset cards say "In use" when the card half is not working; Venmo and Zelle presets create switched-off, half-filled methods.**
Evidence: after "Everything": three of four presets show "In use" while cards are "Not connected"; Zelle and Venmo are created OFF with placeholder text "[your Zelle email or phone]", and the quick check lists "Zelle is off", "Venmo is off" (clear, good). Cash App/bank/other added through "Add another" are off with placeholders and each needs its own Save plus switch (about 3 clicks each).
Fix: after a preset, open the first incomplete method with the cursor in the one required field; keep Save and switch as one step ("Save and offer").

### First run, wording and flows

**DR-12 (Medium) Onboarding step 3 is the heaviest "optional" step.**
Warehouse requires a code (a blank code errors "Use 2-8 letters or numbers, like AUS" when you press Continue, while the field looks optional), a street pick, a sales tax rate (0 default) and mile rates ("as in Odoo" appears in the owner-facing text). Phrases like "pick-up orders pay no travel, as in Odoo" and "Odoo" are internal jargon.
Fix: generate the code from the city; remove "as in Odoo"; default tax from ZIP or say "0% until you set it".

**DR-13 (Medium) Mandatory two-step verification interrupts launch.**
After "Launch workspace" and "Go to my workspace" the owner is forced to install an authenticator app, scan a QR and save 10 codes before seeing the product (about 3 to 5 min est.). It is justified (owners can move money) but it is the first impression of the product.
Fix: allow a 7-day grace with a banner, or allow email codes first.

**DR-14 (Low) Home checklist and onboarding overlap.**
Home asks again to "Add your locations", "Set sales tax", "Connect email sending", "Invite your team" right after the wizard covered the same. Setup shows "1 of 7 done" (14%) immediately after completing a 6-step wizard.
Fix: mark the wizard's items done.

**DR-15 (Low) Quote email "Send quote" vs "Payment options · book" vs "Save draft".**
Three buttons with similar weight; "Payment options · book" is disabled with a yellow list explaining why (good), but the term "book" is not explained to a new owner. The Payment options dialog has four tabs ("Record Payment Received", "Submit Order Without Payment", "Send Quote Only", "Collect Tip") with title-case labels and a duplicated explanation line; the "Collect Tip" tab and a "Tip for Party Coach" row are shown to an owner who has no coaches.
Fix: simplify to "Record a payment" and "Book without payment"; hide tips when there are no coaches.

**DR-16 (Low) Cancel screen wording.**
Good: three clear outcomes (Wallet credit, Refund, Rain check), "Choose a reason." error, "Email ... that the order is cancelled" switch. Issues: for a payment recorded as Cash App the refund summary says "$165.00 handed back (cash or check)", which is wrong for an app payment; the order afterwards shows "Cancelled: Customer changed plans. Reopen it to make changes." and the customer link says "This order was cancelled. Please contact ... if this is a surprise." (fine, but a cancelled customer with a refund gets no refund line on that page).
Fix: per-method wording ("Pay back via Cash App yourself, then tick 'Paid back'"); show the refund and how to expect it on the customer page.

**DR-17 (Low) Reports for money are real but empty-state heavy.**
Payments, Receivables, Payment Breakdown and Gateway Reconciliation all load and reconcile with my $165 payment and gift card. Receivables chart axis reads "$0.01 / $0.01 / $0" with all zeros; Gateway Reconciliation says "Match the gateway reference against your Stripe dashboard" to owners with no Stripe. 
Fix: hide gateway reports until a gateway exists.

### Not tested (and why)
- Card payment, Apple/Google Pay, ACH, Pay later, Cash App Pay and the card fee on the customer page: no gateway is connected on live and I must not add keys. The pay page for those methods is untested; the settings for them are visible but disabled ("Connect cards first").
- Card-fee-on-refund checkbox: only appears for card payments; not reachable.
- Crew "Collect payment" in the coach app: needs a crew invite and phone login; not exercised.
- QuickBooks connect: "not set up on this server".
- Mobile owner screens beyond Settings > Payments (390px, no overflow, switches 40x24).

## 3. Accessibility (WCAG 2.2 AA)

Automated axe-core on: sign-up, code, business form, onboarding steps 1 to 6, Home, Products, New product, Order page, Payment options dialog, cancel dialogs, Settings > Payments (desktop and mobile), Workspace > Payments, Accounting, Gift cards, Reports, Invoices and Payments, customer quote steps 1 to 4 (desktop and mobile), after-promise and booked states, cars quick start, cars Settings > Payments, cars booking page. Sign-in, sign-up, code, business form, Home, Settings > Payments, Accounting, Reports, Gift cards (empty), Products and the cars screens: 0 violations. No horizontal overflow at 390px on any customer page or Settings > Payments.

| ID | WCAG | Impact | Where | Detail | Fix |
|---|---|---|---|---|---|
| A-01 | 1.4.3 Contrast (Minimum) | Serious | Customer quote steps 1 to 4: step labels "1 · Review", "2 · Policies"... | #9aa2af on #f3f4f6 = 2.33:1 (13px) | use a text colour of at least 4.5:1 (about #6b7280 on that grey) |
| A-02 | 1.4.3 | Serious | Customer pay step: "will confirm your booking when the payment arrives" and "Your booking is confirmed once ... receives the payment" | #9aa2af on white = 2.57:1 (12px); this is the key sentence about when a booking is real | same grey token (text-fg-3) is used for helper text on many screens; raise it |
| A-03 | 1.4.3 | Serious | Brand initials badge "QP" on customer header and onboarding | white on #5672e6 = 4.24:1 (bold 14px) for the tenant's default theme tint | derive badge text colour from contrast, or darken the tint |
| A-04 | 1.4.3 | Serious | Order page helper text ("The concierge base and the additional-time rate...", "optional, shared with the crew"), gift cards table headers (th) | #9aa2af on white = 2.57:1 (11.5 to 13px) | same fix |
| A-05 | 1.4.3 | Serious | Payment options dialog warning and danger sub-text | 4.05:1 and 4.47:1 (12px) | darken the /80 opacity variants |
| A-06 | 2.5.3 Label in Name | Serious | Onboarding step navigator (6 buttons) and order page cards | `aria-label="Step 2: Brand & theme"` does not contain the full visible text ("Brand & theme Logo and colours"); the voice-control name does not match | start the accessible name with the visible text |
| A-07 | 4.1.2 Name, Role, Value | Serious | Payment options dialog, option row | nested interactive: a focusable control inside a control row (axe `nested-interactive`) | move the inner button out of the row element |
| A-08 | 3.3.1 / 4.1.3 Error identification, Status messages | Medium (manual) | Customer gift card entry; Send quote email failure | errors only as transient toasts, no inline text; toast text was not found in any `role=status/alert` element when I queried it | inline `role="alert"` text; keep toasts as a second channel |
| A-09 | 2.5.8 Target Size (Minimum) / 44px guideline | Low (manual) | Customer pay step "Pay a different way" (127x20), "Have a gift card?" (113x20); agreement checkbox input 18x18; owner Settings > Payments switches 40x24, Edit 50x32, "Connect cards" 36 high on mobile | meets 24px AA only for some; below the 44px comfort target the review brief asks for | pad the links to 44px; larger switch hit area |
| A-10 | 4.1.2 / ARIA radio pattern | Low | Customer method tiles (`role=radio` on buttons) | every tile is a separate Tab stop (8 stops) instead of one group with arrow keys; works, but long for keyboard and screen-reader users | roving tabindex with arrow keys |

Positives: skip link on every page; visible 2px focus outline (#2c4fe0) on every focusable I tabbed (16 stops on the pay step); form labels programmatically associated on owner Settings > Payments (switches named "Offer Zelle" etc.); sign-up errors move focus to the first invalid field (code reviewed and seen); password rules listed as a checklist; terms links are padded. Customer pages do not follow dark mode (they stay light): acceptable, not a failure. Sidebar contrast flagged once during a fade-in animation; a rerun showed 0 violations (not reported).

## 4. Competitor comparison (payment setup, brief)

| | Rent Hatch (live now) | Booqable | Goodshuffle Pro | InflatableOffice |
|---|---|---|---|---|
| Card setup | paste Stripe pk/sk (Connect button hidden, DR-01) | "Connect with Stripe" button in Settings > Payment providers, then choose the checkout amount (partial, full, none) ([source](https://help.booqable.com/en/articles/2752430-how-to-manage-payments-online)) | methods are switched per account/project in Billing Settings: online credit card, ACH eCheck, Affirm, cash/check info; Standard plan or above; ACH US only ([source](https://help.goodshuffle.com/en/articles/2093973-how-to-change-my-payment-options)) | choose a merchant service (Square, PayPal, Fiserv, others) under Settings > Merchant Services; some need an application and a quote ([source](https://rental.software/support/topic/accepting-credit-cards-online)) |
| Works with nothing connected | Yes for manual methods, but off by default (DR-02) | "Pay later" option at checkout; payments optional ([source](https://help.booqable.com/en/articles/2752430-how-to-manage-payments-online)) | cash/check payment info can be left on or turned off per project ([source](https://help.goodshuffle.com/en/articles/3596394-how-can-i-turn-off-cash-or-check-payments-for-my-projects)) | PayPal is just an email address and a tick ([source](https://rental.software/support/topic/accepting-credit-cards-online)) |
| Manual wallets (Zelle, Venmo, Cash App) as first-class | Yes, with templates and placeholders (differentiator) | "Cash / other" only (per the earlier payments study) | not documented as first-class | not first-class |
| Per-method switches, extra card methods | yes (cards-gated) | some methods are turned on in Stripe's dashboard, not in Booqable ([source](https://help.booqable.com/en/articles/11131572-payment-methods-you-can-enable-in-booqable-via-stripe)) | per project toggles | per gateway |
| ACH | in settings, needs cards | via Stripe where available | yes, US only, 3 to 5 business days to settle ([source](https://help.goodshuffle.com/en/articles/1626076-accepting-ach-e-check-payments-transfers)) | via some gateways |
| Accounting | QuickBooks card shows "not set up on this server" | integration | QuickBooks sync of invoices, card payments and refunds ([source](https://help.goodshuffle.com/en/articles/2940250-quickbooks-integration-how-it-works)) | not checked |

Takeaway: Rent Hatch's offline-method design is ahead of all three; its card setup is behind Booqable until Connect is live. Goodshuffle's per-project toggles in one Billing Settings place are the benchmark for "very flexible"; Rent Hatch has them on one page, which is better, but the card half sits on a second page. Competitor facts are from vendor help pages as returned by search on 4 Dec 2026; the InflatableOffice page is a third-party host of its support content and should be reconfirmed. Earlier detail is in `docs/research/2026-12-02/payments-study.md`.

## 5. Recommended order of fixes before ads (Jan 2027)
1. DR-01 and DR-02: configure Connect on live or hide cards and QuickBooks; give every new workspace a default payable method and a send-quote warning.
2. DR-03: default the alert email to the owner; promised-payment orders appear in Action needed.
3. DR-04 and DR-05: gift card plus deposit maths; State field or ZIP lookup.
4. DR-06, DR-07, DR-08: friendly email error, inline gift card errors, instructions next to the chosen method on phones.
5. A-01 to A-07 (one shared grey and one badge colour fix clears most of the axe list).
6. DR-09: cars wording and country default.

## 6. Cleanup status
Per instructions I did not delete orgs; cleanup is central. Created: 2 users, 2 organizations (prefix QA1204-ROBERT-), 1 customer, 1 product, 3 orders (1 cancelled and refunded), 1 gift card, 8 payment options, 2 payment promises, 1 payment, 1 gift card payment, 1 refund; two-step verification is on for both logins. Full list in `docs/qa/2026-12-04/manifest-robert.json`. No SQL writes were made (read-only session). Local scratch files (browser sessions, authenticator seeds) are in the session's temp folder, not in the repo.
