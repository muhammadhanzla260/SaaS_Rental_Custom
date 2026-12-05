# Property management: DoorLoop and Buildium vs Rent Hatch

Researched 5 Dec 2026. Research only, no Rent Hatch code changed.

**Evidence labels used throughout**
- **[SEEN]** I saw it myself in the owner's Buildium trial (hands-on, read-only; no data created, nothing saved, nothing sent).
- **[DOCS]** Read in a vendor help page or blog post.
- **[MKT]** Marketing/pricing page claim only.
- **[CODE]** Verified in the Rent Hatch worktree (`Rental_property`, branch `property/phase-pm0`).
- DoorLoop is **public pages only, not hands-on** (no trial access).

Caveats: the Buildium trial is on a lower tier (Workflows page said "Available on the Growth and Premium plans"), so some features were not visible. Buildium screens load slowly (5-15 s). I did not run a Buildium bank reconciliation, 1099 or ePay flow (they cost money or touch real banks). No screenshots were saved to disk; screens are described step by step instead. Trial shows "15 days remaining" on 5 Dec 2026, so it ends about 20 Dec 2026. Do not click BUY NOW.

---

## 1. The two products

### Buildium (RealPage company)
- **Customer:** small to mid property managers, plus HOA/community associations. Residential and association in one app.
- **Pricing [MKT, buildium.com/pricing, fetched 5 Dec 2026]:** Essential from $65/mo, Growth from $202/mo, Premium from $420/mo. Add-ons: ePay (Essential: $2.35 incoming ACH, $0.99 outgoing ACH, 2.99% card, $99 per bank account; Growth $1.35 incoming; Premium free incoming for 12 months), tenant screening $17 (applicant-paid $35), enhanced screening $20, eSignature $5/doc on Essential ($1 Growth, unlimited Premium), 1099 e-filing $50/batch + $4.50/form, check printing $1.50/check + $30 setup, renters insurance from $12/mo, inspections $40-95/mo on Essential. Open API is Premium only. Workflows/automation are Growth or Premium [SEEN upgrade wall].
- **Positioning:** the established all-in-one with the deepest accounting and reporting; known for a heavier, older UI. Capterra lists "complex banking and reconciliation" as a con [MKT/review, Capterra via search, Dec 2026].

### DoorLoop
- **Customer:** small and mid landlords and managers wanting modern UI and fast setup; leaning hard into AI agents.
- **Pricing [MKT, doorloop.com/pricing, fetched 5 Dec 2026]:** per unit with a monthly minimum. One $2.50/unit ($199/mo min, down to $1.50/unit above 100 units), Connect $4/unit ($299 min, invite only), Multiply $5/unit ($399 min). Tenant screening $35. Incoming ACH about $1.50 on One, free on higher tiers (page table was garbled; unconfirmed). Outgoing payments free. AI agents (receptionist, maintenance ops, lease renewal) are add-on or top-tier. Unlimited users and full API on all plans.
- **Positioning:** "modern Buildium": owner and tenant portals, website, unlimited users, AI assistant. G2 shows DoorLoop 4.8 vs Buildium 4.4 [review site via search, Dec 2026]. Reviews flag slow payment handling (GetApp) and a dated look (a competitor list; weak source).

Neither product is built around a US-state broker trust-money regime. Both treat trust accounting as accounting-by-property with warnings.

---

## 2. Feature comparison

Legend: ✅ has it, 🟡 partial, ❌ missing. Rent Hatch cells verified in code/docs. Buildium = [SEEN] unless tagged. DoorLoop = public pages only.

### 2.1 Onboarding owners and properties
| Feature | Rent Hatch | Buildium | DoorLoop |
|---|---|---|---|
| Owner record, many properties, ownership shares | ✅ shares in `property.ownership` [CODE] | ✅ owner with DOB, management agreement start/end, 1099 info, custom fields [SEEN] | ✅ [MKT] |
| Management agreement dates + expiry countdown | 🟡 agreements hold fee and reserve; no expiry alert seen | ✅ "Agreement ends on, 549 days" in owner list [SEEN] | ❌ not found |
| Invite owner to portal | ✅ invite-owner UI [CODE] | ✅ "Sign in as user", reset password, "account created, no email sent" [SEEN] | ✅ [MKT] |
| Custom fields | ❌ | ✅ [SEEN] | ✅ [MKT] |
| Bulk data import | ❌ (dev-plan has an import task later) | ✅ Settings > Import data [SEEN menu] | ✅ [MKT] |

