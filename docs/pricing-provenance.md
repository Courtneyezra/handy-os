# Where the pricing engine came from

The pricing engine, the estimator and the handyman's approve-or-edit rules in `packages/domain` and
`packages/quoting` are lifted from `handyservices-app`, the application this repository replaces. The
logic is the logic that priced live quotes there; it was ported, not reinvented. This file records
what was taken from where, what was left behind, what was changed on the way, and the classification
pass every copied file went through.

|                   |                                                             |
| ----------------- | ----------------------------------------------------------- |
| Source repository | `handyservices-app`                                         |
| Source commit     | `7efed659` (the commit the reference copy was at when read) |
| Lifted            | 6 Oct 2026                                                  |
| Read-only         | nothing in the source repository or its data was touched    |

## What was lifted

| From (`handyservices-app`)                                                                 | To (this repository)                                                 | How                                                                                                                                                  |
| ------------------------------------------------------------------------------------------ | -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `server/contextual-pricing/cost-buckets.ts`, `cost-buckets.test.ts`                        | `packages/domain/src/cost-buckets.ts`, `cost-buckets.test.ts`        | copied; the types it imported are declared in the file; the fold is now a function                                                                   |
| `applyPerLineGuardrails` in `server/contextual-pricing/multi-line-engine.ts`               | `packages/domain/src/guardrails.ts`                                  | ported; takes one object; returns the floor and the ceiling as well as the price                                                                     |
| `server/contextual-pricing/per-line-guardrails.test.ts`                                    | `packages/domain/src/guardrails.test.ts`                             | the five cases, same numbers, plus cases for the order and a property test                                                                           |
| `depositFor` in `shared/pricing-settings.ts`                                               | `packages/domain/src/deposit.ts`                                     | ported                                                                                                                                               |
| `allocateAllowance`, `labourBandFromMinutes` in `server/comms-v2/ported/pricing-bridge.ts` | `packages/domain/src/time-allowance.ts`                              | ported                                                                                                                                               |
| `shared/materials.ts` (`materialsCostPence`)                                               | `packages/domain/src/materials.ts`                                   | ported; a material is a price-list item; supplier imports are described in [the quoting guide](../packages/quoting/README.md#the-materials-database) |
| `server/contextual-pricing/reference-rates.ts`, `reference-contingency.test.ts`            | `packages/quoting/src/reference-rates.ts`, `reference-rates.test.ts` | the 24 rates and minimums, figure for figure; the contingency cases, same numbers                                                                    |
| `shared/pricing-models.ts`                                                                 | `packages/quoting/src/pricing-models.ts`                             | copied                                                                                                                                               |
| `shared/pricing-settings.ts` (`PricingSettings`, the defaults)                             | `packages/quoting/src/settings.ts`                                   | the pricing dials and their default values; stored as typed rows, validated when read                                                                |
| `server/contextual-pricing/sku-resolver.ts`                                                | `packages/quoting/src/sku.ts`                                        | the resolver, as a pure function over a row; the lookup is handed in                                                                                 |
| `generateMultiLinePrice` in `server/contextual-pricing/multi-line-engine.ts`               | `packages/quoting/src/engine.ts` (`price`)                           | ported: `price(request, { settings, skuLookup, llm })`                                                                                               |
| `server/contextual-pricing/multi-line-llm.ts`                                              | `packages/quoting/src/pricing-model.ts`                              | the words of the prompts, the approved claims and the banned phrases, verbatim but for the guarantee claim (below)                                   |
| `shared/contextual-pricing-types.ts`                                                       | `packages/quoting/src/engine-types.ts`                               | the multi-line request and result, narrowed                                                                                                          |
| `server/estimator/quote-estimator.ts` (the system prompt)                                  | `packages/quoting/src/estimator.ts`                                  | the prompt, with two lines changed (below)                                                                                                           |
| `server/comms-v2/ported/agents/estimator.ts`                                               | `packages/quoting/src/estimator.ts`                                  | the belt, the compact shape, the history range, the fold, the one retry                                                                              |
| `server/comms-v2/ported/estimate-store.ts` (the shapes)                                    | `packages/quoting/src/estimator.ts`                                  | the estimate's shape; the table is not carried                                                                                                       |
| `priceEstimate` in `server/comms-v2/ported/pricing-bridge.ts`                              | `packages/quoting/src/estimate-pricing.ts`                           | ported                                                                                                                                               |
| `runRouteAChain`, `fallbackEstimate` in `server/comms-v2/ported/route-a.ts`                | `packages/quoting/src/route.ts`, `estimator.ts`                      | the sequence and the fallback estimate                                                                                                               |
| `validateSendBody`, `totalsFor` in `server/comms-v2/ported/price-screen.ts`                | `packages/quoting/src/quote-edit.ts`, `price-writer.ts`              | the checks on what a person sends, with every price field taken out                                                                                  |

Every one of these is a rule of the business or arithmetic over pence. None is a record of a customer.

## Classification pass

Each source file was read for names, phone numbers, email addresses, postcodes, thread and quote
references, photos and credentials before anything from it landed here.

| Found in the source                                                                                                                  | Class                      | What was done                                                                              |
| ------------------------------------------------------------------------------------------------------------------------------------ | -------------------------- | ------------------------------------------------------------------------------------------ |
| Comments in `shared/pricing-settings.ts` listing six production quote references with the amounts paid, and a customer by first name | customer identifier        | not copied; the comment on the deposit rule here states the rule only                      |
| Comments in `pricing-bridge.ts`, `price-screen.ts` and `agents/estimator.ts` naming customers by first name                          | customer identifier        | not copied; every comment here was written for this repository                             |
| The add-on menu in the default settings, eight items priced from a year of real quote history                                        | derived from customer data | not copied; it is the quote page's, and it was derived from customers' quotes              |
| `server/spine/price-screen.test.ts`: fixtures carrying a person's name, a phone number and a postcode                                | cannot be classified       | not copied; the tests here are written against the invented fixture catalogue and the seed |
| The first names of the people who run the business, in prompts and messages ("Ben prices")                                           | staff                      | not copied; the prompt here says who prices by role                                        |
| No phone number, email address, postcode, photo or credential in any file that was lifted                                            |                            | nothing to remove                                                                          |

Left in, on purpose: the twenty approved claims and the banned phrases (the business's own public
wording, including its review count and insurance cover), the fourteen accepted price ranges in the
pricing prompt (ranges for kinds of work, not anybody's job), and the city the rates were collected for.
One claim was changed: the source's "90-day workmanship guarantee" reads "12-month workmanship
guarantee" (`GUARANTEE_CLAIM`, from `QUOTE_GUARANTEE_MONTHS`), the quote page's own Handy Guarantee
under ruling 140, so a quote the engine words cannot state two guarantees.

The fixture catalogue (`packages/db/src/sku-fixtures.ts`) is invented for this repository. The
business's real catalogue was not read for it and is not imported: that is a later change with a
pass of its own.

## What was left behind

- **A typed price.** The source let a person override a line's price, and its price screen took a
  final price per line. Here nobody types a price: the request has no field for one, the edit
  refuses one, and the tables have no column for one.
- **A typed material cost.** The source took a material's unit cost from the request, from a supplier
  search or from the model. Here a material is a row of the price list.
- The supplier and web search tools of the estimator, its single-flight claim table and the job pack.
- The quote page's settings (the offer screens, the welcome gift, the social proof figures), the
  survey fee, the margin preview and the pay tiers, the SKU matcher, the job parser and the quote
  message: other lanes' work, or not wanted.
- The older engines the plan lists as dead.

## What changed on the way, and why

The arithmetic is the source's. These are the places it differs, each on purpose:

1. **The model's answer is structured output held to a schema**, not JSON found inside text. An
   answer that misses a line or carries no real price is asked for once more, as before.
2. **The fallback is reported.** When the model cannot be used the lines are still priced at the
   reference plus 30%, as before, but the result says so (`modelFallback`) and every such line is
   flagged for a person. In the source this was silent.
3. **No model call when no line needs the model's price.** The source skipped the call only when
   every line was a catalogue SKU; here a fixed tier and an unmeasured line count too.
4. **A line nothing measured is priced by the engine**, from its time at the reference rate, inside
   the guardrails and the batch discount. The source priced it outside the engine at the bare
   reference rate, which sits under the minimum margin; a person then typed the real price. With no
   typed price, the engine's figure has to be one the guardrails allow.
5. **A quote's total is the engine's total**, with its batch discount, not the sum of the per-line
   suggestions. The source summed the suggestions because a person then set each line's price.
6. **One materials rule**: cost plus margin, in whole pounds, everywhere. The source had three that
   had drifted (the engine's, the price screen's unrounded one, and a 30% in the client).
7. **A line with no time is held to its minimum charge.** In the source the margin rule took such a
   line to zero. Nothing here sends the engine a line with no time; the rule is safe if something does.
8. **A handyman's change of time moves the price**: the labour is scaled at the rate the engine
   priced the line at, then held by the same guardrails. In the source a time override never moved
   a price, because the price was typed.
9. **The deposit rule refuses a percentage that is not one** instead of falling back to 30.
10. **A Saturday is a Saturday in UTC** when a SKU's weekend premium is applied, so the same date
    gives the same price wherever the code runs.
11. **Two lines of the estimator's prompt**: materials come from the price list and anything missing
    is named, not priced; and "you measure, the pricing engine prices" replaces a line that named
    the person who used to.

## The service options

Tenant liaison and access at +£25 is the old app's figure, as the pricing-strategy report carried
it (`DEFAULT_SERVICE_OPTIONS` in `packages/quoting/src/quote-agent-settings.ts`). The old app's
firm-slot premium was £30 plus 6% of the work; the guaranteed two-hour arrival window is now £15
flat and the photo report is free on every job, so the quote page does not sell it (`INCLUDED_ON_EVERY_JOB`; the HAO-1046 pricing review, Part 4). No file of
the old app was copied for them, and the figures are prices, not records of anyone. Key collection
(£25) had no price in the old app. Theirs are drafts for the captain's review. The smoke and CO alarm
check (£15, 15 minutes) is the captain's own price, set when the captain approved the add-ons plan.

## The price card and the pay card

The default price card, pay tiers and factor switches (`DEFAULT_PRICE_CARD`, `DEFAULT_PAY_TIERS`,
`DEFAULT_PRICE_FACTORS`) are the old app's EVE pricing and pay. What was read, what was taken
and the classification pass for that are in [eve-pricing-research.md](eve-pricing-research.md)
(14 Nov 2026). No file was copied for them; the figures are prices and rules, not records of anyone.
