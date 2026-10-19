# @handy-os/api

The typed routes, the auth middleware and the webhooks. The module map and the dependency rule are in
the repository's `AGENTS.md`. This file records the rules of the customer's quote page that WP7 added,
each with the test or journey that proves it.

## The customer's choices (WP7)

The quote page (`src/quote-page.ts`) lets the customer answer each line of the approved quote, pick a
date tier, hold a place while they pay, and follow the job (PRD requirements 20 to 22). The choice
itself is `src/quote-choice.ts`. Where the answers and tiers are kept, and what a choice costs, is the
`QuoteChoices` seam (`src/quote-choices.ts`).

| Rule                                                                                                                                                                                                                            | Proved by                                                                                    |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| The page leads with the quote's plain-English explanation.                                                                                                                                                                      | `src/quote-choice.test.ts`; `apps/web/src/quote/QuoteChoice.test.tsx`                        |
| Each line is approved or declined. The lines kept are the job and the price, and at least one line is kept.                                                                                                                     | journey `customer-accepts-two-of-three-lines-and-pays-deposit`; `src/quote-choice.test.ts`   |
| Answers are recorded with the hold, once. A second checkout with different answers is refused (`lines_fixed`), including after a cancelled payment.                                                                             | `src/quote-choice.test.ts`                                                                   |
| A declined line gets no task when the booking is confirmed (`confirmBooking`'s `declinedLineKeys`).                                                                                                                             | journey `customer-accepts-two-of-three-lines-and-pays-deposit` (`jobLines: 2`)               |
| Pick a Day is the quote's own price. Flex and Relax are priced by `QuoteChoices.charge`, never on the page.                                                                                                                     | `src/quote-choice.test.ts`; journey `customer-picks-flex-and-hold-confirms` (`tierDiscount`) |
| Pick a Day holds the day and part the customer picked.                                                                                                                                                                          | `src/quote-choice.test.ts`                                                                   |
| Flex holds the first of the customer's days, up to the tier's number, in the route's order, that the diary can take. A day the tier does not offer is refused (`tier_unavailable`).                                             | `src/quote-choice.test.ts`                                                                   |
| Whether the days keep to the tier is one pure check, `checkFlexChoice` (`@handy-os/domain`): one offered day for Pick a Day, up to the tier's number for Flex, none for Relax, all within the tier's horizon.                   | `packages/domain/src/flex-choice.test.ts`; `src/quote-choice.test.ts`                        |
| Relax takes no day: the route's best day in the window is held, then any other day in it.                                                                                                                                       | `src/quote-choice.test.ts`                                                                   |
| The choice is a soft hold while the customer pays; the deposit confirms it.                                                                                                                                                     | journey `customer-picks-flex-and-hold-confirms` (`held`, then `booked`)                      |
| `POST /price` reads what a choice comes to, holding nothing.                                                                                                                                                                    | `src/quote-choice.test.ts`                                                                   |
| "Message us" sends the business's WhatsApp from its own number through the one gate, as the approved template `quote_accepted_ack_v1`. It goes only for a paid job, once a day per job, never from a masked or personal number. | `src/quote-choice.test.ts`                                                                   |
| With today's records (`currentQuoteChoices`) nothing changes: no tiers and no answers, and a decline or a tier is refused.                                                                                                      | `src/quote-choice.test.ts`; `src/quote-page.test.ts`                                         |

The iPhone lane covers per-line approval end to end (`tools/e2e/iphone.spec.ts`, "customer approves
two of three lines, picks Flex, holds the date and pays the deposit").

### The seam to WP5

WP5 owns these records:

- each line's standing (the `quote_lines.status` schema, and the handyman's approval of each line);
- the date tiers' config (`flex-tiers.json`, `quoting.flex_tiers`);
- the tiers on a version (`quote_versions.flex_options`);
- the explanation (`quote_versions.explanation`);
- the discount, written by the one price writer.

The page names what it needs of them in `QuoteChoices`, and defines none of them.

Until WP5 is on main, production runs `currentQuoteChoices`, which is today's behaviour. The tests,
the journeys and the iPhone lane run `createFakeQuoteChoices` (`src/quote-choices-fake.ts`), which
keeps to WP5's contract:

- each line is answered once;
- the three tiers are WP5's;
- the discount is on the whole price of the lines kept, rounded to the pound.

The customer's side of those records is WP7's: `checkFlexChoice` (above), and `decideQuoteLines`,
the customer's answer to each line. `decideQuoteLines` writes a quote row, so it belongs in the one
price writer (`packages/quoting/src/price-writer.ts`), on WP5's line status. It lands with the
adapter.

Once WP5 merges, an adapter over its records replaces `currentQuoteChoices`. The adapter needs:

- `decideQuoteLines`, in the checkout's own transaction, so the answers and the hold commit together;
- a price-writer function that prices the lines kept at a tier.