### 2.2 Leasing and screening
| Feature | Rent Hatch | Buildium | DoorLoop |
|---|---|---|---|
| Listings and syndication | ❌ | ✅ listings, public site, 2 of 3 vacant listed [SEEN] | ✅ Listings & Advertising [MKT] |
| Online application | ❌ | ✅ configurable rental application, application fees [SEEN settings] | ✅ [MKT] |
| Applicant pipeline | ❌ | ✅ applicants with status (Approved/Undecided) and stage progress bar, checklist with automation [SEEN] | ✅ [MKT] |
| Screening | ❌ | ✅ add-on, $17-20 per screen, fails visibly when not ordered [SEEN banner] | ✅ $35 [MKT] |
| E-sign | ❌ | ✅ Dropbox Sign add-on [SEEN settings] | ✅ [MKT] |
| Prospects, showings scheduler | ❌ | ✅ Prospects, Showings Coordinator add-on [SEEN/MKT] | ✅ [MKT] |

### 2.3 Lease lifecycle and renewals
| Feature | Rent Hatch | Buildium | DoorLoop |
|---|---|---|---|
| Lease records, rent charges | ✅ leases, bills [CODE] | ✅ | ✅ |
| Renewal pipeline | 🟡 settings exist (`renewal_notice_days`, `renewal_offer_days`, `renewal_fee_minor`) but no screen or alerts [CODE] | ✅ Lease management > Renewals: Not started / Offers / Accepted, aging buckets (30, 31-60, 61-90 ... 241+ days), "Generate offer" per lease [SEEN] | ✅ plus AI Lease Renewal Agent [MKT] |
| Default renewal terms | 🟡 settings only | ✅ "Configure default lease renewal offers" (type, rent increase) [SEEN settings] | ✅ [MKT] |
| Expiring-leases dashboard widget | ❌ | ✅ 0-30/31-60/61-90, split Not started/Offers/Renewals/Move-outs [SEEN] | likely [MKT] |
| Move-out and deposit disposition with deadline | ✅ deadline + second-person approval [CODE] | 🟡 deposit liability tracked; no statutory deadline engine seen | 🟡 deposit kept as tenant fund in trust [DOCS] |

### 2.4 Rent collection and payments
| Feature | Rent Hatch | Buildium | DoorLoop |
|---|---|---|---|
| Rent billing (auto, days ahead) | ✅ [CODE] | ✅ recurring charges | ✅ |
| Manual payments | ✅ | ✅ | ✅ |
| Online tenant payment (ACH/card) | ❌ test processor only | ✅ ePay add-on, retail cash (24,000 locations) [SEEN settings] | ✅ [MKT] |
| Autopay | ❌ | ✅ (resident settings, payment reminders) [SEEN settings] | ✅ [MKT] |
| Hold until cleared | ✅ clearing days, owner funds held [CODE] | 🟡 returned-payment automation, no per-payment hold seen | not found |
| Payment allocation order | ✅ setting [CODE] | ✅ Residents > payment allocations [SEEN settings] | ✅ |
| Returned payment (NSF) handling | 🟡 test webhook; flow not complete | ✅ "Returned payment automation": returned fee, bank fee, late-fee preference [SEEN settings] | ✅ [MKT] |
| Retail cash payments | ❌ | ✅ [SEEN] | ❌ |

### 2.5 Late fees
| Feature | Rent Hatch | Buildium | DoorLoop |
|---|---|---|---|
| Automatic late fee | ✅ grace days, fee, max as share of rent [CODE] | ✅ up to 2 rules (one-time, per-day style), apply only over a balance, monthly maximum, fee eligible accounts [SEEN] | ✅ [MKT] |
| Split late-fee income owner vs company | ✅ `late_fee_company_bp` [CODE] | ✅ "100% to Late Fee Income" with choice [SEEN] | not found |
| Tenant-facing late-fee text | ❌ | ✅ auto-written statement shown in Resident Center, email on apply [SEEN] | ✅ [MKT] |

