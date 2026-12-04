# Website: adding property management to renthatch.org

Status: design, for review. Written 4 Dec 2026.
Scope: the marketing site in `apps/site` (Astro, static, hosted on Namecheap). The product app is
covered by [architecture.md](./architecture.md). This document is the design to agree on before
any site code changes.

---

## 0. Summary

1. **A third business on the same site.** Today the site serves two businesses (events and cars)
   with a "pick your business" start screen, a remembered choice, and per-business navigation,
   footer, calls to action and pricing. Property management becomes the third, using the same
   mechanism, generalised from two businesses to any number.
2. **New pages under `/property`.** One long landing page first (like the car page), then a
   features page once the product ships.
3. **Status: early access.** The product is not live until the M&G pilot (milestone A, about
   mid-2027). The page collects early-access sign-ups and demo bookings. Nobody can start a free
   trial for property yet.
4. **The buyer is the property manager or broker.** The site sells to them. It shows the **Owner**
   and **Tenant** interfaces as reasons to buy ("your owners get…", "your tenants can…").
5. **The money flow is the story.** "Rent in. Your cut out. Owners paid." It has an interactive
   payout calculator built on the same numbers as [money-flow.md](./money-flow.md).
6. **Careful claims.** No "compliant" or legal guarantees, no customer names without permission,
   no dates we cannot keep.

---

## 1. Audience and message

### 1.1 Who the page is for

| Audience | What they want to know | Where we answer |
| --- | --- | --- |
| **Primary: property managers and brokers**, roughly 5–500 doors, single-family and small multifamily, US (Texas first) | Will rent, fees and owner payouts run themselves? Will my trust account tie every month? Will owners stop calling me? | Hero, money flow, calculator, trust section |
| Secondary: a new brokerage setting up (like the pilot customer) | What do I need on day one? Can I start small? | "Start small" section, FAQ, early-access form |
| Owners and tenants of our customers, who land on the site by search | "Where do I sign in or pay rent?" | A small "Owner or tenant? Sign in" link in the property navigation (only once those interfaces are live) |

### 1.2 Message hierarchy

| Level | Message |
| --- | --- |
| Promise | Rent in. Your cut out. Owners paid. |
| How | Tenants pay online into your trust account. Your fees are taken automatically. Owners are paid with a clear statement, and your books tie to the bank to the cent. |
| Proof | Interactive payout calculator; a sample owner statement; the three interfaces; the month-end checklist |
| Reassurance | Your money stays in your own trust account (Rent Hatch never holds it). Two-person approval on payouts. Bank-detail changes verified by phone |
| Action | Get early access · Book a demo |

### 1.3 Tone and wording rules

| Do | Don't |
| --- | --- |
| "Designed around Texas trust-account rules, reviewed with Texas counsel before launch" | "TREC compliant", "fully compliant", "legally guaranteed" |
| "Your own trust account; we never hold your clients' money" | Imply Rent Hatch is a bank or handles funds |
| "Early access", "pilot in 2027" | Exact launch dates |
| Plain words: rent, fees, payout, statement, deposit | Jargon without explanation ("3-way reconciliation" is explained in one line where used) |
| Generic sample names and numbers | The pilot customer's name or real figures, unless they approve it |

---

## 2. Site structure changes

### 2.1 From two businesses to three

| Today | Change |
| --- | --- |
| `Vertical = 'events' \| 'cars'` in `src/lib/site.ts` | `'events' \| 'cars' \| 'property'`, with a `VERTICALS` list that every component loops over (no more `cars ? … : …` branches) |
| Start screen with two doors | Three doors (§3) |
| Cookie `rh_vertical=(events\|cars)` in `Base.astro`, `index.astro` and `public/.htaccess` | Regex accepts `property`. Built from the `VERTICALS` list where it is in code; edited by hand in `.htaccess` |
| CSS hides the wrong variant on shared pages with two rules | One rule per vertical, generated: `html:not([data-v="property"]) .v-property { display:none }`, and so on |
| Nav switcher lists events and cars | Lists all three, with a status label each |
| Footer "Rent cars instead?" link | "Also from Rent Hatch:" with the other two businesses |
| Mobile menu "Switch to car rental" | "Switch business" with the other two |
| Tracking events `view_events`, `view_cars` | Adds `view_property`. `join_waitlist` and `book_demo` carry `vertical=property` |
| `PriceLine` takes `events \| cars` | Takes any vertical; property shows the early-access buttons |
| Quiz "What do you rent out?" | New answer: "Homes or apartments, long-term (property management)" → property result |
| Demo form `rents` options | Adds `property` with an "Early access" badge |
| Integrations `vertical: 'Both' \| 'Events' \| 'Cars'` | `verticals: Vertical[]`; the label reads "All", or the names |
| Content tags (`New`, `Improved`, `Fixed`, `Cars`) | Adds `Property` |
| Open Graph cards (`scripts/og.py`) | Cards for the new pages |
| `theme-color` per look | Property's dark background colour |

