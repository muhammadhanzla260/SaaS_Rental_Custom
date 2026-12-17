# PR #16 post-merge QA - Anna Martin, 2026-12-08

Build: origin/main 2829145 (production build, `next start`, own port 3047). Own throwaway DB qa_anna_pr16 on 127.0.0.1:54329, migrated from scratch, seed-demo run. MESSAGING_DELIVERY=outbox, PLATFORM_SMTP_URL blank, MFA_ENFORCE=warn, Stripe/Square/PayPal/QBO keys blanked, @example.test only. Desktop 1440x900 and phone 390x844. Evidence: docs/qa/prs/PR-16/anna-evidence/*.png.

## Result per step
| Step | Result | Notes |
|---|---|---|
| 1 e2e-c5-signup.mjs | PASS (all checks, 0 page errors) after fixing my environment | First run had 4 failures (Home checklist, fleet, returning sign-in) because I had not set MFA_ENFORCE=warn: the prod build forced the 2FA screen. Not an app defect. An earlier run on `next dev` also failed on timing only. |
| 2 /register blank | PASS desktop + phone | Nothing selected; Continue stays on /register with "Choose what you rent out to continue."; also with email, password and terms filled; error clears on pick. No sideways scroll (s2-*.png). |
| 3 ?vertical variants | PASS | events and cars preselect that option. boats, EVENTS, CARS, empty, repeated param, %00: nothing selected, HTTP 200. |
| 4 events full path | PASS | Verify URL carries rents=events, business screen has events preselected, country US. Onboarding is the 6-step event wizard (Business profile, Brand, Warehouse...), no Quick start, no "Main branch". DB: verticals=[events], USD, US. Cars: cars preselected, country AE, lands on car Quick start. DB: verticals=[cars], AED, AE. |
| 5 resume | PASS | Sign-up (events chosen) then sign-in with unverified account goes to /verify-email without rents, then code, then /register with NOTHING selected (choice lost on the sign-in path, so it is asked, as designed). Submitting without a choice is blocked with the message, clears on pick, then creates the workspace. "Wrong email" link keeps vertical for events/cars and drops it for boats. The 403 console line on the unverified sign-in is expected. |
| 6 signed-in user | PASS | /orgs "Create another workspace" links to /register with no param; /register asks, nothing selected. Invite email CTA "Create my account" (server/auth.ts:108) points to /register with no param: SEEN in code only, same page as above. |
| 7 tabs and heroes | PASS | Sign in / Create account tabs keep ?vertical=events or cars, drop invalid values. /sign-in, /register, /reset-password (also with ?vertical=cars) show the events hero on desktop; hero hidden on phone. Cars hero copy contains UAE/Dubai wording only under ?vertical=cars (expected). |
| 8 CARS_ENABLED=false | PASS | No chooser at /register, /register?vertical=cars or ?vertical=events (0 radios). Sign-up via ?vertical=cars: verify URL rents=events, business screen no chooser, workspace verticals=[events], USD, event wizard. /orgs shows Events. |
| 9 QM-16-04 country | CONFIRMED (see AM-01) | |

Not exercised by me (assigned to John/Robert): crafted-POST server tests, Arabic copy review, first-time-user clarity.
Car-tenant smoke (QM-16-05): the tenant I created via the new cars sign-up got verticals=[cars]; an existing car tenant from seeds was not exercised (BLOCKED: not run).

## Defects
### AM-01 (Low, guess on severity) QM-16-04 confirmed: country silently changes when switching to Cars
Area: apps/web/src/app/(auth)/register/business-form.tsx:28-30.
Steps: signed in verified user, /orgs, Create another workspace (/register, nothing chosen, country defaults US). Pick country United Kingdom (or Canada), then click "Cars & vehicles".
Expected: country stays, or a visible note explains why it cannot.
Actual: dropdown shrinks to US, UAE, Qatar, Oman and country becomes United States with no message. Switching back to Event & equipment keeps United States, so the user's GB/CA choice is lost. Evidence: s9-GB-cars.png, s9-CA-cars.png. Impact: a UK/Canada business that taps the wrong option first gets a US workspace unless they notice. QA rule says wrong-market defaults escalate; I rate Low because it only occurs on a deliberate toggle and the field is visible, but the owner may want Medium.

### AM-02 (Medium) US event workspace shows a UAE phone example when the phone is invalid
Area: business-form.tsx (phone error), likely the message text in the auth copy (not located).
Steps: sign-up with events, business screen (country United States, placeholder "+1 512 555 0100"), enter phone "555 010 4477", Create my workspace.
Expected: error example for the chosen country (e.g. +1 512 555 0147).
Actual: "Check the phone number." and "Enter a phone number, like +971 50 123 4567." (a UAE number). Wrong-market copy on a US events page. Evidence: s9-us-badphone.png. Not caused by PR #16 (guess: pre-existing); live impact: yes for any US customer mistyping a phone.

### Environment notes (not defects)
- Prod build forces 2FA unless MFA_ENFORCE=warn; the e2e script assumes warn.
- On `next dev` the e2e fails on timing (compile delays); use a production build.
- QM-16-02 not re-checked.

No High or Critical defects found. Nothing found that contradicts the OK ON LIVE verdict.

## Cleanup
Server on 3047 stopped (no listener). Database qa_anna_pr16 dropped (a follow-up query against it failed with connection error, as expected). Worktree Rental_qa-pr16-anna removed and pruned; my helper scripts and logs removed. Nothing in rental_property or any other DB was touched. Local mail files lived inside the removed worktree. No real email was sent. Screenshots kept in docs/qa/prs/PR-16/anna-evidence.