### 2.6 Trust accounting and reconciliation
| Feature | Rent Hatch | Buildium | DoorLoop |
|---|---|---|---|
| Immutable double-entry trust ledger | ✅ posted only through `platform.post_entries` [CODE] | 🟡 ledger exists; edits/locks via "locked periods" [SEEN setting] | 🟡 [DOCS] |
| **Hard block on overdrawing client funds** | ✅ DB raises `INSUFFICIENT_CLIENT_FUNDS` [CODE] | ❌ **warning only**: "Warn me if an owner does not have enough funds..." plus an optional property-level warning; value was Off in trial [SEEN, Accounting settings] | ❌ article describes no warning; says system "moves money across the portfolio" on a shortfall [DOCS] |
| Separate trust, deposit, operating accounts | ✅ | ✅ 10 bank accounts incl. Trust, Security deposit, Rent, operating, per-association [SEEN banking page] | ✅ multiple trust accounts [DOCS] |
| Bank feed / auto match | 🟡 bank CSV import [CODE] | ✅ bank feed widget, "Reconcile with Buildium AI" [SEEN] | ✅ Plaid, reportedly higher tiers [DOCS] |
| Three-way reconciliation | ✅ with second-person approval [CODE] | 🟡 "Trust reconciliation" report "often needed for PM licensing board audits" and "Bank account balance breakdown" [SEEN report list]; no second approver seen | ✅ described in blog [DOCS] |
| Reconciliation sign-off by second person | ✅ | ❌ not seen | ❌ not found |
| Locked periods | 🟡 immutable by design; no lock-date UI | ✅ lock dates + designated financial administrators [SEEN] | ✅ [MKT] |

### 2.7 Owner payouts and statements
| Feature | Rent Hatch | Buildium | DoorLoop |
|---|---|---|---|
| Owner payout run | ✅ batch with min payout, payout day, reserve held back [CODE] | ✅ "Owner draw by check/ePay"; page shows "Available for payment" vs "Adjusted cash balance", pay from Trust account [SEEN] | 🟡 distribution recorded as a bill or expense [DOCS] |
| Two-person approval of payouts | ✅ one prepares, another approves [CODE] | ❌ single user: "Prepare payment" [SEEN]; ePay owner draw needs add-on | ❌ not found |
| Verified owner bank account + cooling-off | ✅ 72 h default, min 24 h [CODE] | ❌ not seen | ❌ not found |
| Reserve per property | ✅ reserve target [CODE] | ✅ "property reserves" in Rental owner ending balances report [SEEN] | not found in help |
| Owner statement | ✅ immutable statements [CODE] | ✅ editable settings (statement date, tenant liabilities, detail); reports Rental owner statement, Property statement [SEEN] | ✅ Owner Statement report [DOCS] |
| Owner contribution request | ❌ | ✅ "Request owner contribution", owners pay via portal, ePay, card [SEEN] | not found |

### 2.8 Management fees
| Feature | Rent Hatch | Buildium | DoorLoop |
|---|---|---|---|
| % of collected rent | ✅ 8% default [CODE] | ✅ | ✅ [MKT] |
| Flat, flat+%, greater of | 🟡 % plus minimum monthly fee ($125) [CODE] | ✅ four types: flat per property, %, flat+%, whichever is greater [SEEN] | 🟡 [MKT] |
| Exclude income accounts from commission | ❌ | ✅ "non-commissionable income accounts" [SEEN] | not found |
| Placement/renewal fees | ❌ built later (settings exist) | 🟡 fees via charges/bills | 🟡 |
| Fee posted to operating automatically | ✅ trust to operating move [CODE] | 🟡 management fee transactions; "Management income" report [SEEN] | ✅ [MKT] |

### 2.9 Maintenance and vendors
| Feature | Rent Hatch | Buildium | DoorLoop |
|---|---|---|---|
| Resident request / work order | ❌ | ✅ tasks: resident requests, work orders with parts and labor, vendor, charge-to property/unit/tenant, linked orders, time sessions [SEEN] | ✅ [DOCS] |
| Vendor records, insurance tracking | ❌ | ✅ vendors, "vendor insurance" alerts, vendor status Awaiting/Accepted/Declined/Work completed [SEEN] | ✅ [DOCS] |
| Vendor bills | ❌ | ✅ 14 sample bills; Unpaid/Paid/Draft/Owner contributions; duplicate-bill and "verify bill file details" actions; automated invoice entry add-on [SEEN] | ✅ "Save & Create Bill" from work order [DOCS] |
| Bill approval rules | ❌ | ✅ see section 5 [SEEN] | 🟡 "Approved By Owner" toggle; AI agent honors owner spend limits [DOCS/MKT] |
| Bill markups for vendors | ❌ | ✅ [SEEN settings] | not found |
| Inspections | ❌ | ✅ add-on [SEEN] | ✅ AI inspections [MKT] |

