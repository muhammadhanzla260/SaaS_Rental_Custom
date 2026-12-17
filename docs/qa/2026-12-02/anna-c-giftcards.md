# Anna Martin - Gift cards QA (2026-12-02), env :3020, workspace freedom-fun-demo

(findings appended as I go)

## Notes on environment
- Helpers in ~/qa-anna-c (own folder). Gift cards page lists max 500 rows (limit(500) in listGiftCards) and the workspace has ~800 qa-alexa cards, so page is very slow (10-20 s per load).

## Passed so far (issue form, UI)
- Amount 0 -> "Enter the gift card amount."; -5 -> same message; 10001 -> "Keep a gift card at $10,000 or less."; bad email "not-an-email" -> "Enter a valid email." (all server-side, nothing created).
- Valid issue "qa-anna-cash" $25 cash -> card GC-KXQ8-6PE7 created, top of list.

## Defects
- AM-C1 (Medium, KPI): Gift cards page lists/counts only the newest 500 cards (listGiftCards limit(500)); KPIs "Active cards", "Cards issued" and "Balance still to be used" are computed from that list, so they show 500 / 500 and a balance of $35,000.00 when more cards exist (~800 here). Evidence: page text at start of session. File: packages/db/src/services/gift-cards.ts listGiftCards; apps/web/src/app/[tenant]/gift-cards/page.tsx. (Unrealistic volume for a normal shop, but numbers silently wrong.)
- AM-C2 (Low, validation message): amount "abc" and "1,000" show the raw Zod text "Invalid input: expected number, received NaN" under Amount instead of a friendly message. "1,000" (thousands separator) is refused. File: packages/core/src/payment-options.ts giftCardSchema.amount (z.coerce.number without custom invalid_type message).
- Pass: $10,000.00 accepted (GC-9R7E-KTBC); 10.999 rounds to $11.00; each "paid by" (cash, card, check, venmo, cash app, free) issues a card.
- AM-C3 (Low): the issue form accepts a "Use by" date in the past (2020-01-01); card GC-82R5-YMN8 is created already "Expired" with no warning. Expected: validation or confirmation.
- Pass (customer quote, Q-AUS-00158, 30% deposit $14.29, total $47.63): unknown code -> "No gift card with that code."; lowercase with spaces ("gc f9we hnrb") accepted; $11 card (< deposit) pays $11, order NOT booked, balance due recalculated to $36.63; second card $30 pays $30 (card used up, $0.00), deposit covered -> order booked ("Pay the balance" stage shown); re-using the used-up card -> "This gift card has no balance left."; code shorter than 8 chars -> button disabled.
- Pass (Q-AUS-00159): card $60 larger than total pays exactly $47.63, "Your gift card paid $47.63. $12.37 is left on it for next time.", Deposit to book $0.00, order books.
- Pass (Q-AUS-00160): expired card -> "This gift card has expired."; cancelled card -> "This gift card was cancelled."; unsigned quote: gift card box is not shown at all (server check not exercised from UI).
- Pass: throttle: 10 wrong codes from one address then the 11th and 12th (12th was a valid card) -> "Too many tries. Try again in 60 minutes, or call Freedom Fun USA." Note (guess, not tested): key comes from x-forwarded-for via clientKey(), so it is only as strong as proxy configuration.
- Pass (staff order page, Q-AUS-00160): "Use a gift card on this order": expired -> "This gift card has expired."; cancelled -> "This gift card was cancelled."; $25 card paid $25.00, payments list shows "Gift card · GC-KXQ8-6PE7", balance due $22.63.
- AM-C4 (Low/Info): on the staff path, redeeming $25 (>= $14.29 deposit) on a "Quote sent" order does not book it (customer path books it). Order stays "Quote sent" with "Deposit paid $25.00". Also the order history line reads "Payment Q-AUS-00160 · gift_card · $25.00" (raw method key).
- AM-C5 (Medium, money): cancelling an order that was paid by gift card with "Refund": modal says "$0.00 back to the card, $25.00 handed back (cash or check)." -> a gift card payment is treated as cash handed back. Result: "Refund of $25.00." recorded, order Cancelled. The gift card balance is NOT restored (see below).
- Result (cancel with gift card payment, "Refund" chosen): order cancelled, "Refund of $25.00." recorded, card GC-KXQ8-6PE7 stays "Used up" $0.00 (balance NOT restored). Payment Breakdown shows Refunds -$25.00 / Refunded $25.00. So the customer's gift card value is only recoverable as cash handed back, not as card balance. Wallet credit / rain check options were not exercised. Cancelled order still shows "Balance due on event day $33.34".
- Reports (this month): Payment Breakdown has "Gift Card" row (115 payments, $2,504.24), Check, Zelle, Cash, "Refunds -$25.00", Card fees column present ($0.00; no card payments in data); Gift Cards report Used total $2,504.24 equals the Gift Card line; qa-anna rows: used/remaining/status correct (venmo card $60: used $47.63, remaining $12.37; expired card remaining $0; cancelled $0). Report shows "Showing 500 of 834 rows" (CSV has all).
- AM-C6 (Low, report semantics): Payment Breakdown "Received"/"Net" ($2,624.03) include Gift Card payments, i.e. money counted again when the card was sold (the report note admits it). Not a bug by design but Net is not cash in the bank; also card sales (issuance) appear nowhere in Payment Breakdown.
- Pass: Payment Breakdown "Cash App" row appears after a Cash App payment ($14.29); totals add to the cent ($2,706.58); Card fees column present, $0.00 (no card payments; card fees not testable here).
- Not verified (Q-AUS-00158): one attempt to record a Cash App payment of $6.63 on a booked order showed "Some fields need attention" twice with no visible field error (a Check payment on the same order worked; Cash App worked on another order). Possibly my select handling; mark as unconfirmed.

