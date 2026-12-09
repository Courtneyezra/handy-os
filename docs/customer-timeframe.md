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

The timeframe is the customer's window (`customerWindow` in `packages/domain`; the founder's decision of 18 Nov 2026, answer 288 (6), superseding 144 and 171): urgent is today and the next two days, this week runs to Sunday, the next two weeks is fourteen days, by a date runs to that date, and flexible or unknown is the whole 30-day horizon. Every window is at least today and the next two days. Under customer picks (21 Nov 2026) the days an instant booking offers, and the days a handyman may offer, are read from eligible handymen's diaries through the one resolver; the one-at-a-time offer chain that put a job to one handyman inside the window is retired. Flexible work uses the existing day packing.

The quote page keeps its dates inside the window and says which window was searched (`QuotePageView.window`). The customer can widen it one step at a time (urgent to this week, to two weeks, to any time; a date to any time) through `QUOTE_PAGE_ROUTES.widenWindow`. Widening is written by `widenJobCustomerTimeframe` in `packages/desk` with a fixed label, never the customer's words, and the window the desk inferred is kept as `scope.originalCustomerTimeframe`. A diary with no day at all raises no card: the customer is told, and told once more when the unsent-quote sweep finds a day; later dates outside the window are the customer's to widen to.

The quote page repeats the customer's own wording of a deadline, quietly under the earliest day and only when the earliest day it names is on or before the date they gave, with no quote marks or heading (`QuotePageView.context.deadline`, read in `apps/api/src/quote-context.ts`). The API sends the words only for a time frame with a date, never for a tenant's repair, and never an erased label, so only words the customer said are shown as theirs. Welcome back shows in the hero for a returning customer, and the business's finished-job count in the job's postcode district, from five, is its own quiet line under the earliest day.

The API exposes the preference through `JobCard.customerTimeframe`, including `job.customerTimeframe` on the job sheet, with no root-level alias. An absent preference is omitted. For screen display, see [the web app README](../apps/web/README.md). For pricing and offer pay, see [the quoting handoff](../packages/quoting/README.md#from-a-scoped-job-to-an-approved-quote).

Evidence: fake specialist, durable-store, day-planning and API tests cover optional asking, retries, deadlines and price gating. For the signed journey catalogue, see [the evals guide](../packages/evals/README.md#v1-coverage-and-remaining-gaps).
