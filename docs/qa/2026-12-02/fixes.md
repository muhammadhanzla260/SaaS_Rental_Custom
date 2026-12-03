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