### 2.10 Portals
| Feature | Rent Hatch | Buildium | DoorLoop |
|---|---|---|---|
| Owner portal | ✅ read-only: balances, statements [CODE] | ✅ approve invoices, contributions, request maintenance, shared docs, choose which reports owners see [MKT] | ✅ financials, statements, files, tasks [MKT] |
| Tenant portal | 🟡 read-only (no pay) [CODE] | ✅ Resident Center: pay, requests, insurance [SEEN/MKT] | ✅ [MKT] |
| Vendor portal | ❌ | 🟡 vendor status in work order; vendors get emails [SEEN] | ✅ vendor portal ToS exists [MKT] |

### 2.11 Communications
| Feature | Rent Hatch | Buildium | DoorLoop |
|---|---|---|---|
| Email/SMS to tenants and owners | ❌ not built | ✅ Communication menu, compose email, text messaging toggle, opt-in text [SEEN] | ✅ plus business phone, AI receptionist [MKT] |
| Templates, event history/audit | 🟡 audit log in platform | ✅ Event history config, communication in Event History Report [SEEN] | ✅ |
| Mail letters (EZMail) | ❌ | ✅ add-on | ❌ |

### 2.12 Reports and tax
| Feature | Rent Hatch | Buildium | DoorLoop |
|---|---|---|---|
| Report library | ❌ (statements and reconciliation only) | ✅ about 90 standard reports in 9 groups incl. Rent roll, Delinquent tenants, Leases ending, Trial balance, Balance sheet, Income statement, Rental owner ending balances, Security deposit and liabilities, Late fee policy, Management fee policies, Audit log [SEEN] | ✅ [MKT] |
| Compliance reports | 🟡 reconciliation | ✅ Trust reconciliation, Bank account balance breakdown, Bank reconciliation [SEEN] | 🟡 |
| 1099 for owners and vendors | ❌ | ✅ 1099 tax filings and e-filing add-on ($50 + $4.50 per form) [SEEN menu/MKT] | ✅ 1099-MISC and NEC [DOCS] |
| Custom/batched reports | ❌ | ✅ [SEEN tabs] | ✅ |

### 2.13 Compliance and security
| Feature | Rent Hatch | Buildium | DoorLoop |
|---|---|---|---|
| Broker licence on licensed actions, expired licence blocked | ✅ planned rule 5; party roles [CODE/docs] | ❌ | ❌ |
| Texas rule pack, statutory deadlines as obligations | ✅ deposit deadline; rule pack marked `verify` pending counsel | ❌ generic | ❌ generic |
| Audit log | ✅ platform audit | ✅ Audit log report [SEEN] | likely |
| Granular user roles | 🟡 owner/admin | ✅ User roles page [SEEN menu] | ✅ unlimited users [MKT] |

### 2.14 Configurability
| Feature | Rent Hatch | Buildium | DoorLoop |
|---|---|---|---|
| Settings registry | ✅ about 25 settings with levels (workspace default, per property) [CODE] | ✅ about 25 business-rule pages in Application settings, many with global + per-property override [SEEN] | ✅ |
| Workflow automation | ❌ | 🟡 Growth/Premium [SEEN wall] | ✅ Workflows [MKT] |

### 2.15 UX and onboarding guidance
| Feature | Rent Hatch | Buildium | DoorLoop |
|---|---|---|---|
| Guided tour | ✅ guided steps UI [CODE] | 🟡 dashboard widgets, "customize dashboard", "Buildium AI" chat helper, help center [SEEN] | ✅ [MKT] |
| Speed | fast local app | slow (5-15 s per page in trial) [SEEN] | not tested |
| Dashboard | basic panel | rich: balances, requests, insurance, renewals, applications, bank feed [SEEN] | n/a |

### 2.16 Integrations and API
| Feature | Rent Hatch | Buildium | DoorLoop |
|---|---|---|---|
| Accounting | 🟡 QBO full sync lives on the car/event branch, not property | built in | built in + QuickBooks [MKT] |
| API | ❌ | Premium only [MKT] | all plans [MKT] |
| Marketplace | ❌ | ✅ Buildium Marketplace [SEEN] | ✅ integrations |

---

## 3. What they do well that we should copy (Buildium, hands-on)

