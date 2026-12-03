# Payments QA round (2 Dec 2026): fixes

Branch `payments/release-1`. Each fix has a regression test.

## John Gonzalez: security and data integrity

| ID | Severity | Fix | Test |
|---|---|---|---|
| JG-01 | High | A refund made in the Stripe dashboard takes off at most what is still refundable on that payment; the card-fee part is noted on the refund, never subtracted from the order (`recordGatewayRefund`, money.ts). | stripe-events.test.ts "JG-01" |
| JG-02 | Medium | Refunding a gift-card payment (cancel, or a settled overpayment) puts the money back on the card it came from (`restoreGiftCardTx`). Order history says "back on the gift card". | gift-cards.test.ts "JG-02" |
| JG-03 | Medium | Crew Collect payment is capped at what is due with the order row locked (`capToDue` in `recordPaymentInTx`), so two taps at once record one payment. | payment-options.test.ts "JG-03" |
| JG-04 | Medium | Gift card on the quote page: stock is checked before the card is touched; if booking still fails afterwards, the office is alerted and the customer is told it will be confirmed. | code path (quote.ts) |
| JG-05 | Medium | Free gift cards need the refund permission (manager level); selling one still needs payment rights. With JG-02, gift-card money can no longer be turned into cash. | action check (gift-cards.ts) |
| JG-06 | Low | Stripe events are de-duplicated per workspace (`tenantId:eventId`). | stripe-events.test.ts "JG-06" |
| JG-07 | Low | An event for an order we do not have logs "order not found" (or "not recorded: …"), not "payment recorded". | code path |
| JG-08 | Low | "I'll pay by…" is limited to 10 per address per hour; the service refuses a promise above what the order owes. | payment-options.test.ts "JG-08" |
| JG-09 | Low | Gift cards: no past "use by" date, no fractions of a cent. | gift-cards.test.ts "JG-09" |
| JG-10 | Low | Promises, gift cards and crew collect are events-only for now (car rental is parked); kept by design, listed as a decision. | — |
| Fee refund | Low | Owner decision needed: should the card fee be refunded when an order is refunded? Today it is kept. | — |
| Info | Info | The Connect state is signed with its own key derived from the app secret, not the session secret itself. | connect.test.ts |

Suites after the fixes: core 150, payments 23, db 142 passed; web type-check clean.

## Anna A: Settings › Payments (and Dr Robert's overlapping notes)

| ID | Severity | Fix |
|---|---|---|
| AM-A1 | Medium | A switch the server refuses goes back to off, and the editor opens on the field to fix. |
| AM-A2 / AM-A6 | Low | Amounts accept "$1,000"; clear messages ("Enter an amount like 50 or 49.99", "Keep it under $1,000,000", "Use dollars and cents"); no silent rounding; hint says empty or 0 = no limit. |
| AM-A3 / DR-01 | Low / High | Long handles and bank details wrap on the settings card and the customer page. |
| AM-A4 | Low | A second click while a switch is saving is ignored. |
| AM-A5 | Low | "Cards online" says cards need a provider and points to Connect cards (or confirms they are connected). |
| Remove | Note | Remove asks once, inline. Re-added cash/check/pay-the-driver come back on. |
| DR-02 | Medium | Presets show "In use" or "Use this →". |
| DR-03 | Medium | Card extras look off while cards are not connected. |
| DR-04 | Low | "Pay from a bank account", "installments". Move buttons are 44 px on phones. |
| 404 wording | Note | "This page does not exist, or your account does not have access to it." |

## Anna B: customer quote page and staff order page

| ID | Severity | Fix |
|---|---|---|
| AM-B01 | Medium | The choice shows at once after "I'll pay by…"; the refresh catches up behind it. |
| AM-B02 | Medium | Office email subject "Payment: …" (was "Card payment"); body names the order, amount, part and method. |
| AM-B05 | Medium | Every way money is recorded settles the promise (booking with a payment, record payment, gift card, card), so the staff note shows what is really left. Test: payment-options.test.ts "AM-B05". |
| AM-B06 | Medium | Once booked, the customer page only shows a promise for the balance. |
| AM-B10 | Medium | The booked page shows the total paid, not the last payment. |
| AM-B03 | Low | "I'll pay the driver". |
| AM-B04 | Low | A change of method within 10 minutes is still told to the office (same method stays throttled). |
| AM-B07 | Low | Record payment starts on the customer's chosen method (pay the driver → cash). |
| AM-B09 | Low | Saved order lines keep stable keys: no hydration mismatch. |
| AM-B11 | Low | A no-deposit quote only says "or pay in full now" when cards are on. |
| AM-B12 | Low | Customer links that no longer work show a customer page ("This link is not valid any more"). |
| AM-B13 | Low | Cancel without a reason shows the error on the Reason field. |
| AM-B08 | Info | Staff can book with less than the deposit (their call); kept. |

Suites: core 150, payments 23, db 143 passed; web type-check clean.
