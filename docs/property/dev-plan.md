# Property management vertical: development plan

Goes with [architecture.md](./architecture.md) and [data-model.md](./data-model.md). Tasks use
the same format and rules as the car build pack ([../car-rental/build/README.md](../car-rental/build/README.md))
and `CLAUDE.md`. Sizes are for **2–3 engineers working with coding agents**. They are planning
estimates, not commitments.

---

## 1. Decisions and timeline

**Owner decisions, 4 Dec 2026**
- **Property management is the top priority. Car rental is paused.** The car build pack stays
  in the repo for later.
- **M&G is the pilot customer.** Their main pain point is money between three parties: the
  tenant pays the broker, the broker keeps the fees and pays the rest to the owner. **That flow
  ships first** (milestone A); see [money-flow.md](./money-flow.md).
- **The processor must settle gross into trust and bill its fees to operating.**
- **Texas counsel reviews** the rule pack, templates and notice procedures before go-live.

**Order of work** (2–3 engineers; dates assume work starts in mid-December 2026)

| Weeks | Work | Ends with |
| --- | --- | --- |
| 1–5 | **Foundations** (platform tasks reused from car C0, C3 and C4; see [build/README.md](./build/README.md)) + processor selection (PF-00) | Secure, tested base |
| 4–10 | **PM0** money-critical shared work: ledger engine, reconciliation, payout accounts, ACH ports, owner and tenant access, licences, deadlines | Ledger proven under concurrency |
| 9–12 | **PM1** core: properties, units, owners, ownership, fee schedules, agreements, brokerage profile, US-TX money rules | Owners and agreements in the system |
| 12–15 | **PM2** core: leases (new and imported), rent charges, late fees | Tenant ledgers running |
| 15–19 | **PM3**: receipts, ACH and autopay, allocations, owner credit, % fee, holds, returns, deposits | Rent reaches owner funds correctly |
| 19–24 | **PM4**: minimum-fee true-up, fee transfer, vendor bills, payout batches, reconciliation, statements, close | Owner paid, books tie |
| 21–25 | **PM6** money screens: tenant pay and autopay; owner balance, statements and approvals; broker money home | Three interfaces show the money |
| 25–26 | Import from the interim tool, rehearsal R3, CPA review of trust reports, security review, counsel review of money rules | **Milestone A: money live for M&G (≈ mid-June 2027)** |
| 26–30 | **PM5** maintenance, **PM7** move-out and deposit disposition | Rehearsals R4 and R5 |
| 30–33 | Remaining PM1 and PM2: compliance file, notices, renewals, full documents and signing | **Milestone B: full operations** |
| 33–37 | **PM8** leasing and screening | Rehearsals R1 and R2 |
| 37–40 | **PM9**: reports, 1099s, penetration test, legal sign-off of the whole pack | **GA ≈ September 2027** |

M&G's own plan wants homes running within 60 days. Until milestone A they use an interim tool
with a real trust bank account. Their data comes in as opening balances (PM9-03, pulled forward
to week 25), and the first reconciliation must tie to the bank to the cent.

## 2. Rules for this vertical (in addition to `CLAUDE.md`)

1. Money in a trust book is written **only** through `platform.post_entries`. Never insert
   journal rows directly, even in tests.
2. A trust book has asset and liability accounts only. Company income lives in the operating
   book.
3. Every voluntary money movement (payout, bill, fee, refund) must be refused by the database if
   it would overdraw a client. Tests prove it under concurrency.
4. Reconciliations, payout batches and payout-account verification always need a second person.
5. Licensed actions store the licence used. Tests cover an expired licence.
6. Every legal deadline is an obligation with an assignee and a backup. It is never only a
   reminder message.
