# Rent Hatch GTM plan: SEO and content review (Harris, 25 Nov 2026)

Scope: review only. No code, deploy or account changes. Evidence: live fetches of renthatch.org (home, /events, /pricing, robots.txt, sitemap), the code in apps/site, and two web searches. The fetch tool returns rendered text, not raw HTML, so head tags were verified from code, not from the live response. Volume and difficulty figures are my estimates, not tool data (no Ahrefs, Semrush or Search Console access). PageSpeed Insights was not run (no browser session).

## Verdict: feasible with changes

Writing and publishing 3 comparison pages by 31 Dec and 8 by 5 Mar is easy. Ranking for them by 4 Jan is not realistic: a new domain with no backlinks needs 3-6 months for non-branded terms. Plan SEO as a Q2 2027 channel plus a conversion asset for ad and email traffic. Do not count on it for January trials.

## 1. Technical and on-page audit (ranked by impact)

1. **/pricing is a 404 and there is no pricing page.** There is no pricing route in src/pages. Pricing is only a #pricing section on /events showing one line ("from $20, unlimited users and locations"), no tiers. src/data/plans.ts says tiers are deliberately unpublished and shared on a demo call. So the plan's "pricing page that loads" is a new page plus a business decision to publish tiers, not a bug fix. Every competitor has a crawlable pricing page.
2. **The homepage is a chooser, not a landing page.** Live H1 is "What do you rent out?", with no keyword. public/.htaccess also 307-redirects return visitors from / to /events or /cars by cookie. That is unstable for crawling, canonical signals and ad attribution. Make /events (or / itself) the keyword-targeted landing page and drop or narrow the redirect.
3. **Positioning drift and live/repo mismatch.** Live site has a banner "Rent Hatch is becoming Agents as a Service", an /agents page and an AaaS section. Repo apps/site has no /agents page, so the deployed build differs from the code I read. The site targets "event and equipment rental software". The plan's niche (US inflatable and party rental) appears only in two blog posts, never in titles, H1s or the home copy.
4. **Almost no indexable content.** Sitemap has 23 URLs: 2 blog posts, no comparison pages, no pricing page, no help articles (help index only), /customers correctly excluded. The repo has 8 blog posts, but 6 are about 40 words (stubs), and the 2 published are about 220 words. Posts need 1,200+ words to compete.
5. **Trust and E-E-A-T signals missing.** Live page shows no phone, email, address, testimonials or named people. Footer is only "© 2026 Rent Hatch". Contact goes via /demo.
6. **Structured data.** Organization on every page (add sameAs, contactPoint). SoftwareApplication on /events with an AggregateOffer that has only lowPrice (no highPrice or offerCount); replace with one Offer per published plan. FAQPage on /events is valid, but Google shows FAQ rich results only for a few authoritative sites, so don't expect SERP gains; it still helps answer-engine extraction. Article on posts present. BreadcrumbList and VideoObject missing. Do not add Review or AggregateRating for Rent Hatch on its own pages (self-serving review rules; fake ratings are a manual-action and FTC risk). Link to Capterra/G2/Trustpilot ratings as text instead.
7. **Indexing.** robots.txt (Allow /, Disallow /api/, sitemap link) and sitemap-index to sitemap-0.xml are correct. A `site:renthatch.org` web search returned nothing from the domain, which is not conclusive (not Google itself). Verify in Search Console.
8. **Canonical and OG.** Self-referencing canonicals, no trailing slash, per-page generated og:image 1200x630, twitter:card large. Gaps: no og:image:alt, og:type is "website" on articles, no twitter:title/description, no BreadcrumbList.
9. **hreflang.** Not present, not needed. English only, US target. No Arabic content found in code; do not add it.
10. **Speed.** Static Astro with inline CSS, self-hosted fonts via the Astro font API, gzip, 1-year immutable cache on hashed assets. Strong base. Not measured. Check mobile PSI on /, /events and a post, and watch the hero mp4 (7-day cache), the calculator JS and Turnstile.
11. **Internal linking.** Nav and footer fine. Posts have no contextual links to /events or each other; no hub pages. /events/pricing 301s to /events#pricing (a fragment of a page with no tiers).
12. **Render check.** Live /events text showed solution and crew lists repeated, likely mobile/desktop duplicate markup. Confirm in the rendered HTML.

