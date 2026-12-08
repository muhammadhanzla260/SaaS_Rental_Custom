# Build pack: property management (current priority)

**Property management is the top priority; car rental is paused** (owner decision, 4 Dec 2026).

> **Three apps (draft, 8 Dec 2026):** property becomes its own app (`apps/property`,
> property.renthatch.org) with its own database. Do phases S0, S1-01…S1-06 and S2 of
> [../../three-apps/implementation-plan.md](../../three-apps/implementation-plan.md) before the
> PM tasks. Read `packages/property` below as `packages/verticals/property`.
This file gives the order of work. Task details are in:
- [../dev-plan.md](../dev-plan.md): the PM tasks;
- [../../car-rental/build/](../../car-rental/build/README.md): the platform tasks reused from
  car C0, C3 and C4.

Read `CLAUDE.md`, [../architecture.md](../architecture.md), [../money-flow.md](../money-flow.md)
and [../data-model.md](../data-model.md) before starting.

**Branches:** `property/foundations`, then `property/phase-pm0`, `property/phase-pm1`, … One task
per commit or small PR. Tick boxes in the file where the task is written.

---

## Step 1 · Foundations (weeks 1–5)

### [ ] PF-00 · Choose the payment processor (business task, starts day 1)
- Size: M
- Goal: a processor that meets [money-flow.md §7](../money-flow.md#7-requirements-for-the-payment-processor-decision-pd3).
- Do:
  - shortlist providers that serve property managers;
  - send them the requirement list and get written answers on: gross settlement into trust,
    fees billed to operating, two destination accounts, ACH returns by webhook, payouts from
    trust, sandbox, pricing;
  - open a sandbox with the chosen one;
  - record the decision (PD3) and the payout method (PD4) in [../dev-plan.md §7](../dev-plan.md#7-decisions).
- Done when: a sandbox account exists and its documentation is linked here.

### Platform tasks reused from the car build pack

Do these from `docs/car-rental/build/C0-foundations.md` unless noted. Where it says "cars", read
"property".

| Task | Do it? | Note for property |
| --- | --- | --- |
| C0-01 Linter | Yes | |
| C0-02 Kernel `Money` | Yes | USD only in use, but keep the exponent table |
| C0-03 `Result` and contract helpers | Yes | |
| C0-04 QA/OM regional data | **Skip** | Replaced by business-day calendars (PM0-04) |
| C0-05 Boundary check | Yes | Rules for `packages/property` instead of `packages/cars` |
| C0-06 CI: browser tests, migration linter, scans | Yes | |
| C0-07 Database timeouts | Yes | |
| C0-08 RLS coverage test | Yes | Extended by the portal-policy test in PM0-02 |
| C0-09 Lock down login tables | Yes | |
| C0-10 MFA, passkeys, step-up | Yes | **MFA is mandatory for all staff of a property workspace** |
| C0-11 Secret format v2 | Yes | |
| C0-12 Security headers | Yes | |
| C0-13 Outbox | Yes | |
| C0-14 Orders announce, messaging listens | **Later** | Events refactor; not needed for property |
| C0-15 One job per workspace | Yes | |
| C0-16 Order header columns | **Skip** | Property does not use the order header |
| C0-17 `VerticalAdapter` | **Later** | Only when shared screens need it |
| C0-18 Settings registry | Yes | Levels: platform, jurisdiction (country → state → city), workspace, office, property |
| C0-19 Rules engine | Yes | |
| C0-20 Policy snapshots and approvals | Yes | |
| C0-21 Verticals, roles, partner scope, unknown-path guard | Yes, **merged with PM0-02** | Property roles: broker, property_manager, leasing_agent, operations_coordinator, bookkeeper, reviewer |
| C0-22 Edge protection, mail authentication, recovery targets | Yes (ops) | |
| C0-23 Error tracking and alerts | Yes | |
| C0-24 Translation and right-to-left kit | **Later** | Translation base only if Spanish is chosen (PD9); no right-to-left needed |
| C3-01 `PaymentGateway` port | Yes | Before PM0-13 |
| C3-02 Stripe behind the port | Only if the processor is Stripe | Events keep working either way |
| C3-03 Webhook ingestion | Yes | ACH settlements and returns arrive this way |
| C4-01 Direct uploads and file purposes | Yes | Purposes add `w9`, `lease`, `statement`, `invoice`, `bank_statement`, `inspection_photo`, `screening_report` |
| C4-02 Key service | Yes | Before PM0-09 |
| C4-11 Limits and egress control | Yes | Before the Tenant interface |

---

## Step 2 · To milestone A: money live (weeks 4–26)

Run in this order. Tasks on the same line can run in parallel sessions.

1. PM0-01 · PM0-02 · PM0-03 · PM0-04
2. PM0-05 → PM0-06 → PM0-07 · PM0-08
3. PM0-09 · PM0-10 · PM0-13 (needs PF-00)
4. PM1-01 → PM1-02 → PM1-03 · PM1-04
5. PM1-05 (fee schedules and agreements; PM0-11 documents in its minimal form: render, sign, hash)
6. PM1-08 (brokerage profile only) · PM1-09 (money rules of the US-TX pack only)
7. PM2-01 → PM2-02 → PM2-03 → PM2-04
8. PM3-01 → PM3-02 → PM3-03 → PM3-04 · PM3-05 · PM3-06 · PM3-07
9. PM4-01 → PM4-02 · PM4-03 → PM4-04 → PM4-05 → PM4-06 → PM4-07
10. PM6-00 → PM6-01 (pay, autopay, ledger) · PM6-02 (balance, statements, approvals, payout account) · PM6-03
11. Broker money screens: PM4-08, plus the minimum of PM1-10 and PM2-08 to run the flow
12. PM9-03 (import from the interim tool) · PM9-05 (security) · rehearsal R3
13. Reviews: a CPA checks the trust reports and reconciliation; Texas counsel checks the money
    rules (late fees, deposit timing, notices about payments)

**Milestone A exit**
- M&G's homes run a full month in the system.
- Every tenant payment reaches owner funds with the right split and fee.
- Owners are paid by a two-person approval.
- The reconciliation ties to the bank to the cent.
- Statements are issued in the Owner interface.
- Rehearsal R3 (returned payment) passes.

---

## Step 3 · Milestone B and C

Milestone B (weeks 26–33):
- PM5 (all);
- PM7 (all);
- the rest of PM1 (PM1-06, PM1-07, PM1-08 compliance file, PM1-10);
- the rest of PM2 (PM2-05, PM2-06, PM2-07, PM2-08);
- PM0-11 in full, PM0-12.
- Exit: rehearsals R4 and R5 pass.

Milestone C (weeks 33–40):
- PM8 (all);
- PM9-01, PM9-02, PM9-04, PM9-06.
- Exit: all five rehearsals pass, legal sign-off, penetration test with no open high-severity
  finding.

---

## Decisions still open

See [../dev-plan.md §7](../dev-plan.md#7-decisions). The ones that block early work:
- **PD3/PD4** processor and payout method (PF-00) → PM0-13;
- **PD10** M&G payout schedule and reserve → PM4-04;
- **PD7** who holds deposits → PM3-07.
