# Customer timeframe

`jobs.customer_timeframe` stores an optional customer preference: urgency, an explicit ISO deadline and a short label in the customer’s own words. It is never a confirmed date and never a prerequisite for pricing. Scoping asks once, after the job and location questions; an unanswered question is not repeated.

Classification: the label is customer supplied free text and therefore personal data, held in the business scoped job row and the erasable conversation facts. Synthetic tests contain invented words only. No old repository material is copied. The event `job.customer_timeframe_recorded` contains no words or date, only that the job changed. Retention and erasure must treat the field as part of the job record and conversation, never export it to the append-only event record.

Urgent work ranks the earliest available handyman first, preserving the existing order for ties. By-date preferences rank handymen available by that date and suggested days within it first, without excluding later handymen or hiding later dates. Flexible work uses the existing day packing. Other preferences retain the existing ordering and are shown to the handyman and desk for judgement.

Offers wait until a priced quote exists. The automatic draft handoff retries matching when pricing completes; a manual re-offer of an unpriced job returns stopped. Offer API pay uses the same `payOf` calculation as the handyman’s quote.

Evidence: `packages/evals/v1/lead-to-handyman-approved-quote.json` captures a volunteered preference before the offer; fake specialist, durable-store, matcher, day-planning, offer-chain and API tests cover optional asking, retries, deadlines and price gating. The signed journey catalogue is unchanged.