### Change requests for the main session

- src/pages: add a pricing page with real tiers, Offer schema and canonical /pricing; point the .htaccess `events/pricing` redirect at it. Needs the owner's pricing decision first.
- public/.htaccess: remove or restrict the `^$ -> /%2` 307 return-visitor rule.
- src/pages/index.astro, src/pages/events/index.astro: keyword titles and H1 ("bounce house and party rental software").
- src/layouts/Base.astro: BreadcrumbList, og:image:alt, og:type=article for posts, twitter title/description, Organization sameAs and contactPoint.
- src/data/plans.ts: replace AggregateOffer with per-plan Offer.
- Add content collection and routes for comparison pages (/compare/[slug]) and switching guides; confirm /help/[slug] pages are emitted and in the sitemap.
- Confirm which branch is deployed (/agents live, absent from repo).
- Keep the 6 stub posts as drafts until expanded.

## 2. Domain: .org vs renthatch.com / getrenthatch.com

- SEO: Google treats .org like any generic TLD; no ranking penalty. The cost is trust and click-through: US small-business owners read .org as nonprofit, and it shows in every ad display URL and email footer. Also loses type-in traffic that defaults to .com.
- Availability: not checked (no registrar tool). Check renthatch.com first, then getrenthatch.com. Do not use tryrenthatch.com (the plan reserves it for cold email).
- Recommendation: switch to a .com now. The .org has no backlinks, rankings or reviews yet, so migration cost is lowest today and rises weekly.
- Migration cost: buy and add the domain; set PUBLIC_SITE_URL and PUBLIC_APP_URL (canonicals, sitemap and OG derive from them in src/lib/site.ts and astro.config.mjs) and rebuild; 301 every .org URL to the same path on the .com and keep the .org registered; update app origins, cookies, Stripe and email links, SPF/DKIM/DMARC, GA, Pixel; add a new Search Console property and use Change of Address; update any claimed Capterra/G2/Trustpilot profiles. Keep app.renthatch.org redirecting so already-sent quote and pay links work.
- Timing: do it before Meta domain verification and Pixel setup (1-3 Dec), or those are redone.

## 3. Keyword research (estimates)

Volumes are my order-of-magnitude US monthly estimates, not tool data. Validate in Google Keyword Planner (free with the ads account the plan already creates) and Search Console.

| Keyword | Intent | Est. vol/mo | Difficulty | Who ranks (seen in search) |
|---|---|---|---|---|
| inflatableoffice alternative(s) | Switch | 50-150 | Medium | Capterra, Software Advice alternatives pages |
| inflatableoffice pricing | Brand | 100-300 | Owned by vendor | Capterra, vendor |
| inflatableoffice vs booqable / vs bounce rental solutions | Compare | 20-80 each | Medium | Capterra, Software Advice, SourceForge |
| bounce house rental software | Commercial | 300-800 | Medium-High | InflatableOffice, Bounce Rental Solutions, roundups (Guideflow) |
| bounce house booking software | Commercial | 100-300 | Medium | same |
| party rental software | Commercial | 500-1,500 | High | ERS, Goodshuffle, Booqable, TapGoods |
| event rental software | Commercial | 800-2,000 | High | Goodshuffle, Booqable, Capterra |
| best bounce house software 2027 | Roundup | 50-150 | Medium | Guideflow, review sites |
| party rental software pricing | Pricing | 50-200 | Medium | Capterra, vendors |
| how to start a bounce house business | Top of funnel | 2,000-6,000 | High | blogs, YouTube |
| how much to charge for bounce house rental | Informational | 1,000-3,000 | Medium | blogs, forums |
| bounce house rental contract / waiver template | Informational | 500-1,500 | Medium | template sites |
| bounce house rain policy | Informational | 100-300 | Low | few good pages |
| bounce house delivery fee pricing | Informational | 100-400 | Low | few good pages |
| ERS alternative | Switch | 20-60 | Low | few |

