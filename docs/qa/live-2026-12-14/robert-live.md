# Dr Robert: live QA, 15 Dec 2026 (first-time users, copy, accessibility, product judgement)

Status: PARTIAL. All no-sign-up work is done. Everything that needs an emailed code (journeys E1, P1, T1 and any signed-in screen) is BLOCKED: the Gmail connector still shows muhammad.hanzla@fams.com (checked 15 Dec; most recent mail is a fams.com Jira mail). No sign-up was attempted, so the ledger `live-qa-signups.txt` was not created and no slot was used.

## Created on live (for cleanup)
Workspaces: none. Users: none. Mail sent: none. Forms submitted: none. Only anonymous GET requests and page views were made. Local only: Chrome temp profiles `rbprof-*` under the Windows Temp folder and tooling in the scratchpad `t` folder (nothing to clean on live).

## Method
puppeteer-core with Chrome headless, fresh temp profile per run, 1440x900 and 390x844 (touch, 2x), axe-core 4.x (wcag2a, 2aa, 21a, 21aa, 22aa, animations frozen, so contrast hits are real), 33 site URLs plus 13 app URLs, each at both sizes. Screenshots in `shots/` (names `site-*`, `app-*`, `robert-*`). Raw crawl data is in the scratchpad (site-out.json, app-out.json).

## SCOPE section 5 tick list
- [ ] Journey E1 (event owner, sign-up through first payment): **BLOCKED: untested.** Needs the emailed code; Gmail shows fams.com. Done so far: site home, /events, /pricing, "Start free trial" lands on app.renthatch.org/register (see RL-01).
- [ ] Journey P1 (property manager): **BLOCKED: untested** (same reason). Done: /property, /pricing?for=property, property.renthatch.org sign-in and register pages (RL-04, RL-07).
- [x] Journey C1 (car owner, signed out only, as the owner decided): done. Site is consistent: neutral home card "Coming soon", /cars "COMING SOON ... Get notified" form, /pricing?for=cars "Car rental pricing arrives with car rental", quiz option tagged SOON, footer "Car rental · coming soon". No site button leads to a car sign-up (links from /cars go only to sign-in, terms, privacy). Conflict: app.renthatch.org/register still offers "Cars & vehicles" (RL-01) and ?vertical=cars shows the Gulf hero (RL-02). Whether a car business can be started by accident: the choice is required and nothing is preselected (verified: both radios `required`, unchecked), so not by default; yes on purpose, by one click.
- [ ] Journey T1 (tenant, applicant, owner, vendor, customer links from mail): **BLOCKED: untested** (needs mail and a workspace). Only the 404 states were seen: /book/<unknown> titled "Book a car" (RL-05), /rentals/<unknown> "This link does not work" (clear).
- [x] Wrong-market sweep (public pages and auth pages): done, string list and URLs in section "Wrong-market and wrong-product sweeps". Not done (BLOCKED): onboarding, print documents (F-10), emails, property country list, Texas wording.
- [x] Wrong-product sweep for public entry routes: done. Signed-in routes ("Create another workspace") BLOCKED.
- [~] Copy and consistency: pricing, plan names, trial claim, integrations checked; app behaviour behind each claim BLOCKED (see claims table: marked "not verified").
- [~] Accessibility: site and auth pages done with axe plus keyboard and target measurements; workspace and portal screens BLOCKED.
- [x] Phone 390x844: no horizontal overflow on any of the 46 URLs (scrollWidth = clientWidth on all).
- [x] Market judgement: below, with sources.
- [~] F-items: F-01 PRESENT, F-10 CANNOT TEST, F-11 CANNOT TEST, F-12 PRESENT (partly), F-13 CANNOT TEST, F-15 see a11y, F-16 PRESENT on auth pages, F-55 PRESENT, F-18, F-20, F-29, F-30, F-33, F-34, F-51, F-59, F-60, F-08 CANNOT TEST (need workspace). F-08 (no self-serve property sign-up) is FIXED in the sense that property.renthatch.org/register exists.

