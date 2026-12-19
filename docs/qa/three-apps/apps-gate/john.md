# John Gonzalez: property app security and isolation gate (local, :3012)

Date 2026-12-10. Branch arch/three-apps, built app with the two uncommitted fixes. Server: `next start -p 3012`, PLATFORM_SMTP_URL blank, MESSAGING_DELIVERY=outbox (MFA_ENFORCE=warn, then restarted with `on` for item 4). Tests only, no code changed.

## Verdict: PASS, no Critical/High/Medium findings. 2 Low, 2 Info.

## Setup (all throwaway, removed at the end)
- B = `mg-test-data` (seeded with `pnpm seed:property:flows`: owner party Olivia, tenants Terry/Dana, 2 leases, 17 documents, 1 statement).
- A = `qa-john-a`, inserted directly in the database as DB owner (no team page; /register needs an emailed code): owner party, tenant party, property, unit, lease, uploaded document, e-sign request, 2 accepted portal accesses. Users qa-john-a-staff (owner), a-owner, a-tenant (portal), and viewer/manager/accountant (memberships added directly in B, and in A for the effect tests). Password hash copied from the seed users.
- Server actions replayed as progressive-enhancement form posts (`$ACTION_ID` + bound slug) with ids from server-reference-manifest.json; verified with a control (A staff on A: charge created, 3 -> 4 rows etc.).
- Sign-in throttle: keyed by IP using the last X-Forwarded-For hop (valid IPs only; an invalid value such as `10.9.30000.5` falls in the shared "unknown" bucket and was blocked).

## 1. Cross-workspace isolation: PASS
A staff (owner), A owner-portal user, A tenant-portal user, each against B (all HTTP status, `-b cookie`):

| Path (B = mg-test-data) | A staff | A owner | A tenant |
|---|---|---|---|
| /B/rent, /B/dashboard | 404 | 404 | 404 |
| /owner/B | 404 | 404 | 404 |
| /owner/B/documents/<B doc> | 404 "Not found" | 404 | 404 |
| /owner/B/statements/<B stmt> | 404 | 404 | 404 |
| /tenant/B, /tenant/B/pay/<B charge> | 404 | 404 | 404 |
| /tenant/B/documents/<B doc> | 404 | 404 | 404 |
| /B/documents/<id>, /B/month-end/statement/<id> | 404 | 404 | 404 |
| /plaid/oauth | 200 generic "Connecting your bank" page, no tenant data (same for everyone; anonymous gets 307 to sign-in) |

No B names (Olivia, Terry, Dana, Deed...) appeared in any body. Controls: A staff /qa-john-a/rent 200; A document served to A staff and A tenant (200, own bytes); A owner portal 200. B portal users: Olivia on /owner/B 200 but /tenant/B and /B/rent 404; Terry on /tenant/B 200 but /owner/B and /B/rent 404.

Server actions replayed with B's ids (billAction, recordPaymentAction, approveBatchAction), slug=B and slug=A with B's lease id:
- slug=B from A staff / owner / tenant: HTTP 404, B counts unchanged (charges 5, receipts 3).
- slug=A with B's lease id from A staff: HTTP 200 (page re-render), B charges still 5, receipts 3, no A rows created (lease not found in A).
- A owner/tenant portal users on A slug: 404.
- approveBatch with another workspace's prepared batch id from A staff: status stayed `prepared`.
B has no payout batches, so a batch from a different workspace was used.

## 2. Public routes: PASS
- /sign/bad 404, /sign/bad/document 404 "Not found", /job/bad 404, /apply/status/bad 404, 64-char junk token 404, valid token plus one char 404. Bodies are the generic not-found page.
- Good token (e-sign request created for A): /sign/<token> shows only "QA A House / QA TenantA / QA A lease doc"; /sign/<token>/document returns A's file bytes only.
- Webhook /api/property/webhooks/stripe/<uuid>: tenant with Stripe connected + bad signature 401 "Bad signature."; missing signature 401; tenant without processor 404 "No processor connected."; unknown but well-formed UUID 404 "No processor connected." (same as a real one without processor); non-UUID 404; unknown provider 404; 70 KB body 413; GET 405.

