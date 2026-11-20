# QA 2026-11-19: what was fixed

Branch `cars/qa-fixes` (from `cars/phase-c3`), local commits only. Reports: `anna-functional.md`, `john-security-integrity.md`, `alexa-performance.md`, `robert-usability.md` (in the main checkout's `docs/qa/2026-11-19/`).

Verified on a production build (`next build && next start`) against a fresh database with all migrations (0044–0062): every package test suite and the car browser suites pass. Event browser suites: see the run notes at the end.

## Security and data integrity (John)

| ID | Fix | Commit |
| --- | --- | --- |
| JG-01 | Deposit apply locks the order and re-reads what is owed inside the transaction; 5 parallel applies pay the balance once | 5a0cc32 |
| JG-02 | Email must be confirmed with a 6-digit code before any sign-in; registering an unconfirmed address replaces its password; links only for confirmed accounts; invitations confirm their email | 6345171 |
| JG-03 | A webhook stored but not processed is processed by the retry (claim lease, release on failure, 0056) | 9b6fed6 |
| JG-04 | Rental payments checked against the balance under the order lock, card attempts in flight counted | 5a0cc32 |
| JG-05 | Client address = the hop our proxy added (`TRUSTED_PROXY_HOPS`, `CLIENT_IP_HEADER`, x-real-ip on Vercel); per-account lockout before hashing | 6345171 |
| JG-06 | Booking rows (documents, ledger, payments, refunds, reservations, drivers, holds, inspections, agreements, messages) follow their booking's car/event and branch scope; ID documents cars-only (0057, 0061) | 1d20793, b104576 |
| JG-07 | Event numbering refuses car prefixes on save; a stored clashing prefix numbers with the default | 33a5d5a |
| JG-08 | Car customer links stop 60 days after a finished, settled booking's return | 85a91d5 |
| JG-09 | Event customer reports leave out car-only customers (0060) | b104576 |
| JG-10 | Mixed workspace: car email settings shown; message log shows every side with its booking number and the right link | b104576 |
| JG-11 | Lapsed card holds stop counting as secured, cannot be captured, and are marked by the worker | 4cde77b |
| JG-12 | Sign-up and sign-in links answer the same whether or not an account exists | 6345171 |
| JG-13 | ID uploads: type read from the bytes, safe stored names, a link cannot replace an office-verified document | 4cde77b |
| JG-14 | Payment-tenant lookup only for a reference in a just-recorded webhook; finished webhooks cannot be rewritten (0062) | 4cde77b |
| JG-15 | Sessions revoked on password reset; session cache 60 s | 6345171 |
| JG-16 | Test gateway refused in production unless `PAYMENTS_TEST_MODE=1`; the panel then offers cash and bank transfer only | 4cde77b, 1dd92b5 |
| JG-17 | `.env.production` with production secrets sits in the dev checkout (git-ignored). Not changed: move it to a secret store; your call | — |
| JG-18 | A refund idempotency key must match the same payment and amount | 4cde77b |
| JG-19 | Car tests get 20 s each under load | 4cde77b |
| JG-20 | Verifying IDs is owner/admin/manager by default, grantable per person | 4cde77b |
| Info | `/api/health` timings only with `x-health-token`; live stream needs bookings access and carries no event names | 4cde77b |

## Performance and abuse (Alexa)

| ID | Fix | Commit |
| --- | --- | --- |
| AC-01 | Real client address (see JG-05); per-process limits stay; CDN/firewall + shared limiter listed as an open decision | 6345171 |
| AC-02 | 5 sign-ups per address per hour, 5 codes/links per mailbox per hour, honeypot; captcha listed as an open decision | 6345171 |
| AC-03 | 5 password tries per account and 30 per address per 15 min, checked before hashing | 6345171 |
| AC-04 | "No workspace here" remembered 30 s per person and address | a7deb95 |
| AC-05 | Customer links: own limit, unknown links answered from memory | a7deb95 |
| AC-06 | Event calendar: open quotes bounded; formatters per time zone | a7deb95 |
| AC-07 | Orders, customers, invoices: 50 rows a page | a7deb95 |
| AC-08 | Bodies over 12 MB refused before reading; webhooks check the declared size | a7deb95 |
| AC-09 | Car hold takes the class lock before the booking number; `DB_POOL_MAX` (default 20) | a7deb95 |
| AC-10 | Signed-in writes counted per session | a7deb95 |
| AC-11 | Workspace-address probing without a session gets blocked | a7deb95 |
| AC-12 | Client aborts not reported as crashes | a7deb95 |
| AC-13 | Hold expiry in batches of 50 | 4cde77b |

## Functional (Anna)

| ID | Fix | Commit |
| --- | --- | --- |
| AM-01, AM-02, AM-16 | Date rules for holds, quotes and changes (no past pick-up, return after pick-up, 1 h – 1 year, ≤ 2 years ahead), plain messages | cdb8104 |
| AM-03, AM-04 | Quote panel says "No car left", clears when the form no longer matches (bad age, bad dates) | cdb8104 |
| AM-05 | Event pages 404 in car-only workspaces and car pages in event-only ones; car settings out of the event menu | b104576 |
| AM-07 | Mixed workspace: Home switch, labelled menu, both email tabs | b104576 |
| AM-08 | e2e-orders starts from the seeded event workspace | 19757fb |
| AM-09 | Validator wording in plain words | cdb8104 |
| AM-10 | Stuck bank check: finish or cancel from the row; closed bookings close attempts | cdb8104 |
| AM-11 | Amounts in errors read AED 297.00 | cdb8104 |
| AM-12 | Refund checks amount first, then the password | cdb8104 |
| AM-13 | Customers list counts event orders and car bookings separately | b104576 |
| AM-15 | Hand-over more than 12 h early needs a manager's reason | cdb8104 |
| AM-17 | By design: the fingerprint is the rule set; the agreement (with dates) changes and is signed again | — |
| AM-18 | Applied preset shows "In use" | cdb8104 |

## Usability and accessibility (Dr Robert)

| ID | Fix | Commit |
| --- | --- | --- |
| DR-01 – DR-05, DR-11 | Sign-up in 3 short screens (email + password, code, your business); rent type asked once; web address made for you; live password rules and Show; no "already registered" leak; country from time zone | 6345171 |
| DR-06 – DR-10 | Sign-in wording, hero by cars/events, no empty progress bar, proper Forgot password and resend, reset link checked on open | 6345171 |
| DR-12, DR-31 | 44 px targets; fields never hidden under the action bar | 6345171, 19757fb |
| DR-13 | Clearer code-step help (phone time) | 6345171 |
| DR-14 | Two-step banner moves into the car checklist for 14 days | 6345171, 1dd92b5 |
| DR-15 | Workspace picker: Cars/Events badges, Sign out, Use another account | 6345171 |
| DR-17 – DR-26 | Car businesses get a 2-question Quick start (first car, how customers pay) and a Main branch; event wizard loses Phase 6, P0–P3, EIN, US placeholders; mail step defaults to the shared sender; brand step simplified | 6345171 |
| DR-23 | UAE week starts Monday | 19757fb |
| DR-27 | "Get ready to take bookings" checklist on car Home | 6345171 |
| DR-28 | Extra renamed "Driving into Oman: insurance and NOC" (it is a UAE cross-border product) | cdb8104 |
| DR-29 | Customer link in a field with Copy, QR code and WhatsApp | 19757fb |
| DR-30 | Add car shows the essentials; the rest under "More details" | 6345171 |
| Arabic | English / العربية switch on the auth screens, right-to-left layout | 6345171 |
| axe | Contrast, aria on chips, stepper names | 19757fb |
| DR-29 (public self-booking page) | Not built: a new feature, listed for the roadmap | — |
