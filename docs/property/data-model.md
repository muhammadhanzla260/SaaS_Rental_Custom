# Property management vertical: data model

Status: proposal, for review. Written 4 Dec 2026.
Goes with [architecture.md](./architecture.md). This file is the reference for every migration
in the property vertical and for the shared tables it adds.

**The standard:** every rule that protects client money, legal deadlines or tenant isolation is
enforced **in the database**, by a constraint, an exclusion, a trigger or the only function
allowed to write. Application code may check first for a better message, but it is never the
only check.

---

## 0. Conventions

### 0.1 Inherited (unchanged from the existing app)

- Every tenant table has `tenant_id uuid not null`, `id uuid not null default
  gen_random_uuid()`, primary key `(tenant_id, id)`, and composite foreign keys
  `(tenant_id, x_id)`.
- Row-level security is enabled in the same migration with `app_enable_tenant_rls(<table>)`. The
  app connects as `rental_app`, which owns nothing.
- Times are `timestamptz` in UTC. Calendar dates that the law counts in days (due dates,
  surrender dates) are `date` in the property's time zone.
- Audit: every command writes `audit_log`.

### 0.2 New for this vertical (and the shared tables it adds)

| Convention | Rule |
| --- | --- |
| Schemas | Property tables live in schema `property`; new shared tables in `platform` |
| Money | `<name>_minor bigint not null` with `check (<name>_minor >= 0)` unless a sign is meaningful, plus `currency char(3) not null` on any row that holds money |
| Shares | Ownership shares in basis points (`share_bp int`, 1–10000). Splits use the kernel's `allocate`, so parts always add up exactly |
| Status columns | `text` with a `check (status in (...))`. Allowed transitions are enforced by a `before update` trigger per table from a transition list, not only in code |
| Immutable records | Journal entries and lines, issued statements, delivered notices, signed documents, approved reconciliations, evidence reports, advertising approvals. A trigger refuses `update` and `delete`; `rental_app` has no `update`/`delete` grant. Corrections are new rows that reference the old |
| No hard deletes of records | `rental_app` has no `delete` on any table in `property` except drafts listed explicitly. Removal happens only through the retention job under the owner role, honouring legal holds |
| Licensed actions | The row stores `<action>_license_id`. Trigger `app_assert_license_active(license_id, member_id, at)` checks it belongs to that member and was active on that date |
| Maker-checker | `prepared_by` and `approved_by` with `check (approved_by is null or approved_by <> prepared_by)` |
| Portal scope | Every table carries a portal policy (§2.2): default-deny, or a rule naming exactly what an owner, tenant or vendor may see. CI fails if a table has none |
| Restricted data | Screening reports, accommodation details, TINs and bank numbers live in separate tables with **no** `select` grant. They are read only through `security definer` functions that check the member's grant and write an audit row |
| Encrypted fields | `<name>_enc text` (key service, per-workspace key), plus `<name>_hash text` (HMAC for search and de-duplication) and `<name>_last4` where useful |
| Numbering | Human numbers (`L-00042`, `WO-00107`, `RC-01240`) come from `number_sequences` and are unique per tenant |
| Idempotency | Commands that can be retried carry `idempotency_key text` with a unique index per tenant and purpose |

### 0.3 Base columns (not repeated below)

Unless stated otherwise every table has:
- `tenant_id uuid not null`, `id uuid not null default gen_random_uuid()`, primary key
  `(tenant_id, id)`;
- `created_at timestamptz not null default now()`, `created_by text` (member's user id or
  `system`);
- `updated_at timestamptz` on mutable tables.

---

## 1. Overview

```mermaid
erDiagram
  PROPERTIES ||--o{ UNITS : has
  PROPERTIES ||--o{ OWNERSHIP_SETS : "owned by (dated)"
  OWNERSHIP_SETS ||--|{ OWNERSHIP_SHARES : "shares sum to 100%"
  MANAGEMENT_AGREEMENTS ||--|{ AGREEMENT_PROPERTIES : covers
  AGREEMENT_PROPERTIES }o--|| PROPERTIES : "one active at a time"
  UNITS ||--o{ LISTINGS : advertised
  LISTINGS ||--o{ APPLICATIONS : receives
  UNITS ||--o{ LEASES : "no overlap when active"
  LEASES ||--|{ LEASE_PARTIES : tenants
  LEASES ||--o{ CHARGES : "tenant ledger"
  RECEIPTS ||--o{ ALLOCATIONS : "pays"
  ALLOCATIONS }o--|| CHARGES : "against"
  RECEIPTS ||--o| JOURNAL_ENTRIES : "posted as"
  ALLOCATIONS ||--o| JOURNAL_ENTRIES : "posted as"
  JOURNAL_ENTRIES ||--|{ JOURNAL_LINES : "balanced"
  BOOKS ||--o{ JOURNAL_ENTRIES : "numbered, gapless"
  WORK_ORDERS ||--o{ VENDOR_BILLS : "billed"
  VENDOR_BILLS ||--o| PAYOUT_ITEMS : "paid once"
  PAYOUT_BATCHES ||--|{ PAYOUT_ITEMS : "maker-checker"
  RECONCILIATIONS }o--|| BOOKS : "monthly, zero difference"
  OWNER_STATEMENTS }o--|| RECONCILIATIONS : "after approval"
```

**How money flows through the tables:**
1. `charges` say what a tenant owes. They are not money.
2. `receipts` record money received. Each posts **Dr cash or clearing / Cr prepaid rent (lease)**.
3. `allocations` apply a receipt to charges. Each posts **Dr prepaid rent / Cr the right
   liability**: owner funds (split by ownership share), deposits, or due to operating for the
   company's share. Holds follow uncleared money.
4. Bills, fees, payouts and refunds post their own entries.

The tenant ledger and the trust ledger can therefore always be traced to each other line by line.

---

## 2. Shared platform additions

### 2.1 Parties

The existing `customers` table remains the shared party table. The name stays; it is cosmetic.

**`platform.party_roles`**
- Columns: `party_id`, `role` (`customer`, `owner`, `tenant`, `applicant`, `vendor`, `occupant`,
  `guarantor`, `hoa`, `emergency_contact`), `since`, `until`.
- Primary key `(tenant_id, party_id, role)`.

**`customers` additions**
- `kind` already exists (`individual` | `company`).
- New: `verified_phone`, `verified_phone_at`, `verified_phone_by`. This is the "known number" used
  for callbacks.

### 2.2 Portal principals and policies

**`memberships` changes**
- `kind`: `staff` | `partner` | `owner` | `tenant` | `vendor`. `owner` and `tenant` back the Owner
  and Tenant interfaces; `vendor` is reserved (vendors use secure links at first).
- `party_id uuid null`, with `check ((kind = 'staff') = (party_id is null))`, except `partner`,
  which uses `partner_account_id`.

**Settings put on the connection inside `withTenant()`, per transaction**
- `app.portal_kind` (empty for staff) and `app.party_id`.
- `app.grants`: the restricted-data classes the member holds (`screening`, `fair_housing`,
  `financial_identity`, `access_codes`).

**Helper functions** (`stable`, `security definer`, `search_path` pinned)
- `app_portal_is_staff()`.
- `app_party_owns_property(property_id, on date)`: through the ownership sets.
- `app_party_on_lease(lease_id)`: through lease parties.
- `app_party_vendor_on(work_order_id)`.
- `app_has_grant(class)`.

**Policy helpers**
- `app_enable_portal_deny(tbl)` adds a restrictive policy `using (app_portal_is_staff())`.
- `app_enable_portal_rule(tbl, using_sql)` adds a restrictive policy
  `using (app_portal_is_staff() or (<rule>))`.
- **Every** table in `property` gets one of them. A CI test reads `pg_policies` and fails
  otherwise.

### 2.3 `platform.member_licenses`

