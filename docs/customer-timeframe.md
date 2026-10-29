# Customer timeframe

`jobs.customer_timeframe` stores an optional customer preference: urgency, an explicit ISO deadline and a short label in the customer’s own words. It is never a confirmed date and never a prerequisite for pricing. Once no material clarification or postcode question is selected, Scoping may ask once during intake if no preference is known and no customer media has arrived; an unanswered question is not repeated. The optional ask can accompany a ready draft.

Classification: the label is customer supplied free text and therefore personal data, held in the business scoped job row and the erasable conversation facts. Synthetic tests contain invented words only. No old repository material is copied. The event `job.customer_timeframe_recorded` has an empty payload: no words or date. Retention and erasure must treat the field as part of the job record and conversation, never export it to the append-only event record.

The shared writer records each successfully processed fact once. The newest customer statement
wins: source-turn order, then fact time within a turn, prevents replayed or older facts from
restoring an earlier preference. A newer urgent router reading promotes the current timeframe to
urgent with no deadline, retaining the earlier label and preserving the previous preference in
`scope.originalCustomerTimeframe`. A later customer timing correction replaces that urgency and
deadline; scheduling reads the current timeframe. The regressions for both directions and retries
are in `packages/desk/src/database-store.test.ts`.

Urgent work ranks the earliest available handyman first, preserving the existing order for ties. By-date preferences rank handymen available by that date and suggested days within it first, without excluding later handymen or hiding later dates. Flexible work uses the existing day packing. Other preferences retain the existing ordering.

The API exposes the preference through `JobCard.customerTimeframe`, including `job.customerTimeframe` on the offer and job sheet, with no root-level alias. An absent preference is omitted. For screen display, see [the web app README](../apps/web/README.md). For pricing and offer pay, see [the quoting handoff](../packages/quoting/README.md#from-a-scoped-job-to-an-approved-quote).

Evidence: `packages/evals/v1/lead-to-handyman-approved-quote.json` captures a volunteered preference before the offer; fake specialist, durable-store, matcher, day-planning, offer-chain and API tests cover optional asking, retries, deadlines and price gating. For the signed journey catalogue, see [the evals guide](../packages/evals/README.md#v1-coverage-and-remaining-gaps).
