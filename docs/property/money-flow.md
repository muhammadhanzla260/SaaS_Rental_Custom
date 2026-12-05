# Money flow: tenant → broker → owner

Status: design, for review. Written 4 Dec 2026.
This is M&G's main pain point and the first thing the pilot delivers (milestone A in
[dev-plan.md](./dev-plan.md)). Tables and rules are in [data-model.md](./data-model.md); this
document explains the flow in plain terms with numbers.

**In one sentence:** the tenant pays into the broker's **trust** account; the system credits the
owner, takes the broker's fees out to the broker's **operating** account, pays approved repair
bills, and pays the rest to the owner, keeping the reserve. Every step is in a ledger that ties
to the bank every month.

---

## 1. The three parties and their accounts

```mermaid
flowchart LR
  T[Tenant<br/>bank account] -- rent by ACH --> TR[(Broker's TRUST account<br/>client money)]
  TR -- broker's fees --> OP[(Broker's OPERATING account<br/>company money)]
  TR -- repair bills --> V[Vendor]
  TR -- owner payout<br/>balance minus reserve --> O[Owner<br/>bank account]
  P[Payment processor] -. fees billed to .-> OP
```

| Account | Whose money | Rule |
| --- | --- | --- |
| Trust account (bank) | The owners', tenants' and applicants' | Holds only client money. In the ledger it is only owed to clients, never "income" |
| Operating account (bank) | The broker's | Fees land here, after they are earned |
| Owner's bank account | The owner's | Receives payouts. Changing it needs a callback check by a second person and a 72-hour wait |

The payment processor deposits the **full** rent into the trust account and charges its own fees
to the operating account (owner decision, 4 Dec 2026). The broker's processing costs never come
out of client money.

---

## 2. A worked month (M&G's example numbers)

**Setup**
- One home, rent $1,800 due on the 1st.
- Management fee 8% of rent collected, with a $125 minimum in months with collections.
- Placement fee: 50% of one month's rent.
- Owner reserve: $500.
- Routine repairs up to $300 without asking the owner.
- Owner payout day: the 10th.

**Month 1: a new lease starts**

| Day | Event | Trust account | Owner funds | Deposit held | Broker's operating account |
| --- | --- | --- | --- | --- | --- |
| Before | Owner funds the reserve by ACH | +500 | **500** | 0 | 0 |
| 1 | Tenant pays deposit $1,800 + first rent $1,800 by ACH | +3,600 | +1,800 → **2,300** (rent is *on hold* until it clears) | **1,800** | 0 |
| 1 | Fees are earned on the collected rent: 8% = $144, placement = $900 | −1,044 (moved to the broker) | −1,044 → **1,256** | 1,800 | +1,044 |
| 6 | Rent clears (hold released) | — | 1,256 available | 1,800 | 1,044 |
| 8 | Dishwasher repair $250, within the $300 limit, bill matched and paid | −250 | −250 → **1,006** | 1,800 | 1,044 |
| 10 | Owner payout: available 1,006 − reserve 500 = **$506**, approved by a second person | −506 | −506 → **500** | 1,800 | 1,044 |

**Check at the end of month 1** (this is the three-way reconciliation)
- Trust bank balance: 500 + 3,600 − 1,044 − 250 − 506 = **$2,300**.
- Client ledgers: owner funds 500 + deposit 1,800 = **$2,300**. They match.

**Owner's statement for month 1**

| Line | Amount |
| --- | --- |
| Beginning balance | $0.00 |
| Reserve funded by owner | +$500.00 |
| Rent collected | +$1,800.00 |
| Management fee (8%) | −$144.00 |
| Placement fee (50% of one month) | −$900.00 |
| Dishwasher repair, ABC Appliance, invoice attached | −$250.00 |
| Payout to owner, 10th | −$506.00 |
| **Ending balance (reserve)** | **$500.00** |

**Month 2**
- Rent $1,800 → fee $144 → payout **$1,656** on the 10th.
- The reserve stays at $500.
- The tenant's deposit stays in trust as a liability until move-out.

---

## 3. How each step works

### 3.1 Tenant pays

| Item | Design |
| --- | --- |
| Where | Tenant interface: amount due, **Pay now** or **Autopay** |
| How | ACH from the tenant's bank, with instant bank verification by the processor. Card is optional, with a disclosed fee. Check and money order are recorded by staff and must be deposited by the 2nd working day |
| Autopay | Tenant signs an ACH authorisation, kept with time and IP. It can be cancelled any time before the next run |
| What the system records | A **receipt**. It is first held as "prepaid rent" for that lease, then **allocated** to what the tenant owes (rent, fees, deposit) in the order the settings say |
| Partial or extra payments | Partial: allocated in priority order, and the rest stays due. Extra: stays as prepaid rent for next month |

### 3.2 Owner is credited

| Item | Design |
| --- | --- |
| When | At allocation, on the same day the payment arrives |
| Split | If a home has co-owners, the rent is split by ownership share to the cent |
| On hold | Until the payment **clears** (setting, default 5 business days for ACH). Held money shows on the owner's interface as "clearing" and cannot be paid out |

### 3.3 Broker takes the cut