1. **Renewals board.** Leasing > Lease management > Renewals. Tabs: Not started (18), Renewal offers, Accepted offers. Filter by property and by "days left" buckets (30 or fewer, 31-60, 61-90, 91-120 ... 241+, Expired). Each row: days-left badge, lease, current terms ("Fixed w/rollover, $875"), owner, a **Generate offer** button and a row menu. Dashboard mirrors this with Not started / Offers / Renewals / Move-outs counts. Copy for M&G's 90-day alert: we already have the settings; we need this list plus an obligation with assignee.
2. **Bill approval policy (see section 5).** Three simple choices plus per-vendor exceptions, per-property overrides, preferred approvers, required rejection reason, bulk approve.
3. **Management fee policy menu.** Flat, %, flat+%, greater-of, with non-commissionable income accounts. Cheap to add on top of our fee code.
4. **Late fee page.** Up to two rules, minimum balance, monthly cap, who keeps the income, and an auto-generated plain-language notice for tenants.
5. **Owner draw page.** Lists each property the owner holds with "Available for payment" next to "Adjusted cash balance" and a clear "Amount to pay from Trust account" total. Good clarity; we should show the same two numbers.
6. **Bank account list.** One table with last reconciliation date, undeposited funds and balance per account (trust, deposits, operating). Mirrors what a broker audit wants.
7. **Report library with a Compliance group** (Trust reconciliation, Bank account balance breakdown). Our reconciliation exists; present it in a library with export.
8. **Applicant pipeline.** Stage progress bar and an applicant checklist with automation. Needed before leasing is built.
9. **Dashboard of "what needs me now"** (overdue balances, requests, renewals, applications, unmatched bank transactions).
10. **Request owner contribution.** Owner tops up a negative balance via the portal. Useful when a repair exceeds the reserve.

DoorLoop ideas (from public pages only): unlimited users and full API at every tier is a pricing angle; "Approved by owner" tick on a work order is the lightest possible approval record; AI agents that ask before spending owner money and log every action.

---

## 4. Where Rent Hatch is already stronger (honest)

1. **Client money cannot be overdrawn.** Our database refuses it, even under concurrency [CODE]. Buildium only warns (and the warning was Off in the trial); DoorLoop documents no warning. This is the clearest differentiator for a licensed Texas broker.
2. **Two-person rules.** Payout batches, reconciliations, move-out disposition and bank-account verification each need a second person [CODE]. Buildium's owner draw was one user pressing Prepare payment [SEEN]. I saw no second-approver step on reconciliation either.
3. **Bank account change protection.** Verification plus 72 h cooling-off (min 24 h). Neither competitor showed this.
4. **Immutable statements and ledger.** Buildium has lock dates; we make history unchangeable by design.
5. **Hold until cleared** on each payment and owner credit; reserve netted out of payouts in one place.
6. **Deposit disposition with a deadline obligation and approver.** Competitors track deposits as liabilities but do not run the statutory deadline.
7. **Texas-specific, broker-first model** (licence on action, rule pack as data). Competitors are generic.
8. **Speed and clarity.** Buildium pages took 5-15 s in the trial.

Candid limits: we are far behind on everything outside the money core (leasing, screening, e-sign, maintenance, portals that act, notifications, reports, tax forms, online payments). Today a broker cannot run the whole business on Rent Hatch.

---

## 5. Repair approval thresholds and vendor-bill payment (open decision)

### What Buildium does [SEEN unless tagged]
**Where:** Settings > Application settings > Bill approvals (`.../accounting/bill-approval/global-policy`). Three tabs: Global Policy, Property Overrides, Preferred bill approvers.

**Global policy** (click Edit, dialog "Update policy", three cards):
1. No bills require approval (the trial default)
2. **Bills greater than $X require approval** (editable amount)
3. All bills require approval

Then:
- **Vendor exceptions** override the global policy for named vendors.
- **Property overrides** apply "only when the override is more restrictive than the global policy" (so a property can tighten, never loosen).
- **Preferred bill approvers**: per property or company, "automatically suggested when creating a bill that requires approval".
- **Additional settings:** make a rejection reason required; allow approvers to **bulk approve** (the Accounting > Bills page has "Approve in bulk" with tabs "My pending bills" and "Unassigned bills that require an approval").

