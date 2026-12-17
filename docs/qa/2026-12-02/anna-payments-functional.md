# Anna Martin - Payments functional QA (2026-12-02) - PARTIAL

Coverage is partial. The run was cut off once by a watchdog, and the existing e2e script is slow (about 110 s). I did not get to the manual edge-case passes.

## Defects
None observed in what was run. No defects are confirmed and none are ruled out for the untested areas.

## Pass list (existing script e2e-r1-payments.mjs against :3020, 11 of 12 checks seen)
1. Settings > Payments quick check explains the starting point.
2. The "Everything" preset adds Zelle, Venmo, cash, check and pay the driver.
3. Zelle starts off until details are added.
4. After saving, the quick check lists Zelle.
5. The customer quote page (390 px phone) offers other ways to pay; Zelle and pay the driver are shown.
6. Venmo is hidden while it is off or has no details.
7. Instructions show the real amount and order number, with no raw {amount} or {order} placeholders.
8. The phone layout has no horizontal overflow.
9. The customer's choice survives a reload.
10. Staff order page shows "The customer chose to pay ... by Zelle".

## Inconclusive
- "Recording the payment clears the promise banner": the script was killed by my 110 s timeout before printing this last check. Not verified.

## Not tested (not covered)
- Every other preset, method add/edit/rename/reorder/remove, validation (brackets, min>max, 40/600 char limits), Extra options, card extras (fee 0-4%), per-role access.
- Customer-side: deposit vs full, booked balance stage, limits and applies-to, expired, cancelled and unsigned quotes.
- Crew portal collect payment (coach, crew, unassigned staff), receipts in the outbox.
- Gift cards: issue, balance, cancel, redeem, throttle, reports and Payment Breakdown.
- Card settings webhook and whsec_ validation.
- Regressions: orders, refunds, car workspace.

## Side effects
The script ran fixture "reset" and created a quote. It also changed the demo workspace's payment settings (Zelle on with test details). I made no manual changes and created no staff users. No cleanup beyond that was needed or done.
