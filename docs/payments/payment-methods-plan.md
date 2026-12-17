# Payment methods: full plan to match and beat the competitors (local implementation)

Decided 2 Dec 2026 that the plan must cover every payment option the competitors offer, not only Stripe. Local only: sandboxes and test modes, no live money, no push.
Sources: `docs/research/2026-12-02/payments-study.md` (Booqable seen in the trial; Bounce Rental Solutions seen on 26 Nov plus help pages; InflatableOffice and Event Rental Systems read only) and the Rent Hatch code. Items tagged READ were not tried hands-on. Sizes and times are my estimates.
The Stripe-specific steps are in `implementation-plan.md`; they are Phases A and B below.

## 0. Owner decisions (2 Dec 2026) and the design rule that follows

Decisions:
1. Market: US only for now; expand later (so UAE and EU methods, iDEAL and Bancontact, are parked).
2. Square comes right after Stripe; PayPal after Square.
3. Card fee, gift cards and pay-the-driver are in scope now.
4. In-person card taking is in scope now.
5. iPOS Pay: finish it, do not remove it.

Design rule from the owner: **payments are the owner's biggest pain, so setup and daily use must be very easy and very flexible.** What that means in the build:
- **Works on day one with nothing connected.** A new workspace can take bookings with cash, cheque, Zelle and other manual methods before any provider is linked; connecting a provider is an upgrade, never a blocker.
- **One screen, plain words, one question first:** "How do you want to get paid?" with ready-made choices (for example "Cards online", "Cards and Zelle", "Pay the driver on delivery", "Deposit now, rest on event day"). Each choice turns on the right methods and deposit rules; the owner can fine-tune afterwards.
- **Every method is a switch.** On or off, renamed, reordered, with limits, per location, any time, with no developer or support call.
- **Flexible per order.** Staff can change the deposit, take a payment by any method, split one payment across methods, record a payment received outside the system, and refund to the original method or as credit, on a single order.
- **Many ways to ask for money:** pay link by text or email, QR code, pay in person on the card reader, pay the driver.
- **Never a dead end.** A "Why can't my customer pay?" check explains in plain language what is wrong (provider not verified, method off, amount below the pay-later minimum) and what to click to fix it.
- **No jargon:** no "gateway", "SMTP", "API key" on the basic path; those live under Advanced.
- **Safe to try:** test mode, a "take a $1 test payment" step, and every connection can be disconnected or switched without losing order history.

Consequences for the phases below: manual methods (D) and the "How do you want to get paid?" setup move up to the first release together with the foundation; gift cards (G) and in-person (H) are now scheduled work, not on demand; iPOS joins as a finished provider (see section 3).

Open items these decisions create:
- **In-person card taking needs the right route.** A phone's Tap to Pay normally needs a native iPhone or Android app, which Rent Hatch does not have. The practical route in the web app is an internet-connected smart card reader (Stripe Terminal readers, or Square Terminal), which a web page can drive, and Stripe has a simulated reader for local testing. Tap to Pay on the phone itself would need a native app later. To be confirmed against Stripe's current Terminal docs before building; the owner would buy readers (about a few hundred dollars each, to be checked).
- **iPOS Pay needs its developer documentation and a sandbox account.** The code only has a placeholder and a terminal id field; I do not have iPOS's API details, so Phase "iPOS" cannot start until you provide the docs and sandbox access.
- **Gift cards are a liability.** Balances, expiry rules and refunds need checking per US state before launch.
- **Card fee is restricted** in some states and by card brand rules; it ships off by default with a warning.

## 1. Every payment option the competitors have, and where Rent Hatch stands

### 1a. Gateways (who processes the card or bank payment)
| Provider | Booqable | Bounce Rental Sol. | InflatableOffice | Rent Hatch today | Plan |
|---|---|---|---|---|---|
| Stripe | Yes (one-button connect) | Yes (one-button connect) | No | Yes, pasted keys only; no event webhook | Phases A, B |
| Square | App (beta) | Yes | Yes (login to authorise) | No | Phase E |
| PayPal | App (beta) | No | Yes (account email) | No | Phase F |
| Adyen, Mollie, Teya, Mercado Pago | Apps (beta) | No | No | No | Phase I, only if a market needs one |
| Global Payments, Fiserv (apply, days to weeks) | No | No | Yes | No | Phase I, probably via a partner |
| Moneris, Bambora (Canada) | No | No | Yes | No | Phase I, only if Canada is targeted |
| Authorize.net | No | No | Ended Mar 2026, new one planned | No | Not planned |
| iPOS Pay | No | No | No | Placeholder only | Remove or finish; decide |

