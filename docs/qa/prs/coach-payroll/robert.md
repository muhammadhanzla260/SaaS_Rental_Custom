# Dr Robert: coach payroll, mobile usability and accessibility (local, 22 Dec 2026)

Setup: own fixture coach-qa-f2ed03 (torn down), http://localhost:3311, headless Chrome 390x844 mobile (also 1440x900 desktop, 844x390 landscape). Screenshots: shots/robert/. axe-core 4.x run on coach Hours, owner Settings, Pay rates, Timesheets and the Fix dialog.
Not tested (time-box / limits): 360/412/768 widths, 200% text zoom, screen reader, real dark mode (portal ignores prefers-color-scheme; has a manual toggle), no-pin warning, payroll-turned-off-while-clocked-in, all 12 rule-sentence combinations (read from code instead, see DR-09), approve/reopen/CSV flow on a closed period (BLOCKED: untested; no closed period in a fresh fixture), "Always" permission variant (sign-in throttled my 4th session).

## Task results
| Task | Result |
|---|---|
| Coach (fresh) knows if on clock, and how to clock in | Yes on Hours tab (big "Off the clock" / "Clock in"). On dashboard the card has no rule text, only the button. About 5 s. |
| Coach clock in at warehouse | 2 taps (Hours > Clock in), about 3 s with success notice. |
| Owner fix missed clock-out | Payroll > tap name > Fix > fill reason > Save = 4 taps + typing (good). |
| Owner turn payroll on | Payroll > Settings > switch > Save = 3 taps, but the off banner sends you to Settings only via small link. |
| Approve and export a period | BLOCKED: untested (needs ended period). Export disabled text: "Export opens once the period is approved." (clear). |

