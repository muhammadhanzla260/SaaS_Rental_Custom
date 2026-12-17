# PR-16 UX check (Dr Robert), live, read-only, 8 Dec 2026

Scope limits: the Chrome profile was already signed in to a real account, so /register showed the second ("Your business") screen and /sign-in redirected to onboarding. I did not see the first sign-up screen or a signed-out sign-in page. I pressed "Create my workspace" once with the business name empty and the choice empty. Nothing was created. I changed nothing else. The window could not be resized to 390x844 (viewport stayed ~1536 wide), so phone layout was NOT tested. Also not run: axe, dark mode, full keyboard tab-through.

## What works
- "What do you rent out?" sits at the top of the form, above business name, with two big cards that each carry a plain subtitle ("Party, tents, AV, tools" / "Car hire, fleets, deposits"). Neither is preselected. For an event-rental owner "Event & equipment" is obvious.
- Error on empty submit: "Choose what you rent out to continue." appears under the cards, both cards get a red border, and the page scrolls up so the error is in view. Wording is clear and says what to do.
- Announcement: the error is a `<p role=alert>`, the fieldset is marked invalid, and focus moves to the first radio. Screen readers should hear it. The radios are native inputs inside a fieldset, so keyboard use should work.
- Visible focus ring on the business name field. Targets I measured: language toggle 89x44, links 44 high, submit 440x48, inputs 48 high.

## Findings
- DR-01 Medium. Arabic: the validation error stays in English ("Choose what you rent out to continue.") after switching to Arabic. The error text is probably kept as a string in client state rather than translated on render, or the Arabic key is missing. It is also left-aligned in the RTL layout. Evidence: screenshot taken after the toggle. Fix: store an error key and translate on render; check that the key exists in the Arabic file.
- DR-02 Low. Arabic chooseRent label reads "ماذا توجّر؟". It is understandable but colloquial and clipped. Suggest "ما الذي تؤجّره؟" or "ماذا تقوم بتأجيره؟". Card titles "فعاليات ومعدات" and "سيارات ومركبات" read fine. Please have a native speaker confirm.
- DR-03 Low. "Your business" shows "Signed in as <email>" and the page title is "Start your free trial". A returning signed-in user who opens /register sees a different screen from a cold visitor. This is expected, but the heading does not tell them this is step 2 of sign-up. Consider "Step 2 of 2".
- DR-04 Low (design). The error appears after submit only. The cards are also not marked "required" in the label. Consider "What do you rent out? (required)" so the error is not the first hint.
- DR-05 Info. The left hero says "event and equipment rental businesses" while the form offers cars. That is consistent with events as the default, and a car owner may feel the page was not meant for them. Wording only.
- DR-06 Info. The cards have only a subtle gray border at rest (low affordance until hover or selected). Check contrast of the card border and selected state against WCAG 1.4.11 (3:1). I did not measure it.

## Not verified (BLOCKED)
390px layout and overflow, dark mode, axe-core, full keyboard path, the first sign-up screen, signed-out /sign-in, ?vertical= links. Anna's local run should cover these.

## Verdict
The choice is obvious and the error is clear and announced. Ship status is fine. One real defect: the Arabic error is not translated (DR-01).

No cleanup was needed: nothing was created and no data was changed.
