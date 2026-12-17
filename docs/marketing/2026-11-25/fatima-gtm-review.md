# Rent Hatch GTM plan: review from the social / paid / content / lead-handling lens
Reviewer: Fatima. Date: 25 Nov 2026. Review only: no accounts, posts, spend, outreach or code changes.
Evidence: plan transcription, code in apps/site and apps/web (read-only), live fetch of renthatch.org on 25 Nov.
Benchmark note: I did not run live web searches. Benchmark figures are ESTIMATES from my own knowledge of industry ranges. Re-verify against current sources (Meta Ads Library and Meta Business Help, WordStream/Databox benchmarks, FTC Consumer Reviews rule, Trustpilot and Capterra guidelines, Google/Yahoo bulk-sender rules) before committing numbers.

## Verdict: FEASIBLE WITH CHANGES
The strategy (niche down, flat price, proof before spend, warm up before scaling) is right. The proof targets and December timing are too aggressive, several claims need fixing, and the site is not ad-ready today: /pricing returns 404, no Pixel/GA ID is live, /customers is an empty holding page, and the contact page says "Reply within 1 week".

## 1. Feasibility and targets

| Target | Verdict | Why |
|---|---|---|
| 25 founding members by Dec 31 | Not realistic. Plan 8-12, stretch 15 | Cold B2B, no logos or reviews, 3 working weeks, one person, Dec 24-Jan 1 dead. 200 names at the plan's own 3-8% reply rate gives 6-16 replies, perhaps 3-8 demos, 2-5 signups. Reaching 10 needs warm channels (franchise network, personal intros, groups). |
| 10 genuine reviews by Jan 4 | Not realistic. Plan 3-5 | The plan's own rule asks after the first completed event weekend or 14 days active. Members onboarded in late Dec have no event yet (winter). Bursts of reviews on a new profile also get flagged. Use: 3 written testimonials + 3-5 reviews by Jan 4, 10 by end Jan, 25 by end Mar. |
| 3 testimonials live by Dec 21 | Feasible only if the franchise client and 2 early users agree. Ask in week 1 | Needs written approval. The story file on the site is still a template (approved:false). |
| 300 FB+IG followers | Feasible, low value | Vanity; do not optimise for it. |
| 150 waitlist/email | Stretch. Plan 60-100 | No lead magnet exists yet. |
| 30 trials by Dec 31 | Not realistic without ads. Plan 10-15 | Founding members are the trials. |
| 40-60 paying by Mar 5 | Not realistic. Plan 12-25, stretch 30 | The plan's own maths needs about 250 trials at 15-25%. With about $3,700 of ads that is about $15 per trial, far below any realistic cost. |
| Trial to paid 15-25% | Optimistic | No-card B2B trials more often convert 10-15% (ESTIMATE). 15-25% only with hands-on onboarding, which is founder-time heavy. |
| CPL $15-40, cost per trial $40-120 | CPL plausible; cost per trial too low | Meta lead cost for US business software is roughly $25-80 (ESTIMATE) and a lead is not a trial. The niche is small and Advantage+ interest suggestions leak into consumers who rent bounce houses. Plan $100-250 per started trial on Meta. Google Search on "inflatable rental software" is the efficient channel (small volume, CPC maybe $4-12, ESTIMATE). |
| $1,200 Jan / $2,500 Feb | Spend is fine as a test; outcome is not | $3,700 buys perhaps 15-40 trials. Treat January as learning budget. Hold February at $1,200-1,500 unless cost per trial is under $120 and 5+ trials reached paid. |
| Optimise for StartTrial at ~30/week | Cannot work | Meta wants about 50 conversions per ad set per week to leave learning. Optimise for Lead first, one ad set, move to StartTrial once 30-50 events exist. |
| Retargeting 30% | Too much | Pools will be a few hundred people in January; frequency would pass 10 in a week. Start at 10-15%. |
| 1% lookalike from 100+ signups | Not before Mar-Apr | Seed will not exist in Feb. |
| Lead reply under 5 min in US hours | Not feasible with team in +5h to +10h | US evenings and weekends (when owners enquire) are the team's night. Use the product's instant auto-reply, a self-serve booking link, and a rota. State "instant auto-reply always, human within the hour in staffed hours". |
| "Weekend support" angle | Contradicted by the site | Contact page promises Monday-Friday 8-6 Central. Do not run the angle until a weekend rota exists. |

Capacity: one founder cannot do outreach, migrations, demos, creative, groups, podcasts, SEO pages and email warm-up in one month. Cut or move to January: podcasts, 2 of 3 comparison pages, extra YouTube, coaching/rev-share.

## 2. Wrong, missing or risky

