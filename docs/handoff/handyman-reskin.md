> **History.** This file is kept as history from an earlier handover. Where it differs from [`AGENTS.md`](../../AGENTS.md), [`STRATEGY.md`](../../STRATEGY.md) or the desk rulebook ([`docs/desk-rulebook.md`](../desk-rulebook.md)), those three win.

# Handyman re-skin on existing data

The colours and type described here were replaced by the staff look of `DESIGN.md` in the handyman
app's first design round ([its log](../design-system/rounds/handyman-app.md)). What this document
records still holds for where the screens' structure came from and what data they left out.

The original re-skin's visual source was `origin/feat/handyman-offer-glance`: `WorkVariants.tsx`,
`OfferVariants.tsx`, `QuoteVariants.tsx` (B, lean), and `TodayVariants.tsx`.
The three handoff documents on that branch were read against the current contracts.
Only styles and visual structure were ported. No prototype people, jobs, prices, messages,
photos or credentials were copied into the production screens. The preview and journeys
continue to use the repository's invented fixtures and in-memory providers.

The subsequent offer variant C source, evidence and approved preference exclusions
are recorded in [the offer parity handoff](../../data/hos-offer-design-parity/parity.md).

Current screen behavior is owned by [the web app README](../../apps/web/README.md).
Shared primitives and the handyman's visual override of the original design-system reference
are owned by [the UI package README](../../packages/ui/README.md).

For Picks/profile scope, see the offer parity handoff above. Other omissions pending
the gap document's Data, Backend or Ruling work: photo marks, line-photo mapping, evidence, steps, alternative fixes,
server-side per-line verdicts and asks, arrival checks and fallbacks, ETA templates, held-window messages,
rate comparisons and payout dates. For material cost availability by screen, see
[the web app README](../../apps/web/README.md).
For the subsequent quote-review source and comparison evidence, see
[the quote-review handoff](quote-review-parity.md); current behavior remains owned by the web app README.
The subsequent Messages inbox delivery is described in [the web app README](../../apps/web/README.md).
The original re-skin made no API, database, money or comms implementation changes.

## Hidden actions and deferred data for the PR

Customer videos are no longer deferred. See [the object-storage guide](../object-storage.md)
for V1 media import and access, and [the web app README](../../apps/web/README.md) for job-sheet display.