Pattern seen: listing sites (Capterra, Software Advice, GetApp, SourceForge) outrank vendors for "alternative" and "vs" queries, so a vendor page is competing against them and against real reviews. Competitor names own their brand terms. I did not open competitor sites for page-level ranking analysis, and I did not research Goodshuffle, TapGoods or Reservety rankings beyond the above, so a proper Ahrefs or Semrush pass is still needed. Price data conflicts across sources: search results showed InflatableOffice at $85 starting (Software Advice, GetApp) and an Elite plan at $255 (Capterra), while the plan says $39 start and $264 top. Re-check at the vendor before publishing any comparison.

Best targets for a new domain in the first 6 months: low-competition operational long-tail (rain policy, delivery and travel fees, overtime, deposits, contracts, double booking) plus "alternative" terms for the smaller competitors. Head terms are a 12-month goal.

## 4. Is the plan's SEO feasible, and what is missing

- **3 pages by 31 Dec, 8 by 5 Mar:** feasible to publish and index (days with a sitemap and Search Console). Page-1 ranking for "inflatableoffice alternative" in January is unlikely. Value in January is conversion: a prospect who sees an ad or email and Googles "Rent Hatch vs X" lands on an answer. Move the pages up to December week 2, since Nov-Feb is switching season.
- **Comparison page rules:** only comparisons you can cite from the competitor's public pages with a "last checked" date; no unsourced ratings; check trademark use of logos; factual tone.
- **Missing: listing sites as an SEO asset.** Capterra, GetApp and Software Advice (one Gartner Digital Markets profile), G2 and SourceForge rank above vendors for "[competitor] alternatives". A free claimed profile with screenshots and a link is the cheapest backlink and the only way onto those pages. The plan treats them only as a review channel. Claim all in week 1.
- **Missing: backlinks.** No plan. Honest options: listing profiles, podcast guest pages, ARA and state rental association directories, Stripe partner directory, a linkable free tool (calculator, contract template), founding members linking from their sites, guest posts on party rental coaching blogs, launch directories. No bought links.
- **Missing: free tools.** The site already has a revenue leak calculator and a price demo. Make a standalone indexable pricing calculator page.
- **Google Business Profile:** low relevance for a SaaS. It needs a real staffed location; a virtual office risks suspension. Skip unless there is a real US address. Use Bing Places and the review sites instead.
- **Review schema:** see section 1, item 6. No self-review markup.
- **YouTube:** in the plan for Dec week 2 and worth it. Owners search YouTube for pricing and software demos. Pair each video with a page, embed it with VideoObject, put the keyword in the title, and link the site in the first description line.
- **Missing: Search Console and Bing Webmaster** verified on day 1, a UTM convention shared with ads, and help-center SEO (8 help articles in the repo; confirm they are indexable).
- **Missing: alternative pages** for Goodshuffle, TapGoods, Bounce Rental Solutions, InflateMate.
- **Landing rule:** link ads and cold emails to the specific comparison or switching page, never the chooser homepage.

## 5. First 10 pages to publish

Rules: original text, posts 1,200+ words (comparison pages 800+ with a table), one H1, FAQ block, CTA to trial or demo, internal links to /events and pricing, named author with photo, last-updated date, competitor facts sourced and dated.