7. Every new table gets RLS, a portal policy and the invariant tests from
   [data-model.md §5](./data-model.md#5-invariants-and-where-they-are-enforced) in the same pull
   request.
8. Legal values (deadlines, fee caps, notice periods) are rule-pack data marked `verify` until
   Texas counsel signs off. They are never constants in code.

---

## 3. Milestones

**Milestone A: money live (≈ week 26).** This covers M&G's pain point:
- owners, properties, ownership and agreements with fees;
- leases (new and imported) with rent charges and late fees;
- tenant payments by ACH and autopay in the Tenant interface;
- owner credit with holds, the broker's fees, repair bills paid from owner funds;
- owner payouts with two-person approval;
- monthly reconciliation and statements in the Owner interface;
- the Broker interface for all of it;
- the deadlines that concern money (deposit by the 2nd working day, monthly reconciliation).

**Milestone B: full operations (≈ week 33).** Maintenance workflow with owner approvals and
on-call; move-out and deposit disposition; notices and renewals; the compliance file and review
calendar.

**Milestone C: leasing and GA (≈ week 40).** Listings, applications, screening and decisions;
reports and 1099s; penetration test; legal sign-off.

**After GA:** agents, payout and bank-feed APIs, listing syndication, 1099 e-file, Spanish
templates (if not done earlier).

## 4. Acceptance: the five rehearsal cases (from the M&G plan)

Each case runs as an end-to-end test on staging. It must produce a dated record, an assigned
owner, the next action and the right message. **R3 must pass for milestone A, R4 and R5 for milestone B, and all five for GA.**

| # | Case | Must show |
| --- | --- | --- |
| R1 | A successful move-in | Licensed lease execution; disclosures delivered; move-in funds cleared before keys; deposit in the trust liability; inspection signed; renewal and inspection obligations created |
| R2 | An application declined because of a screening report | Criteria acknowledged with a timestamp; licensed decision with a reason; adverse-action notice delivered; application deposit refunded by its deadline; restricted report reads audited |
| R3 | A rent payment returned | Return reverses the allocation and the receipt; holds released; NSF fee only if the lease allows it; tenant notified. If the owner was already paid, a shortage exception blocks that owner's next payout until a licensed person resolves it |
| R4 | An after-hours water leak | Intake with `first_notice_at`; on-call paged with backup; emergency authority used and documented; owner notified; vendor dispatched; bill matched and paid from owner funds |
| R5 | Move-out with a partial deposit refund | Surrender recorded; forwarding address recorded; comparison with move-in evidence; deductions with evidence; itemisation and refund before the due date; tenant ledger closed; deposit liability zero |

---

## 5. Phases and tasks

Task format as in the car build pack:
- Size: S ≤ ½ day · M ≈ 1 day · L ≈ 2 days.
- Each task lists "Depends on", "Blocked by", the change and "Done when".
- A task is done when its checks pass, `pnpm typecheck` and `pnpm test` pass, and its box is
  ticked.

### PM0 · Shared platform additions (≈ 5 weeks)

Branch: `property/phase-pm0`. Everything here is used by more than one vertical.

#### [ ] PM0-01 · Party roles and verified phone
- Size: M
- Change: `platform.party_roles`; `verified_phone` columns on `customers`; commands to add and end
  roles; backfill `customer` for existing rows.
- Done when: the role checks used by ledger dimensions work; existing events tests pass.

#### [ ] PM0-02 · Portal principals and default-deny portal policies
- Size: L
- Depends on: car C0-21
- Change:
  - membership kinds `owner` and `tenant` (`vendor` reserved) with `party_id`;
  - `withTenant` sets `app.portal_kind`, `app.party_id` and `app.grants`;
  - helper and policy functions from data-model §2.2;
  - default-deny portal policy on **every existing table**;
  - CI test on `pg_policies` that fails when a table has none.
- Done when: a tenant-portal session reads zero rows from every existing table; staff behaviour
  is unchanged; the CI test fails on a new table without a policy.

#### [ ] PM0-03 · Member licences and licensed permissions
- Size: M
- Change: `platform.member_licenses` with exclusion; `app_assert_license_active`; permission
  metadata `requiresLicense`; the command layer refuses licensed actions without an active
  licence; a licence screen in Team settings.
- Done when: tests cover an active licence, an expired licence and a licence of another member.

#### [ ] PM0-04 · Business-day calendars and the obligations engine
- Size: L
- Change:
  - `platform.calendar_days` seeded for US federal and Texas state holidays (data, verify);
  - kernel `addBusinessDays`;
  - obligation templates and obligations (data-model §2.6);
  - an outbox subscriber that creates obligations from events, idempotently;
  - a daily job that alerts on items due soon and marks missed ones;
  - an obligations list with filters.
- Done when: an event creates exactly one obligation with the right due date across a weekend
  and a holiday; a missed obligation alerts and stays visible.

#### [ ] PM0-05 · Ledger engine: tables, triggers, grants
- Size: L
- Change: all tables in data-model §3.1 with every constraint, trigger and grant listed; seed
  functions for charts of accounts.
- Done when:
  - direct `insert` and `update` on journal tables fail as `rental_app`;
  - `update` fails even as owner;
  - a trust-book income account is refused.

#### [ ] PM0-06 · Ledger engine: posting, reversal, holds, periods
- Size: L
- Depends on: PM0-05
- Change: `platform.post_entries`, `reverse_entry`, `release_hold`, `close_period` exactly as in
  data-model §3.2; a typed TypeScript wrapper in `packages/platform/src/ledger/contract`.
- Done when:
  - **property-based tests** (random sequences of postings and reversals) keep I1, I3, I5 and
    I26;
  - **concurrency tests**: 50 parallel voluntary debits against one balance never overdraw; 100
    parallel posts get gapless numbers;
  - idempotent retry returns the first entry;
  - posting into a closed period fails.

#### [ ] PM0-07 · Ledger verification job and exceptions
- Size: M
- Depends on: PM0-06
- Change: `verify_ledger` per book, run nightly through `scheduled_work`; exceptions list;
  alerting.
- Done when: a deliberately corrupted balance in a test database opens an exception and alerts.

#### [ ] PM0-08 · Bank statements and reconciliation tables
- Size: L
- Depends on: PM0-06
- Change: data-model §3.3. CSV and OFX importers (BAI2 later); auto-matching by amount, date and
  reference; manual match; the reconciliation calculation as a pure function; approve and reopen
  functions.
- Done when: a seeded month reconciles to zero; a 1-cent difference cannot be approved;
  self-approval fails.

#### [ ] PM0-09 · Payout bank accounts with verification
- Size: M
- Depends on: car C4-02 (key service)
- Change: `platform.party_bank_accounts` with the ABA check, encryption, the hash, a second-person
  callback verification and the cooling-off period; an alert when an account hash appears on two
  parties.
- Done when: the requester cannot verify their own entry; a payout to an account inside the
  cooling-off period is refused (tested again in PM4).

#### [ ] PM0-10 · Tax profiles and forms
- Size: M
- Change: `tax_profiles` (W-9 upload, encrypted TIN), `tax_forms` skeleton, and the threshold as
  data.
- Done when: a TIN is never returned in clear by any query except the audited definer function.

#### [ ] PM0-11 · Documents and multi-party signing
- Size: L
- Change: data-model §2.7. It replaces the car-specific agreement storage planned in C4-06;
  migrate that task to use it. Rendering to PDF, signing order, hash checks and delivery
  evidence.
- Done when: a document changed after one signature invalidates pending signatures; a completed
  document is immutable.

#### [ ] PM0-12 · Evidence reports, checklists, retention and legal holds
- Size: M
- Change: move car C5-03 evidence integrity into `platform.evidence_reports`; add
  `platform.checklist_*`, `retention_rules` and `legal_holds`.
- Done when: chain verification detects a changed photo; the retention job skips a held record.

#### [ ] PM0-13 · Gateway and payout ports: ACH
- Size: L
- Blocked by: PD3, PD4
- Change:
  - **Gateway port:** add ACH debit with mandates, return events and codes, and a capability
    `grossSettlement` (must be true for trust destinations).
  - **Payout port:** add ACH credit with a NACHA file generator (balanced batch, trace numbers,
    hash) for the trust bank.
  - A sandbox adapter for the chosen processor.
- Done when: a NACHA file passes a validator; a sandbox ACH debit and a return flow through the
  webhook ingestion from car C3-03.

#### [ ] PM0-14 · Phase check
- Size: S
- Do: run the invariant suite I1–I8, I17, I23–I27; confirm events and cars tests pass; open the
  PR.

### PM1 · Portfolio, parties, agreements, compliance file (≈ 4 weeks)

#### [ ] PM1-01 · `@rental/property` package and schema
- Size: S
- Change: package, `property` schema, boundary rules, `tenants.verticals` value `property`,
  navigation gate.

#### [ ] PM1-02 · Properties and units
- Size: L
- Change: tables, address normalisation and uniqueness, jurisdiction and time zone from the pin,
  status transitions, trigram search.

#### [ ] PM1-03 · Ownership sets and authorised signers
- Size: M
- Change: exclusion and sum-to-100% triggers; commands to set and transfer ownership.
- Done when: a gap or overlap in ownership dates fails; 99.99% fails.

#### [ ] PM1-04 · Owner, vendor and tenant profiles
- Size: M
- Depends on: PM0-09, PM0-10
- Change: profiles, W-9 intake, vendor insurance with expiry obligations.

#### [ ] PM1-05 · Fee schedules and management agreements
- Size: L
- Depends on: PM0-11
- Change:
  - versioned fee schedules (zod-validated);
  - agreements with snapshot, authorities and amendments;
  - `agreement_properties` exclusion;
  - signing through documents;
  - effective terms resolved as of a date.
- Done when: a signed agreement's snapshot cannot change; a second active agreement for a
  property fails.

#### [ ] PM1-06 · Owner leads and rent analyses
- Size: M
- Change: stages with events for conversion KPIs; immutable issued analyses.

#### [ ] PM1-07 · Onboarding checklists and occupied-home transfer
- Size: L
- Depends on: PM0-12
- Change: checklist templates (owner onboarding, occupied transfer, first-property sign-off); an
  intake inspection; key custody; open safety work orders (stubs until PM5).

#### [ ] PM1-08 · Brokerage profile and compliance file
- Size: L
- Change:
  - brokerage profile and assumed names;
  - supervision delegations with obligations;
  - disclosure deliveries;
  - complaints;
  - compliance reviews;
  - the obligation templates of the M&G compliance calendar (weekly, monthly, quarterly, before
    marketing, before move-in).
- Done when: the dashboard query "open obligations without an owner and backup" returns zero.

#### [ ] PM1-09 · US-TX property rule pack (first version)
- Size: L
- Blocked by: PD6 (values ship marked `verify`)
- Change: rules and obligation templates for the deadlines in architecture §3.7, late-fee bounds,
  disclosure requirements (lead for pre-1978 or unknown year, flood, owner and management
  contact), and the San Antonio tenant-rights notice.
- Done when: rule-bench cases for each item pass.

#### [ ] PM1-10 · Screens: properties, owners, agreements, compliance
- Size: L (each screen its own session)
- Blocked by: design

#### [ ] PM1-11 · Phase check
- Size: S
- Do: confirm the phase's invariant tests; open the PR.

### PM2 · Leases and the tenant ledger (≈ 4 weeks)

#### [ ] PM2-01 · Leases, parties and recurring charges
- Size: L
- Change: tables with the occupancy exclusion; signing gates (disclosures, document, licensed
  executor); the transition trigger.
- Done when: I13, I18 and I19 pass.

#### [ ] PM2-02 · Charge codes and charges
- Size: M
- Change: charge codes per workspace seeded from the preset; immutable charges; adjustments; the
  uniqueness indexes.

#### [ ] PM2-03 · Rent charge posting job
- Size: M
- Depends on: PM0-04
- Change: a per-workspace job posts scheduled charges on the due day, with proration at move-in.
- Done when: running the job twice charges once; a mid-month move-in prorates by the lease's rule.

#### [ ] PM2-04 · Late fees
- Size: M
- Depends on: PM1-09
- Change: assessment by the lease's snapshot within US-TX bounds (only after the grace period,
  respecting payment plans), with a rule trace.