**Engineering note:** the two-business assumption is spread over ~12 files. The first task (W-01)
generalises it with **no visible change**, so the property work after it is additive.

### 2.2 New pages

| Path | Page | When |
| --- | --- | --- |
| `/property` | P1 · Property management home (long landing page with early access) | First release |
| `/property/features` | P2 · All features, searchable (like `/events/features`) | When the pilot is live |
| `/property/how-it-works` | P3 · The money flow and the three interfaces in depth | Optional, later |
| `/blog/<slug>` | Three launch articles (§6) | First release |
| `/help/property-early-access` | What early access means, what to prepare | First release |

### 2.3 What happens to the car pages

Car rental is paused in the product.

| Option | Effect |
| --- | --- |
| **A · Keep as early access (recommended)** | No change to the car page. The start-screen door says "Waitlist". We keep collecting interest at no cost |
| B · Show a "paused" notice | Honest, but invites questions |
| C · Remove the car door | Loses search traffic and sign-ups already flowing |

Decision W-D1.

---

## 3. Start screen (W0) redesign

Today the start screen has two large doors on a dark page. With three, the layout keeps the same
style.

```
┌────────────────────────────────────────────────────────────────────────────────────┐
│  Rent Hatch                                                   Log in   Talk to us   │
│                                                                                    │
│                         What do you rent out?                                      │
│        Pick one. We'll show you only what matters to your kind of business.        │
│                                                                                    │
│  ┌──────────────────────┐  ┌──────────────────────┐  ┌──────────────────────┐      │
│  │ AVAILABLE NOW        │  │ EARLY ACCESS · 2027  │  │ WAITLIST             │      │
│  │ Event & equipment    │  │ Homes & apartments   │  │ Cars & vehicles      │      │
│  │ rental               │  │ (property management)│  │                      │      │
│  │ • Never double-book  │  │ • Rent collected     │  │ • Licence checks     │      │
│  │ • Deposits online    │  │   online             │  │ • Photo inspections  │      │
│  │ • Crews live on the  │  │ • Your fees taken    │  │ • Mileage & deposits │      │
│  │   day                │  │   automatically      │  │   settled            │      │
│  │                      │  │ • Owners paid, with  │  │                      │      │
│  │ [Enter event rental] │  │   statements         │  │ [Join the waitlist]  │      │
│  │                      │  │ [Enter property mgmt]│  │                      │      │
│  └──────────────────────┘  └──────────────────────┘  └──────────────────────┘      │
│                                                                                    │
│      Not sure? Take the 30-second quiz →                                           │
└────────────────────────────────────────────────────────────────────────────────────┘
```

- **Desktop:** three equal cards in a row. **Tablet:** two plus one. **Phone:** stacked, in
  order events, property, cars.
- Each door keeps its own colour world (§4). Property's illustration: a row of small houses with
  keys and a coin moving from one door to another (CSS/SVG, no image files), still under reduced
  motion.
- Return visitors still skip the start screen to the business they picked. `/?choose=1` still
  shows it.

---

## 4. Visual identity for property

Each business has its own accent on the shared design system: events lime on near-black, cars
violet. Property needs a third that reads as **money, trust, calm**.

| Token | Proposal | Use |
| --- | --- | --- |
| Accent (strong) | `#0B7A55` (green, already in the site palette) | Buttons, chip background (white text: contrast ≈ 5.3:1) |
| Accent (light on dark) | `#8FE6C4` | Highlights and the price badge on dark sections |
| Dark background | `#0B1F18` | Hero and pricing panels, `theme-color` |
| Tint | `#E3F5EC` | Feature icon tiles, light cards |
| Icon | House: `M3 11 12 4l9 7M5 10v10h14V10M10 20v-6h4v6` (added to `IC` as `home`) | Nav chip, door, footer |