## 3. Roles: PASS
Page access in B (HTTP): viewer/accountant/manager 200 on dashboard, rent, payouts, month-end, reports, leases, properties, vendors; 404 on /settings and /connections; /import 200 for manager only (404 viewer, accountant); owner 200 on all.
Action effects in A (rows before -> after):

| Action (permission) | viewer | accountant | manager | owner |
|---|---|---|---|---|
| bill rent (property.money) | 1->1 refused | 1->2 done | 2->3 done | 3->4 done |
| connect test gateway (settings.manage) | refused | refused | refused | 0->1 done |
| set up trust accounts (property.approve) | refused | refused | refused | done (audit_log: only qa-john-a-staff opened the book) |

The record-payment action created no receipt for any role, owner included, so that action is untested (probably my form values). `canProperty` matrix run through tsx matches permissions.ts exactly.

## 4. MFA: PASS
`property.staff_mfa_all` defaults true. With MFA_ENFORCE=on: viewer, manager and owner (qa-john-a-staff) on /qa-john-a/rent -> 307 /account/security?required=1&next=%2Fqa-john-a. /account/security itself 200. Viewer setup: /api/auth/two-factor/enable (password) then verify-totp with a computed code -> 200, users.two_factor_enabled true, /qa-john-a/rent then 200. A fresh sign-in as that viewer returns `twoFactorRedirect:true` and sets no session cookie until the code is given. Portal users (owner, tenant) are not forced (200). Note: seed owner jordan has no 2FA, so under `on` he is redirected too (owners are always required); "owner passes" holds only after the owner enrolls. I did not enroll an owner and re-test. BLOCKED: untested.

## 5. Cookies: PARTIAL
Cookies set are `rh-property.session_token` and `rh-property.session_data` (HttpOnly, SameSite=Lax); the events app uses prefix `better-auth` (apps/web/src/routes.ts:16), and each app has its own database and secret. BLOCKED: untested live: nothing was listening on :3000 during this run, so I could not present the property cookie to the events app.

## 6. No events tables: PASS
Across schemas public, platform, property, drizzle, no table or type named orders, order_items, reservations, vehicles, quotes, bookings, inventory or products. The only name hits for "order" are property.work_orders and work_order_events (maintenance). No tenant has an events/cars vertical.

## Findings
- JG-01 (Low, robustness) apps/property/src/app/owner-invite/[token]/page.tsx and tenant-invite/[token]/page.tsx: a bad token returns HTTP 200 "Invitation unavailable" instead of 404 like /sign, /job, /apply/status. No data leaked; inconsistent and noisy for scanners. Fix: return notFound() or set status.
- JG-02 (Low, security, design) apps/property/src/app/[tenant]/layout.tsx and pageContext: viewer role gets 200 on money pages (rent, payouts, month-end, reports) because they only need property.view. Actions are correctly refused. If viewers should not see client money, gate those pages on property.money. Needs a product decision.
- JG-03 (Info) Webhook route distinguishes a tenant with a processor (401) from one without (404), exposing which tenant UUIDs have Stripe connected; UUIDs are unguessable, signature is checked first for connected tenants. No action needed.
- JG-04 (Info) Sign-in throttle trusts the last X-Forwarded-For hop; behind a proxy that does not overwrite it, clients can rotate the header to evade the per-IP limit (per-email limit still applies). Confirm the production hop count.

## Not checked
Live events-app cookie (no listener), owner who completed 2FA, record-payment action effect, full action sweep (only bill, record payment, approve payout, setup trust, connect gateway), Plaid and Stripe real flows, dependency audit, load.

## Cleanup (verified)
Removed workspace qa-john-a (cascade: parties, lease, document, file, e-sign request, portal access, bank accounts, books, audit rows), all qa-john-* users, accounts, sessions, memberships (including those in mg-test-data), throttle rows for my logins. Query counts after: tenants like qa-john% 0, users 0, memberships 0, files 0, customers 0, platform.bank_accounts for A 0. mg-test-data charges 5 and receipts 3, same as before. Seeds mg-property-demo and mg-test-data left in place. Server on :3012 stopped; Postgres untouched.
