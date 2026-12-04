# Reference cases (C1)

Whole booking quotes through settings, country packs, preset rules and the rate engine. Each one is an
automated test (`packages/verticals/cars/src/domain/reference-cases.test.ts`). Prices are the researched
preset defaults, not a real operator's rates: once the pilot operator shares 50–100 past bookings, those
become golden cases priced to the minor unit (plan section 15).

UAE prices include 5% VAT. Times are Dubai wall time.

| # | Booking | Expected |
| --- | --- | --- |
| R1 | Dubai resident, 30, Economy, 3 days, branch pickup (Dubai standard) | Allowed. Emirates ID and UAE licence due by hand-over. AED 297.00. Deposit AED 1,000 (from class Economy). |
| R2 | Visitor with an Indian licence, 28, Mid-size SUV, 5 days | Allowed. IDP, passport and visa due by hand-over. 5 × 199 = AED 995.00 (cheaper than the week). |
| R3 | Visitor with a UK licence, 40, Economy, 2 days | No document requirement from the visitor rule. AED 198.00. |
| R4 | Resident, 23, Economy, 3 days | Young driver AED 30/day: 297 + 90 = AED 387.00. |
| R5 | Resident, 22, Premium (class minimum 23) | Denied: below the class minimum age. |
| R6 | Dubai luxury: resident, 24, Range Rover Sport, 2 days, at Confirm | Needs manager approval (under 25 in a luxury car). Deposit AED 5,000. Booked as the specific vehicle. AED 2,998.00. |
| R7 | Two drivers, Economy, 3 days | Additional driver AED 25/day: AED 372.00. With two young drivers (23 and 22): 297 + 2 × 90 + 75 = AED 552.00. |
| R8 | Monthly UAE: Economy 31 days, branch deposit override AED 2,000, branch deposit hold 45 days | 1 month + 1 day = 1,499 + 99 = AED 1,598.00. 4,650 km included (4,500 + 150). Deposit AED 2,000 "from branch Dubai Marina". Hold days clamped to the UAE cap of 30 (looser than the law). Policy snapshot hash is stable. |

## Golden quotes

`pricing.golden.test.ts` has 41 more: the best-price ladder for 1–60 days (AED), grace and late hours,
extras without grace, caps, discounts, VAT inclusive and exclusive, non-taxable pass-throughs, monthly
distance, excess km, and OMR 3-decimal cases (Muscat), each with its arithmetic written next to it.