| Column | Type | Rules |
| --- | --- | --- |
| membership_id | uuid | FK memberships |
| kind | text | `tx_broker`, `tx_sales_agent`, `chauffeur_permit`, … (data list) |
| number | text | Unique per `(tenant_id, kind, number)` |
| jurisdiction | text | e.g. `US-TX` |
| status | text | `active`, `inactive`, `expired`, `revoked` |
| valid | daterange | Not null |
| sponsoring_license_id | uuid null | FK self (sales agent → broker) |
| verified_by, verified_at, evidence_file_id | | Required when `status = 'active'` |

- `exclude using gist (tenant_id with =, membership_id with =, kind with =, valid with &&) where
  (status = 'active')`.
- Function `app_assert_license_active(license_id, membership_id, at date)` raises unless the
  licence belongs to that membership, is `active`, and `valid @> at`.

### 2.4 `platform.party_bank_accounts` (payout destinations)

| Column | Type | Rules |
| --- | --- | --- |
| party_id | uuid | FK customers |
| holder_name | text | |
| routing_number | text | 9 digits, ABA checksum checked by a SQL function |
| account_number_enc / _hash / _last4 | text | Encrypted; the hash detects the same account on two parties (fraud signal) |
| account_type | text | `checking`, `savings` |
| status | text | `pending_verification`, `active`, `superseded`, `rejected` |
| requested_by | text | Member or portal user who entered it |
| verified_by, verified_at | | Required for `active`; `verified_by <> requested_by` |
| verification_method | text | `callback_known_number`, `micro_deposits`, `bank_letter` |
| verification_note | text | Who answered and when |
| usable_from | timestamptz | `verified_at` + cooling-off (setting, default 72 h) |

- `create unique index … on platform.party_bank_accounts (tenant_id, party_id) where status =
  'active'`: one active account per party.
- `check (status <> 'active' or (verified_by is not null and verified_at is not null and
  verified_by <> requested_by and usable_from is not null))`.
- Restricted: no direct `select` on `account_number_enc`. Column-level grant covers the other
  columns.

### 2.5 Tax: `platform.tax_profiles`, `platform.tax_forms`

**`tax_profiles`**
- Columns: `party_id`, `form` (`w9`), `name_on_form`, `tin_type` (`ssn` | `ein`), `tin_enc`,
  `tin_hash`, `tin_last4`, `classification`, `exempt_payee_code`, `signed_on`, `file_id`,
  `valid daterange`.
- Exclusion: one profile per party at a time.

**`tax_forms`**
- Columns: `party_id`, `tax_year smallint`, `form` (`1099_misc` | `1099_nec`), `boxes jsonb`
  (minor units by box), `source_summary jsonb`, `status` (`draft`, `final`, `filed`,
  `corrected`), `corrects_form_id`, `filed_at`, `delivered_at`.
- Unique `(tenant_id, party_id, tax_year, form) where status in ('final','filed')`.
- The reporting threshold is data, verified each year.

### 2.6 Calendars and obligations

**`platform.calendar_days`** (global)
- Columns: `jurisdiction`, `day date`, `kind` (`holiday`, `bank_holiday`).
- Primary key `(jurisdiction, day, kind)`.
- The kernel's `addBusinessDays(date, n, jurisdiction)` reads it.

**`platform.obligation_templates`** (global, versioned; workspaces may add stricter ones)
- Columns: `code`, `version`, `jurisdiction`, `trigger_event` (an outbox event type), `due_rule
  jsonb` (anchor field, offset, unit `calendar_days` | `business_days` | `months`,
  close-of-day time), `assignee_role`, `backup_role`, `evidence_required`, `severity`,
  `legal_ref`, `status`.

**`platform.obligations`**

| Column | Rules |
| --- | --- |
| template_code, template_version | |
| subject_type, subject_id | What it is about |
| due_at timestamptz | Computed from the rule; the trace is stored in `due_trace jsonb` |
| assignee_membership_id, backup_membership_id | **Both required** (`not null`) |
| status | `open`, `done`, `waived`, `missed` |
| completed_at, completed_by, evidence_ref | Required for `done` when the template demands evidence |
| waived_by, waive_reason, waived_license_id | Waiving a legal obligation needs a licensed approver |

- Unique `(tenant_id, template_code, subject_type, subject_id, due_at)`, so creation from events
  is idempotent.
- A job marks overdue obligations `missed` and alerts. Missed is never silently closed.

### 2.7 Documents and signing

**`platform.document_templates`**
- Columns: `kind`, `name`, `language`.

**`platform.template_versions`**
- Columns: `template_id`, `version`, `body` or `file_id`, `variables_schema jsonb`, `status`
  (`draft`, `published`, `retired`), `approved_by`, `approved_license_id`, `effective_from`.
- Immutable once published.

**`platform.documents`**
- Columns: `template_version_id`, `subject_type`, `subject_id`, `rendered_file_id`, `sha256`,
  `status` (`draft`, `out_for_signature`, `completed`, `void`).

**`platform.document_signers`**
- Columns: `document_id`, `signer_kind` (`party` | `member`), `party_id`, `membership_id`,
  `role`, `order`, `signed_at`, `typed_name`, `ip`, `user_agent`, `document_sha256_at_signing`.
- Trigger: `document_sha256_at_signing` must equal `documents.sha256`. A changed document
  invalidates pending signatures.
- `completed` requires every signer to have signed, and the document is then immutable.

### 2.8 Evidence (moved from the car plan's C5-03)

**`platform.evidence_reports`**
- Columns: `subject_type`, `subject_id`, `kind`, `items jsonb`, `photos jsonb` (file id, sha256,
  device time, server time), `prev_sha256`, `sha256`, `signed_by`, `signed_at`.
- Immutable.
- `platform.verify_evidence_chain(subject)` recomputes the chain.

### 2.9 Retention and legal holds

**`platform.retention_rules`** (global defaults + workspace overrides that may only lengthen)
- Columns: `record_kind`, `years`, `anchor` (`created`, `transaction_end`, `agreement_end`,
  `lease_end`).
- TREC records: at least 4 years (verify).

**`platform.legal_holds`**
- Columns: `scope_type`, `scope_id`, `reason`, `placed_by`, `placed_at`, `released_by`,
  `released_at`.
- The retention job skips anything under an open hold.

### 2.10 Approvals (extension of C0-20)

`platform.approvals` gains:
- `approver_kind` (`member` | `party`), `approver_party_id`, `expires_at`;
- `escalation jsonb` (who is asked next, and when);
- `channel` (`inbox`, `portal`, `link`);
- `requires_distinct_approver bool`, with a trigger checking `decided_by <> requested_by` when
  true.

Owners approve repairs as parties. Payout batches and reconciliations use distinct approvers.

---

## 3. Ledger engine (`platform`)

### 3.1 Tables

