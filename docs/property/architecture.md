# Property management vertical: architecture

Status: proposal, for review. Written 4 Dec 2026.
Source: the M&G Property Management business plan (December 2026): long-term, single-family
rentals in San Antonio, Texas, run by a licensed Texas broker.
Related:
- [data-model.md](./data-model.md): every table, key, constraint and invariant;
- [money-flow.md](./money-flow.md): tenant → broker → owner, with a worked example;
- [dev-plan.md](./dev-plan.md): phases and tasks;
- [build/README.md](./build/README.md): the order of work for Claude Code;
- [website.md](./website.md): adding property management to the marketing site;
- [../car-rental/architecture.md](../car-rental/architecture.md): the shared platform this builds
  on.

Legal points come from the business plan and are marked **(verify)** where Texas counsel or the
broker must confirm them. The system stores rules as data, so a correction is a data change, not
a code change.

---

## 0. Summary

1. **It is a different money model, not a different kind of order.** Events and cars sell
   something and keep the money. A property manager **collects money that belongs to someone
   else** (the owner), holds it in a regulated trust account, and keeps only its fees. So this
   vertical does **not** use the shared order header. It uses a new shared **double-entry ledger
   engine** with a **trust book** that, by construction, can only hold money owed to clients.
2. **Three interfaces on the same base** (owner decision, 4 Dec 2026): a **Broker** interface for
   the brokerage team, an **Owner** interface and a **Tenant** interface. They are three route
   groups in the existing web app, on the same login, kit and platform (§2.4).
3. **It fits the existing structure.** One workspace is one brokerage. It reuses one login,
   tenant isolation, the settings registry, the rules engine, approvals, the outbox, messaging,
   files, payments, agents and the security baseline. It adds one package,
   `packages/property`, and one Postgres schema, `property`.