**Who approves?** The approvers are **staff users with approval permission** (set by role). The settings screens never mention owners as approvers. I did not find an owner-approval threshold on work orders.
- Owners get an owner portal where they can "approve invoices and resolve outstanding tasks" [MKT, buildium.com owner portal page]. I did not see this working hands-on, so I cannot say how it is triggered.
- Buildium's own maintenance guide says owner approval and funding may be needed "unless the owner has a reserve" you can draw on [DOCS, blog]. That is advice to managers, not a software rule.
- A work order itself has **no approval step and no spending limit**. It holds parts and labor estimate (the sample showed $200), vendor, and "Enter bill". The bill is where approval applies.
- For overages, the tool is **Request owner contribution** (Bills page and owner Financials tab).

**Do vendor bills auto-pay?** No. Paying is a separate action: Bills > **Pay bills** menu (pay by check, or ePay with the add-on). Bills have due dates, Overdue/Due statuses, and the blog says approved bills "can be scheduled for their due dates" with ACH [DOCS]. I saw no setting that automatically pays an approved bill the moment it is approved. Duplicate-bill flags and "Verify bill file details" exist.

**Overdraft check at pay time:** only the optional warning in Accounting settings, not a block [SEEN].

### What DoorLoop does [public pages only]
- Work order form has an **"Approved By Owner" toggle**, just a record that someone says the owner agreed [DOCS, support.doorloop.com].
- Owner **spend limits stored on the property** are read by the AI Maintenance Ops Agent (Multiply plan). Work above the limit goes to the **manager** (the agent asks the manager, not the owner directly), the agent starts with approval required for every action, and its actions are logged and reversible [MKT].
- Bills are made from work orders with "Save & Create Bill". Outgoing payments to vendors and owners are free [MKT]. No page said bills auto-pay.

### What this means for our decision
Both competitors use the same simple pattern: **manager-side staff approval with a dollar threshold, with owner involvement handled outside the rule** (portal approve, or contribution request). Neither auto-pays. Our docs already model "routine repairs up to $300 without asking the owner" and a reserve. My suggestion for the owner to decide:
- Two numbers per owner/property: (a) **owner limit**: repairs at or under it can be ordered by the manager without asking; above it, the owner must approve in the portal (this is stronger than both competitors); (b) **manager approval** for every bill above a global threshold, always by a second person who did not enter it.
- **No auto-pay in v1.** Approved bills are queued into the payout/disbursement batch that already needs a second person, and are blocked by the no-overdraft rule. Auto-pay can come later as an opt-in, only for approved bills within the owner's limit and only when funds are available.
- Record the owner approval (who, when, how: portal click, emailed link, or manager attests with proof). DoorLoop's bare checkbox is the weak version; do not copy that.
- Add a rejection reason, vendor exceptions and bulk approval as Buildium does.

---

## 6. Prioritised improvement plan

Effort: S = days, M = 1-3 weeks, L = 1+ month, for 2-3 engineers with coding agents.

### P0 (needed for M&G to run homes and not be embarrassed)
| # | Item | Why | Effort | Closes gap with |
|---|---|---|---|---|
| 1 | **Online rent payment and autopay for tenants (real processor), returned-payment flow** | Without it the product is a ledger, not rent collection. Both competitors have it. Also fees posted to operating, gross into trust. | L | Buildium, DoorLoop |
| 2 | **Maintenance: requests, work orders, vendors, vendor bills with approval policy and owner limit** (design in section 5) | Biggest missing operational module; also where owner money leaves trust. | L | Buildium (work order, bills, approvals), DoorLoop |
| 3 | **Email and SMS notifications** (rent due, late, payout made, statement ready, approval needed, deadline warnings) | Needed by almost every other item; both competitors have it. | M | Buildium, DoorLoop |
| 4 | **Renewals board plus 90-day alerts** (Not started / Offer / Accepted, days-left buckets, Generate offer, assignee and backup obligation) | Settings already exist; high daily value for a broker; copy Buildium layout. | M | Buildium, DoorLoop |
| 5 | **Reports library and exports**: rent roll, delinquency, owner ending balances, security deposit liabilities, trial balance, trust reconciliation, bank balance breakdown, audit log, CSV/PDF | Brokers must hand these to TREC/CPAs; competitors have about 90. Start with ten. | M | Buildium |
| 6 | **1099s for owners and vendors** (generate and export; e-file later) | Year-end legal duty; not before Jan 2027 filing season ends, but needed first full year. | M | Buildium, DoorLoop |