All colour pairs must pass WCAG AA (4.5:1 for text). Contrast is checked in task W-09. Decision
W-D2 (accent).

---

## 5. Page P1: `/property`

Sections top to bottom. Copy is a first draft for review.

### 5.1 Hero (dark)

```
EARLY ACCESS · TEXAS FIRST

Rent in. Your cut out. Owners paid.

Tenants pay online into your trust account. Your fees are taken automatically.
Owners get paid with a clear statement every month, and your books tie to the bank to the cent.

[ you@yourbrokerage.com ] [Get early access]      Book a demo →
```

Right side: an animated mock of the Broker home. It shows today's payments clearing, a payout
batch "waiting for second approval", and the reconciliation status "Ties to the bank ✓". It is
HTML, not an image, like the car page's fleet mock.

### 5.2 The problem (six pains)

A two-column list in the style of the car page's pains: problem, then fix.

| Pain | Fix |
| --- | --- |
| Chasing rent by text and checking the bank every morning | Tenants pay online or by autopay; you see what is in, clearing or late |
| Working out your fee and the owner's share by hand | Your percentage, minimum, placement and renewal fees are taken automatically |
| Owners asking "where is my money?" | Owners see their balance, what is clearing, and the next payout in their own portal |
| A trust account that does not tie at month end | Bank, books and every client ledger matched each month, signed off by a second person |
| Repair approvals lost in texts and email | Repairs under the owner's limit go ahead; above it, the owner approves in one tap with photos and the quote |
| Deadlines kept in your head | Deposit refunds, renewals and month-end tasks each have an owner and a backup |

### 5.3 How the money moves (the centre of the page)

