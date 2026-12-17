# Anna Martin: live QA 14/15 Dec 2026, PART 1 (no-sign-up work). STATUS: WAITING FOR GMAIL

Created by me so far: NOTHING. No sign-up, no account, no workspace, no form submitted, no mail sent. Ledger `live-qa-signups.txt` untouched (0 attempts). Cleanup needed from this part: none.
Gmail check (15 Dec, twice): connector still returns muhammad.hanzla@fams.com (Jira mails). Sign-ups not started per rule 3.
Method: puppeteer-core, own temp profiles, 1440x900 and 390x844. Scripts and raw output: scratchpad `...\scratchpad\anna\` (crawl.mjs, out\*). Screenshots: `shots\site\`, `shots\app\` next to this file.

## Findings (all observed live)
| ID | Sev | Area | Finding |
|---|---|---|---|
| AL-01 | HIGH | Events app /register | `https://app.renthatch.org/register?vertical=cars` PRESELECTS "Cars & vehicles" and shows the hero "Run your car rental business in one place. Built for the UAE, Qatar and Oman." with "This week · Dubai Marina / AED 18,450 booked", Nissan Patrol etc. (shots\app\app_register_vertical_cars-d.png). `/sign-up?vertical=cars` redirects to it. Contradicts site "Coming soon". Wrong-market and default-vertical. |
| AL-02 | HIGH | Events app /register | Plain /register still offers "Cars & vehicles (Car hire, fleets, deposits)" as a selectable radio next to "Event & equipment" while renthatch.org/cars says "Coming soon" everywhere. A visitor can start a car business (create-step not run; slot W2-3 skipped by owner). Nothing preselected on plain /register (good). |
| AL-03 | HIGH | Site header, first visit | Neutral menu only on `/` (and `/?choose=1`). On a first visit with NO cookie every other page (/pricing, /features, /quiz, /about, /agents, /integrations, /security, /customers, /blog, /help, /contact, /demo, /changelog, /careers, /legal/*) renders the EVENTS front: "for Events" label, Events ticked, events product menu and "Start free trial" to the events app. A property or car prospect landing on /pricing or /features is defaulted to events. Cookie is only set after /events, /cars, /property or `?for=`. |
| AL-04 | HIGH | Site /pricing | Yearly toggle is dearer than monthly. Yearly default: Start $50, Grow $100, Scale $200 per month; click "Monthly": $35, $87, $187 ("billed monthly"). Badge says "Save up to 20%" and text "Pay yearly and pay less". /api/public/site-pricing on app.renthatch.org agrees with the page (y.pay 50, m.pay 35; custom y 400 / m 349; add-ons y 19 vs m 24 are the correct way round). So the plan prices look inverted. (Might be a data-entry swap; verify with owner.) shots\site\pricing-monthly-d.png |
| AL-05 | MEDIUM | Free-trial claim | Site /pricing events tab: "Plans from $50 a month · 14 days free". Both apps' /register: "30 days free. No card needed." Mismatch. |
| AL-06 | MEDIUM | Property sign-up path | Site /property has no sign-up button: only "Get early access" form (/property#access, kind=property-access), header "Log in" to property app, and /demo. Site pricing says property is "early access". But property.renthatch.org/register is open and says "Start your free trial, 30 days free. No card needed", and events /register links "Property management → early access" straight to it. SCOPE expects /property to reach the property app sign-up. |
| AL-07 | MEDIUM | www host | `https://www.renthatch.org` fails with certificate name mismatch (curl schannel SEC_E_WRONG_PRINCIPAL); `http://www.renthatch.org` 301s into that broken https URL. Browser users get a security warning. |
| AL-08 | MEDIUM | Site /demo | Console error + 404: `https://renthatch.org/video/property-tour.mp4` (desktop and phone). Property tour video is missing. |
| AL-09 | MEDIUM | Quiz header | With cookie rh_vertical=property (after visiting /property) /quiz header still says "for Events" with Events ticked. Same on /pricing?for=property (label "for Events", cookie property). Header front label does not follow the chosen front on those pages. |
| AL-10 | MEDIUM | Help centre | /help: every category (Getting started, Bookings, Payments, Email & SMS, Crews, Account & billing) says "Guides coming soon"; no /help/<slug> articles exist. The checklist item "every help article" has nothing to test, and the footer promises a Help center, search box present. |
| AL-11 | LOW | Wrong-market words on site | about.txt: "businesses in the US, UK and Gulf"; features: "Colour, logo variants"; /cars (British): "licence checks", "Licence & ID checks" in cars menu. Arabic toggle (العربية) on both apps' sign-in/register pages (record, decision for owner). |
| AL-12 | LOW | Legal pages | Site /legal/terms and /legal/privacy 302 to app.renthatch.org/terms and /privacy (site shows no page of its own). Terms/privacy still mention vehicles/"Identity documents (car rental)". property.renthatch.org/terms and /privacy show the same events text (QuickBooks, vehicles, car rental), not property-specific. |
| AL-13 | LOW | 404s | property /sign-up is 404 (events /sign-up redirects to /register). Events /book/<nonexistent> and property 404 pages offer "Go to my organizations" to a signed-out visitor. /customers is live (200) but is not in sitemap. |
| AL-14 | LOW | Pricing estimator | In shots\site\pricing_for_events-d.png the second button beside "Start free trial on Grow" (the estimator "Book a demo") renders as an empty outlined pill (label invisible). Needs a hover/contrast re-check (not measured). |

## Facts checked, passed
- All 26 sitemap URLs plus /customers load 200, desktop and phone; no horizontal scroll on any of them; no broken images; no console errors except AL-08. Internal link crawl (56 distinct URLs): no 4xx/5xx except /404x and /sitemap (both 404, expected). mailto/tel only otherwise.
- /events/pricing 301 to /pricing?for=events. http to https 301, trailing slash 301, /sitemap-index.xml and robots.txt 200 (robots disallows /api/). /sitemap is 404.
- rh_vertical cookie: set by /events, /cars, /property and `?for=`; persists on `/`; "/" with cars cookie shows cars menu with "Coming soon / Get notified" instead of Start; Property front header: Log in, Book a demo, Get early access.
- Pricing numbers match /api/public/site-pricing (see AL-04). Pricing cars tab: "Get notified" buttons to /cars#access, "Coming soon"; events plan buttons all go to app.renthatch.org/register (no vertical param); property tab "Get early access".
- Quiz: all 4 answer paths end correctly: events -> "Start free trial on Grow" (app /register) and /pricing?for=events; property -> early access; cars -> "coming soon" + notify form; other -> /demo?rents=other. Quiz asks business first.
- Contact form: client validation messages for empty and bad email; honeypot is off-screen (x=-9280, tabindex -1); cookie banner Reject sets rh_consent=a0m0.
- Events /sign-in: PR #19 desktop split layout is live (dark hero left, form right) and phone layout fine (shots\app\app_sign_in-d.png). Client-side validation on /register (events, property) and /sign-in: empty, weak password, bad email, missing business choice, terms: all show messages on the fields, 0 requests sent.
- Public app 404s (signed out): /q/abcdef "This link is not valid any more", /invite/abc "Invitation unavailable", property /rentals,/apply,/sign,/job nonexistent -> "This link does not work" (404). /console, /onboarding, /orgs, /<slug>/fleet signed out redirect to /sign-in?next=...

## Checklist (SCOPE 3) tick state
### 3.1 Site
- [x] Every sitemap page loads desktop+phone, console, links crawled (AL-08, AL-11)
- [x] Header menu per front, cookie behaviour (AL-03, AL-09)
- [ ] Footer links checked as links (all 200); legal (AL-12) done; cookie banner reject done; "settings"/accept and Pause animations toggle: BLOCKED: not exercised yet
- [ ] Page content walk (home, /events*, /features, ...): text swept for market words only; visual desktop/phone screenshots taken for /; remaining pages screenshots in shots\site. Help: AL-10. Blog posts load.
- [x] /pricing every plan, toggles, ?for=, API match, buttons (AL-04, AL-05)
- [x] /events/pricing redirect
- [ ] /property: buttons checked (AL-06); form submit BLOCKED: untested (needs Gmail to verify mail)
- [ ] /cars: coming soon text confirmed, no create-business button; notify form submit BLOCKED: untested (waits for Gmail)
- [x] /quiz
- [ ] /demo and /contact: validation done; submit once each BLOCKED: untested (needs Gmail)
- [x] Sign in/Start buttons destination per front (events, cars -> events app login; property -> property login)
- [x] 404, www/http, trailing slash, /sitemap, robots (AL-07)
### 3.2 Events sign-up/in
- [ ] /sign-in layout done, validation done; wrong password, reset flow, theme: BLOCKED: untested (Gmail)
- [ ] /register entry routes signed out: done for direct, ?vertical=events|cars|property|zzz, /sign-up, /verify-email (redirects to /register). Signed-in routes, "Create another workspace", resume: BLOCKED: untested (needs account)
- [ ] Business choice: required client-side (verified); server-side refusal, forged value: BLOCKED: untested (John forges; mine needs a slot)
- [ ] Password rules/terms (client verified); code step, business step: BLOCKED: untested
- [ ] Cars choice W2-3: SKIPPED by owner decision. Public wording recorded (AL-01, AL-02)
- [ ] Onboarding wizard: BLOCKED: untested (needs account)
### 3.3 Events workspace: BLOCKED: untested (needs W1-1 sign-up, Gmail)
### 3.4 Property staff: sign-up page read (AL-06); rest BLOCKED: untested (needs W1-2, Gmail). Public portals' wrong-token pages checked (404 wording ok).
### 3.5 Cars: [x] site /cars, nav, pricing cars tab, quiz, demo say coming soon (demo: "Car & vehicle rental: Coming soon, no video yet"); [x] AL-01/AL-02 recorded; [x] /book/<none> and /<slug>/fleet signed-out behaviour; /<qa-slug>/fleet inside an events workspace BLOCKED: untested
### 3.6 Regression table: BLOCKED: untested (needs workspaces). Visible now: F-10 (cars wording in terms: PRESENT, AL-12), F-12 (terms mention cars: PRESENT).

## Mails received
None (no workflow started).

## Next (when Gmail shows muhammadhanzla260@gmail.com)
1. W1-1 events sign-up, W1-2 property sign-up (ledger first). 2. Submit /contact, /demo, cars notify, property early-access once each with +qa1214-a addresses. 3. Reset-password and wrong-password tests. 4. Full workspace sections 3.3 and 3.4, then W2-5 negative sign-up, W3 role invites.