### P1 (next quarter)
| # | Item | Why | Effort | Closes gap with |
|---|---|---|---|---|
| 7 | **Owner portal that acts**: approve repair bills, request/make contribution, request maintenance, download statements, choose which reports owners see | Turns the read-only portal into the sales feature owners ask for. | M | Buildium, DoorLoop |
| 8 | **Vendor portal / vendor accept-decline status, vendor insurance expiry alerts, W-9 capture** | Needed for item 2 to be low-touch and for 1099s. | M | Buildium, DoorLoop |
| 9 | **Management fee policy menu** (flat, %, flat+%, greater-of; non-commissionable income) and placement/renewal fees | Cheap extension; broker pricing varies by client. | S-M | Buildium |
| 10 | **Listings, online application, screening partner, e-sign** (leasing suite) | Table stakes for full-service brokers, but M&G runs vacancies by hand first. Buy, do not build screening. | L | Buildium, DoorLoop |
| 11 | **Late-fee notice text and tenant notification; lease-level overrides** | Small, Texas requires notice rules; Buildium auto-writes the tenant statement. | S | Buildium |
| 12 | **Dashboard "needs attention" home** (overdue balances, pending approvals, deposits due, unreconciled accounts, renewals) | Biggest UX gap vs both; ties items 2-4 together. | M | Buildium |
| 13 | **Lock-date and financial-administrator settings** on top of the immutable ledger | Brokers expect a period close; we are halfway there. | S | Buildium |
| 14 | **Data import** (owners, properties, leases, opening balances) | Needed to onboard anyone after M&G. | M | Buildium, DoorLoop |

### P2 (later)
| # | Item | Why | Effort | Closes gap with |
|---|---|---|---|---|
| 15 | Workflows/automation builder and AI assist (renewal drafts, repair triage that asks before spending owner money, with logs) | DoorLoop is marketing this heavily; wait until the core is stable. | L | DoorLoop |
| 16 | Public API and webhooks, QuickBooks sync for the property book | Open API is Premium-only at Buildium and all-plans at DoorLoop; good pricing angle. | M-L | DoorLoop, Buildium |
| 17 | Inspections app, retail cash payments, renters insurance, mailing | Add-ons competitors sell; partner rather than build. | M each | Buildium |
| 18 | Custom fields, user roles editor | Scale features. | S-M | both |
| 19 | Association/HOA | Buildium serves it; out of scope for single-family brokers. | L | Buildium |

### Do not lose these advantages while building the above
Keep the no-overdraft database rule, two-person approvals, cooling-off for bank changes and the immutable statements as the headline of the sales pitch ("your trust account cannot be overdrawn by software").

### Owner decisions needed
1. Repair approval model and auto-pay (section 5).
2. Payment processor and fee model (competitors charge about $1.35-$2.35 per ACH on Buildium, $1.50 or free on DoorLoop; ours must absorb or pass through to operating).
3. Buy vs build for screening, e-sign and 1099 e-filing.
4. Pricing shape: Buildium is tiered per account with add-ons; DoorLoop is per unit with a minimum ($199-$399). A per-home price with unlimited users is easy to explain to a broker.

---

## 7. Sources
- Buildium pricing: https://www.buildium.com/pricing/ (fetched 5 Dec 2026)
- Buildium owner portal: https://www.buildium.com/features/property-owner-portal
- Buildium maintenance workflow blog: https://www.buildium.com/blog/property-maintenance-management-workflows-101
- Buildium bill-payment blog: https://www.buildium.com/blog/property-management-bill-payment-strategies/
- DoorLoop pricing: https://www.doorloop.com/pricing (fetched 5 Dec 2026)
- DoorLoop maintenance agent: https://www.doorloop.com/features/maintenance-ops-agent
- DoorLoop work orders: https://support.doorloop.com/en/articles/6322778-work-orders
- DoorLoop trust accounting: https://support.doorloop.com/en/articles/6318781-what-is-trust-accounting
- DoorLoop operations: https://www.doorloop.com/features/operations
- Review comparison pages (Capterra, G2, Software Advice, GetApp) surfaced via search, 5 Dec 2026; individual review text not read in full.
- Buildium trial screens [SEEN], 5 Dec 2026: dashboard, banking, bills, bulk approval, Settings > Workflows, Application settings, Bill approvals (3 tabs and policy dialog, cancelled without saving), Management fees, Accounting settings, Late fees, Rental owners, owner summary and financials, Owner draw by check form (not submitted), Work orders, one work order detail, Reports list, Renewals, Applicants.