An animated diagram, the same as [money-flow.md §1](./money-flow.md#1-the-three-parties-and-their-accounts):
- tenant → **your trust account** → your operating account (fees);
- repairs → vendor;
- owner payout.

Three captions underneath:
1. **Tenant pays.** ACH or autopay, straight into your trust account. Processing fees are billed
   to your operating account, never taken from client money.
2. **You keep your cut.** Fees are taken as rent arrives, so an owner is never paid money that
   is yours.
3. **Owner is paid.** On your payout day, the balance above the reserve, approved by two people,
   with a statement.

### 5.4 Payout calculator (interactive)

The "real maths" pattern from the events price demo. Inputs:
- monthly rent;
- management fee % and minimum;
- placement fee (% of one month);
- reserve;
- this month's repair;
- "new lease this month?" toggle.

Outputs:
- owner payout;
- broker's fees;
- what stays in reserve;
- a mini owner statement.

Defaults reproduce the worked example: **$506** in the first month and **$1,656** in later
months. The arithmetic is a small pure module with tests. When the product's fee engine exists
(PM4-01), the calculator imports it, so site and app can never disagree. Under the calculator, a
small print line: "Example only. Your agreement sets your fees."

### 5.5 Three interfaces (tabs)

Tabs **Broker · Owner · Tenant**. Each shows an HTML mock screen and four points.

| Tab | Mock screen | Points |
| --- | --- | --- |
| Broker | Today: payments, approvals, deadlines | Run rent, fees, payouts and repairs from one place · Two-person approval on payouts · Month-end checklist · Licensed-only steps flagged |
| Owner | Balance, clearing, next payout, latest statement | Monthly statement with invoices · Approve repairs above the limit · Reserve top-up · Year-end tax form |
| Tenant (phone frame) | Amount due, Pay now, Autopay | Pay by bank in seconds · Report a repair with photos · Lease and notices in one place · Move-out and deposit refund tracked |

### 5.6 Trust and control

Four tiles:
1. **Your money, your trust account.** Rent Hatch never holds client funds.
2. **Nothing pays out twice.** Payouts need a second person; the system refuses anything that
   would overdraw an owner.
3. **Bank details changed? We check first.** Callback verification and a waiting period before
   the first payout.
4. **A record for everything.** Every payment, approval, notice and statement is dated and kept.

One line under them: "Designed around Texas trust-account rules and reviewed with Texas counsel
before launch."

### 5.7 Everything else a property manager needs

A feature grid (`src/data/property-features.ts`, the same shape as `features.ts`):
- owners and agreements;
- leases and renewals;
- rent and late fees;
- maintenance and vendors;
- move-in and move-out inspections;
- deposit refunds;
- owner statements;
- trust reconciliation;
- deadlines and compliance calendar;
- listings and applications ("coming");
- reports.

Items not in the first product release carry a "Coming" badge.

### 5.8 Start small

"Managing your first homes? Start with one." Three steps:
1. Sign your owner in the system.
2. Add the lease.
3. Collect the first rent.

This speaks to new brokerages like the pilot customer.

### 5.9 Pricing

The shared `PriceLine` with the property buttons (Join early access · Talk to us). The line's
wording waits for decision PD8 (per managed unit). Until then: "Early-access pricing shared on a
call."

### 5.10 FAQ

| Question | Answer (draft) |
| --- | --- |
| Do you hold my clients' money? | No. Rent goes into your own trust account at your bank. Rent Hatch records and reconciles it |
| How do tenants pay? | By bank (ACH) online or by autopay. Checks and money orders can be recorded by your team |
| How are my fees taken? | As rent arrives, by the fees in each owner's agreement: percentage, minimum, placement, renewal |
| When do owners get paid? | On the payout day you choose, after funds have cleared, with a statement |
| Is it only for Texas? | We start in Texas. Other states follow. Tell us where you operate when you sign up |
| Can I move from my current software? | Yes. We import owners, properties, leases and balances, and your first month must tie to the bank |
| Do owners and tenants need an account? | Owners and tenants get their own sign-in. Applicants can apply from a link |
| When can I start? | We are onboarding a small number of brokerages in 2027. Join early access to be first |

### 5.11 Early-access form

| Field | Type | Required |
| --- | --- | --- |
| Your name | text | No |
| Work email | email | Yes |
| Phone | tel | No |
| Company | text | No |
| Doors you manage | select: Just starting · 1–10 · 11–50 · 51–200 · 201–500 · 500+ | Yes |
| State(s) | text | Yes |
| What you use today | select: Spreadsheets · AppFolio · Buildium · Rent Manager · Yardi · Other | No |
| Your role | select: Broker/owner of the brokerage · Property manager · Bookkeeper · Other | No |

It uses the existing `form.php` kind `early-access` with `vertical=property`, the honeypot,
timing check, rate limit and Turnstile. The lead email subject: "Property early access".

### 5.12 Final call to action (dark)

"Rent in. Your cut out. Owners paid." with **[Get early access]** and **[Book a demo]**.

---

## 6. SEO and content

| Page | Title (≤ 60 chars) | Description (≤ 155 chars) |
| --- | --- | --- |
| `/property` | Property management software · Rent Hatch | Collect rent online, take your fees automatically and pay owners with clear statements. Trust accounting that ties to the bank. Early access. |
| `/property/features` | Property management features · Rent Hatch | Rent collection, owner statements, trust reconciliation, maintenance, leases and deposits in one system for property managers. |

**Keywords to cover naturally:**
- property management software;
- trust accounting for property managers;
- owner statements;
- tenant portal;
- owner portal;
- rent collection software;
- Texas property management software.

**Structured data:** `SoftwareApplication` with `applicationCategory: BusinessApplication`; an
FAQ block for the FAQ section.

**Three launch articles** (`src/content/blog/`, tag `Property`):
1. "Rent in, owners paid: how the money should move in property management"
2. "Trust account reconciliation, explained in plain English"
3. "Owner statements owners actually read"

**Help article:** "Property early access: what to prepare" (trust account details, owner list,
leases, current balances).

---

## 7. Tracking

| Event | When | Properties |
| --- | --- | --- |
| `view_property` | Any `/property` page view (after consent) | — |
| `join_waitlist` | Early-access form sent | `vertical=property`, `source` (hero, access) |
| `book_demo` | Demo booked with `rents=property` | `vertical=property` |
| `calc_used` | First change in the payout calculator | — |
| `quiz_result` | Quiz ends on property | `what=property` |

Tracking stays behind cookie consent, as today.

---

## 8. Quality bars

| Area | Bar |
| --- | --- |
| Performance | Static HTML. Shared script stays ≈ 4 KB. The calculator and tabs are one island under 10 KB. Lighthouse ≥ 95 on mobile for `/property` |
| Accessibility | WCAG 2.1 AA. Tabs follow the ARIA tab pattern. The calculator uses labelled inputs with live output. Everything works without JavaScript except the calculator (which shows the worked example as static text instead) |
| Motion | Respects reduced motion, as the rest of the site |
| No JavaScript | Forms post and redirect, as today |
| Phones | Designed at 390 px first; no horizontal scroll |

---

## 9. Build tasks (for Claude Code)

The format is the same as the build packs. Branch: `site/property`. One engineer, about 1.5–2
weeks once copy and colour are agreed.

### [ ] W-01 · Generalise two businesses to many (no visible change)
- Size: L
- Change:
  - `Vertical` type and `VERTICALS` list in `src/lib/site.ts`;
  - loop-based `Nav`, `Footer`, `PriceLine`, `Base` (cookie script, hide rules, view event,
    theme colour), `index.astro` redirect script, `scripts/vertical.ts`;
  - `.htaccess` regex;
  - `integrations.ts` to `verticals: Vertical[]`;
  - content tag enum.
- Done when: the built site is identical for events and cars (compare page HTML before and after,
  ignoring whitespace); `pnpm --filter @rental/site test` passes.

### [ ] W-02 · Property navigation, footer and tokens
- Size: M
- Depends on: W-01; Blocked by: W-D2
- Change: `NAV.property` (menus, links, CTA "Get early access", mobile items, footer), the house
  icon, colour tokens, `theme-color`.

### [ ] W-03 · Start screen with three doors
- Size: M
- Depends on: W-02; Blocked by: W-D1
- Change: layout from §3, property door and illustration, responsive order, reduced motion.

### [ ] W-04 · `/property` page: hero, pains, money flow, trust, features, start small, FAQ, final CTA
- Size: L
- Depends on: W-02
- Change: sections 5.1–5.3 and 5.6–5.12 with HTML mocks; `src/data/property-features.ts`.

### [ ] W-05 · Payout calculator
- Size: M
- Change: `src/lib/payout-demo.ts` (pure) with tests that reproduce $506 and $1,656 and 10 random
  cases checked against a hand calculation; the island; a static fallback.
- Done when: tests pass; later swapped for the product's fee engine (PM4-01) with the same tests.

### [ ] W-06 · Three-interface tabs
- Size: M
- Change: tabs from §5.5 with accessible markup and HTML mocks (desktop frame for Broker and Owner,
  phone frame for Tenant).

### [ ] W-07 · Forms, quiz, demo, tracking
- Size: M
- Change: early-access fields (§5.11) and `form.php` handling with `vertical=property`; quiz
  answer and result; demo `rents=property`; tracking events from §7.
- Done when: a test submission reaches the lead email with the vertical and fields; the quiz
  lands on property.

### [ ] W-08 · Content: articles, help page, Open Graph cards, sitemap
- Size: M
- Change: three blog posts and one help article as drafts (`draft: true` until approved); `og.py`
  entries; sitemap and structured data.

### [ ] W-09 · Quality pass
- Size: M
- Do: Lighthouse on mobile; contrast check of all property colour pairs; keyboard and screen-reader
  pass of tabs, calculator and form; reduced motion; no-JavaScript pass; 390 px and 1440 px
  screenshots for review.

### [ ] W-10 · Review and release
- Size: S
- Do: owner reviews copy, claims and screenshots; Texas-counsel wording check of the trust
  section line; `pnpm site:build`; upload `dist/` as in `apps/site/README.md`.

---

## 10. Decisions needed

| # | Decision | Recommendation |
| --- | --- | --- |
| W-D1 | What the site does with car rental while it is paused | Keep the page as early access; the door says "Waitlist" |
| W-D2 | Property accent colour | Green `#0B7A55` with mint `#8FE6C4` on `#0B1F18` |
| W-D3 | Name in the navigation chip | "for Property" (matches "for Events", "for Cars") |
| W-D4 | Status label | "Early access · 2027" (no month) |
| W-D5 | Pricing line for property | "Early-access pricing on a call" until PD8 is decided |
| W-D6 | Texas-first in the hero | Yes, as an eyebrow ("Texas first"), with "other states follow" in the FAQ |
| W-D7 | Owner and tenant sign-in links | Add only when those interfaces are live (milestone A) |
| W-D8 | Using the pilot customer's name or quotes | Only with their written approval |