```sql
-- Bank accounts the brokerage controls (trust and operating).
create table platform.bank_accounts (
  tenant_id uuid not null references public.tenants(id),
  id uuid not null default gen_random_uuid(),
  purpose text not null check (purpose in ('trust','operating')),
  institution text not null,
  title text not null,                          -- the account title as the bank shows it
  routing_number text not null,
  account_number_enc text not null,
  account_number_last4 text not null,
  designation_file_id uuid,                     -- evidence the account is a properly identified trust account
  opened_on date not null,
  closed_on date,
  status text not null default 'active' check (status in ('active','closed')),
  primary key (tenant_id, id)
);

create table platform.bank_account_signers (
  tenant_id uuid not null,
  id uuid not null default gen_random_uuid(),
  bank_account_id uuid not null,
  membership_id uuid not null,
  valid daterange not null,
  primary key (tenant_id, id),
  foreign key (tenant_id, bank_account_id) references platform.bank_accounts (tenant_id, id),
  exclude using gist (tenant_id with =, bank_account_id with =, membership_id with =, valid with &&)
);

create table platform.books (
  tenant_id uuid not null references public.tenants(id),
  id uuid not null default gen_random_uuid(),
  kind text not null check (kind in ('trust','operating')),
  name text not null,
  currency char(3) not null,
  bank_account_id uuid not null,
  next_entry_no bigint not null default 1,      -- gapless numbering, advanced only by the posting function
  status text not null default 'active' check (status in ('active','closed')),
  primary key (tenant_id, id),
  unique (tenant_id, bank_account_id),          -- one book per bank account
  foreign key (tenant_id, bank_account_id) references platform.bank_accounts (tenant_id, id)
);

create table platform.ledger_accounts (
  tenant_id uuid not null,
  id uuid not null default gen_random_uuid(),
  book_id uuid not null,
  code text not null,
  name text not null,
  type text not null check (type in ('asset','liability','equity','income','expense')),
  -- which dimensions every line on this account must carry
  subledger text not null check (subledger in ('none','party','subject','party_subject')),
  party_role text,                              -- e.g. 'owner', 'tenant', 'vendor', 'applicant'
  subject_type text,                            -- e.g. 'property', 'lease', 'application'
  client_funds boolean not null default false,  -- true = money owed to a client; never below zero by a voluntary entry
  status text not null default 'active' check (status in ('active','retired')),
  primary key (tenant_id, id),
  unique (tenant_id, book_id, code),
  foreign key (tenant_id, book_id) references platform.books (tenant_id, id),
  check (subledger in ('none','subject') or party_role is not null),
  check (subledger in ('none','party') or subject_type is not null),
  check (not client_funds or type = 'liability')
);
-- Trigger ledger_accounts_trust_chart: if the book's kind is 'trust', type must be 'asset' or 'liability'.

create table platform.ledger_periods (
  tenant_id uuid not null,
  book_id uuid not null,
  period char(7) not null,                      -- 'YYYY-MM'
  status text not null default 'open' check (status in ('open','closed')),
  closed_by text,
  closed_at timestamptz,
  primary key (tenant_id, book_id, period),
  foreign key (tenant_id, book_id) references platform.books (tenant_id, id),
  check (status = 'open' or (closed_by is not null and closed_at is not null))
);

create table platform.journal_entries (
  tenant_id uuid not null,
  id uuid not null default gen_random_uuid(),
  book_id uuid not null,
  entry_no bigint not null,
  effective_on date not null,
  period char(7) not null,
  kind text not null,                           -- 'receipt','allocation','return','fee','fee_transfer','bill_approval',
                                                -- 'payout','deposit_disposition','opening_balance','adjustment','reversal',...
  memo text,
  group_id uuid not null,                       -- entries posted together (e.g. trust + operating sides of a fee)
  idempotency_key text not null,
  reverses_entry_id uuid,
  voluntary boolean not null,                   -- true = must not overdraw client funds
  posted_by text not null,
  posted_at timestamptz not null default now(),
  primary key (tenant_id, id),
  unique (tenant_id, book_id, entry_no),
  unique (tenant_id, book_id, idempotency_key),
  unique (tenant_id, reverses_entry_id),        -- an entry can be reversed at most once
  foreign key (tenant_id, book_id) references platform.books (tenant_id, id),
  foreign key (tenant_id, reverses_entry_id) references platform.journal_entries (tenant_id, id),
  foreign key (tenant_id, book_id, period) references platform.ledger_periods (tenant_id, book_id, period)
);

create table platform.journal_lines (
  tenant_id uuid not null,
  entry_id uuid not null,
  line_no smallint not null,
  account_id uuid not null,
  debit_minor bigint not null default 0 check (debit_minor >= 0),
  credit_minor bigint not null default 0 check (credit_minor >= 0),
  party_id uuid,                                -- owner / tenant / vendor / applicant (FK to customers)
  subject_type text,                            -- 'property' | 'lease' | 'application' | ...
  subject_id uuid,
  dim_key text not null,                        -- canonical 'p:<party>|s:<type>:<id>' or '-'
  memo text,
  primary key (tenant_id, entry_id, line_no),
  foreign key (tenant_id, entry_id) references platform.journal_entries (tenant_id, id),
  foreign key (tenant_id, account_id) references platform.ledger_accounts (tenant_id, id),
  foreign key (tenant_id, party_id) references public.customers (tenant_id, id),
  check ((debit_minor = 0) <> (credit_minor = 0)),
  check ((subject_type is null) = (subject_id is null))
);
-- Trigger journal_lines_dimensions: the line's party/subject must match the account's subledger,
--   party_role (via platform.party_roles) and subject_type.
-- Constraint trigger journal_entry_balanced (deferrable initially deferred): per entry,
--   sum(debit) = sum(credit) and count(lines) >= 2.

create table platform.ledger_balances (
  tenant_id uuid not null,
  book_id uuid not null,
  account_id uuid not null,
  dim_key text not null,
  balance_minor bigint not null,                -- on the account's normal side (assets: dr-cr; liabilities: cr-dr)
  updated_at timestamptz not null default now(),
  primary key (tenant_id, book_id, account_id, dim_key)
);

create table platform.fund_holds (
  tenant_id uuid not null,
  id uuid not null default gen_random_uuid(),
  book_id uuid not null,
  account_id uuid not null,
  dim_key text not null,
  amount_minor bigint not null check (amount_minor > 0),
  reason text not null,                         -- 'uncleared_receipt', 'dispute', 'manual'
  source_entry_id uuid not null,
  release_at timestamptz not null,
  released_at timestamptz,
  released_reason text,
  primary key (tenant_id, id)
);
create index fund_holds_active on platform.fund_holds (tenant_id, book_id, account_id, dim_key)
  where released_at is null;

create table platform.ledger_exceptions (
  tenant_id uuid not null,
  id uuid not null default gen_random_uuid(),
  book_id uuid not null,
  kind text not null check (kind in ('negative_client_balance','reconciliation_difference',
                                     'aged_suspense','late_deposit','return_after_payout')),
  account_id uuid,
  dim_key text,
  amount_minor bigint not null,
  source_entry_id uuid,
  status text not null default 'open' check (status in ('open','resolved')),
  opened_at timestamptz not null default now(),
  resolved_by text,
  resolved_license_id uuid,
  resolution text,
  resolution_entry_id uuid,
  primary key (tenant_id, id),
  check (status = 'open' or (resolved_by is not null and resolution is not null))
);
```

**Grants**
- `rental_app` has `select` on all ledger tables.
- It has **no** `insert`, `update` or `delete` on `books.next_entry_no`, `journal_entries`,
  `journal_lines`, `ledger_balances` or `fund_holds`.
- Writes happen only through the functions in §3.2.
- Triggers on `journal_entries` and `journal_lines` raise on `update` and `delete` for every
  role.

### 3.2 The posting function

`platform.post_entries(entries jsonb) returns uuid[]`: `security definer`, `search_path`
pinned, executable by `rental_app`. It posts one or more entries in one transaction, all with
the same `group_id`.

For each entry, in order:
1. **Tenant.** `v_tenant := app_current_tenant()`; it must not be null. The book must belong to
   `v_tenant` and be `active`.
2. **Idempotency.** If `(tenant, book, idempotency_key)` exists, return the existing id and post
   nothing.
3. **Period.** It must exist and be `open`. A missing open period is created only for the
   current or next month.
4. **Lines.**
   - At least two lines.
   - Each has exactly one positive side.
   - Each account belongs to the book and is active.
   - Dimensions match the account's sub-ledger rule.
   - Debits equal credits.
   - Build `dim_key`.
5. **Locks.** `pg_advisory_xact_lock` on every distinct `(book, account, dim_key)`, **in sorted
   order**, so concurrent postings cannot deadlock.
6. **Number.** `update platform.books set next_entry_no = next_entry_no + 1 … returning
   next_entry_no - 1`. The row lock makes numbering gapless and serial per book.
