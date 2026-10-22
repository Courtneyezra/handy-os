# @handy-os/api

The typed routes, the auth middleware and the webhooks. The module map and the dependency rule are in
the repository's `AGENTS.md`. This file records the rules of the customer's quote page that WP7 added,
each with the test or journey that proves it.

## The customer's choices (WP7)

The quote page (`src/quote-page.ts`) lets the customer answer each line of the approved quote, pick a
date tier, hold a place while they pay, and follow the job (PRD requirements 20 to 22). The choice
itself is `src/quote-choice.ts`. Where the answers and tiers are kept, and what a choice costs, is
`QuoteChoices` (`src/quote-choices.ts`), read and written over WP5's records by `recordedQuoteChoices`.

| Rule                                                                                                                                                                                                                                           | Proved by                                                                                    |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| The page leads with the quote's plain-English explanation.                                                                                                                                                                                     | `src/quote-choice.test.ts`; `apps/web/src/quote/QuoteChoice.test.tsx`                        |
| Each line is approved or declined. The lines kept are the job and the price, and at least one line is kept.                                                                                                                                    | journey `customer-accepts-two-of-three-lines-and-pays-deposit`; `src/quote-choice.test.ts`   |
| A declined line gets no task when the booking is confirmed (`confirmBooking`'s `declinedLineKeys`).                                                                                                                                            | journey `customer-accepts-two-of-three-lines-and-pays-deposit` (`jobLines: 2`)               |
| Pick a Day is the quote's own price. Flex and Relax are the tier's stored discount off the lines kept (`keptTierPrice`), never on the page.                                                                                                    | `src/quote-choice.test.ts`; journey `customer-picks-flex-and-hold-confirms` (`tierDiscount`) |
| Pick a Day holds the day and part the customer picked.                                                                                                                                                                                         | `src/quote-choice.test.ts`                                                                   |
| Flex holds the first of the customer's days, up to the tier's number, in the route's order, that the diary can take. A day the tier does not offer is refused (`tier_unavailable`).                                                            | `src/quote-choice.test.ts`                                                                   |
| Whether the days keep to the tier is one pure check, `checkFlexChoice` (`@handy-os/domain`): one offered day for Pick a Day, up to the tier's number for Flex, none for Relax, all within the tier's horizon.                                  | `packages/domain/src/flex-choice.test.ts`; `src/quote-choice.test.ts`                        |
| Relax takes no day: the route's best day in the window is held, then any other day in it.                                                                                                                                                      | `src/quote-choice.test.ts`                                                                   |
| The choice is a soft hold while the customer pays; the deposit confirms it.                                                                                                                                                                    | journey `customer-picks-flex-and-hold-confirms` (`held`, then `booked`)                      |
| `POST /price` reads the price and availability for the kept lines, holding nothing.                                                                                                                                                            | `src/quote-choice.test.ts`                                                                   |
| "Message us" sends the business's WhatsApp from its own number through the one gate, as the approved template `quote_accepted_ack_v1`. It goes only for a paid job, once a day per job, never from a masked or personal number.                | `src/quote-choice.test.ts`                                                                   |
| A quote that offers no tiers (an engine draft, Ben's own quote) is booked on a day at its own price; a tier is refused. Its lines can still be answered.                                                                                       | `src/quote-choice.test.ts`; `src/quote-page.test.ts`                                         |
| The customer's answers are written by the one price writer (`decideQuoteLines`) to `quote_lines.status`, each with its `quote.line_status_set` event, in the checkout's transaction.                                                           | `packages/quoting/src/decide-quote-lines.test.ts`                                            |
| The handyman's pay is for the lines kept: a declined line is not in it (`payOf`, and the job's money view).                                                                                                                                    | `packages/quoting/src/decide-quote-lines.test.ts`                                            |
| The welcome gift is offered only to a customer the business has had no paid job or gift from, on a quote at the floor, from its fixed-price services short enough and in no quoted category. Every rule is the `quoting.welcome_gift` setting. | `src/quote-page.test.ts` ("the welcome gift")                                                |
| The checkout checks the picked gift again, and refuses one not on offer or below the floor (`gift_unavailable`). Its minutes are held with the work, the handyman gets a task for it, and the page shows it as a £0 line.                      | `src/quote-page.test.ts` ("the welcome gift")                                                |
| A paid gift is posted at its list price net of VAT as a `welcome_gift` discount the business funds (`welcome_gifts`). The handyman's pay adds his normal rate for it (`welcomeGiftPayPence`).                                                  | `src/quote-page.test.ts` ("the welcome gift")                                                |

The iPhone lane covers per-line approval end to end (`tools/e2e/iphone.spec.ts`, "customer approves
two of three lines, picks Flex, holds the date and pays the deposit"), and the old app's first
impression: loading, the welcome offer, the quote, then the deposit with the gift ("first-time
customer: loading, the welcome offer, the quote, then the deposit with the gift").

### WP5's records

`recordedQuoteChoices` is the implementation used by production, tests, journeys and the iPhone
lane. The [quoting guide](../../packages/quoting/README.md#the-quote-agents-draft-wp5) owns the
stored explanation, line statuses, answer preservation and tier pricing; its
[extra-work section](../../packages/quoting/README.md#extra-work-found-on-site) owns preservation
of the agreed charge through later versions. The API records answers in the checkout transaction,
so the answers and hold commit together. Each previously unanswered line can be answered once;
requests must retain existing answers even when a revision adds new lines.