## Findings (all HIGH wrong-product and wrong-market items kept as HIGH per rule 8)

| ID | Sev | URL | What | Evidence |
|---|---|---|---|---|
| RL-01 | HIGH | https://app.renthatch.org/register (and `?vertical=events`) | Sign-up offers "Cars & vehicles - Car hire, fleets, deposits" as an equal choice to "Event & equipment" while the site says car rental is coming soon. A visitor can start a car business (the exact Trilogiks incident path). The two product choices look the same; the property choice is a text link marked "early access". Choice is required and nothing is preselected (good). | `shots/robert-events-register-phone-full.png`; DOM: radios `rents=events`/`rents=cars`, `required`, unchecked |
| RL-02 | HIGH | https://app.renthatch.org/register?vertical=cars | Gulf market in a US product: "Run your car rental business in one place... Built for the UAE, Qatar and Oman", "This week · Dubai Marina", "AED 18,450 booked", Nissan Sunny/Camry/Patrol with Dubai-style plates "D 48213", Arabic toggle. Same page the owner told us to avoid creating a car business from, so the hero alone is the finding. | `shots/robert-cars-register-phone-full.png`, `shots/app-desk-app_renthatch_org_register_vertical_cars.png` |
| RL-03 | HIGH | https://renthatch.org/pricing?for=events (and /events "Prices in USD, per month") | Yearly costs MORE than monthly. Default (Yearly) shows Start $50 / Grow $100 / Scale $200 / Custom from $400 "billed yearly". Clicking Monthly shows $35 / $87 / $187 / $349 "billed monthly". Same numbers in https://app.renthatch.org/api/public/site-pricing (`y.pay` 50, `m.pay` 35). The page says "Pay yearly and pay less" and badges "Save up to 20%". Yearly is 43% dearer on Start, 15% on Grow, 7% on Scale. Looks like the two columns are swapped. A prospect who toggles sees the price drop, a trust-breaking error on the page that the 4 Jan ads will land on. Estimate widget also uses the dearer yearly numbers ($109/mo). | Measured in browser: Y `$50 / month billed yearly`, M `$35 / month billed monthly`; `shots/robert-pricing-monthly-desk.png` |
| RL-04 | HIGH | https://app.renthatch.org/book/<any unknown slug> | Wrong product on the events app: the 404 document title is "Book a car · Rent Hatch" (page body says "Page not found"). Shown in the tab and in search/share. Rule 8 says HIGH. Fix: neutral title. | `curl -s .../book/qa-x`, `<title>` in metadata; browser title "Book a car · Rent Hatch" |
| RL-05 | HIGH | https://property.renthatch.org/terms and /privacy (also https://renthatch.org/legal/terms and /legal/privacy which redirect to app.renthatch.org/terms and /privacy) | Property app legal pages are the shared events/cars document: Terms "crew and vehicle operations" (x2 mentions of vehicle); Privacy "Identity documents (car rental): ... driver licenses, passports". Terms governed by the State of Wyoming (a Texas manager's tenants may ask why). The site's own "Terms/Privacy" footer links for the property front therefore show car wording. F-12 PRESENT (partly: no UAE words, but car wording remains). | Text of the pages, `app-desk-property_renthatch_org_terms.png` |
| RL-06 | Medium | https://renthatch.org/property, /pricing?for=property vs https://property.renthatch.org/register | Property is described on the site as "early access": waitlist form, "We'll book a short call... and send your invite", pricing "Early-access price, set on a call", no number. But property.renthatch.org/register is open to anyone: "Start your free trial. 30 days free. No card needed." and the events register links to it as "Property management → early access". Two different stories; a stranger can self-serve into a product the site says is invite-only, and gets no price. Decide: open sign-up or invite-only, and make site, pricing and register say the same. Also no price means the first property manager cannot judge cost before a call. | page texts above |
| RL-07 | Medium | all four auth pages (app and property sign-in, register) | Arabic toggle button "العربية" on every US auth page; sign-in hero "Saturday · Austin" is fine but the toggle is a wrong-market element for a US workspace product (policy rule 5). Record as owner decision; counted under the wrong-market sweep. | `app-*` shots; keyboard tab list ends with "العربية" |
| RL-08 | Medium | https://renthatch.org/demo | Broken video: `https://renthatch.org/video/property-tour.mp4` returns 404; console error on desktop and phone. | crawl errs list |
| RL-09 | Medium | https://www.renthatch.org | `https://www.renthatch.org` fails with a certificate error (`SEC_E_WRONG_PRINCIPAL`); http://www redirects to https://www so a visitor typing www gets a browser warning. Apex http redirects fine. | `curl -sS https://www.renthatch.org` |
| RL-10 | Medium | https://renthatch.org/features, /integrations, /changelog, /events/features, /security | Technical words an owner is told to understand: "Your own SMTP: Gmail, Microsoft 365, Zoho or any mail server", "Any SMTP server: Mailgun, SendGrid", "API & webhooks", "API keys encrypted at rest". Marketing copy, so Medium, but the product rule is plain language and SMTP is presented as the standard way to send quotes. | page text |
| RL-11 | Medium | https://renthatch.org/ , /cars , /features | British spellings on a US site: "Licence checks before the keys go out" (home), "Licence verified", "licences" (/cars), "Colour, logo variants" (/features). About says "US, UK and Gulf" (history, Low). | page text |
| RL-12 | Medium | https://renthatch.org/integrations | Claims status inconsistent with other pages: lists Stripe, Gmail, Microsoft 365, Zoho, SMTP, SMS, Mapbox as "Live" for "Events & cars" although cars is coming soon; QuickBooks "soon" while the product handover says a QuickBooks connection exists (understated), property integrations (Plaid, Stripe for rent) absent, and Zelle/Venmo/Cash App manual payments (the stated differentiator) not mentioned anywhere on the site. | page text |
| RL-13 | Medium | app and property register and sign-in | Skip link is NOT the first Tab stop (F-55 PRESENT): Tab order is form first, "Skip to content" is the 11th stop, after Terms and Privacy links. On load the focus is placed on the email field (autofocus), so keyboard users start past the business choice ("What do you rent out?") on app /register. | `kb.mjs` tab list |
| RL-14 | Medium | register pages (phone) | Touch targets under 44px: "Terms" 40x36, "Privacy Policy" 91x36, "Sign in" 49x38 (below 44, above the 24 AA floor), terms checkbox 18x18, "Skip to content" 32x16. F-16 PRESENT on auth. | puppeteer measure at 390x844 |
| RL-15 | Medium | https://renthatch.org/ on first visit vs return visit | A returning-visitor redirect: in my profile, after viewing /pricing?for=property the later request for `/` ended at /property (observed on the phone run). Presumably the `rh_vertical` cookie. A visitor who only looked at the property pricing is then locked into property and loses the neutral first view. Needs confirming by Anna in the menu/cookie item (3.1). First visit itself is neutral and shows three cards: good. | crawl: phone `/` -> `https://renthatch.org/property` |
| RL-16 | Low | https://renthatch.org/events/features (29-31 cards) | Contrast 1.03:1 on "Setup Agent"/"Analyst Agent" labels (#0b0d12 on #07080b). Possibly invisible text on dark cards. | axe color-contrast, 6 nodes |
| RL-17 | Low | https://renthatch.org/events (#pricing) | "Prices in USD, per month..." 2.95:1 (#8a93a3 on #fafaf6, 13.5px). Same grey token family as the old `fg-3` defect (F-15 pattern recurs on the site). | axe |
| RL-18 | Low | https://renthatch.org/features | Counts "77", "29" 3.46:1 (#868a91 on white, 12px). | axe |
| RL-19 | Low | https://renthatch.org/pricing?for=events | Add-on table headers "Add-on / Yearly / Monthly" 4.46:1 (needs 4.5). | axe |
| RL-20 | Low | https://renthatch.org/demo (phone) | "5 min" agenda label 4.36:1 (#6b7383 on #effbc1). | axe |
| RL-21 | Low | https://renthatch.org/events and / (phone) | Target-size 2.5.8: card flip button partially obscured, 358x16px. | axe target-size |
| RL-22 | Low | https://renthatch.org/security, /events/how-it-works (phone) | Scrollable region (`overflow-x:auto` card) with no focusable content: keyboard users cannot scroll it. | axe scrollable-region-focusable |
| RL-23 | Low | home, /cars, /changelog, /contact, /customers, /demo, /pricing?for=cars (phone) | `label-content-name-mismatch` (2.5.3): accessible name does not start with visible text on one control per page. | axe |
| RL-24 | Low | https://renthatch.org/sitemap | 404 (not linked; sitemap is /sitemap-index.xml, robots.txt points there correctly). Informational. | curl |
| RL-25 | Low | /register, property /register | Honeypot field is rendered in the page text as a visible label "Website" in the DOM; moved off-screen (left -9125px), `tabindex=-1`, `autocomplete=off`: not reachable by keyboard, but screen-reader users in browse mode may hear a stray "Website" field with no explanation. Add `aria-hidden`. | `kb.mjs` honeypot probe |

