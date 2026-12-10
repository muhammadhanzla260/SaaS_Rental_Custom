# QA report: events app smoke test after S1-04 and S1-05 (Anna Martin, 2026-12-08)

Build tested: commit 011e9eb (branch arch/three-apps), in a throwaway worktree.
Setup: production build on port 3105 with MFA_ENFORCE=warn, MESSAGING_DELIVERY=outbox and PLATFORM_SMTP_URL blank. Database `qa3_events_s105`: migrate, seed:demo and seed-c0-approvals.
Sizes: desktop 1440x900 and phone 390x844, headless Chrome through puppeteer-core.
Screenshots are in `docs/qa/three-apps/S1-04-05/shots/`. Header dumps are inline below. `shots/server.log` is the server log (no errors found in it).

## Verdict: PASS (no blocking defects). 0 Critical, 0 High, 0 Medium, 2 Low, 2 notes.

| # | Step | Result | Evidence |
|---|------|--------|----------|
| 1a | Correct login (desktop and phone) | PASS | Landed on /freedom-fun-demo. Shots 1c-*. |
| 1b | Wrong password | PASS | Message "That email and password do not match." and stayed on /sign-in. Shots 1b-*. |
| 1c | Signed out, workspace URL | PASS | `/freedom-fun-demo/orders?x=1` goes to `/sign-in?next=%2Ffreedom-fun-demo%2Forders%3Fx%3D1` (path and query kept). Sign out works, and the order URL then redirects again. |
| 2 | Orders: list, open, quote, payment | PASS | The list shows 6 Austin orders. I opened Q-AUS-00008 (shot 2c). I duplicated it into draft Q-AUS-00016. "Send quote" first said "Choose a salesperson before sending the quote" (a correct rule). After I picked Sam Ortiz, the quote was sent (v3, status quote_sent). I recorded a $672.00 check payment: payments row 67200 cents, invoice status paid, paid_cents 67200, "Payment recorded". The invoice print view adds up: 325.00 + 280.00 + 60.50 + 6.50 + 0.00 tax = $672.00, due $0.00 (shots 7-*, 2g). |
| 3a | Approvals: raise | PASS (via script) | The events app has no UI to raise a request outside the cars flows. I raised three through the platform `requestApproval` (one owner-level, two manager-level) with a `_qa` script. |
| 3b | Approve and reject | PASS | Owner approved 3 requests, and each left the pending list and appeared under the Approved tab. Reject: the button is disabled until a reason is typed. After "QA: reason typed." the request moved to the Rejected tab, and the reason is saved in decision_note. Shots 3c and 3d. Phone inbox renders (3a-phone). |
| 3c | Sales (sam) refused | PASS | /approvals returns 404 for Sam and the nav has no Approvals item (shot 3e). I replayed the real server action with Sam's session (captured from a manager click). Result: `{"ok":false,"error":"Your role cannot do this. Ask an admin."}`, and the request stayed pending. |
| 3d | Manager cannot decide an owner-level request | PASS | Priya clicked Approve on the owner-level request. Message: "This request needs a owner or above." (shot 3b). The row stayed pending. She could approve a manager-level request, and the owner approved the owner-level one. |
| 4a | /q/<token> signed out | PASS | Token came from "Copy customer link". Status 200, no redirect, shows Q-AUS-00008, no console errors (shots 4a and 4b). |
| 4b | Rate limit on /q | PASS, with a note | 45 rapid requests were all 200. The limit is 60 per minute (`EDGE_LIMITS.customerLink`), not about 40. With 70 requests, the 61st gave 429 with `Retry-After: 45` and `cache-control: no-store`. See note N1. |
| 4c | Wrong token | PASS | Normal 404 not-found page (shot 4c). |
| 5a | /zzz-nonexistent | PASS | Signed out: 307 to `/sign-in?next=%2Fzzz-nonexistent`. Signed in: 404 with the workspace not-found page "This page does not exist, or your account does not have access to it" (shots 5a and 5b). |
| 5b | Tiny 404 | PASS | `/wp-login.php`, `/.env`, `/%3Cscript%3E` and a 3000-character path all returned 404 with `cache-control: public, max-age=300, s-maxage=3600` and `content-security-policy: default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`. The body is the tiny "Page not found" page. |
| 5c | Shield 429 | PASS | Repeating /wp-login.php from one address: 21 x 404, then 429 from request 22. `Retry-After: 600`, `cache-control: no-store`. Each scenario used its own x-forwarded-for, so nothing leaked between them. Tolerable against "about 30". |
| 6 | Headers | PASS | CSP with a `nonce-` value and an `x-request-id` UUID on `/sign-in`, `/privacy`, `/q/<token>`, `/api/health` (cache-control no-store), and signed in on `/freedom-fun-demo`, `/freedom-fun-demo/orders` and `/zzz-nonexistent`. Signed-out `/` returns 307 to /sign-in with a nonce and a request id. See note N2 for what lacks them. |
| 7a | Invoice issue and view | PASS (US path) | Order invoice at /invoices?id=... and /print/freedom-fun-demo/invoices/<id> render on desktop and phone. |
| 7b | /print/<tenant>/documents/<id> | BLOCKED | `issued_documents` stays empty for the US demo tenant, because those are Gulf tax invoices and credit notes. I did not exercise `getIssuedDocument` or `verifyDocument` with real data. A random UUID returns the proper 404. |
| 7c | Worker once, quote email once | PASS | Before the worker, the quote for my order was already `sent` (the web sent it immediately in outbox mode): exactly 1 row, key `<order>:quote:v3`. `pnpm --filter @rental/worker once` finished with "Completed task 1 (dispatch_due) with success" and "Worker smoke test finished". It sent the 2 seeded queued quotes (1 row each, attempts 1) and left mine untouched. 21 sent, 33 queued rows remain. A query for duplicate idempotency_keys returned none. |