- Done when: a fee beyond the bound cannot be configured at signing; no fee is charged inside the
  grace period.

#### [ ] PM2-05 · Notices
- Size: L
- Depends on: PM0-11
- Change: templates, licensed approval, delivery methods and evidence, effective-date
  computation, immutability.
- Done when: an unapproved legal notice cannot be delivered.

#### [ ] PM2-06 · Amendments and renewals
- Size: M
- Change: amendments end-date recurring charges; renewal review obligation at −90 days; owner
  approval; offer; a new lease linked by `renewed_from_lease_id`.

#### [ ] PM2-07 · Assistance-animal rule
- Size: S
- Change: the trigger from data-model §4.3, with tests.

#### [ ] PM2-08 · Screens: leases, tenant ledger, notices
- Size: L
- Blocked by: design

#### [ ] PM2-09 · Phase check
- Size: S

### PM3 · Trust money I: receipts to owner funds (≈ 4 weeks)

#### [ ] PM3-01 · Workspace trust setup
- Size: M
- Depends on: PM0-05
- Change: bank accounts (trust and operating), signers, books, charts of accounts from the
  preset, opening periods. Setup requires the designation evidence for the trust account.

#### [ ] PM3-02 · Receipts and posting
- Size: L
- Depends on: PM0-06
- Change: record receipts (ACH, check, money order, opening balance); post Dr cash or clearing /
  Cr prepaid rent; clearing dates by method from settings; unidentified receipts to suspense.

