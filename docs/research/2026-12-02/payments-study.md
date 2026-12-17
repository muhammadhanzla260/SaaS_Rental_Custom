# Payments study: how competitors take money (2026-12-02)

Nothing was paid, connected or entered. No card, bank, key or password was typed. Tags: SEEN = on screen in a trial I could reach; READ = vendor help centre or public pages (dated 2026-12-02); GENERAL = Stripe or Square public docs, used only to explain Connect, OAuth and keys.

## Access limits (what I could and could not look at)
- **Booqable:** signed in; SEEN in-app. I did not click "Connect Stripe" because it hands off to Stripe's sign-up window and could create or link a real merchant account; the connect flow is described from the help centre.
- **Bounce Rental Solutions (BRS):** this browser session is not signed in to BRS (the settings page redirected to the sign-in form) and I may not type the password. The payment configuration screen was SEEN earlier on 2026-11-26 (field list in `2026-11-26/bounce-rental-solutions.md`); everything else is READ from the BRS help centre.
- **InflatableOffice (IO):** not reachable in this session's browser; READ only from its support centre (rental.software/support).
- **Event Rental Systems (ERS):** not opened (live client account, menu level only, nothing to see at menu level about money). READ: no payment details published; Capterra describes payment collection only in general.
Needed to finish: owner signs in to BRS and IO in Chrome and says "continue", and I screenshot the payment screens up to the connect button.

## 1. Providers and methods
| | Booqable | BRS | InflatableOffice | ERS |
|---|---|---|---|---|
| Cards | Stripe (S, R); Adyen, Mollie, PayPal, Square, Teya, Mercado Pago as apps (S app store, marked Beta, "processing fees") | Stripe or Square (S setting "Yes, with Stripe / Yes, with Square"; R) | Global Payments, Fiserv (flat rate or interchange plus), Square, PayPal, Moneris, Bambora (R); Authorize.net and PayJunction ended 31 Mar 2026, new Authorize.net integration planned 2026 (R) | not published |
| Wallets | Apple Pay and Google Pay via Stripe (R) | Apple Pay and Google Pay via Stripe; Google Pay via Square (R, pricing page) | not stated | ? |
| Local methods / BNPL | iDEAL, Bancontact, Klarna via Stripe (R) | Affirm, Afterpay, Klarna via Stripe; Afterpay only via Square (R) | none stated | ? |
| ACH / bank | not stated (Stripe account dependent) | not stated; manual "custom" (Zelle, Venmo) only | ACH via Global Payments and Fiserv (ProfitStars, rep must enable) (R) | ? |
| Cash / check / manual | "Cash / other" in the payment dialog (S) | Cash, Check, Custom label (Zelle, Venmo, Cash App) (S, R) | Payment types and options in settings (S menu) | ? |
| Payment link | Yes, from the booking (S dialog) and payment requests (R) | Customer order link; "pay invoice" action (S, R) | Online invoice links (R) | ? |
| Card reader / terminal | Tap to Pay in the mobile app, plan plus Mobile App add-on (R) | not stated | Fiserv card readers in the Workers app and integrated devices (R) | ? |

## 2. How each is connected
| | Booqable | BRS | InflatableOffice |
|---|---|---|---|
| Connect model | "Connect with Stripe" opens a Stripe window; create a new Stripe account or choose "already have an account" (R). This is the Stripe Connect pattern: no keys pasted. Other providers are installed from the app store. | "Connect with Stripe" button in Checkout Settings, sign in at Stripe, return and click Save. The help centre says you no longer paste API keys (R). Same Connect pattern. Square is connected the same way. | Square: choose Square in Merchant Services and sign in to authorise (R, OAuth style). PayPal: type the PayPal email or ID, mark active, save (no authorisation). Global Payments and Fiserv: apply through the vendor, approval takes time, keys or setup come from the processor by email (R). Existing Clover or bank-opened Fiserv accounts do not work. |
| Scopes asked | not published | not published | not published (Square screen not viewed) |
| Test mode | not mentioned in the article | not mentioned; help advises a small test booking | not mentioned |
| Tokens stored | not published | BRS "does not have access to your Stripe account" for payouts (R); stores the connection | not published |
| Typical setup time | minutes if Stripe account exists; Stripe identity checks can take longer | minutes plus Stripe verification; BRS warns payments fail if the Stripe account is unverified or restricted (R) | days to weeks for Global or Fiserv applications (R); minutes for Square or PayPal |
GENERAL: Stripe's own docs say the older OAuth link (`read_write` scope, returns an account id the platform stores) is no longer recommended for new platforms; Stripe recommends Connect onboarding for Standard accounts instead. Either way the owner keeps their own Stripe account and the platform acts on it.