### 1b. Methods the customer can pay with
| Method | Booqable | Bounce Rental Sol. | InflatableOffice | Rent Hatch today | Plan |
|---|---|---|---|---|---|
| Credit and debit card | Yes | Yes | Yes | Yes (Stripe) | Have |
| Apple Pay, Google Pay | Yes | Yes | Not stated | Not explicit | Phase C |
| Pay later (Affirm, Afterpay, Klarna) | Klarna | Yes | No | No | Phase C (Stripe), Phase E (Afterpay on Square) |
| Local methods (iDEAL, Bancontact) | Yes | No | No | No | Phase C, only for EU customers |
| Bank debit (ACH) | Not stated | Manual only | Yes (some gateways) | Manual only | Phase C |
| Payment link sent to the customer | Yes | Yes | Yes | Yes (quote link) | Have; add "text me a pay link" |
| Cash, cheque | Yes | Yes | Yes | Yes (manual) | Have |
| Custom labelled method (Zelle, Venmo, Cash App) | "Other" | Yes, owner names it | Payment types | No | Phase D |
| Bank transfer with instructions | Other | Custom | ? | No | Phase D |
| Pay the driver on delivery | No | No | Workers app + readers | No | Phase D (crew app) |
| Card in person (Tap to Pay, reader) | Add-on ($9 per seat) | Not stated | Fiserv readers | No | Phase H |
| Gift cards, store credit, loyalty credit | No | No | Gift cards | Rain-check, wallet and goodwill credit; no gift cards | Phase G |
| Tips | Not seen | Yes | ? | Yes | Have |

### 1c. How the payment is structured and handled
| Capability | Booqable | Bounce Rental Sol. | InflatableOffice | Rent Hatch today | Plan |
|---|---|---|---|---|---|
| Deposit then auto-charge the balance | Down payment, no auto | Yes (0 to 14 days before) | Gateway dependent | Yes (event day) | Have |
| Card hold for a security deposit | Yes | Not seen | Not seen | Engine supports; event flow charges | Phase C |
| Deposit as percent or flat amount | Yes | Yes | ? | 30%, 50%, full | Phase C: flat amount |
| Partial payments, editable amounts | Yes | Yes | ? | Yes | Have |
| Refund to card (full, partial) | Yes | Not documented | Only Global and Fiserv | Yes | Have |
| Refund as credit or rain check | No | No | ? | Yes | Rent Hatch ahead |
| Card fee / surcharge | No | Yes (percent, cards only) | Fees can be passed on | No | Phase C |
| Disputes and chargebacks in the app | In Stripe | Not documented | n/a | No | Phase A |
| Payout and reconciliation report | In Stripe | In Stripe | Not described | Payment reports; no payout match | Phase J |
| Platform transaction fee | None stated | None stated | None stated | None | Keep none |

## 2. What has to change in the foundation first
The current design fits one Stripe account per workspace or location. Many methods need a different shape.

1. **Separate "connections" from "methods".** A connection is a link to a provider (Stripe, Square, PayPal). A method is something the customer can pick (card, Apple Pay, bank debit, Zelle). One workspace needs several of each. Today `payment_accounts` allows one account per workspace and one per location, so it needs replacing with:
   - `payment_connections`: provider, connection mode (one-button connect, API keys, account email, application), credentials or account id, status, test or live, location (optional);
   - `payment_methods`: workspace or location, method type, label, owner instructions (for Zelle, bank transfer), order on screen, minimum and maximum amount, which connection serves it, whether it applies to deposits, balances or both, on or off.
2. **Extend the gateway port (`port.ts`).** It assumes an embedded card form and an instant result. Add what differs between providers:
   - how the customer pays: embedded form (Stripe, Square), redirect (PayPal, pay-later), manual (cash, Zelle), device (reader);
   - when money settles: instant, or delayed for days (bank debit);
   - supports: saved cards, charging later without the customer, holds, partial refund, wallets;
   - how it connects: one-button, keys, email, application;
   - a pending state with later confirmation by event.
3. **One provider registry.** Booking code asks the registry which methods are available for an order and never names a provider.
4. **One conformance test suite** that every adapter must pass (extending `port.test.ts`): authorise, capture, refund, replayed event, bad signature, delayed settlement, dispute.
5. **Every payment row records** method, provider, gateway reference, fee if known, and status including pending and disputed, so reports and refunds work the same for every provider.
6. **Car and event separation stays.** Payment lookups use the existing scoped functions; a payment event only ever resolves a workspace, never reads across verticals.

