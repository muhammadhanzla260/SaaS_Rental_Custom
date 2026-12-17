# Anna A - Settings > Payments QA (2026-12-02)

Env: localhost:3020, workspace freedom-fun-demo, owner jordan. Scripts in ~/qa-anna-settings (my own dir; see note at bottom).
Initial state seen: Zelle on (pay@freedomfun.test), Venmo off (placeholder), Cash/Check/Pay the driver on, plus Alexa's Cash App / Bank transfer / Other (600-char 'xxxx', all enabled). All 8 kinds exist, so the "Add another way to pay" selector is hidden (see coverage).

## Findings

### AM-A1 (Medium) Switch stays ON and says "Customers can choose this." after the server refused it
Steps: Settings > Payments, Venmo (off, still has "[your Venmo name]" placeholder) -> click the "Offer Venmo" switch.
Expected: refusal message AND switch goes back to off (nothing was saved).
Actual: error "Replace the [bracketed] part with your own details." shows, but the switch shows ON and the row says "Customers can choose this." until the page is reloaded (after reload: off). Owner thinks Venmo is live. Same path for empty-details on Zelle-type kinds.
Evidence: ~/qa-anna-settings/shots/p2-venmo-bracket.png. Cause (guess from code): payments-settings.tsx OptionCard toggle does set('enabled', on) before save(on) and never reverts on fieldErrors.

### AM-A2 (Low) Raw/unfriendly validation messages on amounts
- min/max "abc" or "1,000" -> "Invalid input" (no hint what to type). 
- max 2000000 -> "Too big: expected number to be <=1000000" (library wording, no $ / friendly text).
- min 0 and max 0 silently save as "no limit" (field is blank after reload) - no message.

### Validation that PASSED (Venmo card)
name 41 chars refused ("Keep the name under 40 characters."); name empty/spaces refused; emoji/accents name saved; 40-char name saved; instructions 601 refused, 600 saved; min 50 > max 10 refused on max field; min -5 refused ("Use a positive amount."); valid save while off -> "Venmo saved, and switched off."

### AM-A3 (Low) Closed option card with a long unbroken instruction makes the whole page scroll sideways on a phone
Steps: view Settings > Payments at 390x844 with options whose instructions are 600 characters without spaces (Alexa's qa-alexa-cash_app / -ach / -other).
Actual: document scrollWidth 2159px vs 390 viewport; the `<p>` in the closed card overflows (payments-settings.tsx, closed-state `<p className="min-w-0 flex-1 whitespace-pre-line ...">` has no break-words). Normal text wraps fine. Evidence: shots/p8-mobile-full.png.

### AM-A4 (Low) Double-click on a switch ends in the opposite state of a single click, not net zero
Steps: on a switch that is ON (Cash), click twice fast.
Actual: ends OFF (both clicks send "off", stale `checked`), no toast. Harmless but easy to switch a method off by accident; Cash had to be switched back on.

### AM-A5 (Low) "Cards online" preset does nothing and says "Those are already set up." even though cards are not connected
Actual toast on all four presets when everything exists: "Those are already set up." (idempotent: no duplicates created, order unchanged = PASS). For "Cards online" with cards "Not connected" the message is misleading; no pointer to Connect cards.

### Passed
- Presets (all four) idempotent, no duplicates. Edit then Close discards unsaved text (Zelle). Zelle with empty details + enabled refused with "Add the details customers need to pay you, then switch it on." Toggle off -> "Zelle saved, and switched off." / on -> "Zelle is on.", persisted after reload.
- Reorder up/down persists after reload; Move up disabled on first row, Move down disabled on last.
- Remove has NO confirmation (one click removes; Low, design note). Remove Check/Cash then re-add via "Add another way to pay" works: selector lists only kinds not in use (Cash, Check), re-added method comes back OFF with suggested text, appended at the END of the list (order not preserved). Restored to original order and ON.
- Card extras box at 390 and 1440: toggles, card fee input and Save are disabled while cards are not connected. (Fee 5% rejection NOT testable: cannot enable the box without connecting Stripe; the schema caps at 4 in code.)

### AM-A6 (Low) Largest/smallest amounts are silently rounded to cents
Entered smallest 10.555 -> saved 10.56; largest 99.999 -> saved 100 (above what was typed). No message. min = max (100/100) accepted.

### Per-role access (invited qa-anna-sales / -accountant / -viewer @example.test through Settings > Team, accepted via the mail links) - PASSED
- Sales, accountant, viewer: /freedom-fun-demo/settings/payments (and /settings/team, /settings/workspace) -> 404 "Page not found ... or you are not a member of this organization"; no Settings section in the side menu for sales. Page is refused, not shown read-only.
- Server actions replayed with each role's own session (save option, apply preset, reorder; ids captured from the owner's browser): all three answered {"ok":false,"error":"Your role cannot do this. Ask an admin."}; Venmo label unchanged afterwards. Signed-out replay: redirected to sign-in, nothing changed.
- Delete option and save-card-extras actions were not replayed (could not capture them without deleting/connecting); they share the same requireSettingsAccess guard in code (guess: also protected).
- Note: the 404 text says "or you are not a member" for a member who simply lacks the role (wording only).
- Note: invited Sales user gets 5.00% commission by default (shown on Team page) - outside this area.

## Coverage
| Feature | Result |
| Presets (4) + idempotency | passed (AM-A5 wording) |
| Edit / Close each method | passed on Zelle, Venmo; others share the component |
| Rename (40/41 chars, empty, spaces, emoji) | passed |
| Reorder up/down + persistence + end-stop disabled | passed |
| Remove + re-add Check, Cash, (Venmo remove not done) | passed; re-add comes back OFF at end of list |
| Remove/re-add Cash App, Bank transfer, Other, Zelle, Pay the driver | NOT TESTED: Alexa's rows must not be deleted, and I kept Zelle/driver untouched |
| Toggles | passed except AM-A1 (refused toggle stays visually ON), AM-A4 |
| Validation: bracket, empty details, min>max, 40/41, 600/601, negative, abc | passed with wording issues AM-A2 |
| Extra options: deposit only / balance only / min / max | saved and persisted (AM-A6). Effect on customer quote NOT verified in the browser: no quote link found in the order screens; code filter (packages/db/src/services/payment-options.ts:103) matches stage and min/max inclusive |
| Quick check messages | passed: correct counts/names ("7 ways to pay besides cards: ..."), Venmo-off warning, pay-driver hint; Zelle/driver list updated after changes |
| Card extras box | disabled when cards not connected (passed); 5% fee rejection NOT testable without connecting Stripe |
| Roles | passed (see above) |
| Mobile 390px | AM-A3 |

## Cleanup
Final state: options order Zelle, Venmo (off, original placeholder text), Cash (on), Check (on), Pay the driver (on), Alexa's three untouched; Zelle details unchanged (pay@freedomfun.test, on). Venmo min/max/applies reset. Team: the 3 qa-anna-* users cannot be deleted in the UI, so they are DISABLED (still listed). Local scripts in ~/qa-anna-settings (can be deleted).
Note: I accidentally overwrote ~/qa-anna/lib.mjs (another tester's helper, 128 bytes) at the start when I created my first helper there; its a1.mjs still exists. I then moved to ~/qa-anna-settings.
