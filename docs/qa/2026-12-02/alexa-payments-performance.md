# Payments performance QA - Alexa Collins - 2026-12-02
Status: IN PROGRESS (written incrementally). Env: dev server :3020, DB rental_fix.
## Log
- Server :3020 up (GET /login 404 in 25 ms - route path differs; checking).
- Seeding via real services (tsx, outside repo): in demo workspace freedom-fun-demo (customer qa-alexa-cust@example.test, gift cards note 'qa-alexa', payment options labelled 'qa-alexa-*'). All removed at end.
- Seed: 110 qa-alexa orders (sent quotes), 800 gift cards ($50-90). issueGiftCard p50 10 ms p95 15 ms (n=800); createOrder+send_quote p50 131-153 ms.
- Gift card redemption contention (service level, DB direct, 40-conn pool): one $50 card x10 and $60 card x30 parallel redemptions on distinct orders -> exactly balance spent (2 successes, rest "no balance left"), rows sum == card delta. 20 parallel same card/same order -> 1 success, 19 clean refusals. 25 distinct cards on one order -> paid == total, no overpay. Crossing 2 cards x 2 orders x20 -> 20/20 ok, no deadlock. No 5xx-class errors anywhere.
- Redemption latency: serial p50 202 ms (p95 815); 30 parallel distinct cards+orders: p50 3484 ms, wall 3572 ms (=> ~8.4 redemptions/s, only ~1.7x faster than serial). 40 parallel: wall 2570 ms.
- Machine CPU was 100% (3 other QA agents; node procs 29) during page timing: page numbers below are skewed upward.
- Created throwaway payment_accounts row (stripe, test, AUS location) in demo tenant with own webhook token/secret for valid-signature tests (id in scratchpad acct2.json); deleted at end.
