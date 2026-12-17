# Anna D - crew portal + card settings QA (2026-12-02)

## Setup notes
- `e2e-fixture-2b.ts booked` crashes on this DB: tries to insert a $0 check payment (amount_cents 0) because the product has no drop-off price (DB check constraint). Fixture/data issue, not product. Falling back to r1 quote fixture. Orders created by the earlier failed run may be left as quotes (Q-AUS-00100 etc.).
- Created fixtures via r1 quote: Q-AUS-00151 (09db541f-5596-4696-b1ca-eb7978d9a1b8) and Q-AUS-00152 (9bfeb857-a331-4795-b9d0-1615494af07a), total $47.63. Both booked as staff with $10.00 cash -> due $37.63. (Observation: staff booking accepted a $10 payment below the $14.29 30% deposit and still showed "Booked" - likely intentional for staff; noted only.)
- Helper scripts: ~/qa-anna-d
- Invited qa-anna-d-coach@ and qa-anna-d-crew@example.test (invite arrives as a one-time LINK in .data/mail, not a code). Coach assigned (lead coach) on Q-AUS-00151; crew assigned on Q-AUS-00152 only.
- Observation: after accepting the invite, the Coach landed on /freedom-fun-demo (staff app) while Crew landed on /coach/freedom-fun-demo (checking whether intended).

## Area 1 - crew portal Collect payment (as Coach on Q-AUS-00151, 390x844)
PASS: default amount = full due ($37.63); card shows "$37.63 due"; over-due $50.00 and $21.64 vs $21.63 due refused ("That is more than what is due. Check the amount."); 0.00, -5, empty refused ("Enter the amount you collected."); due recalculates after each payment.
- AM-D1 (Low) Raw validation text shown to coach: entering "abc", "1,5" or "." gives "Invalid input: expected number, received NaN"; 99999999999 gives "Too big: expected number to be <=1000000". Expected friendly message like "Enter the amount as a number, e.g. 25.00". Source: collectInput zod schema surfaced by collectPaymentAction (apps/web/src/server/actions/coach.ts ~L214 returns issues[0].message).
- AM-D2 (Low) Inconsistent copy: 0.001 -> "Enter the amount received." vs 0 -> "Enter the amount you collected."
- AM-D3 (Low) Input is lenient: "1e1" is accepted and records $10.00; " 5 " accepted as $5.00; "1.005" accepted and recorded $1.00 (silent rounding down via float). No harm to money math but unexpected.
PASS: double-tap on "Record cash" ($5.00, real double click) recorded exactly one payment (due 21.63 -> 16.63). Check with check number "Check #1043 <b>x</b>" $3.25 recorded (due 16.63 -> 13.38).
- AM-D4 (High/Medium, money) Second identical payment inside the same clock minute is silently dropped but reported as success. Steps: coach on Q-AUS-00151, Collect payment, Cash $2.00 -> "Recorded Q-AUS-00151. The customer gets a receipt." (due 13.38 -> 11.38); immediately Cash $2.00 again -> same green "Recorded ..." toast, but due stays $11.38 (no second payment). Cause (from code, confirmed by behaviour): requestKey = `crew:${orderId}:${cents}:${Math.floor(Date.now()/60000)}` in collectPaymentAction (apps/web/src/server/actions/coach.ts ~L221) dedupes legitimately separate payments of the same amount within a minute; the UI does not tell the crew nothing was recorded. A crew taking e.g. two $50 cheques in a row would under-record.
- Third fixture Q-AUS-00162 (0088fd7e-9d03-4165-ac9f-6189a572bb91) booked with $10 cash, no staff assigned (for the unassigned test).
PASS (server enforcement, replayed the Next server action with the crew/coach session): crew calling collect on an unassigned order (Q-AUS-00162) -> {"ok":false,"error":"This order is not assigned to you."}; coach not on the order (Q-AUS-00152 / 00162) -> same refusal; fully paid order -> "Nothing is due on this order."; amount 999 -> refused; method "zelle" -> refused (but message is raw zod: `Invalid option: expected one of "cash"|"check"`, part of AM-D1); wrong tenant slug -> 404; non-UUID order id -> generic error with reference. Crew on an unassigned order URL (/coach/.../orders/<A>) -> "Page not found".
PASS: crew (assigned) sees the card, default 37.63, notice "You are crew on this order"; crew check #77 $7.00 recorded, due recalculated 37.63 -> 30.63.
PASS: after full payment the Collect payment card disappears (immediately and after reload); Due line shows $0.00.
Note: the "Due $X - record it with Collect payment" text lives on phase 3 (Arrival) sheet, not phase 2 (Load); Load sheet has no payment text. Arrival sheet on B showed "Due $37.63 - record it with Collect payment".

## BLOCKER (2026-12-04)
The C: volume reached 0 bytes free (df: 140G used, 0 avail). Many leftover `%TEMP%\puppeteer_dev_chrome_profile-*` folders exist (from several testers/sessions; I cannot tell which are mine, so I deleted nothing). My own files total ~2.8 MB. Remaining work NOT done: staff-order payments list + receipt email check in outbox for the coach/crew payments, mobile layout screenshots review, Area 2 (card settings), and cleanup of qa-anna-d-coach/crew team users (disable) - none of it can run until space is freed.

## Re-check on commit 23e67fb (crew on Q-AUS-00152)
- AM-D4 FIXED: two real $2.00 cash collections in a row both recorded (22.63 -> 20.63 -> 18.63). Double-tap: one payment each time ($1.00 and $0.50, one toast, single deduction).
- AM-D1 FIXED: "abc", "1e1", "1.005", "0.001", "1.2.3", "12abc", "1 000", "5." -> "Enter the amount as a number, like 25.00."; 99999999999 -> "That amount is too large. Check it."; 0.00 -> "Enter the amount you collected."
- AM-D3 mostly fixed (1e1 and 1.005 now refused). Spec said "Use dollars and cents" for 1.005 - not observed; 1.005/0.001 give the generic number message (Low, wording only).
- AM-D5 (Medium, new) "1,5" is accepted and recorded as $15.00 (comma treated as thousands separator). A crew member typing 1,5 (meaning 1.50, European style) records ten times too much; only the "more than due" guard limits it. Reproduced: due 18.63 -> 3.63 after entering "1,5". Suggest rejecting commas or only allowing proper thousands groups like 1,000.50.