7. **Write.** Insert the entry and its lines. Upsert `ledger_balances` (`+=` the signed amount
   on the normal side).
8. **Client funds and trust cash.**
   - For each affected client-funds balance, and for the trust cash account:
     `available = balance - sum(active holds)`.
   - If the entry is `voluntary` and `available < 0` (or `balance < 0`): raise
     `INSUFFICIENT_CLIENT_FUNDS` with the dimension. **Nothing is posted.**
   - If the entry is not voluntary (a return, a bank fee) and a client-funds balance is now
     below zero: insert a `ledger_exceptions` row of kind `negative_client_balance`.
9. **Holds.** Insert the holds given with the entry.
10. **Outbox.** Write the event `ledger.EntryPosted` in the same transaction.

**Companion functions** (same security model)
- `platform.reverse_entry(entry_id, reason, idempotency_key)`: posts the mirror entry with
  `reverses_entry_id`, into the current open period.
- `platform.release_hold(id, reason)`.
- `platform.close_period(book, period)`: for a trust book, requires an `approved`
  reconciliation for that period and no open exceptions of kind `reconciliation_difference`.
- `platform.verify_ledger(book)`: run nightly. It recomputes balances from lines, checks every
  entry balances, and checks the trust identity (assets = liabilities). Any difference opens an
  exception and pages.

### 3.3 Reconciliation

```sql
create table platform.bank_statements (
  tenant_id uuid not null, id uuid not null default gen_random_uuid(),
  bank_account_id uuid not null,
  covers daterange not null,
  opening_minor bigint not null, closing_minor bigint not null,
  file_id uuid not null, file_sha256 text not null,
  imported_by text not null, imported_at timestamptz not null default now(),
  primary key (tenant_id, id),
  unique (tenant_id, bank_account_id, file_sha256),
  exclude using gist (tenant_id with =, bank_account_id with =, covers with &&)
);
create table platform.bank_statement_lines (
  tenant_id uuid not null, id uuid not null default gen_random_uuid(),
  statement_id uuid not null,
  posted_on date not null,
  amount_minor bigint not null,                 -- signed: + into the account, - out
  description text, bank_ref text,
  primary key (tenant_id, id)
);
create table platform.bank_matches (
  tenant_id uuid not null,
  statement_line_id uuid not null,
  entry_id uuid not null, line_no smallint not null,
  amount_minor bigint not null check (amount_minor > 0),
  matched_by text not null, matched_at timestamptz not null default now(),
  primary key (tenant_id, statement_line_id, entry_id, line_no)
);
-- Trigger: total matched per statement line <= |line amount|; per journal line <= its amount.

create table platform.reconciliations (
  tenant_id uuid not null, id uuid not null default gen_random_uuid(),
  book_id uuid not null, period char(7) not null, statement_id uuid not null,
  bank_balance_minor bigint not null,
  deposits_in_transit_minor bigint not null,
  outstanding_payments_minor bigint not null,
  adjusted_bank_minor bigint generated always as
    (bank_balance_minor + deposits_in_transit_minor - outstanding_payments_minor) stored,
  book_cash_minor bigint not null,              -- trust cash account balance at period end
  client_ledgers_minor bigint not null,         -- sum of all trust liabilities at period end
  book_assets_minor bigint not null,            -- trust cash + undeposited + clearing
  status text not null default 'draft' check (status in ('draft','prepared','approved','reopened')),
  prepared_by text, prepared_at timestamptz,
  approved_by text, approved_license_id uuid, approved_at timestamptz,
  snapshot jsonb, report_file_id uuid, report_sha256 text,
  primary key (tenant_id, id),
  check (approved_by is null or approved_by <> prepared_by),
  check (status <> 'approved' or (
           adjusted_bank_minor = book_cash_minor
       and book_assets_minor = client_ledgers_minor
       and approved_by is not null and approved_at is not null
       and report_sha256 is not null))
);
create unique index reconciliations_one_approved
  on platform.reconciliations (tenant_id, book_id, period) where status = 'approved';
-- Trigger: approved rows are immutable. Reopening inserts a new row and marks the old one 'reopened'
-- through a licensed, audited function. History is never lost.
```

### 3.4 Charts of accounts (seeded per workspace from the US-TX property preset)

**Trust book** (asset and liability only; the trigger enforces it)

| Code | Account | Type | Sub-ledger | Client funds |
| --- | --- | --- | --- | --- |
| 1000 | Trust cash | asset | none | — |
| 1010 | Undeposited funds | asset | none | — |
| 1020 | Processor clearing | asset | none | — |
| 2000 | Owner funds | liability | party_subject (owner, property) | yes |
| 2100 | Tenant security deposits | liability | party_subject (tenant, lease) | yes |
| 2110 | Prepaid rent | liability | subject (lease) | yes |
| 2200 | Application deposits | liability | party_subject (applicant, application) | yes |
| 2300 | Vendor payables | liability | party_subject (vendor, property) | yes |
| 2400 | Due to operating | liability | none | no |
| 2900 | Suspense | liability | none | no |

**Operating book**
- Assets: operating cash, due from trust, due from owners (party).
- Income: management fees, placement fees, renewal fees, late fees (company share), application
  fees, maintenance markup.
- Expenses: processor fees, bank fees.
- Liability: company advances to trust.

---

## 4. `property` schema

### 4.1 Portfolio

**`property.properties`**

| Column | Type | Rules |
| --- | --- | --- |
| code | text | Unique per tenant |
| kind | text | `single_family`, `duplex`, `triplex`, `fourplex`, `condo`, `townhouse`, `multifamily` |
| name | text | |
| line1, line2, city, region, postal_code, county | text | `region` = 2-letter state |
| country | char(2) | Default `US` |
| address_norm | text | Normalised address; unique per tenant where `status <> 'archived'` |
| lat, lng | double | |
| location_id | uuid | FK `locations` (office or service area) |
| jurisdiction | text | e.g. `US-TX-SAN_ANTONIO`; drives rule packs |
| timezone | text | From the pin |
| year_built | smallint null | `check (year_built between 1600 and 2100)`. **Null is treated as pre-1978** for the lead rule (fail safe) |
| units_in_structure | smallint | `>= 1`; a fact for the late-fee rule |
| hoa_party_id | uuid null | FK customers (role `hoa`) |
| flood_facts | jsonb | Validated: in floodplain, flooded in last 5 years, each `yes`/`no`/`unknown` (verify the notice content) |
| status | text | `prospect`, `onboarding`, `active`, `offboarding`, `inactive`, `archived` |

**`property.units`**
- Columns: `property_id`, `label` (unique per property), `beds`, `baths numeric(3,1)`, `sqft`,
  `market_rent_minor`, `currency`, `status` (`not_ready`, `make_ready`, `ready`, `listed`,
  `leased`, `occupied`, `notice`, `offline`).
- `unique (tenant_id, id, property_id)` so leases can carry both ids with one composite foreign
  key.

**`property.ownership_sets`**
- Columns: `property_id`, `effective daterange`, `source` (`deed`, `agreement`, `transfer`),
  `evidence_file_id`.
- `exclude using gist (tenant_id with =, property_id with =, effective with &&)`: exactly one
  ownership set on any date.

**`property.ownership_shares`**
- Columns: `ownership_set_id`, `owner_party_id`, `share_bp int check (share_bp between 1 and
  10000)`.
- Unique `(tenant_id, ownership_set_id, owner_party_id)`.
- Deferred constraint trigger: shares in a set sum to exactly 10000. The owner party must hold
  role `owner`.

**`property.authorized_signers`**
- Columns: `owner_party_id`, `signer_party_id`, `scopes text[]` (`agreement`, `pricing`,
  `lease_terms`, `repairs`, `emergency`, `payouts`), `valid daterange`, `evidence_file_id`,
  `verified_by`.
