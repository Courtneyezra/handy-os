# Handyman re-skin on existing data

The visual source is `origin/feat/handyman-offer-glance`: `WorkVariants.tsx`,
`OfferVariants.tsx`, `QuoteVariants.tsx` (B, lean), and `TodayVariants.tsx`.
The three handoff documents on that branch were read against the current contracts.
Only styles and visual structure were ported. No prototype people, jobs, prices, messages,
photos or credentials were copied into the production screens. The preview and journeys
continue to use the repository's invented fixtures and in-memory providers.

Current screen behavior is owned by [the web app README](../../apps/web/README.md).
Shared primitives and the handyman's visual override of the original design-system reference
are owned by [the UI package README](../../packages/ui/README.md).

Omitted pending the gap document's Data, Backend or Ruling work: Messages inbox, Picks/profile,
photo marks, line-photo mapping, evidence, steps and assumptions, alternative fixes,
per-line verdicts and asks, arrival checks and fallbacks, ETA templates, held-window messages,
rate comparisons and payout dates. For material cost availability by screen, see
[the web app README](../../apps/web/README.md).
No API, database, money or comms implementation changes are part of this re-skin.

## Hidden actions and deferred data for the PR

| Item                             | Reason                                                                                                                              | Roadmap                               |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| Customer videos on the job sheet | The existing API returns photos only; customer videos require an API addition and are deliberately deferred from this UI-only lane. | V1 step 4: customer photos and videos |