## 3. Phases
| Phase | What | Size | Depends on |
|---|---|---|---|
| A. Foundation | `payment_connections` and `payment_methods` tables (migration keeps current Stripe accounts working), port v2, provider registry, event store, pending and disputed statuses, Stripe webhook receiver with disputes and refunds to the ops board | L | none |
| B. Stripe connect | "Connect with Stripe" (basic) and own API keys (advanced) as in `implementation-plan.md`, safe return step, disconnect, status labels, test-payment step | L | A |
| C. Stripe methods | Apple Pay, Google Pay, bank debit with delayed settlement, Affirm, Afterpay, Klarna as switches, EU local methods behind a country switch, flat-amount deposit, card-fee setting, card holds for security deposits | M to L | A, B |
| D. Manual methods | Owner-named methods with instructions (Zelle, Venmo, Cash App, bank transfer, cheque), "pay the driver" with the crew app recording cash or cheque and a receipt, "text me a pay link", mark-as-paid rules and reminders | M | A |
| E. Square | Connect with Square (login), card and Google Pay, Afterpay, refunds, events, sandbox tests | L | A |
| F. PayPal | PayPal checkout (redirect), refunds, events; needs PayPal's partner onboarding for one-button connect, otherwise account email as IO does | M | A |
| G. Credit and gift cards | Gift cards and store credit with a liability balance, redeem at checkout, report; builds on the existing wallet and rain-check credit | M | A |
| H. In-person card | Tap to Pay and readers through Stripe Terminal or Square; needs a phone app or the crew web app on a supported device | L | B or E, crew app |
| I. Other gateways | Adyen, Mollie, Fiserv or Global (partner route), Moneris, Bambora; build only for a market with a paying customer | M to L each | A |
| J. Money reports | Payout and fee reconciliation, fees per provider, disputes report, payments by method | M | A, B |

Updated order after the owner's decisions (US only): release 1 = A + D + the "How do you want to get paid?" setup (works with no provider connected); release 2 = B + C (US methods only: cards, wallets, bank debit, pay later, card fee, flat deposits, holds); release 3 = E Square, then iPOS (needs its docs), F PayPal; release 4 = G gift cards and store credit, H in-person card readers (Stripe Terminal smart reader first, simulated reader for local tests), J money reports. Phase I and EU or Gulf methods stay parked until those markets open.

Earlier suggested order: A, then D in parallel (quick win, no provider needed), B, C, then E, F, G, J, with H and I only on demand. The two quickest visible gains for owners are D (more ways to take money today) and the webhook part of A (chargebacks stop being missed).
Rough effort for one developer, my estimate: A about 1.5 weeks, B about 1.5 weeks, C about 1.5 weeks, D about 1 week, E about 1.5 weeks, F about 1 week, G about 1 week, J about 1 week. H and I are quoted when chosen.

## 4. Owner experience
- One "Payments" settings page listing connections (Stripe, Square, PayPal) and methods (card, wallets, bank debit, pay later, Zelle, cash and so on), each with a switch, label, order and limits.
- Basic connection is a button; advanced is keys, as decided. Each connection shows status (not connected, test, live, needs attention) and a "take a $1 test payment" step in test mode.
- Customer checkout shows only the methods that fit the order (amount limits, pay-later minimums, country) and says clearly what happens next for manual methods and delayed bank debits.
- Owner sees fees as reported by the provider; Rent Hatch adds no fee of its own.

## 5. Security and compliance
- Card data never touches the server for any provider (hosted fields, redirect or device); PCI stays at the simplest level.
- Each provider has its own event signature check; one verified endpoint per provider; every event stored once; tenant resolved from the provider's account id or a token, never from the request body.
- Secrets encrypted as today; provider tokens stored only for what is needed; owner can disconnect at any time.
- Card fees: restricted in some US states and by card brand rules; keep it off by default with a warning and have the rules checked before launch. Gift cards and store credit are liabilities and some states regulate expiry; check before launch.
- Bank debit has return risk for days after the order; show it only above a minimum and hold the booking as "payment pending" until it settles.
- The public booking page must be throttled and its open security findings fixed before it takes any payment.

## 6. Testing locally
- Sandboxes only: Stripe test mode with its CLI, Square sandbox, PayPal sandbox.
- Extend the built-in test gateway to simulate delayed bank settlement, redirects, disputes and failures, so every flow can be tested without a provider account.
- Per phase: unit and database tests, the shared conformance suite, a browser run of deposit, balance, refund, dispute and disconnect, and the existing payments, db and cars suites, typecheck and lint.

## 7. Decisions needed from the owner
1. Markets: US only for now, or also UAE and EU? This decides local methods and the Gulf gateway (earlier open decision on the Gulf gateway).
2. Which of Square and PayPal first after Stripe (my suggestion: Square, because US party rental owners already use it for card readers).
3. Whether to offer card fees, gift cards and pay-the-driver at launch, or later.
4. Whether to build in-person card taking (needs a phone app) now or after launch.
5. iPOS Pay: finish it or remove the placeholder.
6. Never a Rent Hatch fee on payments, or a published fee later.

## 8. What is deliberately not built
A generic "enter any gateway's keys" screen: each provider differs in flows, refunds and events, so each one needs its own adapter behind the shared port. Providers with no paying customer stay unbuilt.

## 9. Parity check once done
Every row in section 1 shows Have or a finished phase, except Fiserv, Global Payments, Moneris, Bambora, Adyen, Mollie, Teya and Mercado Pago, which are built only on demand. Rent Hatch would then match or beat all four competitors on methods, keep its lead on credits, rain checks and the event-day balance charge, and add disputes and reconciliation that the competitors did not show.