- Used to check who may sign or approve for an owner that is a company or has co-owners.

**`property.assets`**
- Columns: `property_id`, `unit_id`, `kind` (`hvac`, `water_heater`, `roof`, `appliance`,
  `smoke_alarm`, `security_device`, …), `make`, `model`, `serial`, `installed_on`,
  `warranty_until`, `warranty_file_id`, `next_service_on`.

**`property.access_items`**
- Columns: `property_id`, `unit_id`, `kind` (`key`, `fob`, `remote`, `lockbox_code`,
  `door_code`, `gate_code`), `label`, `code_enc` (restricted class `access_codes`), `status`
  (`active`, `retired`, `lost`).

**`property.access_custody`**
- Columns: `item_id`, `holder_kind` (`membership` | `party`), `holder_membership_id`,
  `holder_party_id`, `held tstzrange`, `issued_by`, `returned_to`.
- `check` that exactly one holder is set.
- `exclude using gist (tenant_id with =, item_id with =, held with &&)`: one holder at a time.

**`property.rekey_events`**
- Columns: `property_id`, `unit_id`, `performed_at`, `reason` (`turnover`, `request`,
  `security`), `vendor_party_id`, `evidence_file_id`.
- Feeds the turnover rule (verify the timing).

**Profiles**
- `property.owner_profiles`: primary key `(tenant_id, party_id)`. Columns: `entity_type`,
  `statement_delivery`, `consolidated_statement`, `status`.
- `property.vendor_profiles`: primary key `(tenant_id, party_id)`. Columns: `trades text[] not
  null check (cardinality(trades) > 0)`, `service_area`, `trade_licenses jsonb`, `coi_file_id`,
  `coi_expires_on`, `coi_coverage_minor`, `after_hours bool`, `rate_card jsonb`, `status`
  (`pending`, `active`, `suspended`).
- `property.tenant_profiles`: primary key `(tenant_id, party_id)`. Columns:
  `preferred_language`, `ach_return_count`, `ach_blocked_until`.

### 4.2 Agreements

**`property.owner_leads`**
- Columns: `source` (`agent_referral`, `investor`, `website`, `existing_owner`, `other`),
  `referrer_party_id`, `contact_party_id`, `address jsonb`, `stage` (`new`, `consultation`,
  `proposal_sent`, `agreement_sent`, `won`, `lost`), `lost_reason`, `assigned_membership_id`.
- `property.owner_lead_events` is append-only: every stage change, for conversion KPIs.

**`property.rent_analyses`**
- Columns: `lead_id` or `property_id`, `comparables jsonb` (validated: address, rent, beds,
  source, observed_on), `recommended_rent_minor`, `make_ready_estimate_minor`,
  `available_estimate_on`, `prepared_by`, `issued_at`, `file_id`.
- Immutable once issued: a brokerage record.

**`property.fee_schedules`**

| Column | Rules |
| --- | --- |
| name, version | Unique `(tenant_id, name, version)` |
| status | `draft`, `published`, `retired`; immutable once published |
| items jsonb | Validated by zod. Contents: `management_bp`; `minimum_minor` with `minimum_applies` (`months_with_collections`); `cap_at_collected bool` (a fee never exceeds what was collected); `placement_bp_of_month_rent` with `placement_trigger` (`lease_start` or `first_rent_cleared`); `renewal_minor`; `maintenance_markup_bp`; `late_fee_company_bp` (company share of late fees); `application_fee_to` (`company` or `owner`) |

**`property.management_agreements`**

| Column | Rules |
| --- | --- |
| number | Unique |
| owner_party_id | Contracting owner (role `owner`) |
| service | `full_management`, `lease_up_only` |
| term | `daterange not null` |
| fee_schedule_id + fee_snapshot jsonb | Snapshot is `not null`, copied at signing, immutable after `signed` |
| reserve_target_minor | e.g. 50000 |
| routine_approval_limit_minor | e.g. 30000, per incident |
| emergency_authority jsonb | Limit (or none for imminent danger), notify-within hours |
| leasing_authority jsonb | Rent floor, maximum concession, allowed terms, pet policy, `may_execute_leases` |
| deposits_held_by | `trust` or `owner` |
| payout_day, statement_day | 1–28 |
| brokerage_snapshot jsonb | Legal name and licence at signing |
| document_id | Signed document; required from `signed` |
| status | `draft`, `sent`, `signed`, `active`, `terminating`, `terminated`, `void` |
| signed_at, activated_at, terminated_at, termination_reason | |

- A trigger blocks changes to `fee_snapshot`, the authorities and `term` once `signed`. Changes
  go through `property.agreement_amendments` (`effective_on`, `changes jsonb`, `document_id`,
  `signed_at`), and the effective terms are resolved as of a date.
- `property.agreement_properties`: columns `agreement_id`, `property_id`, `term daterange`,
  `active bool` (kept in step with the parent status by a trigger). Primary key `(tenant_id,
  agreement_id, property_id)`. `exclude using gist (tenant_id with =, property_id with =, term
  with &&) where (active)`: never two active managers for one property.
- **Termination** requires an `offboardings` row in status `completed` (funds, deposits, keys and
  notices handed over), or no balances on any of the agreement's dimensions.

**`property.offboardings`**
- Columns: `agreement_id`, `successor` (`party_id` or name), `effective_on`,
  `final_statement_id`, `transfer_batch_id`, `keys_returned_at`, `tenant_notices` (notice ids),
  `status` (`open`, `completed`).

Onboarding uses **`platform.checklist_templates` / `checklist_instances` / `checklist_items`**,
with items `required`, `evidence_file_id`, `done_by`, `done_at`, `waived_by`, `waive_reason`.
The templates are "owner onboarding", "occupied transfer", "first-property sign-off", "turnover"
and "move-in packet".

### 4.3 Leasing

**`property.screening_criteria`**
- Columns: `name`, `version`, `status`, `effective_from`, `rules jsonb` (rules-engine rules),
  `document_id` (the written criteria given to applicants).
- Immutable once published.

**`property.listings`**
- Columns: `unit_id`, `status` (`draft`, `pending_approval`, `published`, `paused`, `closed`),
  `asking_rent_minor`, `deposit_minor`, `application_fee_minor`, `application_deposit_minor`,
  `available_on`, `terms jsonb`, `pets jsonb`, `description`, `photo_file_ids uuid[]`,
  `criteria_id`, `owner_approved_at`, `advertising_approval_id`, `published_at`, `closed_at`,
  `close_reason`.
- `check (status <> 'published' or (owner_approved_at is not null and advertising_approval_id is
  not null and criteria_id is not null))`.

**`property.advertising_approvals`**
- Columns: `subject_type` (`listing`, `website`, `social`, `other`), `subject_id`,
  `snapshot_file_id`, `snapshot_sha256`, `brokerage_identification_checked bool not null`,
  `approved_by`, `approved_license_id`, `approved_at`.
- Immutable.

**`property.applications`**

| Column | Rules |
| --- | --- |
| number, listing_id, unit_id | |
| status | `started`, `submitted`, `screening`, `review`, `approved`, `conditionally_approved`, `denied`, `withdrawn`, `expired`, `converted` |
| submitted_at | Set once (trigger); the statutory timestamp |
| criteria_id, criteria_acknowledged_at | Both required from `submitted` |
| application_fee_minor, fee_receipt_id | Fee goes to operating (or owner, per agreement) |
| application_deposit_minor, deposit_receipt_id | Held in trust (account 2200) |
| recommendation, recommendation_trace jsonb | From the rules engine over the criteria |
| decision, decision_reason_codes text[], decision_note | |
| decided_by, decided_license_id, decided_at | Required for any decided status (licensed) |
| deviation_reason | Required when `decision <> recommendation` |
| conditions jsonb | e.g. extra deposit, guarantor |
| adverse_action_required bool, adverse_action_notice_id | Deferred check: a denial or worse terms with a consumer report needs a notice |
| refund_due_on, refunded_at | Deadline from the US-TX pack (verify) |
| converted_lease_id | |