#### [ ] PM3-03 · Allocations with ownership split and holds
- Size: L
- Depends on: PM3-02
- Change: an allocation engine (priority order from settings and pack bounds); posting Dr prepaid
  / Cr owner funds split by the ownership set on the charge's date, deposits, or due to
  operating; the percentage management fee in the same group (owner funds → due to operating);
  holds until the receipt clears.
- Done when: I12 passes under concurrency; a two-owner property splits to the cent.

#### [ ] PM3-04 · ACH rent collection and autopay
- Size: L
- Depends on: PM0-13
- Change: tenant ACH mandates with an authorization record; autopay runs; webhooks for
  settlement and returns; ACH block after N returns.

#### [ ] PM3-05 · Returns
- Size: M
- Depends on: PM3-03
- Change: reverse allocations, then the receipt; release holds; NSF fee if the lease allows;
  shortage exception when funds were already paid out; tenant notice.
- Done when: rehearsal case R3 passes at the ledger level.

#### [ ] PM3-06 · Deposit batches and the second-working-day obligation
- Size: M
- Change: batches for paper items; the obligation closes on deposit; a late deposit opens an
  exception.

#### [ ] PM3-07 · Security deposits and application deposits
- Size: M
- Change: deposit and application-deposit charges allocated to their liability accounts; option
  `deposits_held_by = owner` with a recorded transfer.