4. **Shared work is built once and used by all verticals:** the ledger engine (replaces the
   car plan's "ledger-lite"), a compliance-deadline engine, party-scoped access for owners
   tenants and vendors, professional licences on members, maker-checker approvals, verified
   payout bank accounts, tax profiles and 1099s, documents with multi-party signing, and
   evidence integrity for photos.
5. **The database enforces the rules that protect client money**, not only the code:
   - balanced, immutable journal entries;
   - a trust book that cannot contain income or expense accounts;
   - no voluntary payment can make an owner's available balance negative;
   - preparer and approver must be different people for reconciliations and payouts;
   - no two active leases on one unit at the same time;
   - licensed-only decisions record a licence that was active when they were made.
6. **Compliance is a first-class feature.** Every legal deadline in the plan (deposit by the
   second working day, deposit refund by day 30, renewal review at 90 days, monthly
   reconciliation, TREC delegation notices) becomes a tracked obligation with an owner, a backup
   and evidence.

---

## 1. What the business does (from the plan)

| Area | What happens |
| --- | --- |
| Customers | **Owners** (one point of contact for leasing, rent, repairs, reporting) and **tenants** |
| Products | Full-service management (8% of rent collected, $125 minimum in months with collections); lease placement (50% of one month's rent); renewal ($200); optional lease-up only |
| Owner money rules | Repair reserve ($500 per home); routine repairs up to $300 per incident without asking; written approval above; separate emergency authority |
| Owner workflow | Consultation → agreement → property intake → ready to market → lease and hand-off → ongoing management → transfer or exit |
| Tenant workflow | Inquiry → application → decision → lease and keys → occupancy → renewal or notice → surrender |
| Money | Trust account for client funds, separate operating account, a ledger per owner, deposit and reserve, monthly three-way reconciliation, statement every month |
| People | Broker (licensed), operations coordinator (unlicensed, administrative only), bookkeeper and reviewer, owners and vendors |
| Compliance | TREC brokerage rules, Texas Property Code ch. 92 (deposits, repairs, late fees, applications, disclosures), FCRA adverse action, Fair Housing, lead disclosure, record retention of 4 years |
| Launch | First 90 days: 1–3 homes, then grow while service targets and a clean monthly close hold |

---

## 2. How it fits the existing architecture

### 2.1 Same platform, third vertical

```
packages/
  kernel/      Money, time and business-day calendars, contracts, rules evaluator    (shared)
  platform/    tenancy, identity, parties, settings, rules, approvals, outbox, messaging,
               files, payments, ledger (new), obligations (new), documents (new),
               evidence (moved), licences (new), tax (new), portals (generalised)      (shared)
  cars/        car rental                                                            (vertical)
  property/    portfolio, agreements, leasing, leases, receivables, trust, maintenance,
               compliance, reporting                                                 (vertical)
packages/core + packages/db (events today)                                           (vertical)
```

The boundary rules in `CLAUDE.md` apply unchanged: `packages/property` imports only platform
contracts and the kernel, never cars or events code. Platform code never branches on the
vertical.

### 2.2 What is shared and what is separate

| Concern | Shared (platform) | Property-specific |
| --- | --- | --- |
| Workspace | One workspace = one brokerage, one currency (USD), one company | Brokerage profile: legal name, licence, assumed names, designated broker |
| People | One login; `customers` is the shared party table | Owner, tenant, vendor and applicant **roles and profiles** |
| Staff roles | Roles per vertical on the membership | Broker, property manager, leasing agent, operations coordinator, bookkeeper, reviewer |
| Interfaces | One web app, one login, one kit; party-scoped principals for outside people | Three route groups: Broker, Owner, Tenant (§2.4) |
| Licences | Member licences with status and expiry | Which actions require an active licence |
| Money | Ledger engine: books, accounts, entries, balances, holds, periods, reconciliation | The trust and operating charts of accounts, and the posting rules |
| Payments | Gateway port (adds ACH debit and returns); payout port (adds ACH credit) | Rent collection, owner and vendor payouts |
| Bank accounts of people | Verified payout accounts with a cooling-off period | Owner and vendor payout rules |
| Tax | Tax profiles (W-9, TIN), annual forms (1099) | Owner rent income, vendor payments |
| Deadlines | Obligations engine and business-day calendars | The Texas and TREC deadline templates |
| Documents | Templates, versions, multi-party signing, delivery evidence | Management agreements, leases, notices, disclosures |
| Photos | Evidence integrity (hashes, server time, chained reports) | Inspections |
| Rules | Rules engine and jurisdiction packs | The US-TX pack (and San Antonio) |
| Approvals | Inbox, maker-checker, external approvers | Owner repair approvals, payout approvals |
| Orders | Shared header for events and cars | **Not used** (section 3) |

### 2.3 Changes this causes elsewhere in the plan

| Item in the existing plan | Change |
| --- | --- |
| Decision "Orders: shared header" | Scoped to **transactional** verticals (events, cars). Property uses the ledger engine |
| C3-08 car "ledger" | Replaced by the shared ledger engine, built once (PM0), used by cars as an operating book |
| C0-21 partner scope | Generalised to party-scoped principals (`owner`, `tenant`, `partner`; `vendor` reserved for later) with default-deny for them on every table |
| C4-01 media pipeline, C4-02 key service | Needed by property from its first phase |
| C4-06 car agreement | Built on the shared documents and signing context |
| C5-03 evidence integrity | Moves to platform; car condition reports and property inspections share it |
| C6-09 investor-owned cars | Uses the shared payout accounts, tax profiles and owner statements pattern |
| Car chauffeur credentials | Use the shared member licences |
| Settings levels | Jurisdiction becomes a chain (country → state → city); property adds `office` and `property` levels |
| Pricing (D12) | Property is priced per managed unit per month |
| Cells | Property is US-only and runs in the `us-west` cell. No new region |

### 2.4 The three interfaces

All three interfaces share the same base:
- one Next.js app (`apps/web`) with one login, the same component kit and translations;
- the same commands and the same database rules.

Each has its own route group, layout and navigation. A person can hold more than one role, for
example an owner who is also a tenant elsewhere. After sign-in they pick which workspace and
role to open, like today's organisation picker.

| | Broker | Owner | Tenant |
| --- | --- | --- | --- |
| Who | The brokerage: broker, property managers, leasing agents, operations coordinator, bookkeeper, reviewer | Property owners, co-owners and their authorised signers | Applicants, tenants, co-tenants (occupants and guarantors with limited views) |
| Route group | `/[workspace]/…` (the existing staff app, a "Property" section) | `/owner/[workspace]/…` | `/tenant/[workspace]/…` |
| Membership kind | `staff`, with a property role per person | `owner`, with `party_id` | `tenant`, with `party_id` (applicants: secure link, then an account at approval) |
| Device focus | Desktop first, works on a phone | Phone and desktop | Phone first, installable |
| What it can see | Everything in the workspace their role and location allow | Only their own properties, money and documents (database portal policy) | Only their own application, lease, ledger, requests and documents (database portal policy) |
| Security | MFA for every staff member of a property workspace | MFA required to change payout details or approve spending | Standard sign-in; MFA optional |

**Broker interface** (the operating system of the brokerage)

| Area | Screens |
| --- | --- |
| Home | Today: urgent repairs, legal deadlines due, payments to clear, approvals waiting, obligations without an owner |
| Owners | Leads and proposals, rent analyses, owners, agreements and fee schedules, onboarding checklists, offboarding |
| Properties | Properties and units, ownership, keys and codes, assets, inspections, documents |
| Leasing | Listings and advertising approval, criteria, applications and decisions, showings |
| Leases | Leases, renewals, notices, move-in and move-out, deposit dispositions |
| Money | Tenant ledgers, receipts and deposits, holds and returns, fees, vendor bills, payout batches, reconciliation, owner statements, period close, exceptions |
| Maintenance | Work orders board, on-call schedule, vendors, preventive plans |
| Compliance | Brokerage profile and licences, supervision, disclosure log, advertising log, complaints, review calendar, obligations |
| Reports | Rent roll, delinquency, trust reports, KPIs, 1099s |

Within the broker interface, licensed-only actions show only for members with an active licence.
Maker-checker actions show "waiting for a second person".

**Owner interface**

| Area | What the owner does |
| --- | --- |
| Onboarding | Review and sign the agreement, upload W-9, add payout account (verified by callback), provide keys, HOA rules, warranties and existing lease records, fund the reserve |
| Portfolio | See each property: occupancy, current lease dates, rent, open repairs |
| Money | Monthly statements with invoices, year-to-date summary, reserve balance and top-up, payout history, 1099s |
| Decisions | Approve rent and make-ready scope, renewal offers, repairs above the limit (with photos and quotes); see emergency decisions made on their behalf |
| Documents | Agreement, amendments, inspections, leases |
| Messages | One thread with the brokerage per property |

What an owner can approve is limited by `authorized_signers` scopes. A co-owner without the
`repairs` scope sees repairs but cannot approve them.

**Tenant interface**

| Area | What the applicant or tenant does |
| --- | --- |
| Apply | See the listing and the written criteria; acknowledge them; apply; pay the application fee; give screening consent on the vendor's hosted page; see the decision and any notice |
| Move in | Sign the lease and disclosures; see the move-in cost sheet; pay move-in funds; complete the condition form with photos; get keys and access instructions |
| Pay | Ledger and receipts; pay by ACH; set up or cancel autopay; see payment plans |
| Repairs | Report an issue with photos and access permission; the emergency instructions; see status and confirm completion |
| Lease | Documents, notices received, renewal offer and response, give notice to move out |
| Move out | Move-out instructions; forwarding address; see the deposit itemisation and refund |

Guarantors see only what concerns their guarantee. Occupants see repairs and documents, not
money.

**Vendors are not a main interface.** They get a single-purpose secure link per work order
(details, access window, completion photos, invoice upload). A vendor account is a later option
on the same portal mechanism.

---

## 3. Key decisions

### 3.1 No order header for property

A lease is not an order:
- it runs for months or years and creates a charge every month;
- the rent belongs to the owner, and only the fee is the company's revenue;
- one receipt can pay several months, fees and deposits, split across several owners.

Putting leases on `orders` would bend the header's meaning (bill-to, totals, stage) and would put
client money into company revenue reports. Instead:
- the **tenant ledger** (charges, receipts, allocations) is a property-owned record;
- **cash** moves only through the shared **ledger engine**, in the right book;
- shared pieces (payments, messaging, documents, approvals) are reused below the header.

The `VerticalAdapter` still applies for message fields, summaries and links.

### 3.2 A real double-entry ledger, shared by all verticals

Built once in `packages/platform/src/ledger` (data model §3). Properties that matter most:
- **Books.** A workspace has one operating book and one or more trust books, each tied to one
  bank account.
- **Posting only through one database function.** The app role cannot insert or change journal
  rows directly.
- **Every entry balances, is numbered without gaps per book, and never changes.** Corrections are
  reversing entries.
- **Closed periods cannot be posted into.**
- **The trust book holds only assets and liabilities.** Every dollar in it is owed to an owner,
  a tenant or an applicant. Fee income exists only in the operating book.
- **Client sub-ledgers** (owner by property, tenant deposit by lease) are dimensions on the
  lines, with maintained balances that are re-verified every night.
- **Holds** keep uncleared money from being paid out.
- **Voluntary debits** (payouts, bills, fee transfers, deposit refunds) cannot make a client's
  available balance negative. Involuntary ones (an ACH return) can; they open a shortage
  exception and freeze that client's payouts.

### 3.3 The trust chart of accounts

| Account | Type | Sub-ledger | Meaning |
| --- | --- | --- | --- |
| Trust cash | Asset | — | Money in the trust bank account |
| Undeposited funds | Asset | — | Checks and money orders received, not yet deposited |
| Processor clearing | Asset | — | Electronic payments started, not yet settled |
| Owner funds | Liability | owner + property | Money held for each owner, per property |
| Tenant security deposits | Liability | tenant + lease | Deposits held for each lease |
| Prepaid rent | Liability | lease | Money paid ahead of charges |
| Application deposits | Liability | applicant + application | Deposits held until a decision |
| Vendor payables | Liability | vendor + owner + property | Approved bills waiting to be paid, already set aside from the owner |
| Due to operating | Liability | — | Fees earned, not yet moved to the operating account |
| Suspense | Liability | — | Money not yet identified. Must be cleared before the month closes |

The operating book holds the company's money: operating cash, fee income by type, processor
fees, amounts due from owners (when a fee could not be taken) and company advances.

### 3.4 Monthly money cycle

```mermaid
flowchart LR
  A[Rent charges posted<br/>on due day] --> B[Receipts daily, % fee taken<br/>held until cleared]
  B --> C[Late fees after grace<br/>US-TX rule]
  C --> D[Bills approved<br/>owner funds set aside]
  D --> E[Month end: bank statement<br/>three-way reconciliation]
  E -->|approved by a second person| F[Minimum-fee true-up<br/>fees moved to operating]
  F --> G[Owner payout batch<br/>available minus reserve]
  G -->|approved by a second person| H[Payouts sent]
  H --> I[Owner statements issued<br/>immutable, with invoices]
  I --> J[Period closed]
```

The plan's rule "reconcile client money before paying the owner" is the default: a payout batch
for a month needs the previous month's reconciliation to be approved. A workspace can relax it
only within the setting's bounds.

### 3.5 Owner and tenant interfaces: how their data is fenced

- They sign in with the same login system. Their membership has a kind (`owner` or `tenant`) and
  a party id. Vendors use secure links (§2.4).
- The database sets `app.portal_kind` and `app.party_id`. **Every table has a portal policy:**
  either default-deny, or a rule naming exactly which rows that party may see (their
  properties, their leases, their work orders).
- A CI test fails if a table has no portal policy.
- Portals write only through commands, like staff.
- Applicants do not get accounts. They use single-purpose, expiring links.

### 3.6 Licensed actions

- `platform.member_licenses` stores licence type, number, status, expiry and sponsoring broker.
- Permissions can be marked **requires active licence**. Under TREC rules, unlicensed staff are
  limited to administrative duties.
- The licensed actions are: executing a lease, deciding an application, approving a legal
  notice, approving advertising, approving a lease deviation, resolving a trust exception, and
  approving an accommodation escalation.
- Rows for those actions store the `license_id` used. A trigger checks it was active on that
  date. A lapsed licence blocks the action and opens an obligation.

### 3.7 Compliance as tracked obligations

A shared **obligations engine** turns events into deadlines, with an owner, a backup and the
evidence required. Templates come from jurisdiction packs, never hard-coded.

| Trigger | Obligation | Due |
| --- | --- | --- |
| Check or money order received | Deposit into trust | Close of the 2nd working day (verify the exception for written agreements) |
| Possession surrendered | Deposit refund and itemisation | Day 30, subject to the forwarding-address rule (verify) |
| Application received | Decision and refund of an application deposit | As the US-TX pack says (verify, Prop. Code §§92.351–92.355) |
| Lease end date − 90 days | Internal renewal review | 90 days before |
| Repair request (health or safety) | Remedy tracking from first notice | As the US-TX pack says (verify, §§92.052–92.056) |
| Month end | Trust reconciliation and owner statements | Workspace setting |
| Supervision delegation > 3 months | Notify TREC | 30 days (verify) |
| Licence or insurance expiry | Renewal | Before expiry |
| Pre-1978 home before a lease is binding | Lead disclosure signed | Before lease signature (gate) |

The dashboard shows every open obligation. The plan's check "every urgent ticket and legal
deadline has an assigned owner and backup" is a query that must return zero rows.

---

## 4. Bounded contexts in `packages/property`

| Context | Owns | Key commands |
| --- | --- | --- |
| `portfolio` | Properties, units, ownership sets, building assets, access items and key custody, owner and vendor profiles | onboard property, set ownership, issue key, return key |
| `agreements` | Owner leads, rent analyses, fee schedules, management agreements, authorities, onboarding checklists, offboarding | propose, sign agreement, activate, terminate, transfer to successor |
| `leasing` | Listings, advertising approvals, screening criteria versions, applications, screening reports, accommodations, decisions, adverse action | publish listing, submit application, record screening, decide, send adverse action |
| `leases` | Leases, lease parties, recurring charges, amendments, renewals, notices, inspections, move-in, surrender, deposit dispositions | execute lease, amend, offer renewal, give notice, record surrender, dispose deposit |
| `receivables` | Tenant ledger: charges, adjustments, receipts, allocations, late-fee assessment, autopay, payment plans | post charges, record receipt, allocate, record return, assess late fee |
| `trust` | Posting rules on the ledger, fee runs, vendor bills, payout batches, deposit batches, reconciliations, owner statements, trust exceptions | run fees, prepare batch, approve batch, reconcile, issue statements, close period |
| `maintenance` | Work orders, triage, on-call, dispatch, owner approvals, vendor bills, preventive plans | report issue, triage, approve, dispatch, complete, match bill |
| `compliance` | Brokerage profile, supervision delegations, disclosure deliveries, advertising log, complaints, review sign-offs | record delegation, log disclosure, sign off review |
| `reporting` | Rent roll, delinquency, owner and trust reports, KPIs | read-only |

---

## 5. Main workflows

### 5.1 Owner, from inquiry to exit

| Stage | System |
| --- | --- |
| Consultation | `owner_leads`; a `rent_analysis` with comparables (kept as a brokerage record) |
| Agreement | A management agreement from a template. The fee schedule and authorities are **snapshotted**. Signing authority is checked. W-9 and TIN are encrypted. The payout account is verified by a callback to a known number, by a different member, then a cooling-off period |
| Property intake | Intake inspection with hashed photos. Safety items open work orders. An occupied home imports its lease, balance and deposit as opening balances, with a transfer checklist |
| Ready to market | Make-ready work orders; disclosures checked; owner approves rent and concessions; listing approved by a licensed member |
| Lease and hand-off | Lease executed within delegated authority. Placement fee earned per the agreement. Renewal and inspection obligations created |
| Ongoing | The monthly money cycle (§3.4) |
| Transfer or exit | Final statement; funds and deposits transferred to the successor with a signed receipt; tenant notices; keys returned; access closed. The agreement ends only when balances are zero |

### 5.2 Tenant, from inquiry to surrender

| Stage | System |
| --- | --- |
| Inquiry | Listing page with cost disclosures; the same approved terms on every channel |
| Application | Written criteria version shown and acknowledged with a timestamp. The application fee is recorded separately from any application deposit, which is held in trust |
| Screening | Through a screening vendor's hosted consent. The SSN never touches our servers. Reports are restricted, and every view is logged |
| Decision | The rules engine applies the criteria and records a recommendation with its trace. A licensed member decides. A different outcome needs a reason. Adverse-action notice when a consumer report contributed. Accommodations go to individual review with restricted access |
| Lease and keys | Signed by all tenants and the manager, with disclosures (lead, flood, owner and management contact). Keys only after move-in funds have cleared (setting). Move-in inspection signed by the tenant |
| Occupancy | Autopay or one-off ACH; receipts; late fees by rule; work orders through the portal; notices with delivery evidence |
| Renewal or notice | Review at 90 days; renewal offer; signed renewal (renewal fee) or turnover planning |
| Surrender | Possession recorded; move-out inspection compared with move-in; deductions with evidence, ordinary wear excluded; itemisation and refund by the deadline; the tenant ledger closed |

### 5.3 Maintenance

1. **Intake** from the portal, phone or SMS. `first_notice_at` is recorded and never changes.
2. **Emergency** (fire, gas): a fixed safety script, then page the on-call manager.
3. **Triage** sets priority and the statutory flag.
4. **Approval path:**
   - within the per-incident limit and the owner's available funds: approved;
   - above the limit: owner approval through the portal or a one-time link, with expiry and
     escalation;
   - emergency authority: allowed, documented, and the owner notified.
5. **Dispatch** to a vendor with valid insurance (an expired certificate blocks it). The vendor
   gets a secure link for the job.
6. **Completion** is confirmed by the tenant.
7. **Vendor bill** is matched to the approved scope. A variance above tolerance needs
   re-approval. Approval moves owner funds to vendor payables, and payment comes from trust.

---

## 6. Security and privacy additions

| Data class | Examples | Controls |
| --- | --- | --- |
| Restricted: screening | Consumer reports, screening results | Separate table; read only through a definer function that writes an audit row; restricted permission; retention and secure disposal (verify FCRA disposal duties) |
| Restricted: fair housing | Accommodation requests, supporting documents | Separate table; restricted permission; never visible to leasing staff who are not handling the request |
| Restricted: financial identity | TIN, bank account numbers | Field encryption with per-workspace keys, search hash, last 4 shown |
| Restricted: access | Lockbox and door codes | Encrypted; custody log |
| Client money | Trust ledger, payouts | MFA required for every staff member of a property workspace; maker-checker; payout-account change callback and cooling-off; alert when a new payout account is followed by a payout |

Applies from the shared security plan: firewall, rate limits, CSP, webhooks with signatures,
secrets v2, restricted file purposes, penetration test before the pilot. The FTC Safeguards
Rule and FCRA obligations for consumer-report users are to be confirmed with counsel (verify).

---

## 7. Agents for property

The same job charters and termination rules ([agent-boundaries.md](../car-rental/agent-boundaries.md))
apply.

| Agent | Job | Never |
| --- | --- | --- |
| Leasing inquiry | Answer from the published listing and criteria, schedule showings, send the application link | Decide or hint at a decision; answer questions about neighbourhood demographics; vary terms between people (fair housing) |
| Maintenance intake | Classify the request, run the fixed emergency script, create the work order, page on-call | Promise a repair date; approve spending |
| Rent reminders | Friendly reminders before and after the due date | Legal notices; threats; fee waivers |
| Owner statement explainer | Read-only answers about an owner's own statement | Move money; show other owners' data |

Agents are added after the pilot. The fair-housing eval suite is a release gate for the leasing
agent.

---

## 8. Integrations (adapter ports)

| Port | First implementation | Later |
| --- | --- | --- |
| ACH debit (rent) | A processor that settles **gross into the trust account** and bills its fees to the operating account (decision PD3) | Card with disclosed convenience fee; cash network |
| ACH credit (payouts) | NACHA file for the trust bank, uploaded by a person | Bank or payments-API provider |
| Bank statements | File import (CSV, OFX, BAI2) | Bank feed |
| Screening | One screening vendor with hosted applicant consent (PD5) | — |
| Signing | In-house typed signature with evidence, as today | External e-sign provider |
| Listings | Our own listing pages | Syndication to listing sites |
| 1099 | Export file | E-file provider |
| After-hours | SMS and voice through the existing SMS provider | Answering service |

---

## 9. Requirement traceability (plan → system)

| Plan requirement | Where it is met |
| --- | --- |
| Written fee and authority schedule | `fee_schedules` snapshotted on `management_agreements`; authority limits enforced in maintenance approvals |
| Itemised monthly owner statement with invoices | `owner_statements`, immutable, from the ledger, invoice files linked |
| Verify bank changes by callback | `platform.party_bank_accounts` verification by a different member, method recorded, cooling-off |
| Client funds in brokerage-controlled ledgers | Trust books with owner and tenant sub-ledgers |
| Deposit by the second working day | `deposit_batches` + obligation with the business-day calendar |
| Monthly three-way reconciliation, resolve differences before payouts | `reconciliations` (difference must be zero to approve) + payout gate |
| Approve only cleared, available client balances | Holds + posting-function check |
| Separate application fees from deposits | Fee to operating income; deposit to a trust liability |
| Written criteria, consistent decisions, adverse action | Criteria versions, acknowledgment timestamp, rules trace, licensed decision, generated notice |
| Restricted access to screening and bank data, MFA | Restricted data classes, definer-function reads with audit, MFA policy |
| Late fees only by lease, reasonable, after 2 full days | US-TX rule pack with bounds; fee charge carries its rule trace |
| Repairs tracked from first notice | `work_orders.first_notice_at` + obligations |
| Deposit refund by day 30 | `deposit_dispositions.due_on` + obligation |
| Lead disclosure before a pre-1978 lease is binding | Lease signing gate from the property's `year_built` |
| Records kept 4 years; legal holds | Retention rules and legal holds; no delete grant on records |
| Supervision, delegation and TREC notices | `supervision_delegations` + obligations |
| Advertising approved before publication, dated copies | `advertising_approvals` with a stored snapshot |
| IABS and Consumer Protection Notice delivery log | `disclosure_deliveries` |
| Complaint register | `complaints` |
| Compliance review calendar | Obligations from templates + `compliance_reviews` sign-offs |
| Operating dashboard KPIs | Reporting context (§10) |
| Five rehearsal cases | Acceptance tests in the dev plan |

---

## 10. Reporting

- **Trust:** journal (trust register), client ledgers, reconciliation reports, outstanding items,
  exceptions.
- **Owners:** statements, year-end summary, 1099 data.
- **Operations:** rent roll, delinquency aging (0–30–60–90), vacancy, open work orders with
  timers, upcoming lease dates, obligations.
- **The plan's KPIs:**
  - inquiry-to-signed-owner conversion;
  - homes under management;
  - days from market-ready to signed lease;
  - occupied home-days;
  - rent collected against rent due;
  - repair acknowledgment time;
  - renewal rate;
  - on-time owner statements;
  - contribution per occupied home.

Reports read from the reporting schema and the replica, as for cars.

---

## 11. Open decisions

| # | Decision | Recommendation |
| --- | --- | --- |
| PD1 | Order of verticals | **Decided (4 Dec 2026): property first, cars paused** |
| PD2 | Pilot customer | **Decided: M&G.** Their main pain is the tenant → broker → owner money flow, so it ships first ([money-flow.md](./money-flow.md)). Until then M&G uses an interim tool with a real trust bank account; we import opening balances at go-live |
| PD3 | ACH processor for rent | **Requirement decided:** settles gross into trust, bills fees to operating. Vendor to be chosen against [money-flow.md §7](./money-flow.md#7-requirements-for-the-payment-processor-decision-pd3) |
| PD4 | Payout method | NACHA file first |
| PD5 | Screening vendor | One with hosted consent and adverse-action support |
| PD6 | Legal review | **Decided:** Texas counsel reviews the US-TX rule pack, templates and notice procedures before the pilot |
| PD7 | Who holds security deposits by default | Trust account (supported: owner holds, with a recorded transfer) |
| PD8 | Price for property workspaces | Per managed unit per month |
| PD9 | Spanish for tenant-facing documents and messages | Recommended for San Antonio; templates support it from day one |