## 3. Where money goes, fees, plans, payout timing
- **Booqable:** funds go to the owner's Stripe account; Booqable states it charges no transaction fees, only Stripe's fees (R). Payments need any plan; Stripe is in all plans; other gateways are apps, Beta, and "processing fees" label (S). Mobile Tap to Pay needs the add-on ($9 per seat). Payout timing is Stripe's.
- **BRS:** Stripe sends payouts to the owner's bank; BRS cannot see or change them. New Stripe accounts get a first payout in about 7 business days, then about 2 business days after capture (R). No BRS platform fee is mentioned anywhere in the help articles I read (not proven absent). Owner can add a card surcharge percent (example 3%) that is shown to cards only, not taxed, applies to Stripe and Square, not to quotes (R); state rules vary and the help tells owners to check. Plan gating: the pricing page lists Stripe and Square on Core, BNPL and wallets as features; tax by address needs Scale (S).
- **InflatableOffice:** money goes to the owner's merchant account at the processor. Published sample rates (R): Fiserv flat 2.6% card-present and 2.89% online, or interchange plus 0.05 or 0.06; Square 2.6% in person and 3.3% online; PayPal 3.49% online; Global Payments quoted per business. IO says no gateway fee is listed. Refunds from inside IO work for Global Payments and Fiserv, not for Square or PayPal. IO terms say extra fees it incurs for card processing may be passed to the owner (READ earlier). Gateways differ by capability: only Global Payments supports scheduled future payments and a decline minimiser; recharge works for Global, Fiserv and Square.

## 4. Customer side
- **Booqable (R, S settings):** checkout payment options are: charge the full amount, charge a down payment, security deposit only, or no payment step; terms text for amounts due later. Payment requests can place an authorisation hold; security deposits can be a hold or a refundable charge. Customer accounts optional.
- **BRS (S 2026-11-26, R):** deposit as percent or flat, labelled by owner, on rental price or whole cart; customer may pay in full if enabled; balance charged automatically N days before the event (0 to 14) if switched on; the BRS test checkout offered only Check and Cash because no gateway was connected; embedded card form on the BRS site; wallets and BNPL appear once enabled in the processor and BRS. No 3-D Secure or receipt specifics published.
- **IO (R):** online invoice and checkout page; saved cards and recharges depend on the gateway; ACH through supported gateways.

## 5. Back office
- **Booqable (S dialog, R):** New payment dialog with order amount and security deposit amount fields and three methods: Credit card, Payment link, Cash/other; partial amounts editable. Refunds are full or partial from the order sidebar, capped at the original charge; some refunds may need the Stripe dashboard. A "Process deposit" action keeps part of a deposit or refunds it after return. Failed payments and disputes: not described in the articles read (disputes live in Stripe). Payout and reconciliation reports: not seen beyond Stripe's dashboard.
- **BRS (R):** cash, check and custom payments are marked paid by hand on the order; an invoice is generated automatically on a partial or full payment; refunds for manual payments are not documented; Stripe payout checking is done in the Stripe dashboard; tips are supported at checkout (S settings and R).
- **IO (R):** refunds inside IO only for Global and Fiserv; terminal and ACH features vary by gateway; no reconciliation report described.

## 6. Webhooks and sync (what they say)
No competitor documents its webhook handling in the articles I found. BRS says payment problems usually come from an unverified or restricted Stripe account, and tells owners to use Stripe support for payouts; it does not mention sync delay. Booqable's articles do not mention webhooks. GENERAL: Stripe says events can be delayed or retried, so platforms should accept payment events by webhook and not rely on the browser redirect.

## 7. Setup friction
Booqable and BRS: one button, Stripe's own sign-up or login, then back to the app (minutes). IO: a menu of eight processors, some needing an application, a quote or a representative (days). All three leave verification to the processor. Docs quality: BRS has a clear help centre with a payments category of 18 short articles; Booqable has articles plus videos but little on keys, test mode or disputes; IO has detailed rate sheets and per-gateway capability tables but the product shifts processors (two ended in March 2026).