#### [ ] PM3-08 · Phase check
- Size: S

### PM4 · Trust money II: fees, bills, payouts, reconciliation, statements (≈ 5 weeks)

#### [ ] PM4-01 · Fee engine (pure) and fee runs
- Size: L
- Change: percentage fee posted with each rent allocation (PM3-03) and reversed with returns;
  month-end minimum-fee true-up in months with collections, capped at collected; placement, renewal and markup fee events; posting rules that never overdraw
  (shortfall goes to due from owner).
- Done when: golden cases include the M&G example ($1,800 × 11 months, 8%, $125 minimum, 50%
  placement) to the cent.

#### [ ] PM4-02 · Fee transfer to operating
- Size: M
- Change: paired trust and operating entries; a bank transfer record; reconciliation in both
  books.

#### [ ] PM4-03 · Vendor bills
- Size: L
- Change: bills with matching to the approved scope and variance tolerance; approval posts owner
  funds → vendor payables (voluntary); disputes.

#### [ ] PM4-04 · Payout batches (owner, vendor, refund)
- Size: L
- Depends on: PM0-09, PM0-13
- Change: availability calculation (balance − holds − reserve target); batch preparation;
  distinct approval with the trigger checks from data-model §4.6; NACHA export; settlement and
  returns.
- Done when: I9 and I10 pass; a payout return reopens the owner's balance with an exception.