| Item | Design |
| --- | --- |
| Percentage fee | Earned **with each rent allocation** (8% of the rent allocated), so the owner is never paid money that is the broker's fee. If the payment is returned, the fee is reversed with it |
| Minimum fee | Month-end true-up: if fees for the month are below $125 and something was collected, the difference is charged. It is capped at what was collected, so the owner never goes negative from a fee |
| Placement, renewal, markup | Earned once per event (new lease, signed renewal, marked-up bill) as the agreement defines |
| Late fees | Charged to the tenant by the Texas rule. The broker's share, if any, is set in the agreement |
| Moving the money | Earned fees sit as "due to operating" inside trust, then move to the operating account by transfer (daily or weekly, a setting). The ledger records both sides, so both accounts reconcile |
| If the owner's balance is too low | The fee is taken up to the available balance; the rest is recorded as owed by the owner and recovered from the next rent. A fee never overdraws an owner |

### 3.4 Owner gets paid

| Item | Design |
| --- | --- |
| When | Payout day (setting; M&G to choose: monthly on the 10th, or twice a month) |
| How much | Available balance − reserve target. Available = balance minus money still clearing, minus bills already approved |
| Who approves | The system prepares the batch automatically on payout day. The bookkeeper reviews; the broker (or an authorised reviewer) approves. **Two different people** |
| Gates the database checks | Previous month reconciled; owner's bank account verified and past its 72-hour wait; no open money exception for that owner; the payout does not overdraw |
| How it is sent | ACH file for the trust bank (first version), or the processor's payouts if it supports paying out of the trust account |
| What the owner sees | Payout amount, date and statement in the Owner interface, plus an email |

### 3.5 Repairs paid from owner funds

| Item | Design |
| --- | --- |
| Within limit | Up to $300 per incident, from available funds: approved without asking |
| Above limit | Owner approves in the Owner interface (photos, quote). Emergency authority is separate and documented |
| Paying | When a bill is approved, the amount is **set aside** from owner funds at once, so it cannot also be paid to the owner. It is then paid to the vendor in a vendor batch |
| Not enough funds | The bill waits. The owner is asked to top up the reserve |

---

## 4. When things go wrong

| Situation | What the system does |
| --- | --- |
| Tenant's ACH payment is **returned** before the owner was paid | Reverse the allocation, the fee and the receipt; release the hold; charge an NSF fee only if the lease allows it; notify tenant and staff. The owner never saw it as available |
| Payment returned **after** the owner was paid | The owner's balance goes negative. A **shortage exception** opens and freezes that owner's payouts. The broker chooses: recover from the next rent, ask the owner to repay, or cover it temporarily from operating as a recorded advance. Every option is in the ledger |
| Repeated returns | After N returns (setting), the tenant must pay by certified funds |
| Owner payout bounces (bank closed) | The money returns to owner funds, the bank account is marked invalid, and the broker contacts the owner |
| Owner changes bank details | New account: callback to the known phone number by a second staff member, then a 72-hour wait. An alert fires if a payout follows a recent change |
| Money arrives with no lease identified | Goes to "suspense"; must be identified before the month can close |
| Two owners on one home | Every credit and charge is split by ownership share to the cent; each owner gets a statement |
| Owner leaves the broker | Final statement; balance and tenant deposits transferred to the successor with a signed receipt |
| Tenant moves out | Deposit itemised with evidence; the refund is paid from the deposit; deductions go to the owner; done by the legal deadline (verify) |

---

## 5. Month-end, step by step (what the broker team does)

1. **Import the trust bank statement.** Most lines match automatically.
2. **Reconcile:** bank balance (adjusted) = trust ledger = total of client ledgers. A different
   person approves. It cannot be approved with a difference.
3. **Minimum-fee true-up** posts and fees move to operating.
4. **Statements** are issued automatically to owners after the reconciliation is approved.
5. **Close the month.**

The system shows each step's status on the Broker home screen and creates a tracked deadline for
each.

---

## 6. What each interface shows about money

| Broker | Owner | Tenant |
| --- | --- | --- |
| Today's payments and what is clearing | Balance, clearing, reserve, next payout estimate | Amount due and due date |
| Exceptions (returns, shortages, suspense) | Statements with invoices | Pay now, autopay on or off |
| Payout batch to prepare or approve | Payout history | Receipts and payment history |
| Reconciliation status and report | Approvals waiting (repairs above limit) | Returned-payment notices |
| Fees earned and transferred | Year-end summary and 1099 | Deposit held, and at move-out its itemisation |

---

## 7. Requirements for the payment processor (decision PD3)

The processor must:
- take ACH debits from tenants with instant bank verification and a recorded authorisation;
- settle the **gross** amount into the broker's trust account;
- bill its own fees to the operating account;
- support two destination accounts per merchant (trust and operating), or one merchant per account;
- send returns and settlements by signed webhooks, with return codes;
- offer a sandbox;
- ideally, pay out from the trust account by ACH (otherwise we generate an ACH file for the bank);
- for cards (optional): convenience fees where allowed, and fees still billed outside trust.

Vendor selection is task PF-00 in the build pack. Candidates are evaluated against this list
before any code depends on one.
