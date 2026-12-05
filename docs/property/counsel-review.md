# Rent Hatch property management: items for counsel and the tax adviser

Prepared for: M&G's Texas real estate counsel and tax adviser, before the first live use.

Each item says what the software does today, where a person can change it, and what we need you to confirm. The software marks placeholder legal wording with "[Placeholder wording: have Texas counsel review before use.]" until it is replaced.

## A. For Texas counsel

| # | Topic | What the software does now | Where it is set | Please confirm |
|---|---|---|---|---|
| 1 | Late fees (Tex. Prop. Code 92.019) | No late fee until one is set. Flat amount, charged only after the grace days have fully passed. Capped at a % of the rent billed for that period (default 10%), so a part-month rent bill has a smaller cap. Late fees look back to last month only, so turning them on never bills old months. | Settings → Late fees | The grace period (we enforce at least 2 full days), the cap you are comfortable with for M&G's building sizes, and that a flat fee with this cap is "reasonable" under 92.019. |
| 2 | Late-fee wording in the rent-late email | "Under your lease, a late fee of {late_fee} is charged when rent is still unpaid {grace_days} days after it is due." | Settings → Late fees | The wording, and that it matches M&G's lease forms. |
| 3 | Returned (bounced) payment fee | $30 by default. After 2 returns in 12 months the lease switches to certified funds only (cashier's check or money order). | Settings → Online payments and bounced payments | The $30 amount and the certified-funds rule. |
| 4 | Fee for paying online | Off by default (M&G pays). If set to "tenant pays", a flat and/or % fee is added at checkout and shown before paying. | Settings → Online payments | Whether a tenant may be charged a convenience fee in Texas, and any disclosure needed. |
| 5 | Security deposit refund | Refund (with itemised deductions) is due within 30 days of surrender; approvers are alerted before the deadline. A second person approves each refund. | Settings → Deposits | The 30-day rule (92.103), the forwarding-address condition, and the itemisation format. |
| 6 | Application disclosures | Two placeholder texts every applicant must tick: "Tenant selection criteria" and "Application fee". What each applicant ticked, which version, when and from which IP is kept. | Leasing → Disclosures | Wording that meets Tex. Prop. Code 92.3515 (selection criteria notice before accepting the fee; fee refund when criteria are not given). |
| 7 | Lease disclosures | Four placeholder texts the tenant ticks when signing: Flood disclosure (92.0135), Owner and manager information (92.201), Security devices and smoke alarms, Lead-based paint (pre-1978). | Leasing → Disclosures | Final wording, and anything missing for M&G's properties (e.g. parking/towing rules, HOA). |
| 8 | Screening consent | The applicant ticks: "I authorise the landlord and its screening company to obtain my credit report, rental and eviction history, and criminal background report..." | Fixed text (in code) | Whether this is sufficient consent under FCRA for the chosen screening provider. |
| 9 | Adverse action notice (FCRA 615(a)) | When a decline relied on a screening report, the email names the screening company (name, address, phone), says it did not make the decision, and tells the applicant of the right to a free copy within 60 days and to dispute it. This notice cannot be switched off, a decline is refused if it cannot be queued, and staff cannot withdraw an applicant whose report did not recommend accepting (they must decline with a reason). A "conditional" result (e.g. higher deposit) sends no notice yet. | Fixed text (in code) | The wording, and whether a credit score disclosure (615(a)(2)) is needed when a score was used, and whether approving on conditions needs a notice. |
| 10 | Criminal history use | The screening summary shows criminal history; decisions are made by a person, who must give a reason. | Leasing → Application | Guidance M&G staff should follow (HUD 2016 guidance on criminal records; individualised assessment). |
| 11 | Electronic signatures | Tenant types their full name (must contain their last name on file), ticks each lease disclosure and agrees to sign electronically. A certificate PDF records the document fingerprint, time, IP and disclosures. A real e-sign provider is still to be chosen. | Leasing → New lease | That this meets the Texas UETA for leases, or whether M&G should require the chosen e-sign provider for every lease. |
| 12 | Records kept for 4 years | Trust records and the workspace cannot be deleted while there are trust entries from the last four years. Documents are never deleted, only hidden. | Fixed rule | That four years matches TREC's record-keeping rule for M&G's trust account. |
| 13 | Fair housing | Public listing pages say "We do business in accordance with the Fair Housing Act." Listing text is written by staff. | Leasing → Listings | Any other statement or logo M&G must show. |

## B. For the tax adviser

| # | Topic | What the software does now | Where it is set | Please confirm |
|---|---|---|---|---|
| 1 | 1099-NEC threshold for vendors | $2,000 for payments in 2026 and later; $600 for 2025 and earlier (One Big Beautiful Bill Act change). | Settings → Statements and taxes | The threshold for each year M&G files. |
| 2 | 1099-MISC for owners (rents) | On by default: owners whose collected rents pass the threshold get a 1099-MISC (box 1). | Settings → Statements and taxes | Whether M&G, as the property manager, must file 1099-MISC for owners, and which threshold applies. |
| 3 | TINs | Stored encrypted; only the last four digits show. A full-TIN export for filing is recorded in the audit log. An e-file service is still to be chosen. | Reports → 1099s | The filing method (e-file service or IRS IRIS) and deadlines. |
| 4 | Management fee options | Percent of rent collected, flat per month, flat plus percent, or the greater of a percent and a flat amount, plus an optional monthly minimum. | Each property → Change fee | Nothing tax-specific; listed so the adviser knows how company income is booked (management fee income in operating). |

## C. Still to choose (business decisions, not legal)

- Payment processor, and who pays its fees.
- Screening provider.
- E-sign provider.
- SMS provider.
- 1099 e-file service.
- Pricing for M&G.