## What passed (evidence)
- All 33 sitemap URLs and help pages return 200; all 47 distinct internal links on the crawled pages return 200 except the two legal redirects (302 to the app) and /nonexistent (404 with a proper page).
- No horizontal overflow at 390px anywhere. No console errors except the /demo video.
- Both app auth pages and the property register: axe reports zero WCAG 2.2 AA violations (desktop and phone). Focus ring: 2px solid on every control. Password rules shown live ("not yet" ticks). 30 days free claim is on the register page next to the form.
- /register: business choice required, none preselected; terms checkbox present; property link goes to the property app.
- Cars is consistent on the site (see C1).

## Wrong-market and wrong-product sweeps (written list)
Strings searched on every site and app public page: UAE, Qatar, Oman, AED, Dubai, Lahore, Arabic/العربية, VAT, TRN, colour, petrol, Gulf, dirham, Salik, Placeholder, counsel, Test signing, Odoo, SMTP, webhook, API key, "car", "vehicle", "licence".
| URL | Hit | Text |
|---|---|---|
| app /register?vertical=cars | UAE, Qatar, Oman, Dubai, AED, Arabic | see RL-02 |
| app /register, /sign-in, /reset-password; property /register, /sign-in | العربية | toggle (RL-07) |
| app /register (all) | Cars, vehicle | "Cars & vehicles - Car hire, fleets, deposits" (RL-01) |
| app /book/<unknown> | "Book a car" | title (RL-04) |
| app and property /terms | "vehicle operations" | RL-05 |
| app and property /privacy | "Identity documents (car rental)" | RL-05 |
| site /about | Gulf | "rental and ERP systems for businesses in the US, UK and Gulf" (history, Low) |
| site /features | Colour; SMTP; webhook | RL-10, RL-11 |
| site home, /cars | Licence | RL-11 |
| site /integrations, /changelog, /events/features, /security | SMTP, webhook, API key | RL-10 |
| any page | VAT, TRN, petrol, dirham, Salik, Lahore, Placeholder, counsel, Test signing | none found |
Not searched (BLOCKED): onboarding, emails, print documents, property country list (AE/PK), Texas disclosures, workspace screens.

