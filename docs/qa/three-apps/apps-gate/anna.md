# Property app functional gate: Anna Martin, 10 Dec 2026

Build tested: apps/property `.next` built 03:04 local on 10 Dec (HEAD was f822001 at test time; the build predates nothing in the notices/webhook code paths below). Own server on :3022, env as instructed (SMTP blank, outbox, test processor). Chrome headless, 1440x900 and 390x844. Screenshots: `docs/qa/three-apps/apps-gate/anna-shots/` (crawl-*, signup-*, entry-*, e2e/*).

## Verdict: PASS WITH DEFECTS (no Critical or High). 1 Medium, 3 Low.

## Defects

**AM-01 (Medium): alert emails carry the old `/<slug>/property/...` link, which is a 404.**
- Steps: run the app and trigger any "approval needed" or "deadline" notice (e.g. e2e-property.mjs, or the seeds). Read `messages` rows of type `prop_approval_needed` (174 rows) and `prop_deadline` (128 rows): `meta.fields["alert.link"]` is `http://localhost:3022/mg-property-demo/property/maintenance/<id>` and `.../property/owner-leads`. Open `/mg-test-data/property` or any `/<slug>/property/...` signed in as staff: 404 "This page could not be found."
- Expected: `/<slug>/maintenance/<id>`. Actual: dead link in every staff alert (queued today, sent once the worker exists).
- Likely cause: `packages/verticals/property/src/infra/notices.ts` lines 85 and 117 build `${appUrl()}/${slug}/property${n.path}`. (Commit f822001 fixed only the sample links in `domain/messages.ts`.) Evidence: DB rows, entry-route 404 screenshot in `anna-shots/`.

**AM-02 (Low): Notices page links to a page that does not exist.**
- Steps: open `/<slug>/notices` signed in as staff. Console shows two 404s (`/<slug>/settings/messaging/templates` with and without `?type=prop_rent_due`, Next prefetch). Following "the templates" link gives a 404.
- Expected: link to an existing page or no link. Actual: broken link, console errors on every Notices view at both sizes.
- Likely cause: `apps/property/src/app/[tenant]/notices/page.tsx:25` (the events template editor was not moved). Possibly belongs to the known "notices not sent" gap, so confirm with the owner.

**AM-03 (Low): a "/property/" segment still shows in a URL staff are told to copy.**
- Steps: staff, `/<slug>/rent/online` with the test processor on. Page shows "Webhook address for the processor: http://localhost:3022/api/property/webhooks/test/<id>" (screenshot `anna-shots/e2e/9b-online.png`).
- Expected per the split brief: no "/property/" in any URL. Actual: the API route is still under `/api/property/`. It works (e2e passed), so this may be intended; flagging because the brief said no "/property/" anywhere. Source: `packages/verticals/property/src/infra/online.ts:44,49`, route `apps/property/src/app/api/property/webhooks/`. Changing it would break webhooks already registered with a processor, so decide deliberately.

**AM-04 (Low): `/favicon.ico` is 404 on every page.**
- Steps: load any page, console shows "Failed to load resource: 404". Expected: an icon or no request. Item 5 asked for no console errors, so this is the one error on every page, including portals.

## Observations (not defects)
- The first run hit a Postgres that was still starting after the usage reset (500 on /register, `app_throttle_hit` ECONNREFUSED/57P03). Environmental; sign-up worked once Postgres was up. The 500 page itself was a generic "This page couldn't load", no stack text.
- Two of my own sign-ups ended with a doubled slug (`qa-anna-xqa-anna-x`). I believe that is my script (name auto-fills the slug, triple-click did not clear it), not a bug. Not verified further.
- On a phone-width fresh visit to `/sign-in?next=...`, text "You were signed out for safety" appears although nobody was signed in. Seen in page text only; desktop not compared. Possible Low wording issue, unconfirmed.
- During the crawl, one request hit HTTP 429 (many parallel prefetches from one IP). The rate limit is working, not a defect.

## Coverage matrix

| Item | Result |
|---|---|
| 1. /register: no "what do you rent", country required (button disabled until chosen), mailed 6-digit code, create workspace, land on Overview | Passed at 1440 and 390 (`signup-*`) |
| 2. All 22 nav items (Overview, Properties, Leases, Dashboard, Owner leads, Onboarding, Inspections, Rent, Owner payouts, Move-out, Month end, Maintenance, Bills, Leasing, Reports, Documents, Vendors, Notices, Records, Compliance, Property settings, Connections) plus Rent online/deposits, 1099, import, in mg-property-demo and mg-test-data, both sizes | All 200, no stack/raw text, no horizontal overflow, no "/property/" in any URL, link or page text. Notices has AM-02 |
| 3a. Owner invite from outbox link, accept, portal | Passed (e2e, and mail has `/owner-invite/<token>`) |
| 3b. Tenant invite, portal, phone width, no owner data leak | Passed |
| 3c. Vendor job link: estimate, date, done, invoice | Passed |
| 3d. Rental application, status page, approval shown to applicant | Passed |
| 3e. E-sign: opens, rejects wrong name, signs with right name, certificate. No "Test signing" notice (string not in source or seen on pages) | Passed |
| 3f. Online rent payment with test processor, settle, autopay agreement | Passed (settled $100.00, autopay on) |
| 3g. Plaid return page `/plaid/oauth` | Signed out goes to sign-in with next kept; signed in with no/old state shows "This connection was started in another tab or has expired. Go back to Connections..." (clean). The live Plaid Link round trip was not run (needs external sandbox). |
| 4. `/` signed out goes to /sign-in; signed in goes to workspace; tenant-only login goes to /tenant/<slug>; owner-only to /owner/<slug>; login with no workspace or portal goes to /register (and `/` too); next= with `https://evil...`, `//evil...`, `/\evil...`, `javascript:` all ignored (land in workspace); tenant opening staff, owner or rent URLs gets 404; portal sign-in shows "M&G Property (test data)", no pitch | Passed |
| 5. Console errors on every page | Only 404 favicon (AM-04) and AM-02 prefetch 404s. No page errors on any page |
| Bad links `/apply/status/x`, `/job/x`, `/sign/x`, `/rentals/nope` | Friendly "This link does not work" 404; bad invites give "Invitation unavailable" |
| Existing `e2e-property.mjs` run on my server | 165 PASS, 0 FAIL, "no page errors" (run was cut at my 580 s limit near move-in; last line printed was a PASS) |

Not tested: real Plaid Link, real email delivery (outbox only), the notice worker (known gap), team page (known gap), Arabic layout, a second browser tab racing edits.

## Cleanup
- Stopped my server on :3022 (nothing listens there now). Postgres 54329 untouched and still running.
- Deleted my 2 `qa-anna-*` workspaces, 3 `qa-anna-*` users and their rows, and the `qa-anna` mail files; verified 0 remain.
- The e2e script wrote its own rows into the seeded `mg-property-demo` (leases, messages, etc.); re-run `pnpm seed:property` if a clean demo is needed. `pnpm seed:property` and `seed:property:flows` were run as instructed.
