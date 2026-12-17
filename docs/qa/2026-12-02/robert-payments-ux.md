# Dr Robert: payments UX review (2 Dec 2026) - DRAFT, appended as I go
Env: localhost:3020, Freedom Fun USA (data already polluted by other QA agents: qa-alexa-* methods, 500 gift cards).
Competitor facts: see docs/research/2026-12-02/payments-study.md (not re-researched).

## Settings > Payments (desktop + mobile) - shots d-settings-payments.png, m-settings-payments.png
- Good: plain title "How do you get paid?", 4 presets, "customers only see what is switched on", quick check list, per-method switch + up/down reorder + Edit, {amount}/{order} placeholders explained, card-fee warning about state limits.
- DR-01 (High, a11y/layout) Long unbroken value (e.g. a long Cash App/bank handle) overflows the card and the whole page scrolls sideways at 390px and 1440px; Edit button sits over the text.
- DR-02 (Med) Presets show "Added" on three of four cards while cards are not connected and Venmo is off ("Cards, Zelle and Venmo - Added" next to a warning "Venmo is off"). "Added" is state, not a choice; unclear whether clicking again re-applies or does nothing. Preset cards are not obviously buttons.
- DR-03 (Med) Apple/Google Pay switch looks on (pale) but disabled while cards unconnected; ACH/Pay later/Cash App Pay disabled with a grey explanation only; the reason (connect cards) is in a small subtitle. Card fee input is a greyed "No fee" with no label association evidence (check axe).
- DR-04 (Low) Jargon: "ACH", "Afterpay", "card provider", "instalments" (UK spelling for US owners). "Extra options: when to offer it" heading shows nothing under it in the Venmo editor (empty).
- DR-05 (Low) Venmo template "@[your Venmo name]" leaves a placeholder in the text the owner must edit, Save is disabled until changed (good) but no hint what is required.
- Mobile: switch and reorder arrows are 28-32px, below 44px target guidance.
- axe: color-contrast serious on every app page (sidebar header ".opacity-90" 1.03:1 and workspace link 2.1:1) - shell issue, 20-25 nodes.