**`property.application_parties`**
- Columns: `application_id`, `party_id`, `role` (`applicant`, `co_applicant`, `guarantor`,
  `occupant`), `screening_consent_at`, `declared_income_minor`.
- Primary key `(tenant_id, application_id, party_id)`.

**`property.screening_orders`**
- Columns: `application_id`, `party_id`, `vendor`, `vendor_ref`, `status`, `ordered_at`,
  `completed_at`, `consumer_report bool`, `summary jsonb` (pass or fail per criterion; nothing
  sensitive).
- Unique `(tenant_id, vendor, vendor_ref)`.

**`property.screening_report_details`** (restricted, class `screening`)
- Columns: `order_id` (unique), `report_file_id`, `details_enc`.
- No `select` grant. Read only with `property.read_screening_report(id)`, which checks
  `app_has_grant('screening')` and writes an audit row.

**`property.accommodation_requests`**
- Columns: `party_id`, `subject_type`, `subject_id`, `kind` (`assistance_animal`,
  `physical_modification`, `policy_exception`, `other`), `received_at`, `status`
  (`received`, `under_review`, `approved`, `denied`, `withdrawn`), `decided_by`,
  `decided_license_id`, `decided_at`, `decision_summary`.

**`property.accommodation_details`** (restricted, class `fair_housing`)
- Columns: `request_id`, `details_enc`, `file_ids`.
- Read only through a definer function, with audit.

**Rule enforced in the database:** a trigger refuses pet-fee charge codes on a lease when any
lease party has an approved `assistance_animal` accommodation for that lease.

### 4.4 Leases

**`property.leases`**

| Column | Rules |
| --- | --- |
| number | Unique |
| unit_id, property_id | Composite FK `(tenant_id, unit_id, property_id)` → units, so they can never disagree |
| agreement_id | The managing agreement in force at signing (checked against `agreement_properties`) |
| application_id | Null for imported leases |
| status | `draft`, `pending_signature`, `signed`, `active`, `notice_given`, `holdover`, `ended`, `terminated_early`, `cancelled` |
| kind | `fixed`, `month_to_month` |
| term | `daterange not null`; upper bound infinite for month-to-month |
| occupancy | `daterange not null`; kept by commands: move-in to move-out, open while in holdover |
| rent_minor, currency | `rent_minor > 0` |
| rent_due_day | 1–28 |
| proration | `daily_actual`, `none` |
| late_fee_policy jsonb | Snapshot at signing, validated against the jurisdiction pack's bounds |
| deposit_required_minor, deposit_held_by | |
| disclosures_complete_at | Required for `signed` (lead, flood, owner and management contact as the pack requires) |
| document_id | Signed by every tenant and the manager; required for `signed` |
| executed_by, executed_license_id, executed_at | Licensed; required for `signed` |
| move_in_on, move_out_on, notice_received_at, notice_effective_on | |
| possession_surrendered_at | Starts the deposit deadline |
| forwarding_address jsonb, forwarding_address_received_at | Part of the deposit rule (verify) |
| renewed_from_lease_id | Unique: a lease renews into at most one lease |
| version | Optimistic concurrency |

```sql
alter table property.leases add constraint leases_one_occupant_at_a_time
  exclude using gist (tenant_id with =, unit_id with =, occupancy with &&)
  where (status in ('signed','active','notice_given','holdover'));
```

**`property.lease_parties`**
- Columns: `lease_id`, `party_id`, `role` (`tenant`, `occupant`, `guarantor`), `responsible
  bool`, `signed_at`, `moved_out_at`.
- Primary key `(tenant_id, lease_id, party_id)`.
- Deferred check: a lease past `draft` has at least one responsible tenant.

**`property.charge_codes`**
- Primary key `(tenant_id, code)`. Columns: `label`, `kind` (`rent`, `fee`, `utility`,
  `deposit`, `damage`, `other`), `income_to` (`owner`, `company`, `split_late_fee`,
  `deposit_liability`), `allocation_priority int`, `pet_related bool`.

**`property.lease_recurring_charges`**
- Columns: `lease_id`, `code`, `amount_minor > 0`, `starts_on`, `ends_on`, `source` (`lease`,
  `amendment`).
- Immutable once the lease is `active`; changes end-date a row and add a new one through an
  amendment.

**`property.lease_amendments`**
- Columns: `lease_id`, `kind`, `effective_on`, `changes jsonb`, `document_id`, `signed_at`,
  `executed_license_id`.

**`property.renewal_offers`**
- Columns: `lease_id`, `review_started_at`, `owner_approved_at`, `offered_rent_minor`, `offered_term
  jsonb`, `sent_at`, `respond_by`, `status` (`draft`, `owner_review`, `sent`, `accepted`,
  `declined`, `expired`, `withdrawn`), `new_lease_id`.

**`property.notices`**

| Column | Rules |
| --- | --- |
| kind | `late_rent`, `notice_to_vacate`, `entry`, `lease_violation`, `renewal`, `non_renewal`, `rent_increase`, `move_out_instructions`, `deposit_itemization`, `adverse_action`, `tenant_rights`, `other` |
| subject_type, subject_id, party_id | |
| template_version_id, language | |
| rendered_sha256, rendered_file_id | |
| requires_license bool | From the pack; legal notices are true |
| approved_by, approved_license_id, approved_at | Required before `approved` when `requires_license` |
| delivery_method | `email`, `portal`, `mail`, `certified_mail`, `hand`, `posted` |
| delivered_at, delivery_evidence_file_id | Required for `delivered` |
| effective_on, effective_trace jsonb | Computed by the rule pack from delivery method and date |
| status | `draft`, `approved`, `delivered`, `void`; immutable once `delivered` |

**`property.inspections`**
- Columns: `kind` (`intake`, `move_in`, `periodic`, `move_out`, `make_ready`), `property_id`,
  `unit_id`, `lease_id`, `performed_by`, `performed_at`, `evidence_report_id` (→
  `platform.evidence_reports`), `tenant_ack_at`, `status` (`draft`, `signed`).

**`property.deposit_dispositions`**

| Column | Rules |
| --- | --- |
| lease_id | Unique |
| deposit_held_minor | From the ledger when created |
| surrendered_at, forwarding_address_received_at | |
| due_on date, due_trace jsonb | From the US-TX rule (verify) |
| applied_minor, refund_minor, balance_due_minor | `check (applied_minor + refund_minor = deposit_held_minor)`; `balance_due_minor` = deductions − applied, posted as a tenant charge |
| itemization_notice_id | Required for `itemized` |
| status | `open`, `itemized`, `refunded`, `closed` |
| journal_group_id | Postings: deposit liability → owner funds (applied) and → payout (refund) |

**`property.deposit_deductions`**
- Columns: `disposition_id`, `line_no`, `code`, `amount_minor > 0`, `description`,
  `evidence_file_ids uuid[] not null check (cardinality(evidence_file_ids) > 0)`.
- Ordinary wear is not a deduction: the staff form asks for it and refuses the line.

### 4.5 Receivables (the tenant ledger)

**`property.charges`**

| Column | Rules |
| --- | --- |
| lease_id, code | FK charge_codes |
| amount_minor | `> 0`; immutable |
| due_on | |
| period | `daterange` for rent-like charges |
| source | `schedule`, `late_fee`, `nsf_fee`, `manual`, `move_in`, `move_out`, `utility`, `opening_balance` |
| source_ref | e.g. late-fee rule id + period |
| rule_trace jsonb | Required for `late_fee` |
| posted_by, posted_at, memo | |

- `unique (tenant_id, lease_id, code, lower(period)) where source = 'schedule'`: rent can never
  be charged twice for a period.