#### [ ] PM4-05 · Month-end reconciliation flow
- Size: L
- Depends on: PM0-08
- Change: the monthly workflow (import the statement, match, prepare, approve); the
  reconciliation report file with hash; obligation for each month.

#### [ ] PM4-06 · Owner statements
- Size: L
- Change: statements from the ledger, with invoices, reserve line and flags (unpaid rent, open
  repairs, upcoming lease dates); immutable issue after reconciliation; corrections by a
  correcting statement.
- Done when: the ending balance equals the ledger; issuing before reconciliation fails.

#### [ ] PM4-07 · Period close
- Size: S
- Change: close a trust period after reconciliation; the UI shows the close status.

#### [ ] PM4-08 · Screens: trust dashboard, reconciliation, payouts, statements
- Size: L
- Blocked by: design

#### [ ] PM4-09 · Phase check
- Size: S

### PM5 · Maintenance and vendors (≈ 3 weeks)

#### [ ] PM5-01 · Work orders and timeline
- Size: L
- Change: tables, immutable first notice, priorities, statutory flag, service-target timers,
  obligations for statutory items.

#### [ ] PM5-02 · Triage, emergency script and on-call
- Size: M
- Change: fixed emergency instructions; on-call shifts with exclusion and backup; paging by SMS
  and voice.

#### [ ] PM5-03 · Approval paths
- Size: M
- Depends on: PM1-05
- Change: within limit and funds; owner approval through the inbox, portal or link, with expiry
  and escalation; emergency authority with a documented decision and owner notice.

#### [ ] PM5-04 · Dispatch, vendor compliance and vendor job links
- Size: M
- Change: vendor checks at dispatch (active, insurance valid); a single-purpose secure link per
  job (details, access window, completion photos, invoice upload); tenant access coordination.

#### [ ] PM5-05 · Preventive plans
- Size: S
- Change: HVAC, freeze preparation and smoke alarm plans create work orders.

#### [ ] PM5-06 · Screens and phase check
- Size: L
- Blocked by: design
- Done when: rehearsal case R4 passes end to end.

### PM6 · Owner and Tenant interfaces (≈ 3 weeks)