| # | Page | Target keyword | Intent | Outline |
|---|---|---|---|---|
| 1 | /pricing | rent hatch pricing; bounce house software pricing | Evaluate, convert | Plans or flat model, what is included (unlimited users and locations, crew portal), what costs extra (Stripe fees), month-to-month, trial, migration offer, FAQ, 40-unit cost example vs per-item pricing |
| 2 | /compare/inflatableoffice-alternative | inflatableoffice alternative | Switch | Who should switch and who should not, feature table, cost for 10/40/100 items with add-ons (dated, cited), migration steps, FAQ, free migration CTA |
| 3 | Bounce house rental software landing (rework /events) | bounce house rental software | Commercial | What it should do, buyer checklist, feature walkthrough with screenshots, pricing, FAQ |
| 4 | /compare/event-rental-systems-alternative | ERS alternative, ERS vs Rent Hatch | Switch | Hosting and website lock-in, support hours, pricing, migration, FAQ |
| 5 | /blog/bounce-house-rain-policy | bounce house rain policy | Informational, low competition | Sample policy text, rain check vs refund, deposits, how software automates it, FAQ (expand the rain-checks stub) |
| 6 | /compare/booqable-alternative-party-rental | booqable alternative party rental | Switch | Generic vs vertical fit, user caps and add-ons, pricing, FAQ |
| 7 | /blog/bounce-house-delivery-fee-and-overtime-pricing | bounce house delivery fee pricing | Informational | Travel by distance, overtime, surfaces, waivers, worked examples, link to the calculator (expand the overtime stub) |
| 8 | /blog/best-bounce-house-rental-software-2027 | best bounce house software 2027 | Roundup | Honest 6-7 tool roundup with criteria, Rent Hatch disclosed, dated pricing, best-for notes |
| 9 | /switching/from-inflatableoffice | switch from inflatableoffice | Bottom-funnel | Export checklist, import, price check to the cent, go-live day, free migration offer (build on the switching-from-spreadsheets post) |
| 10 | /tools/bounce-house-pricing-calculator plus contract and waiver template | how much to charge for bounce house rental; bounce house rental contract template | Informational, link bait | Calculator (reuse the price demo), sourced benchmark table, template download, CTA |

### December schedule

- **Week 1 (1-7 Dec):** verify Search Console and Bing Webmaster; decide domain and migrate if switching; pricing decision, build #1; claim Capterra/GetApp/Software Advice/G2/SourceForge/Trustpilot with identical descriptions; code fixes (homepage redirect, titles, H1, schema); draft #5 and #7.
- **Week 2 (8-14 Dec):** publish #1, #2, #3; request indexing; first YouTube demo embedded on #3 with VideoObject.
- **Week 3 (15-21 Dec):** publish #4, #5, #9; first listing profile live with a link.
- **Week 4 (22-31 Dec):** publish #6, #7; draft #8 and #10. Publishing during 24 Dec-1 Jan is fine even if promotion pauses. On 31 Dec read Search Console and rewrite titles with CTR under 2%.
- **January:** #8, #10, Goodshuffle and TapGoods pages, expand stubs, start backlink and podcast outreach.
- **By 5 Mar:** 8 comparison and switching pages plus 6-8 guides and 2 tools.

## 6. Risks

- Claims: the franchise name needs written permission; no guaranteed savings; label the 2.0 AI agents as upcoming everywhere and keep /agents from promising unshipped features.
- Competitor claims: every price and rating sourced and dated; the plan's competitor figures differ from aggregator listings.
- Reviews: no schema on own pages, no incentivised or gated reviews.
- Contact: a US phone and support email are needed before ads, for trust and for the CAN-SPAM address requirement.

## 7. Needs the owner

1. Pricing tiers for a /pricing page.
2. Domain decision before 1 Dec.
3. Which branch is deployed (/agents live, not in repo).
4. Search Console, Bing Webmaster and listing-site logins via the owner's own signed-in browser.
5. US phone, support email, founder photo and bio, named testimonials.
6. A PageSpeed Insights mobile run and a Keyword Planner or Ahrefs export to replace my volume estimates.