### Claims versus the product (code and live site)
| Claim | Status |
|---|---|
| Crew portal, GPS, photo proof, en-route texts | Supported (features.ts, events pages: 5-phase checklist, photo proof, Start En Route, GPS only between en route and arrival, 5-minute heads-up text). Texts run through the owner's own Twilio-compatible SMS account, so US A2P 10DLC registration is the owner's job; do not imply it works with no setup. |
| Rain checks | Supported (changelog 26 Oct 2026, help article, blog). "It rained. You kept the money" overstates it: a rain check converts payment to credit for a new date. Reword: "Rain? Move the party, keep the booking." |
| Pricing engine (travel, overtime, surfaces, damage waiver) | Supported on the site. "Damage waiver" is a priced add-on, not a signed waiver document. |
| Instant lead reply | Supported on the site (instant auto-reply, text to team, follow-ups day 1/3/7). |
| 13 automations | Not found anywhere in the site or code. Home page shows 6. Count it and publish the number, or drop it. |
| 32 reports | Site says 32 consistently; spot-check in the app before putting it in an ad. |
| Flat price from $20, unlimited users and locations | The site only shows "from $20"; plans.ts says "No plan tiers are published; detailed pricing is shared on a demo call". The whole positioning is unprovable to a visitor today. |
| Gaps list | Confirmed. Website booking widget, QuickBooks, Xero, Google Calendar, Zapier, API/webhooks are marked "Coming" (integrations.ts, features.ts). Contracts are e-signed on the quote link, so "digital waivers" is only partly a gap (no separate waiver template). Route planning is absent. Do not claim any as live; only quote roadmap dates the dev team commits to. |
| Built inside a multi-location franchise | Needs written permission; no approved story exists. |
| Founding price for first 100 customers | Only if true; write down price and cap and honour them. |

### Meta and ad policy
- Avoid second-person negative framing about the viewer's finances ("your bill is too high"); describe situations, not the person.
- No results or savings claims we cannot back ("stop double bookings", "$X saved"). Use "built to refuse double bookings", backed by the demo.
- Competitor names in ad copy invite review friction and stale-price risk. Keep comparisons on dated, sourced landing pages.
- New Page and business, 0 history: expect extra review. Warm-up plan is sound; boost only posts worth retargeting from.
- Advantage+ interest suggestions pull in consumers. Qualify on the landing page ("how many units?") and use exclusions.
- Business verification needs a legal name and address; COMPANY.legalName and address are empty in company.ts today.

### Pixel / CAPI (checked)
- Site code has a consent-gated Meta Pixel and Google tag (apps/site/src/scripts/track.ts). The live /events page loads neither (0 matches), so production IDs are not set and nothing is tracked.
- No Conversions API exists in apps or packages.
- The pixel loads only after cookie consent, so some visitors are lost; server-side events are needed.
- StartTrial fires on the button click on the marketing site, but sign-up happens on app.renthatch.org. That counts clicks, not trials. Fire StartTrial/CompleteRegistration after registration, with a shared event_id for browser and server dedupe.
- Verify the domain on the root domain, and rank StartTrial first in Aggregated Event Measurement.

### Email and CAN-SPAM
- CAN-SPAM needs a real postal address in every message, honest sender and subject, ad identification, and opt-outs honoured within 10 business days. The site has no address, so cold email is not compliant yet.
- Gmail/Yahoo sender rules: SPF, DKIM, DMARC, one-click unsubscribe, spam rate under 0.3% (aim 0.1%).
- A new cold domain bought Dec 1 and warmed 2-4 weeks first sends around Dec 20-Jan 5, the dead period. Realistic first cold sends: Jan 5-12. Use warm routes in December.
- Scraping Google Maps conflicts with its terms; research manually or use a licensed data source. Prefer business-domain addresses; Gmail addresses have higher complaint rates.
- No cold SMS (TCPA and carrier rules).

### Facebook groups and outreach
- Most owner groups ban promotion. Follow each group's rules, at most one post per group every 3 days, disclose affiliation in every comment and DM, no unsolicited bulk. Use the founder's genuine profile, not a borrowed or aged persona.
- 20 cold Facebook DMs a day risks a restriction on the founder's personal profile, which also administers the Business Portfolio. Cap at about 5 a day to people who engaged; do cold outreach by email/LinkedIn after warm-up.

### Reviews (FTC, Trustpilot, Capterra, G2)
- FTC rule on consumer reviews (effective Oct 2024): no fake or bought reviews, no suppression, disclose material connections, no review gating. Invite every active user the same way; never screen for happy customers.
- Founding members get free migration and a locked price: a material connection. Keep the ask separate from the deal (the plan does), never condition the price on a review, disclose where the platform allows.
- Trustpilot: no selective invitations, no incentives, staff/family reviews removed. Capterra/G2: use their own collection links; affiliated reviewers (the franchise team) may be rejected, so use them as testimonials, not platform reviews.
- No star rating or AggregateRating markup until real.

### Other gaps
- No lead-handling spec. Use the product's lead pipeline as CRM (New, Contacted, Demo, Trial, Paid, Lost), with source and UTM, day 1/3/7 follow-ups, weekly pipeline numbers.
- No UTM convention: utm_source / medium / campaign, stored on signup.
- Paid traffic must land on /events, not the vertical chooser (cars would confuse the message).
- .org reads nonprofit. Decide .org vs .com before Pixel, verification and SEO; switching later resets all three.
- AI agents (2.0) are early-access only; no dates, no "live" wording.