The Broker interface is the staff app; its screens are built in each phase (PM1-10, PM2-08,
PM4-08, PM5-06). PM6 builds the two outside interfaces described in
[architecture.md §2.4](./architecture.md#24-the-three-interfaces).

#### [ ] PM6-00 · Interface shell and role picker
- Size: M
- Change: route groups `/owner/[workspace]` and `/tenant/[workspace]` with their own layouts and
  navigation; the post-sign-in picker lists every workspace and role a person holds; installable
  app manifest for the tenant interface.

#### [ ] PM6-01 · Tenant interface
- Size: L
- Blocked by: design
- Change: ledger and receipts, pay and autopay, maintenance requests with photos, documents,
  notices, renewal response, move-out notice, forwarding address.

#### [ ] PM6-02 · Owner interface
- Size: L
- Blocked by: design
- Change: properties, statements and invoices, repair approvals, reserve top-up, documents,
  payout account change (MFA + callback flow), year-end forms. Approvals limited by the signer's
  scopes.

#### [ ] PM6-03 · Interface isolation suite
- Size: M
- Done when: for the owner and tenant kinds, a generated test tries every query and command against
  another party's records and gets nothing (I23).

### PM7 · Move-out, turnover, offboarding (≈ 2 weeks)

#### [ ] PM7-01 · Notice, surrender and move-out inspection
- Size: M
- Change: notice to vacate tracking; surrender recording; forwarding address; inspection
  comparison with move-in evidence.

#### [ ] PM7-02 · Deposit disposition
- Size: L
- Change: deductions with evidence; the due date from the pack; itemisation notice; refund payout;
  balance due as a charge; deposit liability to zero.
- Done when: rehearsal case R5 passes.

#### [ ] PM7-03 · Make-ready and rekey
- Size: S
- Change: turnover checklist, rekey events, relisting gate.

#### [ ] PM7-04 · Owner offboarding and transfer to a successor
- Size: M
- Change: final statement, successor transfer batch (funds and deposits), tenant notices, key
  return, agreement termination guard.

### PM8 · Leasing and screening (≈ 4 weeks; milestone C)

#### [ ] PM8-01 · Screening criteria and listings with advertising approval
- Size: L

#### [ ] PM8-02 · Applications, fees and deposits
- Size: L

#### [ ] PM8-03 · Screening vendor adapter and restricted reports
- Size: L
- Blocked by: PD5

#### [ ] PM8-04 · Decisions, deviations, adverse action, refund deadline
- Size: L
- Done when: rehearsal case R2 passes.

#### [ ] PM8-05 · Accommodation requests with restricted details
- Size: M

#### [ ] PM8-06 · Public listing pages and the application flow
- Size: L
- Blocked by: design

### PM9 · Reports, 1099s, import, rehearsal and pilot (≈ 3 weeks)

#### [ ] PM9-01 · Reports and KPIs
- Size: L
- Change: rent roll, delinquency aging, trust reports, owner year-end, and the KPIs from
  architecture §10.

#### [ ] PM9-02 · 1099 preparation
- Size: M
- Change: owner rents and vendor payments from the ledger; the threshold as data; export file.

#### [ ] PM9-03 · Import from the interim tool
- Size: L
- Change: owners, properties, leases, tenant balances, deposits held and owner balances as
  **opening-balance entries**. The first reconciliation after import must tie to the bank to
  the cent.

#### [ ] PM9-04 · Rehearsal of R1–R5 on staging
- Size: M
- Done when: all five pass and each leaves a dated record, owner, next action and message.

#### [ ] PM9-05 · Security for property
- Size: M
- Change: MFA required for all staff in property workspaces; restricted-data access review;
  penetration test scope extended to portals, trust and NACHA export.

#### [ ] PM9-06 · Legal review and pilot go-live
- Size: M
- Blocked by: PD2, PD6
- Do: Texas counsel and the broker sign off the rule pack, templates and notice procedures; the
  first-property sign-off checklist is completed; the pilot starts.

---

## 6. Changes to the car build pack

Cars are paused, but these shared items are built now for property and reused when cars
resume.

| Car task | Change |
| --- | --- |
| C0-21 | Partner scope is generalised by PM0-02 to portal kinds and party scope. Do C0-21 with that design |
| C3-08 | Replaced by the ledger engine (PM0-05 to PM0-07). Cars use an operating book |
| C4-02 | The key service is needed by PM0-09; schedule it in C0 if property goes first |
| C4-06 | Uses platform documents and signing (PM0-11) |
| C5-03 | Uses platform evidence reports (PM0-12) |
| C6-09 | Investor owners use party bank accounts and tax profiles (PM0-09, PM0-10) |

---

## 7. Decisions

| # | Decision | Status |
| --- | --- | --- |
| PD1 | Sequencing | **Decided:** property first, cars paused |
| PD2 | Pilot customer | **Decided:** M&G; money flow first |
| PD3 | ACH processor | **Requirement decided** (gross into trust, fees to operating). Vendor choice is task PF-00, needed by PM0-13 |
| PD4 | Payout method | Open: NACHA file first, unless the chosen processor pays out from trust. Needed by PM0-13 |
| PD5 | Screening vendor | Open. Needed by PM8-03 |
| PD6 | Texas counsel review | **Decided:** yes. Money rules before milestone A; whole pack before GA |
| PD7 | Who holds security deposits by default | Open (recommend trust). Needed by PM3-07 |
| PD8 | Price for property workspaces | Open (recommend per managed unit per month). Before milestone A |
| PD9 | Spanish templates for tenants | Open. Needed by PM2-05 |
| PD10 | M&G payout schedule (monthly on a day, or twice a month) and reserve target | Open; M&G's plan lists it as a pre-launch decision. Needed by PM4-04 |
