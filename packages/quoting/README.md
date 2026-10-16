# @handy-os/quoting

The pricing engine, the estimator, quote versions and quote links. This package owns the one price
writer.

## The rules

- **The engine sets the price.** Nobody types one. The engine's request has no field for a price,
  an edit that carries one is refused before anything else is read, and no table has a column a
  typed price could go in through the normal quote commands. The cutover-only
  `recordImportedQuote` preserves the old app's charged price as version 1 through the same writer;
  it does not reprice it, and an operator stands behind a price already sent.
- **One engine.** `price(request, { settings, skuLookup, llm })` in `src/engine.ts`. It reads nothing
  and writes nothing: the settings, the price list and the model are handed to it. `reprice` is the
  same arithmetic for a quote a person has edited; it takes no model, so it cannot call one.
- **One price writer.** A price is stored only by `src/price-writer.ts`. The lint refuses a write to
  `quote_versions`, `quote_lines` or `quote_line_materials` from any other file, and the database
  refuses a quote row written without its event.
- **One SKU table, one vocabulary.** `skus` holds services (a list price) and materials (a list
  cost). Every line, SKU and reference rate is in one of the 24 `JOB_CATEGORIES`.
- **Materials come from the price list, or from a receipt.** A price-list material is a row of
  `skus`. A receipt is the photo and the cost on it, flagged for a check afterwards, and is not a
  SKU. The engine adds the margin on a price-list row; a receipt is what he paid.
- **The estimator never prices.** Its output has no price field and its belt refuses a submission
  that carries one, in a field or in words.
- **A version is never edited.** A change of time, materials or lines is a new version the engine
  prices, which supersedes the old one.

## From a scoped job to an approved quote

```
draftQuoteFromIntake      scoped lines -> estimator -> engine -> version 1, status draft
approveOrEditQuote        the assigned handyman approves it, or changes the inputs
decideHeldQuote           the operator approves or declines what was outside the steps
acceptOfferedQuote        the customer accepts extra work found on site; it replaces the quote that stood
declineOfferedQuote       the customer declines extra work; the quote that stood is untouched
withdrawOfferWithin       extra work nobody answered is closed when the job is finished
reissueQuote              a lapsed quote issued again: once at five per cent more, once renewed
```

The model is called between two transactions, never inside one. If the estimator fails, the job
still gets a draft: every line priced from the reference rate and flagged, with the failure as the
reason.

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
come from the price list or receipt documents already stored on that job. No estimator or model is
called and the preview writes no rows or events.

`startManualQuote` requires operator authority and the reviewed preview key. It recalculates under
the current settings and catalogue; a changed price or scope requires a fresh review. It locks the
job, writes version 1 through the one price writer with typed events, and queues the existing offer
chain or the assigned handyman's approval notice. Retrying the same submission creates nothing
again. The operator's entered minutes form the reviewed baseline for the existing time steps, with
`timeSource: operator` preserving their provenance. The handyman reviews first; their approved quote
is delivered through the outbound gate to
the existing customer quote page, diary and deposit flow. This path creates no customer or enquiry.
Receipt costs still require an existing uploaded receipt and are flagged for Ben when approved.

Proved by `ben-manual-quote-to-deposit` in `packages/evals/v1`, played through production API routes
in `apps/api/src/manual-quote.test.ts`.

## The handyman's envelope

The assigned handyman may change, on his own job's quote:

- a line's **time**
- a line's **materials**, as items of the price list and quantities
- the **lines**: remove one, add a piece of work or a service from the catalogue
- the wording of a line's assumptions and what is not included

The engine recalculates. The result is **inside the envelope**, and approved in his name, when every
line's time is on the step grid of the estimate it is measured from, and at most `handymanMaxSteps`
steps either way (the default is one). The step table is `timeSteps`: 15 minutes under 2 hours, 30
minutes from 2 hours through 6 hours, and 1 hour above that. A line of free text he added, or one
the estimator could not measure, has no estimate and is outside. One step is his even when it moves
a short line by more than the old 25% band. A time that is not on a step is outside.

He may also add or remove price-list materials, and add a material that is not on the list from a
receipt photo. The receipt is priced from the receipt, flagged for the operator to check afterwards,
and does not hold the quote.

Otherwise it is **outside**: stored as a `held` version that nothing sends, with the reasons on it,
while the version that stood goes on standing. `listHeldQuoteVersions` is the operator's list. The
operator approves it, declines it, or edits the quote, and what the operator approves is approved
wherever it sits, except extra work (below).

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

An unassigned job's scoped draft queues `offer.start` in the same transaction. The worker starts
the existing offer chain (`startDraftOfferChain`); acceptance queues the current draft's approval
notice for the assigned handyman. Assigned jobs receive that notice directly when the draft is
written, and a job a handyman accepted before the worker ran gets it from the worker instead.

Offers require a current priced quote with at least one line; the database also guards offer
insertion. An unpriced job stops the offer chain without matching or escalation. Ben's reassign
API reports `pricing_required` in that case. Offer API pay is required and uses `payOf`, the same
calculation as the handyman's quote check; an offer whose pay cannot be loaded is omitted.

On approval, by the handyman or by Ben from his queue, `deliverApprovedQuote` attempts to send the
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

## Settings

Typed rows in `settings` under `pricing.<name>`, validated when read (`src/settings.ts`). A row that
does not hold a valid value is ignored, its default stands, and the read reports the key.

## VAT

Each quote line records the rate it was priced under (`vat_rate_bps`): the standard rate when the
business is registered, none when it is not. The price is what the customer pays, so the VAT is
inside it. `packages/money` takes the accepted quote's lines from here; it prices nothing.

## Tests

Fakes only: `@handy-os/quoting/testing` has a model client and an agent runner that answer from a
script, and the fixture price list. No test calls a model.

## Not here

The customer's quote page (`apps/api`, `apps/web`), the deposit (`packages/money`), matching a
service SKU to free text, the real catalogue, and the model client itself (`packages/agents` supplies
it). Sending the approved quote's link is `deliverApprovedQuote`: the quote's own token, through the
outbound gate. Production supplies the public site origin derived from `SITE_ADDRESS`; service callers
may supply `publicSiteOrigin` or use the business setting `app.public_origin`. The supplied origin takes
precedence and must be HTTP(S), without credentials, a path, query or fragment. Missing or invalid
configuration returns `false` without sending or undoing approval. Within the WhatsApp session the
link goes as free text; outside it the outbound gate resolves the approved `quote_ready_link` template.

Where the engine came from, and what changed on the way: `docs/pricing-provenance.md`.