## Defects

- **ANNA-S105-01 (Low): grammar in the refusal message.** The message reads "This request needs a owner or above." and the card label reads "needs a owner or above". The code builds "a ${role}". Steps: as Priya, press Approve on an owner-level request. Evidence: shot 3b. Not new to the refactor.
- **ANNA-S105-02 (Low, unconfirmed guess): payment dialog heading.** The header shows "ORDER #0-Q-AUS-00008" (shot 2f-desk-pay-dialog). The "#0-" prefix looks like an empty number segment. Steps: open an order, press "Record payment".

## Notes (not defects)

- N1: The customer link limit is 60 per minute per address, so the brief's "about 40" does not trip it. The limit is set in `packages/edge/src/guard.ts` (customerLink `{ limit: 60, windowMs: 60_000 }`). The old pre-refactor proxy also used `EDGE_LIMITS.customerLink`, and I did not compare the old numeric value.
- N2: The tiny 404, 429, and redirect responses (for example /freedom-fun-demo signed out) carry no `x-request-id` and no nonce. The tiny 404 does carry its own no-nonce CSP. Only rendered pages get both. This is consistent with `createProxy`, which returns early; I did not check it against pre-refactor behaviour.
- N3: The "Copy customer link" URL uses the .env base (http://localhost:3000/q/...), not BETTER_AUTH_URL (3105). Environment config only, so I swapped the host to port 3105 for testing.
- Mapbox shows "token was rejected" in this local environment (not related to the refactor).
- The "Send quote" action also needs a salesperson, and the duplicated order showed "0 of 2 free" for the Castle Bounce House because it overlaps the source order. Both are by design as far as I can tell.

## Not tested

- The full "create a quote from a blank order" form, because Mapbox is down locally. I used Duplicate then Send quote.
- Real SMTP, Stripe and QuickBooks.
- Self-approval refusal (not asked for).
- Login redirect back to `next`.

## Cleanup (verified)

- The server on port 3105 was stopped (0 listeners).
- Database qa3_events_s105 was dropped (0 remaining).
- My `_qa*` scripts were deleted. The worktree was removed with `git worktree remove --force` and `git worktree prune`, and the directory is gone.
- The shared tree was not touched. Its modified files are other people's.
- Postgres and the rental_events database were never touched.
- The .env was never printed. The only artifacts left are screenshots, `server.log` and this report.