## Not done
- Viewer/other-role checks (cancel card refused server-side, issue refused): the server on :3020 went down (connection refused) and the disk reported 0 MB free, so roles alex/priya/sam were not tested. Wallet-credit / rain-check cancel paths not tested.

## Cleanup
- Cards I created (qa-anna-*) cannot be deleted from the UI; they remain (some cancelled). Orders Q-AUS-00158..00161 (qa-quote@example.test) remain. Helper scripts in ~/qa-anna-c.

# Round 2 (commit 23e67fb): roles and re-checks

## Roles on /gift-cards
- Admin (alex), Manager (priya), Accountant (morgan): page, issue form, check balance and Cancel card buttons all present.
- Sales (sam): page, issue form and check balance present; no Cancel card buttons (UI). Issuing a "Free" card -> refused: "Your role can sell gift cards but not give them away free. Ask a manager." A $5 cash card issued fine (GC-32VU-VEDG). PASS.
- Viewer (own invited user qa-anna-c-viewer@example.test): page opens, issue form absent, no Cancel card buttons, Check a balance works. PASS (UI). Server-side refusal of issue/cancel for the viewer could not be driven (Next server action ids not found by my script); code reading shows requirePermission('payments.record') / ('payments.refund') in apps/web/src/server/actions/gift-cards.ts. NOT proven at server level for viewer.

## Fix re-checks
- AM-C5 FIXED: cancel with Refund on a gift-card-paid order (Q-AUS-00163, card GC-H63D-BMBB $15): modal says "$15.00 back on the gift card.", order cancelled, card back to $15.00 Active.
- AM-C1 FIXED: KPIs now 828 active / 836 issued with "Newest 200 listed; use Check a balance..." note.
- AM-C2 FIXED: "abc" -> "Enter the amount as a number, like 25.00."; "1,000" now accepted ($1,000.00 card).
- AM-C3 FIXED (partly verified): past "use by" 2020-01-01 creates no card; the form keeps the date. I did not capture the message text (no inline error under the field; probably a toast).
- AM-C4 FIXED (history): "Payment Q-AUS-00163 · Gift card GC-H63D-BMBB · $15.00". The "press Book" prompt is in the redeem toast (code: gift-cards.ts line 55); I could not see it because the page reloads straight after redeeming and the toast is gone. Observation: staff redeem of $20 on Q-AUS-00164 left the order "Quote sent" as designed.
- AM-C6 FIXED: Payment Breakdown now has "Gift card (redeemed, not new money)" (117, $2,539.24), "Gift cards sold" (835, $70,191.00), "New money received $70,474.68", Refunded $40.00, Net $70,434.68. Arithmetic checks to the cent (91.51+87.38+57.16+47.63+70,191.00 = 70,474.68).
- Cash App on a booked order: PASS (Q-AUS-00161 booked, $33.34 Cash App recorded). Earlier failure on Q-AUS-00158 not reproduced.
- Customer redeem on quote still works after fixes: $15 card on Q-AUS-00163 -> "Your gift card paid $15.00."; deposit covered -> order booked.

## New observation
- AM-C7 (Low, report, likely): the $15 restored to the gift card by a cancel is listed in Payment Breakdown as a refund (Refunds -$40.00 includes it) and subtracted from Net, while the redeemed $15 was never counted as new money (the card was counted when sold). So Net is understated by money that stayed on the card. Based on arithmetic of the figures above; not confirmed with an isolated test.

## Cleanup
- Deleted my own Chrome profile folders (~/qa-anna-c/prof-*). One folder remains in %TEMP% (puppeteer_dev_chrome_profile-TQkmUP, 12/4 12:16 AM) and could not be deleted (in use); may be mine from an earlier run or another tester's.
- Left in place: qa-anna-* gift cards (cannot be deleted in UI), orders Q-AUS-00158..00164, invited team member qa-anna-c-viewer@example.test (active, viewer; please disable/remove), helper scripts in ~/qa-anna-c.
