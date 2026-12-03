# @handy-os/quoting

The pricing engine, the estimator, quote versions and quote links. This package owns the one price
writer.

## The rules

- **The engine sets the price.** Nobody types one. The engine's request has no field for a price,
  an edit that carries one is refused before anything else is read, and no table has a column a
  typed price could go in through the normal quote commands. The cutover-only
  `recordImportedQuote` preserves the old app's charged price as version 1 through the same writer;
  it does not reprice it, and an operator stands behind a price already sent.
- **Engine pricing.** `price(request, { settings, skuLookup, llm })` in `src/engine.ts`. It reads nothing
  and writes nothing: the settings, the price list and the model are handed to it. `reprice` is the
  same arithmetic for an engine quote a person has edited; it takes no model, so it cannot call one.
  Agent quotes use the [quote-agent pricing contract](#the-quote-agents-draft-wp5).
- **One price writer.** A price is stored only by `src/price-writer.ts`. The lint refuses a write to
  `quote_versions`, `quote_lines` or `quote_line_materials` from any other file, and the database
  refuses a quote row written without its event.
- **One SKU table, one vocabulary.** `skus` holds services (a list price) and materials (a list
  cost). Every line, SKU and reference rate is in one of the 24 `JOB_CATEGORIES`.
- **Materials come from the price list, or from photo-backed costs.** A price-list material is a row
  of `skus`; the engine adds its margin. Off-list materials follow
  [the proof rules below](#the-handymans-envelope).
- **The estimator never prices.** Its output has no price field and its belt refuses a submission
  that carries one, in a field or in words.
- **Scope and price changes create a version.** A change of time, materials or lines is a new
  priced version, which supersedes the old one. Flex date refreshes update the version's date
  options through the [WP5 contract](#the-quote-agents-draft-wp5). A service option the customer
  chooses is their answer, not a change of the work: it is added to the approved version as an
  accepted line (see [the service options](#the-service-options)).

For jobs in `enquiry`, `scoping`, `quoted` or `accepted`, `reviewQuoteScope` records a sourced scope
amendment once, advances `jobs.scopeVersion` and closes open checkouts through the existing
invalidation path. In other stages it returns the historical version references without changing
scope or checkouts. A `pendingOnly` review preserves
the scope version and checkout when a current approved version exists, even alongside draft,
offered or held versions; it also leaves the version unchanged when no current unapproved version
needs invalidation. Otherwise it invalidates the unapproved scope through the same path.
The unresolved material-review fence still withholds consequential actions until the named owner
disposes of the review; confirmation of unchanged work can restore the approved quote's eligibility.
The desk's quoting lane stops only while a scope-review held item remains open. Releasing that
item allows later quote requests to reach quoting again, subject to the other quote guards;
`scopeReviewTurnId` remains historical source evidence rather than an outstanding-review flag.
The release-and-requote regression is in [quoting-specialist.test.ts](../agents/src/quoting-specialist.test.ts).
Scope review preserves approved amounts and every historical version. Current reads, new approvals, draft
handoff and link delivery require matching scope; an earlier successful send still returns its
actual receipt. Estimation/pricing captures the
scope version before model work and rejects an obsolete result at commit. The worker composes its
input/ownership guard with the queue lane's claim guard, keeping both independent of business keys.
The [real writer regressions](../../apps/worker/src/quote-draft.test.ts) exercise correction,
replacement, withdrawal, version history and late results; [price-writer checks](src/price-writer.test.ts)
cover approved history and retry receipts.

`scopeReviewLineTitles` reads only titles from the named job/quote's current scope versions for the
desk's quantity comparison. Pending input still fences actions; this review evidence reader does not
hide the work being reviewed or return prices to a model.

This change adds optional fields to the existing case JSON and no schema migration or feature flag.
Deploy it with the related queue fencing/recovery changes only after their migrations and worker
drain requirements are met. A rollback must drain workers first; the additional JSON fields and
scope versions can remain, but older code does not provide the currentness checks. No deployment is
performed by these tests. Revised scope remains a human review step; this adds no general query or
booking capability.

## From a scoped job to an approved quote

The flow below describes human price checks. The [catalogue auto-send guide](../../docs/sku-auto-send.md)
owns the gated alternative, its fixed offers, delivery rechecks and review evidence.

```
draftQuoteFromIntake      scoped lines -> estimator -> engine -> version 1, status draft
approveOrEditQuote        the assigned handyman approves it, or changes the inputs
decideHeldQuote           the operator approves or declines a quote the handyman passed over
acceptOfferedQuote        the customer accepts extra work found on site; it replaces the quote that stood
declineOfferedQuote       the customer declines extra work; the quote that stood is untouched
withdrawOfferWithin       extra work nobody answered is closed when the job is finished
reissueQuote              a lapsed quote issued again: once at five per cent more, once renewed
```

The model is called between two transactions, never inside one. If the estimator fails, the job
still gets a draft: every line priced from the reference rate and flagged, with the failure as the
reason.

Internal intake `reviewNote` metadata survives estimation and both draft writers as the
handyman's `checkThis` / `checkReason` review flag. It is kept out of quote-agent generation and
customer-facing title, detail, assumptions and exclusions. Proved by
[writer tests](src/price-writer.test.ts), [worker draft tests](../../apps/worker/src/quote-draft.test.ts)
and [customer quote tests](../../apps/api/src/quote-choice.test.ts).

## Ben's manual quote

From All jobs, Ben can build a quote for an existing customer/job while it is in enquiry or scoping
and has no quote and is not closed. Choose **Build a quote**, add custom work with its category and
time in minutes, or price-list work with its units or service size where needed. Add materials to
each work line; for a stored receipt, enter the material name, quantity and unit cost from the receipt.
Choose **Preview engine price** to review the lines, customer total and deposit, then **Send for
handyman review**. **Back to editing** lets Ben revise the inputs before sending. Handymen cannot
start a blank quote in V1.

`previewManualQuote` validates added lines through the existing edit planner and
prices catalogue services or custom descriptions and entered minutes through `reprice`. Materials
come from the price list or receipt/price-photo documents already stored on that job. No estimator or model is
called and the preview writes no rows or events.

`startManualQuote` requires operator authority and the reviewed preview key. It recalculates under
the current settings and catalogue; a changed price or scope requires a fresh review. It locks the
job, writes version 1 through the one price writer with typed events, and queues the existing offer
chain or the assigned handyman's approval notice. Retrying the same submission creates nothing
again. The operator's entered minutes form the reviewed baseline for the existing time steps, with
`timeSource: operator` preserving their provenance. The handyman reviews first; their approved quote
is delivered through the outbound gate to
the existing customer quote page, diary and deposit flow. This path creates no customer or enquiry.
Photo-backed costs still require an existing uploaded receipt or price photo and are flagged for Ben when approved.

Emergency communication follows the [product policy](../../README.md#notification-and-message-tone). When Ben prices one, **Price as an
emergency** prices every line's labour at the business's published emergency attendance rate
(`quoting.emergency_rate`: an hourly rate and a job-level minimum). There is no default:
until the business configures its rate, preview and send refuse with “Set the emergency attendance
rate in settings first”, and the builder disables the emergency option. Category guardrails do not
change emergency labour. Every edit, including added lines, uses the recorded `pricing.emergencyRate`;
the job minimum is recorded by line in `pricing.emergencyMinimum`, never inferred from other
adjustments or included in a line's scalable rate. Reissues preserve this record separately from
their uplift; edits credit only its unused balance. Customer line selection
reconciles the minimum against the lines kept; extra work credits any top-up already charged before
adding more labour, so the minimum is charged once.

Proved by `ben-manual-quote-to-deposit` in `packages/evals/v1`, played through production API routes
in `apps/api/src/manual-quote.test.ts`.

## Final contribution floor

Every draft and proposed revision records its final economics; new offers below the floor stay held for the desk.
Customer choice preview and checkout recheck the kept work after date-tier pricing, route charges,
service options, gifts and payment discounts. Contribution must be at least £20 **and** 20% of
positive net sales. `domain/checkContribution` compares exact integers; `money/contributionSales`
uses the VAT actually due on the planned receipts, including FRS rounding for deposit and balance.
Costs include agreed contractor pay (including receipt reimbursements and route pay), price-list
materials once, additional travel, card fees and reserve. Contractor VAT follows money's payout
cost treatment: recoverable VAT and CIS withholding are never mistaken for cost reductions. An absent
contractor tax profile is costed as the cost assumptions say (`unprofiledHandymanVat`: not VAT
registered by default, the founder's decision of 14 Nov 2026; `registered` restores the upper
bound), and is recorded as unknown in the basis beside those assumptions. A recorded profile wins.
Customer discounts never reduce agreed pay. Gift pay uses the shared `giftPayOf` rule: recorded
hourly pay and gift minutes for rate-card quotes, or the labour share for share quotes, scaled by
the gift's pay basis points. Paid-job revisions carry the existing gift and committed route pay
once. They model existing receipts plus the remaining invoice balance, retaining invoice fees
and applying no second pay-in-full discount or new date-tier choice.

`quoting.cost_assumptions`, changed through `setCostAssumptions`, defaults to version 2. No screen
calls that setter: on a deployed business it is run by the operator program's `setting-set`
([docs/deploy.md](../../docs/deploy.md#the-operator-program)). The defaults are
1.5% plus 20p per actual card charge, £0 additional travel beyond agreed pay/route, and a 0% reserve
(of retained net sales), with an unprofiled handyman costed as not VAT registered. These defaults were approved on 4 November 2026 and **await accountant
review**. An absent settings row uses those approved defaults; an invalid stored configuration refuses the
price. Each basis stores the full assumptions, VAT treatment, accounting version, charges and costs;
`quoting.contribution` spans expose the version and result. Checkout stores its recheck through the
one price writer with `quote.economics_checked`.

Before issue, an infeasible discount falls back to the standard price, with the reason recorded in
`economics.discountLimits` or the replayable `economics_discount_limit` factor. An issued price is
never raised to meet the floor. Grandfathering honors the exact offered or accepted scope and gift,
including an unchanged open checkout's recorded payment choice and charged lines. A different
partial scope, added service option or new gift must pass its own recheck. Honored commitments
still have contribution calculated, stored and traced; a shortfall raises a desk notice while
the customer flow continues. A frozen re-timing with no newly priced work keeps
its advertised tier and payment prices. New revision and extra-work prices must pass before issue;
an invalid new proposal is stored held, and the prior agreed quote keeps standing.
A configured base that fails, or an invalid cost configuration on a new offer, stays unsent and raises `held/quote_economics` on the desk, including when the refused command rolls back.
Ben cannot waive the floor for new money. A committed quote with an invalid cost configuration uses
the approved default as an explicitly labelled, failing forecast and raises a notice. The default
price card and pay tiers (`DEFAULT_PRICE_CARD`, `DEFAULT_PAY_TIERS`) are the old app's EVE hourly
rates and EVE pay, with the founder's decisions of 14 Nov 2026 (a £95 minimum charge, £102 for
minor plumbing and electrical, published Flex and Relax depths, and an unprofiled handyman costed
as not VAT registered) and of November 2026 (a £120 minimum for a TV mount). Every standard price then clears the floor, but **not every discount
does**: with the handyman not VAT registered 281 of 5,760 cases tested fall short, nearly all Flex
and Relax on skilled and specialist work, which the gate withdraws. With him on record as VAT
registered 724 fall short, and minor plumbing and electrical are held on the Flat Rate Scheme.
`src/default-pricing.test.ts` records the real pass and fail map in
`src/default-pricing.fail-map.json` and fails when the result moves; the levers that would let the
figures stand are the founder's to choose
([docs/eve-pricing-research.md](../../docs/eve-pricing-research.md)).
Synthetic journey fixtures use a distinct, viable pay card rather than bypassing the gate.

Operator or customer decline, and terminal withdrawal of unanswered extra work, resolve only the
closing proposal's version-keyed economics exception. Notices for other versions or still-active
commitments remain open. The terminal-path regressions are in `src/price-writer.test.ts`.

Behavior is covered by `economics.test.ts`, the economic issue-gate tests in `agent-quote.test.ts`,
and the preview/checkout cost-change regression in `apps/api/src/quote-choice.test.ts`.

## The handyman's envelope

The assigned handyman may change, on his own job's quote, two things only (PRD requirement 17):

- a line's **time**
- a line's **materials**, as items of the price list and quantities, or photo-backed costs

The lines themselves and their wording are the quote's. Adding or taking off a line, or rewording
what it assumes or leaves out, is refused with the reason (`handymanEditLimits`): that is Ben's edit
or a redraft. His labour rate and the materials markup are shown read-only on the quote check
(`HandymanQuoteView.rates`, read by `profileRates`). Versions with `pricing.payRateCard` show
his recorded hourly pay rate and the materials markup from the recorded price card. Older versions
use their recorded rate card, or the reference engine and business settings, with VAT and the
applicable labour share converted through `handymanPayOf`. Approved legacy versions use their
recorded labour share; unapproved legacy versions use the current setting. Fixed-price legacy
lines convert whole-line pay to an hourly figure using their actual duration. A £42 customer hourly
rate at 20% VAT and 70% share shows £25.00 pay (proved by `rates.test.ts`). Rates are never in an edit: a body with a price in it is
refused before anything else is read. Approval records `approved_by` in his name; the database refuses an approved
version without one. Proved by `price-writer.test.ts` ("the handyman changes times and materials
only").

The engine recalculates. The result is **inside the envelope**, and approved in his name, when every
line's time is within `handymanMaxSteps`
steps either way (the default is one). The step table is `timeSteps`: 15 minutes under 2 hours, 30
minutes from 2 hours through 6 hours, and 1 hour above that. A line the estimator could not measure
has no estimate and is outside. One step is his even when it moves a short line by more than the
old 25% band. Times between the allowed endpoints are inside.

He may also send a line to the operator instead of standing behind it (`sentToOperator`, the quote
check's **Send to Ben**). Any such line puts the result outside, whatever its time, with the breach
`sent_to_operator`; from the operator the list is ignored. A key that is not a line of the quote is
refused. The operator's card (`outside_guardrails`) carries every line that left the envelope
(`lineKeys`), so it names the line stepped too far and the line sent over alike. Proved by
`price-writer.test.ts` ("holds a quote for the operator when the handyman sends a line over") and
`routes.test.ts`.

The operator's edit (`approveOrEditQuote` by Ben) may also add a piece of work or a service from the
catalogue, remove a line, and reword assumptions and what is not included; what the operator approves
is approved wherever it sits within the time envelope, subject to the
[final contribution floor](#final-contribution-floor).

He may also add or remove price-list materials, and add an off-list material with a receipt or price
photo already stored on the job and its entered unit cost. It is flagged for the operator to check
afterwards and does not hold the quote. On the quote check he has usually not bought it yet, so the photo is a
`price_photo` document (the shelf price or the web page) and he keys the price it shows; it is
flagged the same way, Ben's card says it was priced from a price photo, and the receipt is owed once
he buys it.

Otherwise it is **outside**: stored as a `held` version that nothing sends, with the reasons on it,
while the version that stood goes on standing. `listHeldQuoteVersions` is the operator's list. The
operator approves it, declines it, or edits the quote, and what the operator approves is approved
wherever it sits within the time envelope, subject to the
[final contribution floor](#final-contribution-floor) and extra-work rules below.

`previewQuoteEdit` uses the decision's validation, edit plan, engine and envelope to return pay and
whether the edit would be approved, held or offered. It writes no version, row or event. An unchanged
approval previews the stored prices; a changed edit previews the repriced lines. The API exposes this
through `handymanQuotePreview`, with the same standing-version and receipt-upload checks as the decision;
its request shape is owned by `HandymanQuoteDecisionRequest` in `@handy-os/contracts`.

## Extra work found on site

An edit with `extra_work` is a line the handyman found on site. A new line is measured from the
minutes he stepped, and an existing line he changes is judged by the same steps. There is no
job-total envelope. Inside his time steps the result is an `offered` version; outside them it is
`held`, and an operator's approval makes it `offered` rather than `approved`. It replaces nothing
until the customer accepts it. The job's side is `packages/orchestration`.

Answered lines retain their answers and agreed charge, including the paid date-tier discount,
through the shared version-building boundary. Answered lines cannot be removed or have their
materials changed; extra work is added as new lines. Declined work stays outside the total,
invoice, pay and tasks; only new work is priced. Accepting the offer accepts its new lines.
Proved by `apps/api/src/quote-choice.test.ts` and `src/decide-quote-lines.test.ts` (PRD 20–21).

Customer picks (21 Nov 2026): a scoped draft on a job nobody holds is approved by the system in the
same transaction (`approveForPicks`, approver `agent:picks`, recorded as `pricing.picksSend`, which the
database's `quote_versions_approver_check` requires) and its price link is queued (`quote.send_link`),
except for an agent draft [awaiting customer answers](#the-quote-agents-draft-wp5). A held draft
(outside the envelope) waits for Ben. So does any draft while the job's `nobody_to_offer` card is
open; the price writer raises that card when no vetted handyman covers the job's trades,
accreditations and area (`eligibleForJob` in `@handy-os/scheduling`, the same reading customer picks
matches by), so no customer is sent a page nobody can be booked from, and Ben assigning a handyman
from it sends the draft. A draft still unsent after two days reaches his queue, and
`declineUnsentQuote` is how he closes one
([a quote never sent](../orchestration/README.md#a-quote-never-sent)). A draft on a job a handyman
already holds (a requote of his booked job) is sent to him to approve instead. Proved by
`src/picks.test.ts` and `apps/api/src/picks-journeys.test.ts` (nobody vetted, nobody fits).

On approval, by the handyman, Ben or the [catalogue gate](../../docs/sku-auto-send.md), `deliverApprovedQuote` attempts to send the
quote link through the outbound gate. A failed or blocked send leaves the approval intact.
`quoteLinkWasSent` reads the gate's `sent` or `delivered` record for that version's link;
approval alone is not evidence of a send. For the resulting review messages and Work groups, see
[the web app README](../../apps/web/README.md).
Every time that moved is recorded on `estimate_adjustments`, against the line's category.

The floor and the ceiling the engine held each line to are stored on the line, so the price can be
audited from the rows. The step table, the step cap and his proposed labour share are settings. His
share is taken of the labour net of VAT: the VAT is Handy's as the seller. A receipt is added in full on top.
For the share preserved at approval and used for payment, see
[the money guide](../money/README.md#the-balance-invoice).

## A price checked before it goes

The founder's ruling 159 names the jobs a person looks at: Handy's own price for a big or complex
job waits for Ben, who checks it before the link goes. `reviewReasons` in
[`@handy-os/domain`](../domain/README.md#the-check-on-a-big-or-complex-price-srcreview-holdts) is the
rule; `quoteReviewReasons` (`src/review.ts`) reads the draft and its job for it. The money line is the
`quoting.review_line_pence` setting (£500 when unset), measured on what the customer would pay
booking the price now, and the founder changes it on **Settings**. A draft with an either-or pair
waits when any pick the customer may keep gives a reason: the draft as counted, each option kept in
turn, and every dearer option kept together; its time on site is judged on the longer of each pair.
Where keeping a dearer option costs more, Ben's card gives that figure beside the counted one
(`dearestPickPence`). The **Keep an eye** badge reads the same picks while a pair is open.

- `approveForPicks` holds such a draft: it stays a `draft`, keeps why under `pricing.review`, records
  `quote.version_held_for_review` and raises Ben's one `quote_review` card for the job. A held price
  keeps waiting if the money line moves afterwards. No handyman can change it.
- `releaseHeldPrice` is Ben passing the version he saw: it records
  `quote.version_review_released`, the system approves it as Handy's own price (`agent:picks`) and
  the link is queued, as for any other.
- `passUnheldPrice` records the same release when Ben sends a
  [quote left unsent](../orchestration/README.md#a-quote-never-sent) that is big or complex and was
  never held. A held price has its own card and none for being unsent.
- A price he released or passed counts as checked by a person for a customer who asks who priced it
  (`quotePricedBy`).
- `reviseHeldPrice` is Ben changing a line's time or removing a line: the price writer writes a new
  draft and holds that one, even under the money line, so he reads its price before he sends it.
- A redraft replaces a held price and closes its card. Ben cannot close the card by hand: he sends
  the price or changes it. A job that ends, such as one closed as work Handy does not do, takes the
  card away.
- A re-issue of a lapsed price already approved is not checked again.
- Ben's own manual price (`startManualQuote`) is not checked: he set it, so it is bookable at once.
  It still carries the badge where it qualifies.
- `keepAnEyeOf` reads which open jobs carry Ben's keep-an-eye badge: **big** (the money line),
  **complex** (any other reason) or **commercial** (a landlord, a managing agent or business
  premises as the desk reads the job's place, or a company the customer has named). Commercial alone
  holds nothing and notifies nobody (ruling 251).

Proved by `src/review.test.ts` and `apps/api/src/held-price.test.ts`.

## The quote agent's draft (WP5)

A scoped job's draft is the quote agent's (`packages/agents/src/quoting/quote-agent.ts`) unless
the business's `quoting.drafter` setting is `engine` (the quote agent is the default, call C4a of
22 Oct 2026). The agent proposes, per line, the category, time, materials, assumptions, exclusions
and scope steps, and for the quote its open questions, headline, one-line summary and explanation.
This package prices them and stores them; no model is in the price.

```
draftAgentQuote           the agent's lines -> Handy's price card and the price factors -> a draft version, or a redraft that supersedes
recordQuoteClarification  the handyman answers the draft's questions; a redraft is queued (quote.redraft)
sendQuoteBack             his reason, the line (or the whole quote) and his note, as that answer (POST /quote/send-back)
flagVisitNeeded           he must see the job first: a held visit_needed card for Ben
```

`flagVisitNeeded` accepts an assigned handyman's draft that is not awaiting a redraft, with a
reason and optionally a line on that version. It takes the same job lock as quote decisions and
clarification, then reloads the version before validating it. One open `visit_needed` card per job
holds handyman approval, edits and edit previews until Ben closes it; Ben may still decide the
draft himself. Flagging books no visit and sends nothing to the customer. Proved by
`src/agent-quote.test.ts`; the controls and status are described in the
[web app guide](../../apps/web/README.md).

- **Priced at Handy's price card, through the price factors.** The customer's price is the same
  whoever does the work (call C5a). Each line costs its minutes at the card's rate for its category,
  plus each price-list material at cost with the card's markup, then the business's rules run in a
  fixed order, and the job is topped up to the card's minimum charge.
  - The card is the `quoting.price_card` setting (`DEFAULT_PRICE_CARD` when unset): versioned, an
    hourly rate and a minimum per category, and a per-area hook that is off. A stored card is read
    as it was saved, so a new default minimum reaches it only when the founder saves it in settings
    (`tvMountMinimumPence` for TV mounting).
  - A line can record minutes of extras (a TV mount's cable work). The category floor holds the
    rest of its time and the extras are charged on top at its rate. An edit of the quote keeps the
    recorded minutes while the line keeps its category, up to the line's new time. Proved by
    `src/agent-quote.test.ts`.
  - The rules are `quoting.price_factors` over `DEFAULT_PRICE_FACTORS`: the category floor, the
    time block (4 hours on site 5% off labour, 8 hours 10%) and whole pounds are on; the legacy
    hourly revenue guard (`minimum_margin`), the structural costs, the returning-customer cap, the
    account-terms hook and the tier-capacity hook are off. Flex and Relax are at their published
    10% and 15% off labour (the founder's decision of 14 Nov 2026). Switched on, the tier-capacity
    hook is Flex while thin (hos-day-packer-strategy): under 60% forward utilisation Flex is 15%
    off labour and Relax 20%, from there the published figures. Optional customer-type discounts and demand pricing are governed by the
    [confirmed commercial policy](#confirmed-commercial-pricing-off-by-default).
  - The [final contribution floor](#final-contribution-floor) runs after these factors. The
    price-card adapter leaves `marginCheckPassed` false until that validator passes.
  - The arithmetic is `priceWithFactors` in `@handy-os/domain`. No model sees a figure.
  - The version keeps every rule as an entry of `pricing.factors` (name, version, stage, what it
    applies to, its inputs, its effect, its effect on each line, the version of the settings it ran
    at), the date tiers among them, and `pricing.factorBasis`, which prices it again
    (`replayPriceFactors`). A handyman's edit is priced on the same basis. Carried-forward amounts
    record the prior version and line key; reissue uplifts are separate adjustments, so replay
    reproduces the stored total. Per-line effects follow stored line order, including zero positions
    for declined lines.
  - His pay is never the price, and a version keeps the basis it was priced with (`payOf`). In
    order: the handyman's own card (his `contractor_rate_cards` row), else an hourly card the
    business has stored (`quoting.rate_card`), is `pricing.payRateCard`, and pays its hourly rate on
    the time kept. With neither, the pay tiers (`quoting.pay_tiers`, `DEFAULT_PAY_TIERS`, the old
    app's EVE pay) are `pricing.payTiers`: each line pays the larger of his trade tier's share of
    its labour price (45, 50 or 55%) and his tier's hourly floor (£16 to £28), and the job at least
    his tier's visit minimum (£40 to £60), in whole pounds (`tierPay` in `@handy-os/domain`,
    `payAtTiers`). The labour price is the line's before any customer discount, with its VAT, unless
    the setting's `shareOf` takes the VAT out. With the tiers switched off the default hourly card
    pays. A different assignee moves the pay basis, not the price. A version priced before the
    price card is still priced at its handyman's card, and pays his share of the labour.
  - Proved by `src/agent-quote.test.ts`, `src/price-factors.test.ts`, `src/rates.test.ts`,
    `packages/domain/src/price-factors.test.ts` and `packages/domain/src/pay-tiers.test.ts`.
  - The quote suite's totals (`packages/evals/fixtures/quote`) are this arithmetic, every rule off
    unless a fixture names its `price_factors`, verified in `tools/evals/agents.test.ts`.
- **Each line keeps its scope steps, and the draft its headline.** The steps are on
  `quote_lines.scope_steps` and carry through edits; the headline and one-line summary are the
  version's `messaging`, for the quote page. Proved by `src/price-factors.test.ts`.
- **Scoped metadata stays with each line.** Category, assumptions and exclusions reach generation and stored facts on first drafts and redrafts. Proved by `apps/worker/src/quote-agent-journeys.test.ts`.
- **A draft awaiting customer answers stays with the desk.** With `awaitingAnswers`,
  `draftAgentQuote` stores the version without queuing an offer or a handyman approval notice.
  The replacement draft after the answers can proceed through the usual notification path.
  The [worker lane](../../apps/worker/README.md#the-quote-agent-lane-wp5) owns the drafting and replay contract.
- **Nothing off the price list.** A material is cited as `sku:<code>`, and one that is not on the
  list is refused. Proved by `src/agent-quote.test.ts`.
- **Every line has a status.** A draft's lines are `proposed`. They become `approved_by_handyman`
  with the version, whether he approves it as it stands, edits it, or the operator approves it from
  his queue. Each human approval writes a `quote.line_status_set` event. Auto-authorized versions
  retain proposed lines until the customer answers; see the [auto-send guide](../../docs/sku-auto-send.md).
  Proved by `src/agent-quote.test.ts`.
- **The customer answers each line once (WP7).** `decideQuoteLines` takes the approved version's
  lines to `accepted`, or `declined` for the lines left out, each with its `quote.line_status_set`
  event, in the caller's transaction. Revisions preserve recorded answers; newly added lines can
  still be answered once. The same answers again write nothing; different ones, a line
  the quote does not have, or answers that keep nothing are refused (`QuoteLinesFixedError`). The
  handyman's pay (`payOf`) leaves a declined line out. The lines kept are priced as if they were
  the whole quote (`keptLinesPriced`, the founder's call of 22 Nov 2026): the version's price factor
  basis is replayed on them alone, so the time block (5% at 4 hours on site, 10% at 8) applies only
  while the jobs kept still qualify. The charge reads it, and `decideQuoteLines` writes each kept
  line's moved adjustment with a `quote.line_kept_repriced` event. Nothing crossed, no basis, stored
  lines the basis does not price penny for penny, an own price, an emergency rate or an active
  commercial policy leave the stored prices as they are. What the lines kept cost at a tier is
  `keptTierPrice`: the tier's discount or premium on its recorded basis (see date tiers below), or its
  stored price when every line is kept. Emergency charges instead follow the recorded attendance
  rate and minimum described above. Proved by `src/decide-quote-lines.test.ts` and the journey
  `customer-accepts-two-of-three-lines-and-pays-deposit` (`packages/evals/v1`).
- **An either-or pair counts one line.** A draft line may name the line it stands in place of
  (`insteadOf`); one that names no line, an option or a line already paired is
  refused (`QuoteEditRejectedError`). Both rows share `quote_lines.either_or`, and the one not
  counted is `spare`: it is in no total, deposit, pay or task, and the database allows one counted
  row per pair. The version's views list counted lines in `lines` and the others in
  `alternatives`; the pay reads take `lines`.
  - `decideQuoteLines` takes the pair's pick from the declines: declining the counted line alone
    keeps the other, whose row is then counted, and records `quote.version_option_kept`; declining
    both is refused.
  - Every pick is priced from the version's basis and held to the contribution floor. A pick below it
    raises an alert for Ben but does not itself hold the draft for him. The handyman's approval is
    refused, and so is Ben's of a held version with such a pick, so it needs an edit that makes the
    pick pass, or a redraft. Under customer picks the draft goes out as priced, as one with a counted
    price below the floor does.
  - The handyman times and approves an option like any line: it is in his view, his edit reprices and
    floor-checks it, and its changed time, its missing estimate or his passing it to Ben count as a
    line's do. No total and none of the pay he is shown adds it. On the Feed it is a part after the
    line it would replace, until the customer keeps one of the two (`packages/orchestration/README.md`).
  - Where Ben's card names a line (out of bounds, a visit needed, a quote never sent) an option reads
    "Or: …". The unsent quote's card and the held price's card list each open one after the lines,
    with its price, and on the held card he may change its time or remove it. Proved by
    `apps/api/src/quote-choice.test.ts`, `apps/api/src/unsent-quotes.test.ts` and
    `apps/api/src/held-price.test.ts`.
  - A price edit keeps the pair. Extra work, and an edit once the customer has answered, leave the
    option not kept behind.
  - A quote with a pair takes no commercial pricing experiment (`either_or`).
  - A date's priced days fit the longer pick (`longestPickMinutes`), and so does a job's time until
    it is booked (`jobNeeds`' `longestMinutes` in `@handy-os/scheduling`, which also asks the skills
    of both options). Handy's price's days are for the pick the page shows, and the page reads them
    again when she picks the other. Proved by `apps/api/src/picks-kept-lines.test.ts` and
    `apps/api/src/instant-days-parity.test.ts`.
  - A reissue takes its step on each pick's own price, so the pick kept is the lapsed price of that
    pick, stepped.
  - Proved by `src/decide-quote-lines.test.ts`.
- **A new version says what changed.** Every version that supersedes another stores a `diff` against
  it, line by line (`diffQuoteVersions` in `@handy-os/domain`): lines added, removed and changed,
  with time, labour, materials and total.
  - A redraft after the handyman's answer supersedes the draft, so version 2 carries that diff
    (PRD requirement 14).
  - Queue retries name that source version, return the same successor, and cannot replace another predecessor.
  - His answer is kept on the draft (`quote_versions.clarification`) and never in the event record.
    While it awaits a redraft, the price writer refuses handyman approval, edits and edit previews;
    these checks and recording the answer serialize on the job row. Proved by `src/agent-quote.test.ts`.
  - Proved by `src/agent-quote.test.ts`.
- **The date tiers are priced here, not by a model.** `flex_options` on the version holds each tier
  of `flex-tiers.json` (or the business's `quoting.flex_tiers`). For each tier it stores:
  - its rule: who picks the day, the window, and how many days the customer may offer;
  - its total at the tier's discount, with an explicit `discountBasis`: new quotes use `labour`
    and show "−10% on labour" (`discountLabel`, call C6a), rounded to the pound when `roundToWholePounds` is enabled
    (a tier that takes nothing off keeps the full total), and the deposit on that total;
  - on a version priced with the tier-capacity hook on, the Flex and Relax discounts moved within
    their published bounds by the diary as the draft read it (Pick a Day never moves);
  - the days `suggest_slots` gave, with their route reason, whether VROOM measured them, and what
    the route measured (`addedDriveMinutes`, `jobsThatDay`). Pick a Day gets every day of its reach;
  - for Pick a Day, its published `routeBands` and each day's `band` (hos-day-packer-strategy; the
    captain's Q1 of 27 Oct 2026, "handyman keeps premium"). The published amounts and route
    thresholds belong to [`flex-tiers.json`](flex-tiers.json), with optional overrides owned by the
    [confirmed commercial policy](#confirmed-commercial-pricing-off-by-default). The band is priced when the day is
    stored and held from then:
    set, retain and renewal writes merge every priced date into the version's `pricedBands`
    history, never replacing an existing band. A date that leaves the suggestions and returns
    keeps its original price (`bandedDays`). Once banded, the version stays banded even with no
    current suggestions, offering no Pick a Day date until suggestions return. The version records
    the bands as `pricing.factors` entry
    `date_route@v1`, moving nothing until a day is picked. A version whose days the route never
    measured offers Pick a Day as before (`routeBanded`). At checkout `recordDateRouteChoice` keeps
    the held day's band the booking charged on `pricing.dateRouteChosen` (event
    `quote.date_route_chosen`), refusing a nonzero charge that differs from the stored band.
    A choice charged no band, including emergency-rate work, clears any previous band record.
    The handyman keeps the charged band net of its VAT (`dateRoutePayPence`, `src/pay.ts`). Proved
    by `src/route-bands.test.ts` and `apps/api/src/quote-choice.test.ts`;
  - for Priority (call C3a, 22 Oct 2026): its published `premium` on labour, the total with it
    (`premiumPence`) and its label, and no days, since its days are the diary's when the customer
    looks. The tier-capacity hook never touches it; optional commercial overrides are owned by the
    [confirmed commercial policy](#confirmed-commercial-pricing-off-by-default). The version records
    it as its own `pricing.factors` entry, `priority_tier@v1`.
    Only Priority may carry a premium, with no discount, on a day the customer picks (Handy's price
    under customer picks sells it with no day, through `priorityPlaces` below).

  Legacy options without a labour basis retain their whole-price discount and bare percentage
  label. Edits, extra work and reissues inherit that basis. Partial acceptance and recomputed legacy
  options round the discounted total to pence first, then to whole pounds when configured; labour
  options round the labour discount to pence before subtracting it. Checkout allocates a legacy
  discount over line gross amounts, and a labour discount over labour.

  Date-only refreshes preserve every stored tier price, discount and basis, changing only days.
  Duration edits and both reissues first filter inherited days through the scheduling resolver,
  then enqueue `quote.flex_refresh` in the version transaction. The worker checks every feasible
  day in each non-Priority tier's horizon through `suggest_slots`, including packed work and booked
  halves, excluding Priority's reserved reach for Pick a Day and Flex. The worker and quote page
  share `priorityReachEnds` (`src/date-tiers.ts`); the [API guide](../../apps/api/README.md) owns
  the date-choice rules. Relax retains its whole horizon; Priority reads live diary capacity on the quote page.
  Where Priority is sold with no day picked, as a faster Handy's price, `priorityPlaces` (beside it)
  gives every open place in its reach and the last day promised, never past the customer's window.
  `retainQuoteFlexDays` updates only the standing version, once per version, retaining inherited
  date order and route reasons with the planner-verified slots. Standing identity follows lifecycle
  status, including after a newer held edit is declined. Pending refreshes, including those queued
  on approval, follow successor versions created before they run.

  On the customer's first quote-link open, or when a Flex or Relax tier (or a banded Pick a Day) has
  no suggested day still available, `quote.flex_renew` asks the worker for fresh suggestions. Only in-flight work
  is deduplicated; renewal can recur on the same day. `renewQuoteFlexDays` writes only to the
  standing version and preserves prices. The page indicates that dates are refreshing; when no
  bookable dates remain it raises a no-bookable-dates card for Ben, cleared when dates return.
  Covered by `apps/api/src/booking-diary.test.ts`.

  An assignee change clears the old days and queues `quote.refresh_flex` to regenerate suggestions
  for the new handyman. Both paths record `quote.flex_options_set` through the price writer.
  A tier list without Pick a Day at full price, with a premium on any tier but Priority, or with
  route bands on any tier but Pick a Day, is refused. This is what the customer's date choice
  (WP7) reads. Proved by `src/agent-quote.test.ts`, `packages/domain/src/flex.test.ts` and
  `apps/worker/src/quote-agent-journeys.test.ts`.

First reissues and renewals retain the agent's questions, explanation and pricing identity,
recompute tier prices from the reissued total, and record the diff. Proved by
`src/agent-quote.test.ts`.

- **No send without an approver.** `deliverApprovedQuote` sends nothing for a version that is not
  `approved` with its `approved_by` recorded, whoever calls it. The
  [catalogue gate](../../docs/sku-auto-send.md) can supply authorization instead of a human.
  Proved by `src/price-writer.test.ts` and `src/agent-quote.test.ts`.

The tier defaults, booking-choice rules, legacy provenance and unsigned assumptions are owned by
[`flex-tiers.json`](flex-tiers.json). The values remain a PRD open question until signed off;
a business can override them through `quoting.flex_tiers`.

## The quote message

The founder, 26 Nov 2026: the WhatsApp words that take a customer her quote are composed by the desk's
model to a framework, not fixed. `deliverQuoteNow` and `deliverApprovedQuote` take a `compose`
(`quoteMessageComposer` in @handy-os/agents), and every delivery passes one: the lead's own turn when
the quote goes on it (the message is that turn's reply), the queued `quote.send_link`, and the
handyman's or Ben's approval through the API. Where the composer fails, its words are refused after
its retries, it drops the link, or none is wired, the short fixed message goes (`quoteFallbackWords`:
the greeting, the link and the sign-off). Outside her window the approved templates go as before, and
the email keeps the fixed words (`quoteReadyWords`). Handy's price approved under picks still queues its
send at once; the turn that made it and the queue share the version's key at the gate, so one message
goes whichever is first. Proved by `price-writer.test.ts` ("sends the composer's words", "sends the
short fixed message") and golden conversation 219.

A link recorded as sent also queues the quote's follow-ups, timed from the message that carried it
(`follow-up-times.ts`, `follow-up-queue.ts`). The
[worker guide](../../apps/worker/README.md#follow-ups-to-a-quote-nobody-has-booked) owns when they
go and when they do not.

## A change to the work re-prices itself

Since 26 Nov 2026 the desk confirms a change before it re-prices: it answers her, asks once whether to
update her quote, and re-prices only on her yes ([the agents guide](../agents/README.md)). A change that
moves nothing is told as standing and never frozen.

The founder, 24 Nov 2026: a customer who has her quote and says something that may change the work is
no longer left with a hidden quote until Ben acts. Where the price that stands is Handy's own
(`repriceableVersion`: approved by `agent:picks`, on the job's current scope, before she has accepted
it), the desk asks for a redraft from it with `keepIfUnchanged` (`draftAgentQuote`):

- **The same charge keeps the standing version.** The redraft is written inside a savepoint and read
  back as stored; when it charges what the standing version charges (`sameCharge`: the same lines in
  the same order, each with the same time, labour, materials charge and adjustment, the same
  materials by what, how many, unit cost and who supplies them, and the same total, materials total
  and deposit) the savepoint is undone. Nothing is superseded, no checkout is closed, no event is
  written, and her price lock stands. The wording of a line is not a charge.
- **A different charge replaces it.** The new version supersedes the old as any redraft of Handy's
  price does, is approved by `agent:picks` and its link queued. Its own price lock starts when she
  next opens it, as a reissue's does (answer 142): a lock holds one version's price, and the work is
  no longer what that price was for. Its message tells it as an update (`QuoteMessageFacts.updated`,
  see [the quote message](#the-quote-message)).
- **A quote a person stands behind is not re-priced underneath him**, nor one on a booked job:
  `repriceableVersion` is null and the change is held for a person, whose card says the quote is
  frozen (`QUOTE_FROZEN` in @handy-os/desk).

`quoteLinkStandingOf` answers where a job's quote link stands, as her page would: `open`, `expired`,
`repricing`, `frozen`, `accepted` or `none`. The desk reads it on every turn so it never sends a
customer to a link that will not let her book. Proved by `picks.test.ts` ("a re-price after the
customer changed the work", "Ben's card for a quote frozen by a change held for a person") and the
golden conversations 217 and 218 (`tools/conversations/play.test.ts`).

## The service options

Priced service options are available to anyone who chooses them (`SERVICE_OPTIONS` in
`packages/contracts`). Confirmed customer-type adjustments are governed separately by the
[commercial policy](#confirmed-commercial-pricing-off-by-default).

The [settings schema and `DEFAULT_SERVICE_OPTIONS`](src/quote-agent-settings.ts) own the
available options, default prices, labels and minutes. Their legacy-price provenance and draft
status are recorded in [pricing provenance](../../docs/pricing-provenance.md#the-service-options).
Priority dates remain a [date tier](#the-quote-agents-draft-wp5), rather than an additional option.
Contract account rate cards for landlords and agencies remain future work.

- **Shared option rules.** The prices are the `quoting.service_options` setting
  (`DEFAULT_SERVICE_OPTIONS` until a business sets its own; a row names only the options it
  changes, and an option switched off is not offered). An option's price is its fixed amount plus
  its percentage of what the work the customer keeps comes to at their date tier, including VAT
  and any Priority premium or charged Pick a Day route band
  (`serviceOptionPence` in `@handy-os/domain`). The option rules do not depend on customer type or
  history; percentage charges reflect the work total, including any
  [confirmed commercial adjustments](#confirmed-commercial-pricing-off-by-default).
  `apps/api/src/service-options.test.ts` proves the shared rules for returning and new customers.
- **Where they are offered.** On an approved version priced at Handy's price card
  (`pricing.factorBasis`): every quote agent draft and every edit of one. A version priced before
  the card, an engine draft or Ben's manual quote offers none, because its pay is a share of the
  labour, not the handyman's own card on his time.
- **Chosen with the booking, then lines of the quote.** The customer's page shows them before
  booking, and the checkout prices the ones chosen again. In the checkout's transaction, after the
  answers, `addServiceOptionLines` adds each as an `accepted` line of the approved version: key
  `service_option:<option>`, price basis `service_option`, category `other`, its minutes as its
  baseline time, at the work's VAT rate. Each line has its `quote.line_priced` event, and the choice has
  `quote.service_options_chosen`. The same options again write nothing. Once chosen, other options
  are refused (`QuoteLinesFixedError`), as answers are.
- **Recorded in the factor record.** The version's `pricing.factors` gains a `service_option` entry
  beside the date tier: stage `customer_choice`, each option with its line key, fixed amount,
  percentage and the work it was priced on, its effect on its own line, and the settings version.
  Every other entry is padded with zeros so each keeps one effect per line. The work's own lines,
  its total and `pricing.factorBasis` are untouched, so `replayPriceFactors` still prices the work
  as it stood.
- **Charged after the tier.** A date tier's discount or Priority premium is on the work only.
  The options are priced on that charged work and carry no further tier adjustment
  (`recordedQuoteChoices.charge` in `apps/api`).
- **Carried with the job.** An option line is an answered line, so extra work carries it forward
  at its agreed charge, like any other. A lapsed quote issued again (`reissueQuote`) is the work
  issued again: options chosen before it lapsed are left behind, and the new version offers them
  afresh. Its price is held (`labourBasisOf`), and its minutes are the
  baseline the handyman's time steps measure from.
- **How the handyman is paid for each (call C5a: Handy's card sets the price, his own card sets his
  pay).** An option pays his own card's hourly rate on its minutes, like any line kept (`payOf`):
  the minutes come from the option's configured rule. An option with no minutes adds nothing to
  his pay. Each option is a task of his booking, including one with no minutes.

## The materials database

The quote agent's `materials_catalogue` reads the price list (`skus`, `kind = 'material'`). The
materials database is the catalogue in that same table, supporting supplier imports alongside manually
entered items. The
quote agent never calls a supplier. It reads what the last runs left on the price list. Supplier latency does not block quoting; stale items are filtered as described below. A quote's materials are copied onto
its lines when it is priced, so a run never moves a price a customer has seen.

- **Where items come from.** The `materials.sourcing` setting routes each material group
  (`MATERIAL_GROUPS` in `packages/contracts`) to `screwfix` or `merchant`. Timber, sheet,
  plasterboard, aggregates and bulk paint go to a merchant. Fixings, fittings, sealants, small
  electrical, small plumbing, decorating, tiling and consumables go to Screwfix (the captain's split,
  22 Oct 2026). A run brings in only the groups its supplier is routed, and counts the rest as
  `routed_elsewhere`. For recognised suppliers with a material group, the agent sees only items
  whose group is routed to that supplier. Active, fresh items are ordered by matching job category
  first, then SKU code, and capped by `materials.catalogue_limit`.
- **Screwfix, through Apify** (`src/materials/screwfix-apify.ts`). This is the actor the old app's
  materials picker used (`sian.agency~screwfix-product-scraper`, overview mode). A run is a crawl:
  one actor run per allowlisted Screwfix category (`categoryPaths`), then one per top-up keyword
  (`keywords`), each item priced under that category's or keyword's job category and group. Only
  categories and keywords whose group is routed to Screwfix are crawled. The trade cost is
  Screwfix's own price ex VAT; an item without one is left out, never worked back from the counter
  price (some items are zero-rated). The item's breadcrumb trail is kept as its supplier category,
  with its picture, page, brand, counter price, a pack size read from its name, and when Apify
  fetched it. The token is `APIFY_TOKEN`, sent in the Authorization header; see
  [deployment configuration](../../docs/deploy.md#materials-import) for enabling the import, the
  cost and the spend cap.
- **The allow list** (`screwfix-categories.json`, the `materials.screwfix_categories` setting). It
  holds the Screwfix categories that carry materials a handyman fits or uses up on a job, each with
  its path after `/c/` on screwfix.com, its material group and its job category. Tools, workwear,
  storage, garden equipment, heating appliances and what Handy does not fit are left out. The file
  also records the categories flagged for the captain (tool accessories consumed on the job, and a
  few Handy may not fit, plus interior and exterior paints because bulk paint comes from the
  merchant) and the departments excluded, with rough product counts. It is a draft for
  the captain's review. A business replaces the list through the setting, so Ben can add or drop a
  category without code.
- **The keyword top-up** (`materials-seed.json`, `materials.seed_keywords`). These are the earlier
  seed keywords, searched after the categories for specific items the crawl misses, up to
  `materials.max_results_per_keyword` (12) each. The list is a draft for the captain's review.
- **A merchant's trade price list** (`src/materials/trade-price-list.ts`). This is a CSV export from
  the business's trade account, for any merchant in `MATERIAL_SUPPLIERS` (Travis Perkins, Jewson,
  Selco). Which merchant is still open with the captain. The file's headings can be mapped to `sku`,
  `name`, `trade_price` (£ ex VAT), `unit`, `price_inc_vat`, `category`, `group`, `brand`, `url` and
  `supplier_category`. A category or group can also be given for the whole file. To bring one in, run
  `pnpm exec tsx tools/materials/import-price-list.ts --business <uuid> --by <party uuid> --supplier selco --file prices.csv`.
  It previews by default and writes only with `--apply`, which requires `DATABASE_URL`.
  Use repeatable `--column "sku=Product Code"` options to map headings, `--category` and `--group`
  for file-wide defaults, and `--exported-at <ISO timestamp>` for the price capture time. Without
  `--exported-at`, the import time is used.
- **One write path** (`src/materials/catalogue-import.ts`, `recordMaterialImport`). A price list
  is one call in one transaction. A crawl writes each page of a dataset with its own call, on a run
  it opened first (`openMaterialImport`), and closes it at the end (`closeMaterialImport`):
  - An item is found again by its supplier and item number.
  - A new item gets the code `<PREFIX>-<item number>` (`SFX-469JE`) and a `sku.added` event.
  - Each added or refreshed item gets a `sku.priced` event naming the run, with the previous cost.
    Existing items are locked before deriving updates and the previous cost. An older capture leaves
    the stored item unchanged, emits no price event, and is counted as `older_snapshot`; the update
    also guards the capture timestamp. The price history is therefore the event record.
  - An item two categories both list is priced once in a crawl, by the step that met it first.
  - The run itself is a `material_imports` row with supplier, source, outcome, counts, timestamps
    and the initiating actor. Its detail holds skip counts and any failure reason, and for a crawl
    its plan, its spend so far and how each step ended. It never holds item contents or personal
    details. A crawl's row is `running` while it is read in, with `step`, `items_read` and the
    step's Apify run and dataset saying how far it got. `material_import.started` and
    `material_import.progressed` record that; `material_import.recorded` holds the end: supplier,
    source, outcome and counts.
  - At the end of the plan, a crawl is recorded as failed if no step has status `SUCCEEDED`,
    including when nothing is routed to Screwfix. Whatever pages it read stay written; nothing
    else is touched. Reaching the spend cap closes the crawl as completed, as described below.
  - Nothing is deleted. An item a supplier stops listing simply goes stale.
- **Staleness.** An imported price older than `materials.stale_after_days` (30) is hidden from the
  agent. An item a person entered has no captured price and never goes stale. The catalogue's
  filters run in the database, as an imported catalogue is thousands of rows.
- **The clock** (`apps/worker/src/materials-import.ts`). With `APIFY_TOKEN` set, the worker enqueues
  `materials.import` at startup. Startup and the first slice of each run schedule the first grid day
  after the current day, at 03:00 UTC, using `materials.reprice_interval_days` (7). A delayed run
  therefore skips past grid days. Startup does not scrape immediately. The run days sit on a fixed
  grid, so a redeploy never starts a second chain.
- **Cadence.** Every run tops up by keyword. A run also crawls the categories when no run in the last
  `materials.category_crawl_interval_days` (28, so monthly on the weekly grid) read every category
  step in its frozen plan to the end with status `SUCCEEDED`, without `detail.stoppedBy`. A capped
  crawl or a failed, stopped or unstarted category step leaves categories due at the next run,
  even when the crawl itself ends `completed`. The captain chooses the cadence through these two
  settings.
- **Slices** (`src/materials/imports.ts`, `runScrewfixImport`). A crawl is read in slices of about
  three minutes, inside the queue's five-minute lease. Each slice starts the step's actor run if it
  has none, reads its dataset 500 items a page, and moves to the next step once the actor run has
  ended and its items are read. Each of those is its own transaction, fenced by the queue claim.
  A slice enqueues the next, named for its number, at once or after a minute if Apify has nothing
  new yet. A killed slice loses at most the page in hand, and the next slice carries on from the
  row. A crawl still running when a later run begins was cut off; it is closed as failed.
  An actor run started just before its slice died is unknown to the row and is started again, so
  repeated interruptions at that point can pay for the same step again.
- **Spend cap** (`materials.apify_max_charge_usd`, $25). Before each actor run starts, what the run
  has cost so far is taken from the cap: each start and each item read, at the actor's published
  price. The actor run is limited to what is left, through its `maxResults` and Apify's own
  `maxItems` and `maxTotalChargeUsd`, so Apify stops it there. When nothing is left the crawl ends,
  completed, with `stoppedBy: spend_cap`. The steps it did not reach keep their prices.
- **The markup** is not a materials setting. It is one business percentage on the cost ex VAT, held once in
  `pricing.materials_margin_percent`: the engine prices with it, and the price card and the default
  rate card (`quoting.price_card`, `quoting.rate_card`) take it when they are read, so a stored card
  cannot carry a markup of its own and the setter refuses one (`settings-registry.test.ts`). A
  handyman's own card does not set the customer's markup. The [pricing schema and defaults](src/settings.ts)
  own its supported range and default.
- **Proof.** `src/materials/materials.test.ts` covers the crawl (cadence, resuming an interrupted
  crawl without pricing anything twice, leaving the unreached items alone, the spend cap, failed
  and stopped actor runs, polling), the trade price list, the settings, the allow list and what the
  agent is shown. It replays recorded Apify datasets (`src/materials/fixtures/`), which are
  constructed because no live scrape has been run yet. `apps/worker/src/materials-import.test.ts`
  covers the clock and the slices on the queue.

Provenance: the old app's `server/materials-service.ts`, `materials-routes.ts` and `cron.ts` were
read for the actor's input and output shape only. No file, item, price or credential was copied, and
none of what was read names a person. The old app scraped live on every search and refreshed nothing
on a schedule. Here the scrape runs only on the clock.

## Settings

Typed rows in `settings` under `pricing.<name>`, validated when read (`src/settings.ts`). A row that
does not hold a valid value is ignored, its default stands, and the read reports the key. The quote
agent's settings are under `quoting.<name>` (`src/quote-agent-settings.ts`): `quoting.drafter`,
`quoting.rate_card`, `quoting.pay_tiers`, `quoting.price_card`, `quoting.price_factors`, `quoting.welcome_gift`,
`quoting.service_options` and `quoting.flex_tiers`, validated the same way. The materials database's settings are under
`materials.<name>` (`src/materials/settings.ts`), validated the same way.

`quoting.quote_page` is how the customer's quote page is set out, never a price: `experiments` names
which of the page's four A/B tests are running (`QUOTE_PAGE_EXPERIMENTS` in contracts: the page, the
default day, the bar's theme, the gift card), and `walletVisitDays` offers the visit day inside the
wallet sheet. Everything is off by default, so every link sees the Express baseline. A running test
splits quote links evenly over its variants by a stable hash of the link (`quotePageVariation`, over
`assignVariant` in domain), and two tests split the same links independently. `src/quote-page.ts`
also keeps the page's interactions (`recordQuotePageInteraction`): events of type
`quote_page.interaction` on the one event record, each kind once for a quote version, with the
variation the link was shown. An interaction names its quote version and no job, so it is never on
the desk's timeline of a job. That record is what the tests are read from; there is no analytics
vendor.

## VAT

Each quote line records the rate it was priced under (`vat_rate_bps`): the standard rate when the
business is registered, none when it is not. Revisions retain answered lines' original rates,
including in the pay preview; only new lines use the current rate. Proved by
`src/price-writer.test.ts`. The price is what the customer pays, so the VAT is inside it.
`packages/money` takes the accepted quote's lines from here; it prices nothing.

## Tests

Fakes only: `@handy-os/quoting/testing` has a model client and an agent runner that answer from a
script, and the fixture price list. No test calls a model.

## Not here

The customer's quote page (`apps/api`, `apps/web`), the deposit (`packages/money`), matching a
service SKU to free text, a live run of the materials import (none has been run), and the model client itself (`packages/agents` supplies
it). Sending the approved quote's link is `deliverApprovedQuote`: the quote's own token, through the
outbound gate. Production supplies the public site origin derived from `SITE_ADDRESS`; service callers
may supply `publicSiteOrigin` or use the business setting `app.public_origin`. The supplied origin takes
precedence and must be HTTP(S), without credentials, a path, query or fragment. Missing or invalid
configuration returns `false` without sending or undoing approval. Within the WhatsApp session the
link goes as free text; outside it the outbound gate resolves the approved `quote_ready_link` template.

A customer who texts, or whose number
[WhatsApp has refused](../comms/README.md#a-number-whatsapp-has-refused-srcsms-policyts), gets the
approved quote-ready words by SMS (`quoteTextWords`), with no composed words, call line or update
wording, and a job named at more length than a slot holds is called "your job". What the lead
wrote on that turn as an answer goes as [the desk's own reply](../agents/README.md) instead. One
with only an email, who last wrote by email or by a form that left no mobile, gets the fixed email
on the first try, and so does one whose text cannot go because the number is not a mobile. A
delivery report that refuses the number after the link counted as sent queues it again
(`requeueRefusedQuoteLink`). No second channel is tried while an earlier try is pending or unknown.
Proved by
`src/price-writer.test.ts` ("sending the approved quote where WhatsApp cannot take it") and, for the
delivery report, [`webhooks.test.ts`](../../apps/api/src/webhooks.test.ts).

Where the engine came from, and what changed on the way: `docs/pricing-provenance.md`.

### Confirmed commercial pricing (off by default)

`quoting.price_factors.commercial` enables the version-1 commercial policy. Production defaults to
`enabled: false`; the invented `quote-verified-portfolio-initial` eval fixture explicitly enables the
initial profile. Enabling needs an explicit `startedAt`. The original launch tariff and old replay
bases retain their arithmetic when the switch is off. The tier-capacity hook keeps its original
14-day horizon starting today and includes live holds; only the commercial demand factor
uses booked-only utilisation starting tomorrow.

Only `confirmCommercialFact` can project bundle/portfolio eligibility. It checks the staff member's
`approvals.decide` capability and records a business/job/customer-scoped confirmation event. This
verifies a fact, rather than approving a non-standard price. Neither inferred customer context nor
protected traits/proxies are price inputs. A bundle names at least two scope lines on one visit;
declining a confirmed member needs a replacement quote, rather than retaining a vanished bundle
discount. Confirmation events retain the exact member keys; legacy count-only events fall back to
the current scope keys.
An individual portfolio discount is 5% of eligible labour, capped at £20. The matching one-visit
bundle discount uses the same limit. These are alternative eligibility reasons for one customer-type discount, sharing the segment
ceiling of 5%/£20. When both apply, the larger enabled discount is used once (bundle wins a tie).

Demand uses the resolver's confirmed booked minutes divided by its published available minutes
for the next 14 complete UK dates, including fully booked days. Holds are excluded.
No vouched capacity, inconsistent counts or stale measurements mean no demand premium. Initial busy
pricing is +5% at 85% utilisation, capped at £20. Stretch steps to +10% at 90% and +15% at 95%, capped
at £45. Baseline labour is after deterministic card/category/time-block rules, before commercial
movements. Materials and the agreed handyman pay are unchanged.

Service-option rules and date rounding are frozen with the commercial snapshot, including for
partial acceptance; historical quotes without that snapshot retain the live-settings fallback.
Percentage extras consume the same
combined envelope, with exact rounding for every offered option.

The default 5% standard-price holdout is a stable hash of business/customer identity and an immutable
experiment salt. Fresh snapshots start at the initial profile. After 21 days (configurable from 14
to 28), at least 100 eligible treatment views and 20 eligible control views with paid observations in both arms permit
stretch. The metric is paid offers within seven days per first viewed quote, comparing the latest 28 days
of equally matured first exposures. Renewed versions never count the same quote twice. Maturation is equal
in both arms, one observation per quote, and 14 days of matured exposure coverage in each arm.
A late burst of views cannot substitute for observed weeks. Quotes with no commercial movement
eligibility do not supply promotion evidence. Counts and uncertainty can be replayed from the frozen
comparison. `monitorCommercialPricing` runs before fresh drafts and can be called by a daily worker
pass. A relative acceptance decline of at least 10% halves only the affected factor and raises an
informational desk card. A fresh observation window of snapshots captured after that pullback is
required for another pullback. Promotion and
factor scales are written through the settings writer and its history, with the notice in the same
transaction. Each of bundle, portfolio, demand and date-product changes has a kill switch.

Date-product pullbacks scale movement from the frozen neutral tariff. Flex/Relax interpolate from
each neutral discount; Priority scales the difference between the two computed premiums after
each tariff applies its own rounding and caps, on the same accepted-labour basis. These rules also
apply when the customer keeps only part of the scope (`src/commercial-composition.test.ts`).

Stretch offers Priority at the configured 25–30% (default 25%), £25–£90; Flex/Relax at −5%/−10% when
busy; ordinary −10%/−15% and quiet −15%/−20% remain. Pick a Day's far route band grows to £40 and an
actually offered weekend adds its configured service premium (default £10). By the firstmate
decision, evening premiums are deferred: `eveningPence` remains configured and will apply once
evening service windows are offered. Current offers and their envelope use only the weekend premium.
The proposer reduces coefficients before advertising, so every exact rounded date outcome fits
−5%/+10%, £30 initially, or −5%/+20%, £60 at stretch, against the neutral same-scope/date comparator.
The same envelope is enforced for the lines actually accepted, using neutral labour after its
allocated time-block discount; structural fees, minimum-charge top-ups and other adjustments do not
increase its bounds. Tier pricing keeps its inclusive basis. Existing reissue-uplift price locks
retain their separate policy. Route/service changes also consume this envelope. The actual percentage
and pence are displayed,
including a combined-limit line if needed; no larger discount is advertised and silently reduced.

The draft freezes policy, facts, diary quality/denominator, cohort, coefficients and the neutral date
configuration in `pricing.factorBasis`. The price record explains every movement and replays it.
Edits reuse that basis; route refreshes preserve stored prices; page visits never resample. The
customer receives only `{label, pence, reason}` adjustment lines. Commercial pricing remains
default-off. The separate [final contribution floor](#final-contribution-floor) (`hos-profit-floor`)
owns the contribution check; commercial movement bounds do not replace it.

## Materials in a quote

A material on a quote line is one of three things (`quote_line_materials.source`): a price-list item
(`price_list`, its cost the list's), a receipt (`receipt`, what was spent), or an allowance
(`allowance`: a named part the price list does not hold, at an estimated trade cost, charged at the
mark-up like a listed item and shown to the customer as an estimate). `customer_supplies` is a flag on
a listed item or an allowance: it stays on the line and nothing is charged for it. A needed part is
never priced at nothing in silence: an allowance needs a cost, and a part with neither an item nor an
estimate is written on its line (`unresolved`) and asked as an open question.

A line with a part we supply keeps diary time for a materials trip: the price writer sets
`quote_lines.requires_material_collection`, false when the customer supplies every part on the line
or it has none. A receipt does not count, extra work found on site is not marked, and an answered
line keeps the mark it was answered with. The mark never reaches a price: the engine's collection fee
does not read it. [Scheduling](../scheduling/README.md) owns the minutes. Proved by
`src/agent-quote.test.ts` and `src/price-writer.test.ts`.

The quote agent reads the price list by search (`searchMaterialsCatalogue`) as well as by category.
The guide band is on labour only (`priceBand` in `@handy-os/domain` leaves the materials in Handy's
price where they are). `jobMaterialsOf` is what a handyman is shown: materials at cost, never a
customer price.

On the day he buys the materials and is repaid at cost by receipt. A receipt within what the quote
allowed for the line (or the job) is closed as checked by `system:materials` and is in his pay; one
above it stays on Ben's queue with the amount over, and the amount over is put to the customer as
extra work of materials alone (a line with no minutes, key `materials-...`) before the work continues.