## Site claims vs what the app does
Verified from the public side only. "Not verified" means it needs a signed-in workspace and is BLOCKED, not "true".
| Claim (URL) | Status |
|---|---|
| "30 days free. No card needed." (events and property register, pricing) | Shown on both registers. True or false at the first charge: not verified (BLOCKED). |
| "Free trial, set up with a guided 6-step wizard" (/events) | Not verified |
| "Pay yearly and pay less / Save up to 20%" (/pricing, /events) | FALSE as displayed (RL-03) |
| "Customers sign and pay online... balance charges itself on event day" | Not live on live unless Stripe is connected for the workspace (7 Dec F-18; handover 4 Dec DR-01). Not verified today. |
| Stripe "Live" (/integrations) | Not verified; depends on Connect configuration in production |
| QuickBooks "soon" | Probably understated (app has QuickBooks connection per handover); not verified |
| Cars: "Coming soon" | True on the site; false in the app sign-up (RL-01) |
| Property: "open for early access" | Site says waitlist; app says open free trial (RL-06) |
| "Trust account matched to the bank every month", "Two people before any money leaves", "Only cleared money can be paid out" (/property) | Not verified in app (BLOCKED). Money-safety claims need John's matrix. |
| "Agents (Rent Hatch 2.0)" | Correctly labelled "Coming in 2.0", not live |
| "All 32 reports", "13 automated emails and texts", "8 team roles", "Lead follow-ups day 1, 3, 7" (/pricing) | Not verified |
| Zelle, Venmo, Cash App, cash, check | Not claimed anywhere on the public site (a gap: this is the product's strongest difference, see market) |

## Accessibility summary (WCAG 2.2 AA, public and auth screens)
| Page | Violations (axe) | Notes |
|---|---|---|
| Site, 33 URLs desktop | 5 pages with color-contrast (events 1 node 2.95:1, events/features 6 nodes 1.03:1, features 2 nodes 3.46:1, pricing 5 nodes 4.46:1) | RL-16 to RL-19 |
| Site phone | color-contrast on /demo 4.36:1, target-size on / and /events, scrollable-region-focusable on /security and /events/how-it-works, label-content-name-mismatch on 8 pages | RL-20 to RL-23 |
| App sign-in, register, reset, property sign-in, register, terms, privacy | 0 violations | manual: skip link not first (RL-13), targets (RL-14) |
Not covered: signed-in screens, portals, screen-reader audio, zoom 200 and 400 percent, dark mode of the site, video captions (the only video 404s), reduced-motion toggle behaviour beyond presence ("Pause animations" exists in the footer, 44px high).

## Market and viability (sources; estimates labelled)
Competitor prices change often and third-party sites disagree, so treat every price as an estimate and confirm on the vendor page.
| Product | Segment | Price signal | Source |
|---|---|---|---|
| Booqable | General rental | 14-day trial; plans listed as Start $29 (annual) or $35 monthly, Grow $69 or $87, Scale $149 or $187, Custom $349; unlimited inventory; add-ons Website, Mobile POS, Barcode, Deliveries | https://booqable.com/pricing/ , https://www.capterra.com/p/138689/Booqable/pricing/ , https://pricingsaas.com/companies/booqable |
| InflatableOffice | Bounce-house specific | listings range from about $39 to $264; $85-99 starting; promos of free months mentioned by a reviewer (anecdote) | https://www.capterra.com/p/135628/InflatableOffice/pricing/ , https://www.softwareadvice.com/rental/inflatableoffice-profile/ |
| Bounce Rental Solutions | Bounce-house specific | about $50/month; 4.9/5 from 19 reviews on Capterra | https://www.capterra.com/p/146758/Bounce-Rental-Solutions/ |
| Goodshuffle Pro | Event rental | quote-only, 14-day trial; per-user figures from $39 to $200 across listing sites | https://www.capterra.com/p/167364/Goodshuffle-Pro/pricing/ , https://frontdeskreview.com/software/equipment-rental-software/goodshuffle-pro/ |
| Quipli | Party rental | about $6,000/yr per location (roundup site) | https://www.guideflow.com/blog/bounce-house-software |
| Innago | Property, small landlords | free tier | https://www.capterra.com/p/166893/Innago/ (via https://capterra.com/compare/166893-211768/Innago-vs-DoorLoop) |
| DoorLoop | Property | from $69/month (G2) or about $2.50 per unit (other source) | https://www.g2.com/products/doorloop/pricing , https://www.softwares.com/compare/doorloop-vs-innago |
| Buildium | Property | from $62/month; one estimate: $250/month at 50 units | https://www.capterra.com/compare/47428-166893/Buildium-Property-Management-Software-vs-Innago |

Market size signals: IBISWorld puts US party-supply rental at about 9,849 businesses and $8.5bn revenue in 2025; a lender blog gives 10,000-12,000 businesses and about $6.5bn; bounce houses about $850m (low-quality aggregator, estimate). Sources: https://www.ibisworld.com/united-states/market-research-reports/party-supply-rental-industry/ , https://www.crestmontcapital.com/blog/party-rental-statistics , https://gitnux.org/party-rental-industry-statistics/ . A US serviceable market of a few thousand small operators at $35-$100 a month is a niche business, not a venture-scale one (estimate).

Observations:
- Rent Hatch event pricing ($35/$87/$187/$349 monthly, add-ons Website Builder, Mobile POS, Barcode Scanning, Deliveries) matches Booqable's structure and numbers one for one. A prospect who compares tabs will see a clone priced at the same level, with fewer proof points and no reviews. Differentiate instead of matching.
- Bounce-house-specific tools sit at about $50 (Bounce Rental Solutions) and carry the owner's trust in Facebook groups (reviewer anecdote above). At $50 Start, Rent Hatch is level; at $35 monthly it is cheaper.
- Recommended positioning (estimate-based): "quote, e-sign and get paid with Zelle, Venmo or Cash App, in one link" for US bounce-house and party owners, which no public competitor page above leads with. Today the public site never says it.
- Property: the competitor floor is free (Innago) or $62-$69 (Buildium, DoorLoop). A manager holding other people's money is buying trust and compliance, not features. Not publishing a price is a barrier but fits a pilot.

## Verdicts
- **Events, ready to advertise on 4 Jan 2027? NOT YET.** The money-core is not testable today (BLOCKED), and what I could see has three blockers on the landing path: RL-03 (yearly dearer than monthly under "Pay yearly and pay less"), RL-01 (a Cars option on the sign-up the ads land on, plus the Gulf hero behind `?vertical=cars`) and RL-04 (car title on the events 404). Add: confirm that card payments work or hide the "balance charges itself" promise, and say "Zelle, Venmo, Cash App" on the site. Reassess after E1 and T1 are walked once Gmail is fixed.
- **Property, ready to onboard a first property manager? NOT YET, not testable by me.** Site/app story conflict (RL-06), car wording in the property legal pages (RL-05), Texas placeholder text and country list were not seen. Pilot with the known manager with hands-on help only.
- **Cars "coming soon" consistent? PARTLY.** Site yes in every place I checked; app sign-up no (RL-01, RL-02, RL-04). The notify form exists on /cars and /pricing?for=cars (not submitted: needs a plus-address and Gmail; Anna's item).

## Scorecard (0-5; partial, public side only)
| Area | Score | Note |
|---|---|---|
| First-run clarity (public to sign-up) | 3.5 | Neutral first visit, required choice; hurt by Cars option, pricing error |
| Setup and first value | n/a | BLOCKED |
| Customer pay page desktop/mobile | n/a | BLOCKED |
| Error messages | 3 | 404 pages good; wrong title on one |
| Owner follow-up | n/a | BLOCKED |
| A11y public/auth | 4 | auth clean, site has 4-5 contrast/target issues |
| Wrong-market and product control | 2 | HIGH items open |
| Site claim honesty | 2.5 | price toggle inverted, status mismatch |
| Market fit and pricing | 3 | niche, crowded; differentiation not stated |
Overall (partial): 3.0/5, same as 4 Dec. Do not treat as a pass.

## Cleanup
Nothing created on live. No accounts, no data, no mail, no ledger line. Local temp Chrome profiles (`rbprof-*`) were left in the Temp folder because a bulk delete was blocked by the safety check; harmless, can be deleted by the owner.

## WAITING FOR GMAIL
Remaining and blocked on the Gmail connector showing muhammadhanzla260@gmail.com: E1 (W1-3 slot qa1214-r-ev), P1 (W1-4 slot qa1214-r-pm), T1 emails, signed-in a11y, claims marked "not verified". Slots W1-3 and W1-4 are unused.
