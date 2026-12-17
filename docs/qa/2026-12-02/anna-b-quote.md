# Anna B - quote/payments QA (2026-12-02)

Env: localhost:3020, rental_fix, freedom-fun-demo. Scripts in ~/qa-anna-b. Quote used: Q-AUS-00098 ($47.63 total, $14.29 deposit, balance $33.34).

## PASSED so far (phone 390px)
- Sign flow (review > 5 policies > waiver > sign > Pay) works; no horizontal overflow on Pay step; no page errors.
- Pay step lists Zelle, Cash, Check, Pay the driver (+ Alexa's qa-alexa-* options, ignored); Venmo hidden.
- Instructions show real amount and order number ("Send $14.29 by Zelle to pay@freedomfun.test. Put Q-AUS-00098 in the note."); amount changes to $47.63 when "Pay in full" is chosen; Check text shows the order number.
- Choice survives reload ("You chose to pay $14.29 by Cash."); "Pay a different way" returns to the list; choosing another replaces the previous one.
- Office alert is throttled: several choices within 10 min produced one alert email.

## DEFECTS
- AM-B01 (Medium) No feedback after "I'll pay by X": POST returns 200 but the screen stays on the option list with the button still active for 4+ s; the "You chose to pay..." state only appears after a manual reload. Seen for Zelle, Cash and Pay the driver. Customer may tap repeatedly or think it failed.
- AM-B02 (Medium) Office alert email subject is "Card payment: Q-AUS-00098 · Quinn Tester" although the customer chose Zelle/Cash (body says "chose to pay the deposit by Zelle. Record the payment when it arrives"). Misleading subject, and the body has no amount or link to the order. Outbox: 2026-12-02T18-09-36-960Z and 2026-12-03T18-34-36-089Z office files.
- AM-B03 (Low) Button label "I'll pay by Pay the driver" is ungrammatical.
- AM-B04 (Low, observation) Because of the 10-minute throttle the office alert said "Cash" while the customer's final choice was "Pay the driver"; a later change is never alerted.

## Staff order page (desktop 1440), Q-AUS-00098
Passed: banner "The customer chose to pay $14.29 by Cash (the deposit). Record the payment when it arrives and this note clears itself." shows on order; Record payment modal ("Payment options" on quote, "Record payment · $X" once booked) works; booked order's quote page shows "You're booked, Quinn! The balance of $42.63 is due on Apr 2." (47.63 - 5.00, correct); after recording the full balance the banner is gone.
- AM-B05 (Medium) Banner amount wrong after partial payments. Customer promised $14.29 (deposit). Staff recorded $5.00: banner still said $14.29 (should be $9.29 rest). Staff then recorded $9.29 (deposit now fully paid, $14.29 total): banner said "chose to pay $5.00 by Cash (the deposit)" (should be gone, or show the balance). It lags/miscomputes; persists across reloads until the full $33.34 was recorded.
- AM-B06 (Medium) Customer page after booking still shows the stale promise: Pay the balance screen says "$42.63 for Q-AUS-00098. You chose to pay $14.29 by Cash. Freedom Fun USA will confirm your booking when the payment arrives." The order is already booked and the amount due is $42.63; the text is wrong and contradictory.
- AM-B07 (Low) Record-payment modal defaults the method to "Check" although the customer chose Cash; staff must change it. (Observed Method shown "Check", button "Record Check Payment".)
- AM-B08 (Info) A $5.00 payment (below the $14.29 deposit) booked the order (status Quote sent -> Booked). Probably by design for staff, but no warning that the deposit isn't met.
- AM-B09 (Low) Hydration mismatch console error on staff order page (random ids ln-dur-*, ln-surf-* differ between server and client; OrderBuilder LinesSection).

## More results
Passed: unsigned visitors only see the Review step (?step=pay / ?pay=1 ignored; /booking and /print 404, bad token 404); expired quote shows "This quote has expired ... call (512) 555-0100" with no buttons (expiry set via DB on my own test orders, no staff UI for it); cancelled order shows "This order was cancelled. Please contact Freedom Fun USA if this is a surprise." with no pay buttons, staff banner gone after cancel, customer cancel email accurate ("Nothing was paid on this order"); cancel modal requires a Reason; pay-in-full promise banner "chose to pay $47.63 by Zelle (in full)"; no-deposit quote shows "Nothing to pay today... Book it" then "You're booked ... balance $47.63"; no overflow at 390 px or 1440 px.
- AM-B10 (Medium) Fully paid page (Q-AUS-00098, payments $5.00 + $9.29 + $33.34 = $47.63) shows "Paid $33.34" (looks like only the last payment) with Balance $0.00. Customer-facing total is wrong.
- AM-B11 (Low) No-deposit quote: summary says "$47.63 due on the event day, or pay in full now" but the step offers only "Book it", no pay-in-full or other-ways list. After Book it the screen did not change until reload (same as AM-B01); the booked page then offers "Pay $47.63".
- AM-B12 (Low) Unknown/unsigned customer 404s say "you are not a member of this organization" (staff wording) on customer links.
- AM-B13 (Low) Cancel order modal without a reason: no clear error text found beyond the "Reason" label (order stays); acceptable but silent.
- Not tested: server-side refusal of a pay choice on an unsigned quote (server action not callable from UI); card/Stripe path (not in scope).
Leftover data: quotes Q-AUS-00098, 00153-00157 (customer qa-quote@example.test) remain; no deletions made.