- `unique (tenant_id, lease_id, source_ref) where source in ('late_fee','nsf_fee')`.
- **Adjustments** (`property.charge_adjustments`): `charge_id`, `amount_minor > 0`, `reason`,
  `approved_by`. Deferred trigger: the sum of adjustments ≤ the charge amount. Charges are never
  updated or deleted.

**`property.receipts`**

| Column | Rules |
| --- | --- |
| number | Unique |
| lease_id | Null means unidentified (posted to suspense) |
| payer_party_id | |
| method | `ach`, `card`, `check`, `money_order`, `cashiers_check`, `cash_network`, `transfer_in`, `opening_balance` |
| amount_minor | `> 0` |
| received_at | Starts the deposit obligation for paper items |
| deposit_batch_id | Required for paper items before `cleared` |
| gateway, gateway_ref | Unique `(tenant_id, gateway, gateway_ref)` |
| status | `pending`, `cleared`, `returned`, `voided` (transition trigger) |
| clears_at, cleared_at | `clears_at` from the clearing setting per method |
| returned_at, return_code | |
| journal_entry_id, return_entry_id | |
| idempotency_key | Unique |

**`property.allocations`**
- Columns: `receipt_id`, `charge_id`, `amount_minor > 0`, `journal_entry_id`, `reversed_at`,
  `reversal_entry_id`.
- **Deferred constraint trigger.** It first locks the receipt row and the charge row (`select …
  for update`) so concurrent allocations serialize. It then checks:
  - active allocations of the receipt ≤ the receipt amount;
  - active allocations to the charge ≤ the charge amount minus adjustments;
  - receipt and charge are on the same lease;
  - the receipt is not `returned` or `voided`.

**Lease balance** = charges − adjustments − active allocations. It is never stored, or it is
stored only as a cache that the nightly check verifies.

**`property.autopay_mandates`**
- Columns: `lease_id`, `party_id`, `gateway_mandate_ref`, `status` (`active`, `paused`,
  `revoked`), `authorized_at`, `authorization_text_sha256`, `ip`, `day_of_month`, `amount_rule`
  (`balance_due`, `fixed`), `fixed_minor`.
- Revocation is honoured before the next run.

**`property.payment_plans`**
- Columns: `lease_id`, `approved_by`, `schedule jsonb`, `status`.
- The late-fee rule reads it.

### 4.6 Trust operations

**`property.deposit_batches`**
- Columns: `bank_account_id`, `prepared_by`, `deposited_at`, `deposit_slip_file_id`, `bank_ref`,
  `status` (`open`, `deposited`, `reconciled`).
- An obligation per paper receipt closes when its batch is `deposited`.

**Percentage management fee:** posted in the same group as each rent allocation (8% of the rent
allocated), and reversed with it on a return. The owner is therefore never shown or paid the
broker's share. See [money-flow.md §3.3](./money-flow.md#33-broker-takes-the-cut).

**`property.fee_runs`** (monthly minimum-fee true-up)
- Columns: `period`, `agreement_id`, `property_id`, `inputs jsonb` (collected rent, snapshot),
  `outputs jsonb` (fee, cap, uncollected, trace), `status` (`computed`, `posted`, `void`),
  `journal_group_id`.
- Unique `(tenant_id, agreement_id, property_id, period) where status <> 'void'`.

**`property.fee_events`** (placement, renewal, lease-up, markup)
- Columns: `kind`, `agreement_id`, `property_id`, `lease_id`, `amount_minor`, `trigger_ref`,
  `status`, `journal_group_id`.
- Unique `(tenant_id, kind, trigger_ref) where status <> 'void'`: a fee is earned once per
  trigger.

**Fee posting rule** (voluntary)
- Trust side: Dr owner funds / Cr due to operating, **up to the owner's available balance**.
- Operating side: Dr due from trust / Cr fee income.
- Any shortfall: operating Dr due from owner / Cr fee income, recovered in a later month. A fee
  never overdraws an owner.

**`property.vendor_bills`**

| Column | Rules |
| --- | --- |
| vendor_party_id, invoice_number | Unique `(tenant_id, vendor_party_id, invoice_number)` |
| work_order_id, property_id, unit_id | |
| amount_minor, markup_minor | Markup only if the agreement allows it |
| lines jsonb, file_id | File required |
| received_at | |
| matched_variance_minor | Against the approved scope |
| status | `received`, `matched`, `needs_approval`, `approved`, `scheduled`, `paid`, `disputed`, `void` |
| approved_by, approved_at | |
| payable_entry_id | Approval posts owner funds → vendor payables (voluntary) |

**`property.payout_batches`**

| Column | Rules |
| --- | --- |
| kind | `owner`, `vendor`, `refund`, `successor_transfer` |
| book_id, period | |
| status | `draft`, `prepared`, `approved`, `exported`, `sent`, `settled`, `partially_failed`, `void` |
| prepared_by, prepared_at | |
| approved_by, approved_license_id, approved_at | `check (approved_by is null or approved_by <> prepared_by)` |
| total_minor, item_count | Must equal the sum and count of items (trigger) |
| nacha_file_id, nacha_sha256, exported_at, sent_at | |

**`property.payout_items`**
- Columns: `batch_id`, `payee_party_id`, `payee_bank_account_id`, `amount_minor > 0`,
  `purpose`, `owner/property` dims, `bill_id`, `disposition_id`, `journal_entry_id`, `status`
  (`pending`, `sent`, `settled`, `returned`, `void`), `trace_number`, `return_code`.
- `unique (tenant_id, bill_id) where bill_id is not null and status <> 'void'`: a bill is paid
  once.
- Items are immutable once the batch is `approved`.
- **Approval trigger** (runs when the batch moves to `approved`), for every item:
  - the payee bank account is `active` and `usable_from <= now()`;
  - no open `ledger_exceptions` on the payee's dimensions;
  - for owner batches, the trust reconciliation of the previous period is `approved`, unless the
    workspace setting allows otherwise within bounds;
  - the postings succeed (voluntary). The payout entries are posted at approval, so the money is
    committed and cannot be paid twice.

**`property.owner_statements`**

| Column | Rules |
| --- | --- |
| owner_party_id, period | Unique `(tenant_id, owner_party_id, period) where status = 'issued'` |
| property_ids uuid[] | |
| beginning_minor, receipts_minor, fees_minor, expenses_minor, reserve_change_minor, payouts_minor, ending_minor | `check (beginning_minor + receipts_minor - fees_minor - expenses_minor - payouts_minor = ending_minor)` |
| data jsonb | Itemised lines with links to invoices |
| reconciliation_id | Must be `approved` (trigger) |
| document_file_id, sha256 | |
| status | `draft`, `issued`, `superseded` |
| corrects_statement_id, correction_reason | A correction never edits the original |
| issued_by, issued_at, delivered_at | |

- Immutable once issued.
- The ending balance must equal the owner's ledger balance at period end (trigger compares with
  `ledger_balances` history computed from lines).

### 4.7 Maintenance

**`property.work_orders`**

| Column | Rules |
| --- | --- |
| number | Unique |
| property_id, unit_id, lease_id | |
| reported_by_party_id or reported_by_membership_id | One required |
| channel | `portal`, `phone`, `sms`, `email`, `inspection`, `staff` |
| first_notice_at | `not null`; immutable (trigger) |
| notice_in_writing | bool |
| category, priority | `emergency`, `urgent`, `routine` |
| statutory_flag | Health or safety condition |
| access jsonb | Permission, windows, pets, entry notice |
| status | `new`, `triaged`, `awaiting_approval`, `approved`, `scheduled`, `in_progress`, `completed`, `closed`, `cancelled` |
| acknowledged_at, ack_due_at | Service target: 1 business day (setting) |
| vendor_party_id | At `scheduled`: vendor `active` and `coi_expires_on >= today` (trigger) |
| estimate_minor | |
| approval_path | `within_limit`, `owner_approved`, `emergency_authority`, `owner_paid_direct`, `no_cost`; required before `scheduled` |
| approval_id | Required for `owner_approved` |
| emergency_note, emergency_decided_by | Required for `emergency_authority` |
| completed_at, tenant_confirmed_at, closed_at | |

