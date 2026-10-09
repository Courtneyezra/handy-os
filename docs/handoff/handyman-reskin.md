# Handyman re-skin on existing data

The visual source is `origin/feat/handyman-offer-glance`: `WorkVariants.tsx`,
`OfferVariants.tsx`, `QuoteVariants.tsx` (B, lean), and `TodayVariants.tsx`.
The three handoff documents on that branch were read against the current contracts.
Only styles and visual structure were ported. No prototype people, jobs, prices, messages,
photos or credentials were copied into the production screens. The preview and journeys
continue to use the repository's invented fixtures and in-memory providers.

Shared primitives and styles live in `packages/ui/src/handyman.tsx` and `handyman.css`.
The handyman capability selects the dark shell; customer, desk and founder surfaces retain
the existing shell. Work and Today are the available bottom tabs. Account opens a modal
sheet with My work and the existing sign-out seam.

Work keeps the four existing groups, in the prototype order, and derives its glance from
open offers plus quotes to check. Offer cards use actual pay, time, miles and clock fields.
There are no invented thumbnails, drive minutes, dates or verdict counts.

Offer uses the returned photos, a swipe strip, the actual countdown, actual pay
and the plain time scale. The media component supports video playing muted when visible,
pausing when out of view, and respecting reduced motion, but the existing job-sheet API
does not return customer videos. The response succeeds before the acceptance animation and quote
transition. No proposed date is placed before booking.

Quote lines are paged with dots and navigation; navigation does not record a per-line
verdict. Materials open in a modal sheet. Removal and undo compose the existing line-edit
request. The separate paper review shows the engine's live pay, including the existing
unavailable-pay state on preview failure. Time and materials still use the existing
preview and decision routes. Call uses the existing assigned-handyman call route;
conversation is linked only when the returned sheet includes a live visit.

Conversation retains the existing presets, outbound guards, retries and disabled free text
when the window is shut. Today retains every routed stop, drive and aim figure, expands the
job under way from the existing job-sheet progress, or the next upcoming accepted stop, and uses the existing task photos, receipts, extra work and completion
gate. Receipts and extra work sit behind disclosures.

Omitted pending the gap document's Data, Backend or Ruling work: Messages inbox, Picks/profile,
photo marks, line-photo mapping, evidence, steps and assumptions, alternative fixes,
per-line verdicts and asks, arrival checks and fallbacks, ETA templates, held-window messages,
material catalogue costs, rate comparisons and payout dates. Receipt prices already returned
by the API remain receipt data; no catalogue cost or reimbursement total is invented.
No API, database, money or comms implementation changes are part of this re-skin.

## Hidden actions and deferred data for the PR

| Item | Reason | Roadmap |
| --- | --- | --- |
| Customer videos on the job sheet | The existing API returns photos only; customer videos require an API addition and are deliberately deferred from this UI-only lane. | V1 step 4: customer photos and videos |