## Matrix (Rent Hatch from code and briefs)
| Capability | Rent Hatch | Booqable | BRS | IO |
|---|---|---|---|---|
| Stripe cards | Y, owner pastes own publishable and secret keys, validated, encrypted | Y, Connect window | Y, Connect button | via Fiserv/Global; no Stripe |
| One-click connect (no keys) | N | Y | Y | Square only |
| Square | N | app (Beta) | Y | Y |
| PayPal | N | app (Beta) | N | Y |
| ACH | manual only | via Stripe, unclear | N | Y (gateway dependent) |
| Apple/Google Pay | not explicit | Y | Y | ? |
| BNPL | N | Klarna via Stripe | Y | N |
| Payment link | Y | Y | Y | Y |
| Deposit then auto-charge balance on event day | Y (saved card, worker) | P (down payment, auth hold) | Y (0-14 days before) | gateway dependent |
| Card hold deposits | port supports holds; event flow uses charge | Y (auth hold) | N seen | N seen |
| Refund to card from app | Y (full, partial) | Y | not documented | gateway dependent |
| Credit/rain-check instead of refund | Y | N | N | ? |
| Surcharge / card fee | N | N seen | Y percent | pass-through of fees stated in terms |
| Tips | Y | not seen | Y | ? |
| Stripe webhook receiver | N (test provider only) | presumably Y (not documented) | presumably Y | n/a |
| Disputes handled in app | N | via Stripe dashboard | not documented | n/a |
| Platform transaction fee | none (no billing yet) | none stated | none stated | none stated |

## Recommendation for Rent Hatch
Facts from code: `packages/payments/src/port.ts` already defines authorize, capture, increment, void, refund, hold capability and a signed webhook event model; `stripe.ts` implements Stripe with owner-pasted keys; `/api/webhooks/[provider]` accepts only `test`; iPOS is a stub; no Square or PayPal code.

1. **Connect model:** move from pasted keys to Stripe Connect (Standard accounts with Connect onboarding, not the old OAuth link) so owners press one button, as Booqable and BRS do. Keep pasted keys as an advanced option for owners who already have restricted keys. Reason: pasted secret keys are the first thing a non-technical bounce-house owner will fail at, and a secret key in our database is a bigger breach target than a Connect account id. Money still goes straight to the owner's Stripe account; Rent Hatch never holds funds, which keeps compliance light (no money transmission). Owner decision: register as a Stripe Connect platform, and whether to take a platform fee (not recommended before there is a billing plan; competitors take none).
2. **Provider order:** (a) Stripe webhook receiver now (events: payment succeeded, failed, refunded, dispute created, charge updated, Connect deauthorised); (b) Stripe wallets and ACH debit through the Payment Element plus a card-fee/surcharge option; (c) Square (OAuth, sandbox available, matches BRS and IO); (d) PayPal; (e) BNPL via Stripe as a switch; (f) terminals later. ACH is attractive for large deposits at lower fees but has return risk of several days, so show it only for balances above a threshold.
3. **Fees and pricing:** processing fees stay with the owner at the processor's standard rates (competitors say no platform fee). Add an optional card-fee line like BRS (percent, off by default, check state rules). Do not add a Rent Hatch transaction fee at launch; if one is added later, publish it.
4. **Risks:** PCI stays at SAQ A because card data goes browser to Stripe. Disputes and chargebacks are unreceived today: handle `charge.dispute.created` and block auto-charge retries. Fraud: enable Stripe Radar defaults, require 3-D Secure where available, rate-limit the public booking page before it goes live (Alexa found no throttle). Compliance: card surcharges are restricted in some US states; terms and privacy pages are placeholders; keep a refund and dispute policy text in the agreement.
5. **Build plan:**
| Step | Size | Touches |
|---|---|---|
| Stripe webhook route, signature check, idempotent event table, map to existing reconcile job | M | apps/web api/webhooks, packages/payments/stripe.ts, db events |
| Dispute and refund events to ops board ("Card payment needs attention") | S | services/ops |
| Stripe Connect Standard onboarding button, store connected account id, deauthorise handling, migration of key-based workspaces | L | settings payments UI, stripe.ts, secrets |
| Wallets, ACH debit, card-fee setting in Payment Element | M | quote-flow, stripe.ts, pricing |
| Square adapter behind the port (OAuth, sandbox, webhooks) | L | packages/payments/square.ts, settings |
| PayPal adapter | M | packages/payments |
| BNPL switch (Stripe) | S | settings |
| Test-mode banner and "take a test payment" step in onboarding | S | onboarding wizard |

## Not tested
Connect screens in any competitor (not clicked, to avoid linking a real account); BRS and IO in-app screens this session (not signed in); refunds, failed payments, disputes and reconciliation inside any competitor; checkout 3-D Secure behaviour; Square and PayPal screens. All need either a test-mode account the owner provides or the owner to sign in.