## 3. Product and website changes before ads (highest impact first)
1. Pricing page: /pricing is 404 today. Publish real plans, what is included, unlimited users/locations, trial terms.
2. Tracking: set Pixel, GA4 and Ads IDs in production; fire StartTrial/CompleteRegistration after registration in the app; add Conversions API with dedupe; save UTM, fbclid, gclid on the signup/lead.
3. Social proof: 3 approved stories (/customers is empty and noindex) plus one case study with permission; fill the story template.
4. Trust details: US phone, postal address, legal name, "reply within 1 business day" (not 1 week), founder photo and story on /about.
5. Fast demo path: self-serve booking link on /demo and in every auto-reply.
6. Switching content: switch-from page and one dated, sourced comparison page; free-migration offer wording.
7. Roadmap honesty: FAQ line on what is not yet there (booking widget, QuickBooks, route planning). The own-site booking widget is the gap owners will ask about most.
8. Claims audit: prove or drop "13 automations"; confirm 32 reports and unlimited users/locations; reword the rain concept.
9. Ad landing page: /events with a trial button and a short qualifying form; reuse the fee-leak calculator on the home page as the lead magnet.
10. Domain decision (.org vs .com).
11. SMS readiness guide (A2P 10DLC) so the first trials are not blocked on the en-route texts.

## 4. Recommended changes to the plan
1. Reset targets. Dec 31: 10 founding members (stretch 15), 3 approved testimonials, 3-5 reviews, 60-100 waitlist, 10-15 trials. Mar 5: 12-25 paying (stretch 30), 80-120 trials.
2. Make ad start gate-based, not date-based: pricing page, verified tracking, 3 testimonials, US contact details, case study. Keep Jan 4 as a soft start for Google Search only ($10-15/day); Meta when gates are green (likely Jan 11-18).
3. Meta in January: one prospecting campaign, Lead objective, 1-2 ad sets, 3-4 creatives, $25-30/day until 50 events; retargeting 10-15%. Do not go above $40/day before 5 paying customers.
4. Google Search first: "inflatable rental software", "bounce house rental software", "InflatableOffice alternative", "party rental software pricing"; negatives for consumer terms.
5. December outreach through warm routes; cold email after warm-up in January.
6. Reviews: 10 by end Jan, 25 by end Mar; invite all active users equally.
7. Staffed-hours rule; remove the weekend-support angle until a rota exists.
8. Creative order: "Saturday at 7am" founder video; en-route text screen recording; fee-leak calculator; rain check walkthrough (reworded); approved founding-member testimonial. Real app recordings only, no invented numbers.
9. Kill rule: pause an ad at $50-75 spend with no lead; at most 3 changes per Monday review; owner approves every budget change in writing.

## 5. December plan for my side
Nothing starts without approval; spend, posting and account creation each need the owner's yes.

Week 1 (Dec 1-7) Foundation
- Owner decisions: domain, legal name and address, US phone, second admin.
- Meta setup checklist (portfolio, Page, IG, ad account, domain verification, events with StartTrial first, 2-step, recovery codes location).
- Tracking spec and website fix list to the main session.
- Draft 8 posts, 3 reel scripts, founder story; show the first batch for approval.
- Claim Capterra, GetApp, G2, Trustpilot profiles (no review requests yet).
- Build the 200-name list manually, tagged by warmth.

Week 2 (Dec 8-14) Content and warm outreach
- Post approved content: 4 feed + 3 reels a week.
- Join groups, read rules, contribute a week before any mention.
- Warm intros via the franchise network and founder contacts; log in the lead pipeline.
- Record the 3-minute demo and clips; send buyer questions to Harris.
- Cold domain DNS and warm-up start, if approved.

Week 3 (Dec 15-21) Proof
- Founding-member onboarding calls; testimonial asks with written approval; draft case study.
- At most 1-2 boosts at $5/day (owner approval) to seed a retargeting pool.
- Creative in 1080x1350, 1080x1080 and 1080x1920.
- Draft one comparison page with sources and a date stamp.

Week 4 (Dec 22-31) Ready
- Finish 10 creatives, lead magnet, nurture copy, Google Search structure and keywords.
- Verify tracking end to end with test events; confirm pricing and testimonials live.
- Go/no-go checklist and a campaign table (name, audience, daily budget, dates) for the owner's yes.
- December report in KPI format.

## Pre-launch gate (all green before the first ad dollar)
- Pricing page live and accurate
- Pixel and CAPI verified in Events Manager; UTMs saved on signup
- 3 approved testimonials
- US phone and address on the contact page
- "13 automations" and unlimited claims verified or removed
- Weekend support claim removed or staffed
- Business verification done
- Owner's written yes for each campaign, budget and dates