## Findings
- DR-01 (High, a11y) Low-contrast helper text: text-fg-3 #9aa2af on white/grey = 2.1 to 2.6:1 (need 4.5). axe serious: 12 nodes coach Hours (eyebrow "COACH PORTAL", the Off circle, rule sentence 12px), 4 on Pay rates, 27 on desktop Payroll (sidebar items, "opacity-90" 1.03:1 text), 1 on Settings. Fix: darken fg-3 to about #6b7280 or darker; the 12 px rule sentence under the clock button is the key coach explanation and is the faintest text.
- DR-02 (High, mobile) Owner tap targets under 44 px: tabs Timesheets/Pay rates/Settings 19 px high, period arrows 36 px, History/Fix/Add a shift/Remove their phone 32 px, Approve period 36 px (desktop), the 3 Pay-rate switches 40x24. Coach side: "Open location settings" link 140x19, previous-period 40 px. Fix: min-h 44 on tabs and row buttons.
- DR-03 (Medium, mobile) Settings selects truncate on a 390 phone: "Only on days they have an event (rec", "When they leave the warehouse afte", "Works anywhere; flagged for you wh". The meaning (recommended, unloading is paid) is cut off. Fix: short option labels ("Event days only (recommended)", "After last event, when they leave", "Anywhere (flagged if away)") and move detail to the helper text, or use radio cards.
- DR-04 (Medium, wording) "Metres around each location’s map pin" is not US English; this is a US customer. Use "Feet/meters" with a unit switch or at least "Meters". Also "Warehouse zone" label with a bare "150" gives no unit until you read the helper; label it "Clock-in zone radius (meters)".
- DR-05 (Medium, understanding) Period navigation on a phone stacks the two arrows in separate rows (prev above, next beside the status chip), so they do not read as a pair. Put "‹  Sun, Dec 20 – Sat, Jan 2  ›" on one row.
- DR-06 (Medium, trust/safety) Weak GPS is not refused: at accuracy 500 m at the warehouse pin the coach clocked in with no warning (the brief expects a "weak GPS" message). Either intended leniency (then document it and show the manager "low accuracy" flag) or a bug; Anna to confirm.
- DR-07 (Medium, wording) Permission banner says "Without it, the app can only clock you in while it is open." That is only true for "While using"; for denied/undetermined the app cannot clock in at all. Shown identically for foreground, denied and undetermined (checked). Suggest: denied: "Location is off. Turn it on, or use the Clock in button when you reach the warehouse."; foreground: current text. The link "Open location settings" is 19 px high (DR-02).
- DR-08 (Medium, understanding) The rule sentence appears only on the Hours tab, not on the dashboard clock card (compact), and not when location rules differ per state. The coach also lacks a "why wasn't I clocked in?" pointer: the card says "No event assigned today" but never "ask your manager / check Hours". Add under Off state: "Not clocked in automatically? Tap Clock in at the warehouse."
- DR-09 (Low, wording) Rule sentence (clock-card.tsx ruleText). With auto = Never the text is "Clock in with the button when you get to the warehouse." followed by "You can also clock out with the button...": "also" is odd and no stop rule is stated. Suggest: "Tap Clock in when you get to the warehouse, and Clock out when you finish." Event-days, event-day text is good. "closed out" is jargon for a crew member: use "after you finish the Close-Out checklist". Always/arrive_back variants read correctly.
- DR-10 (Low, tone) Coach sees "Your pay rate isn’t set yet, so pay shows as zero. Your hours still count." as a status notice right after clocking in (and "$0.00" est. pay). Reassuring, but it exposes an office gap to the coach; show only when Est. pay is enabled and make it "Your manager hasn't set your pay yet. Your hours are still being counted."
- DR-11 (Medium, understanding) Owner first run: Timesheets in the OFF state shows a full dashboard of zeros, "Export opens once the period is approved" and "no app" next to each person (unexplained; means no phone paired). Replace the zero dashboard with a 3-step setup card (1 turn on, 2 set each person's pay, 3 check warehouse pins). Rename "no app" to "Phone app not set up".
- DR-12 (Medium, required choices defaulted) Settings ships defaults for pay period (every two weeks), period start date (01/04/2026), work-week start (Sunday), overtime on at 40 h, "show coaches their estimated pay" ON. Overtime and pay-period type are legal/pay decisions; the page does not ask them at first run. Consider a one-time "Confirm how you pay" step; set show-estimated-pay default OFF (the helper text says Off means hours only, so on is a privacy default for wages).
- DR-13 (Low) Owner shift row says "in by Clock button, out by Clock button" (Austin). Clearer: "Clocked in and out with the button". "Remove their phone" sits as an unlabelled low-emphasis text beside "Add a shift" and is destructive with no visible confirm text in my pass; separate it and name the effect ("Sign Alex out of the phone app").
- DR-14 (Low, a11y) Elapsed timer circle is aria-hidden, but the adjacent text "On the clock / Since 8:36 AM" is real text and a role=status/alert region is used for results, so state is available to screen readers (pass). The halo animation has 2 prefers-reduced-motion rules (pass). Status is conveyed by text and colour (pass). Inputs: all labelled (0 unlabelled on Pay rates). Fix dialog: axe clean, fields 44 px, reason placeholder helpful (pass). Focus ring visible on sidebar links (2 px outline).
- DR-15 (Low) Portal dark mode does not follow system setting (body stays #f3f4f6 with prefers-color-scheme: dark); manual toggle exists. Landscape 844x390: no overflow.
- DR-16 (Low, mobile) The 2-step "Protect this workspace" banner takes about 60 px of the 844 phone on every payroll screen; fine but pushes the Settings tabs down.

## Pass / good
No horizontal overflow at 390 (coach and owner) or landscape; refusal copy is clear and actionable: far = "You are 9.6 mi from Austin. Clock in when you get to the warehouse."; denied = "Turn on location for this app: clocking in checks that you are at the warehouse. If your phone asked for location, choose Allow."; US miles and 12 h times. Manager edit reason is saved in history and the Fix dialog explains "The reason is saved in the shift’s history" (respectful, neutral). Privacy copy in app.json is honest and specific ("only checks the warehouse zones your manager sets"), though it does not say that the manager sees the location trail on away clock-outs/history; add "Your manager can see when you arrive and leave and where you clocked out." Android always-permission text also needs this for Google Play review.

## Top 5 improvements (ranked)
1. Fix contrast and tap targets (DR-01, DR-02): one token change plus min-h-11 on tabs/row buttons.
2. Say, in plain words, what is tracked and who sees it, in the app permission string and on the Hours card: "Your manager sees when you clock in and out, and where you were if you clock out away from the warehouse."
3. First-run owner setup card and confirm pay-period/overtime/estimated-pay choices (DR-11, DR-12).
4. Shorten the select labels and US units (DR-03, DR-04).
5. Tailor the permission banner per state and add a "not clocked in?" hint to the Off card (DR-07, DR-08); decide on weak-GPS behaviour (DR-06).

## Verdict
Coach flow is clear and fast on a phone; the main risks are accessibility (contrast, 19-36 px targets) and first-run owner understanding. Scorecard (0-5): coach clarity 4, owner first run 3, mobile layout 4, accessibility 2.5, wording/US English 3.5, privacy trust 3.5.

## Cleanup
Fixture coach-qa-f2ed03 torn down (see command output); server on 3311 left running (not mine). No code changed.