**`property.work_order_events`**
- Append-only timeline: dispatched, vendor arrived, work performed, photos, contacts, status
  changes.

**`property.on_call_shifts`**
- Columns: `location_id`, `membership_id`, `backup_membership_id` (not null, different),
  `shift tstzrange`.
- `exclude using gist (tenant_id with =, location_id with =, shift with &&)`: one primary on call
  at a time.

**`property.preventive_plans`**
- Columns: `property_id`, `asset_id`, `kind` (`hvac_service`, `freeze_prep`, `smoke_alarm_test`,
  …), `rule jsonb`, `next_due_on`.
- A job creates work orders.

### 4.8 Compliance

**`property.brokerage_profile`**
- One row per workspace. Primary key `(tenant_id)`.
- Columns: `legal_name`, `license_kind` (`individual` | `entity`), `license_number`,
  `license_status`, `license_expires_on`, `designated_broker_membership_id`, `eo_insurance
  jsonb`, `consumer_protection_notice_file_id`, `iabs_file_id`, `website_notice_url`.

**`property.assumed_names`**
- Columns: `name`, `registered_on`, `evidence_file_id`, `status`.

**`property.supervision_delegations`**
- Columns: `supervisor_membership_id`, `delegate_membership_id`, `scope`, `period daterange`,
  `trec_notified_at`, `trec_end_notified_at`.
- Obligations are created when the period is or will be longer than 3 months (verify).

**`property.disclosure_deliveries`**
- Columns: `kind` (`iabs`, `consumer_protection_notice`, `lead`, `flood`,
  `owner_management_contact`, `criteria`, `other`), `party_id`, `subject_type`, `subject_id`,
  `document_id`, `delivered_at`, `method`, `exemption_reason`, `evidence_file_id`.
- `check (delivered_at is not null or exemption_reason is not null)`.

**`property.complaints`**
- Columns: `received_at`, `source`, `party_id`, `subject`, `response_due_on`, `status`,
  `assigned_membership_id`, `resolution`, `closed_at`.

**`property.compliance_reviews`**
- Columns: `cadence` (`weekly`, `monthly`, `quarterly`, `before_marketing`, `before_move_in`,
  `on_change`), `period`, `subject_type`, `subject_id`, `checklist_instance_id`, `prepared_by`,
  `approved_by`, `approved_license_id`, `approved_at`, `findings jsonb`.

---

## 5. Invariants and where they are enforced

| # | Invariant | Enforced by | Test |
| --- | --- | --- | --- |
| I1 | Every journal entry balances and has ≥ 2 lines | Deferred constraint trigger + posting function | Property-based: random postings never leave an unbalanced entry |
| I2 | Journal rows never change | No grants + trigger | Update as owner role fails |
| I3 | Entry numbers are gapless per book | Counter row updated in the posting transaction | 100 concurrent postings → numbers 1..100 |
| I4 | A trust book has only asset and liability accounts | Trigger on `ledger_accounts` | Creating an income account in a trust book fails |
| I5 | Voluntary entries never take client funds or trust cash below zero (available, after holds) | Posting function under ordered advisory locks | 50 parallel payouts against one owner never overdraw |
| I6 | Involuntary negatives open an exception that blocks payouts | Posting function + payout approval trigger | ACH return after payout → exception → next batch for that owner refused |
| I7 | Closed periods take no postings | FK to `ledger_periods` + posting check | Post into a closed month fails |
| I8 | A reconciliation is approved only with zero differences, by a second person | Check constraints | Approve with a 1-cent difference fails; self-approval fails |
| I9 | Owner payouts need the previous month reconciled | Payout approval trigger | Batch approval before reconciliation fails |
| I10 | A payout goes only to a verified account past its cooling-off | Payout approval trigger + account check | New account → immediate payout fails |
| I11 | A bill is paid once; a fee is earned once per trigger; rent is charged once per period | Partial unique indexes | Duplicates fail |
| I12 | Allocations never exceed a receipt or a charge | Deferred trigger with row locks | Parallel allocations of one receipt |
| I13 | One active lease per unit at any moment | Exclusion constraint | Overlapping signed leases fail |
| I14 | One active management agreement per property at any moment | Exclusion constraint | |
| I15 | Ownership shares total exactly 100% on every date | Exclusion on sets + deferred sum trigger | 99.99% fails |
| I16 | One holder per key or code at a time | Exclusion constraint | |
| I17 | Licensed decisions carry a licence active on that date | Trigger `app_assert_license_active` | Expired licence → decision fails |
| I18 | A lease cannot be signed without disclosures, a signed document and a licensed executor | Check constraints | |
| I19 | A pre-1978 (or unknown-year) home's lease needs the lead disclosure before signing | Lease signing gate from the pack + `disclosure_deliveries` | Year 1975 without disclosure fails |
| I20 | No pet fees with an approved assistance-animal accommodation | Trigger on recurring charges and charges | |
| I21 | First notice time of a repair never changes | Trigger | |
| I22 | Delivered notices, issued statements, signed documents and evidence never change | Triggers + no grants | |
| I23 | Portals see only their own rows; every table has a portal policy | Restrictive policies + CI test on `pg_policies` | Tenant A cannot read tenant B's lease in the same workspace |
| I24 | Restricted data is read only through audited functions | No `select` grant + definer functions | Direct select fails; function read leaves an audit row |
| I25 | Every obligation has an assignee and a backup | `not null` | |
| I26 | Ledger balances equal the sum of lines; trust assets equal trust liabilities | Nightly `verify_ledger` + pager | Corrupt a balance in a test DB → exception |
| I27 | Tenant isolation across workspaces | Existing RLS + composite FKs | Existing suite extended to every new table |

---

## 6. Indexes and volume

**Expected volume.** 1,000 managed units ≈ 12k charges, 15k receipts and 80k journal lines a
year. 100,000 units across all workspaces ≈ 8M journal lines a year. Postgres handles this with
plain indexes. `journal_lines` is partitioned by year once it passes ~50M rows.

**Key indexes**
- `journal_lines (tenant_id, account_id, dim_key)`.
- `journal_entries (tenant_id, book_id, effective_on)`.
- `charges (tenant_id, lease_id, due_on)`.
- `receipts (tenant_id, lease_id, received_at)`, and `receipts (tenant_id, status, clears_at)
  where status = 'pending'`.
- `allocations (tenant_id, receipt_id) where reversed_at is null`, and `allocations (tenant_id,
  charge_id) where reversed_at is null`.
- `leases (tenant_id, unit_id)` plus the gist exclusion.
- `work_orders (tenant_id, status, priority, ack_due_at)`.
- `obligations (tenant_id, status, due_at) where status = 'open'`.
- Trigram on `properties.address_norm`, party names and phone numbers.

**Long-running jobs** run per workspace through `scheduled_work` (C0-15). Rent charge posting,
late fees, holds release and `verify_ledger` never loop over all workspaces in one job.

---

## 7. Migration order

1. Platform: `party_roles`, membership kinds and portal policy helpers, `member_licenses`,
   calendars, obligations, retention and legal holds, documents and signing, evidence (moved),
   checklists, approvals extension.
2. Platform: `bank_accounts`, books, ledger accounts, periods, journal, balances, holds,
   exceptions, posting functions, reconciliation tables; `party_bank_accounts`, tax profiles and
   forms.
3. Property: portfolio → agreements → leases and receivables → trust operations → maintenance →
   leasing → compliance.

Each migration enables RLS and the portal policy on its tables. Each adds its invariant tests
from §5 in the same pull request.
