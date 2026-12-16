# EVE pricing: what the old app did, and how Handy OS now prices and pays from it

**Status: the card, the pay and the cost assumption are set, on four decisions of the founder's.**
Written 14 November 2026. His direction that day: "EVE sets customers prices and EVE is what we
expect handymen will accept." His four decisions, the same day:

1. **The minimum charge is £95.**
2. **Flex and Relax stay at their published depths, 10% and 15% off labour.**
3. **Minor plumbing and minor electrical go above EVE so their quotes send.**
4. **"Each handyman I assume won't be VAT registered."**

The code defaults are EVE's hourly rates, EVE's pay model unmoved, and those decisions
(`DEFAULT_PRICE_CARD`, `DEFAULT_PAY_TIERS`, `DEFAULT_PRICE_FACTORS`, `DEFAULT_COST_ASSUMPTIONS`).
They replace the interim proposal of 13 November
([pricing-defaults-proposal.md](pricing-defaults-proposal.md)), which he did not approve.

## The short version

- **Every category's standard price now passes the contribution floor, at every length, in every
  VAT position of Handy's.** So do Priority and Pick a Day. No quote is held on its price.
- **What still fails is Flex and Relax, in work where the handyman's share is 50 or 55%.** 273 of
  5,760 cases tested, plus 8 cases of a far route band paid in full. The gate withdraws a discount
  that fails, so those quotes are sent at the standard price without it. General and outdoor work
  carries both discounts everywhere.
- **The price to watch is a handyman who is VAT registered with no profile recorded.** He is
  costed as not registered until someone records it. On the Flat Rate Scheme that under-costs a
  job outside CIS by £9 to £72, and minor plumbing and electrical would not have passed.
- **The card**: EVE's hourly rates, £60 to £82; a £95 minimum; £102 for minor plumbing and
  electrical; EVE's £150 and £200 for bathroom and kitchen fitting. Since November 2026 a TV mount
  is at least £120.
- **Built in this change**: the price card; EVE's pay model (share of labour by trade tier, hourly
  floor, visit minimum); whole-pound rounding; the cost assumption for an unprofiled handyman; a
  test that records the real pass and fail map.

## What EVE is

EVE stands for Economic Value Estimation. The old app's statement of it, in
`server/contextual-pricing/reference-rates.ts`: our price is the reference price plus the
differentiator value. The reference is what the customer would pay any other local tradesperson.
The differentiator is what the managed service is worth to them on top: one fixed price, insured
work, photo proof, tenant liaison, someone answering.

The old app held two generations of it.

### Generation 1: a rate per customer segment

`server/eve-pricing-engine.ts`. Price is the segment's hourly rate times the estimated time, never
under the £35 an hour reference, rounded to whole pounds. One fixed price for the job.

| Segment           | Rate an hour | Built from                                |
| ----------------- | ------------ | ----------------------------------------- |
| Small business    | £81          | £35 reference + £46 (85 to 90% captured)  |
| Busy professional | £74          | £35 reference + £39 (75 to 80% captured)  |
| Property manager  | £72          | £35 reference + £37 (80 to 85% captured)  |
| Landlord          | £67          | £35 reference + £32 (70 to 75% captured)  |
| Trust seeker      | £55          | moderate premium                          |
| Older customer    | £55          | moderate premium                          |
| Unknown           | £45          | safe fallback                             |
| Renter            | £40          | near reference                            |
| DIY deferrer      | £38          | near reference, a segment it did not want |
| Budget            | £35          | at reference, a segment it did not want   |
| Emergency         | £95          | urgency premium                           |

"Captured" is the share of the differentiator's value the price keeps, set from a price-sensitivity
analysis. This engine still priced quotes raised on a live call and from the contractor dashboard.

### Generation 2: the contextual quote generator

`server/contextual-pricing/`. The single £35 reference became a reference per job category (24
rates, already in this repository as `CATEGORY_RATES`), and the segment table became a model call
that read the job's context and placed the price above the reference. Then fixed guardrails ran.
This is the generator the founder means, and it was the main quoting path.

| Step               | Rule                                                                                                         |
| ------------------ | ------------------------------------------------------------------------------------------------------------ |
| Reference          | The category's hourly rate times the estimated time, and the category's minimum charge                       |
| Contingency        | An optional uplift on the reference, 0% by default (8 to 12% suggested once reviewed)                        |
| Model              | One call prices every line from the context signals below; if it fails, the reference plus 30%               |
| Floor              | Never under the reference rate times the time                                                                |
| Minimum charge     | Never under the category's minimum (£50 to £200); the single-line path also held a £55 global minimum        |
| Ceiling            | Never over 3 times the reference, 4 times for an emergency                                                   |
| Margin floor       | **Never under £60 an hour** (`minMarginPencePerHour`), the figure that decided most low-reference categories |
| Batch discount     | Two jobs in a visit 5 to 10% off, three or more 8 to 15%, never over 15%                                     |
| Returning customer | Never more than 15% above what they paid on average before, per line                                         |
| Rounding           | Whole pounds                                                                                                 |
| Materials          | Cost plus 27%, whole pounds                                                                                  |

The context signals the model was told to price from, and by how much:

| Signal             | Effect on the price                                                                              |
| ------------------ | ------------------------------------------------------------------------------------------------ |
| Urgency            | Priority 10 to 20% up, emergency 30 to 50% up (the booking rule was a flat 25%)                  |
| Time of service    | Evening or weekend 15 to 25% up                                                                  |
| Returning customer | 5 to 10% off                                                                                     |
| Access             | Loft, high ceiling or crawlspace: a surcharge, no figure                                         |
| Travel             | Over 10 miles: a surcharge, no figure                                                            |
| Capacity           | Diary over 80% full 5 to 10% up; under 30% "can be competitive"                                  |
| Segment            | Words only: what each kind of customer values, no figure                                         |
| Accepted prices    | Fourteen price ranges customers had accepted, as anchors (already in this repo's pricing prompt) |

Around the quote, the old app also charged:

| Charge                        | Figure                                                                              |
| ----------------------------- | ----------------------------------------------------------------------------------- |
| Firm date and time            | £30 plus 6% of the quote                                                            |
| Tenant liaison (landlords)    | £25                                                                                 |
| Next-day booking              | £25                                                                                 |
| Saturday                      | £25, or the catalogue item's own weekend premium                                    |
| Deposit                       | 30%                                                                                 |
| Pay in full                   | 3% off                                                                              |
| Decomposed pricing (never on) | £25 attendance, £20 materials collection, travel £0, £20, £40, £60 by distance band |
| Paid survey                   | £49, credited to the job                                                            |

Before EVE there was a multiplier engine (`server/value-pricing-engine.ts`: urgency 1.00 to 1.30,
ownership 0.97 to 1.12, timeframe 0.98 to 1.18, three tiers at 80%, 100% and 135%). EVE replaced it
and it is not carried.

### What EVE paid the handyman

`server/revenue-share-tiers.ts`, the old app's last pay model. He was paid a share of the labour
price, never under an hourly floor, and never under a per-visit minimum. Materials passed through.

| Tier       | Share of labour | Hourly floor | Visit minimum | Categories                                                                                    |
| ---------- | --------------- | ------------ | ------------- | --------------------------------------------------------------------------------------------- |
| Specialist | 55%             | £28          | £60           | minor electrical, minor plumbing, bathroom fitting, kitchen fitting                           |
| Skilled    | 50%             | £22          | £50           | carpentry, tiling, plastering, lock change, door fitting                                      |
| General    | 45%             | £18          | £40           | general fixing, shelving, flat pack, curtains, painting, sealant, TV, furniture repair, other |
| Outdoor    | 45%             | £16          | £40           | garden, waste, pressure washing, guttering, fencing, flooring                                 |

On top: 5 points more share for a core contractor, 15% for the lead on a crew job, a 10% launch
bonus on a new contractor's first ten jobs, and a top-up to the hourly floor on actual time when a
job ran past 1.5 times its estimate. An earlier model paid a flat hourly rate per category of
£14.50 to £25.50; the share model replaced it. The margin preview called 40% or more healthy and
under 20% critical, as a warning that never blocked a quote.

### Two facts that matter for the port

1. **The old app charged no VAT.** No pricing file adds or removes it. An EVE price is what the
   customer paid and also what the business kept. In Handy OS the same customer price has VAT
   inside it, so the business keeps a sixth less of it.
2. **Its own conversion analysis argued for a higher minimum.** The price-barrier analysis of July
   2026 found quotes under £100 converted worse than quotes from £100 to £200, found no price
   barrier between £200 and £1,000, and recommended a minimum job of about £120 or more. Only the
   conclusion is taken here, not the counts behind it (see the classification pass).

## Side by side: EVE and Handy OS before this change

| Input                   | EVE (old app)                                                                  | Handy OS before this change                                                                                                                                                                                                      |
| ----------------------- | ------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Customer rate           | Reference plus differentiator, placed by a model; at least £60 an hour; no VAT | Interim card, £60 to £80 an hour by category, VAT inside                                                                                                                                                                         |
| Reference rates         | 24 categories, £25 to £50 an hour                                              | The same 24, `other` among them (Handy OS now also files four added trades, 27 categories and `other` in all; the four start at `other`'s rates), `CATEGORY_RATES`, used by the engine drafter and as the minimum of last resort |
| Minimum charge          | £50 to £200 by category, £55 global                                            | £75 to £240 by category                                                                                                                                                                                                          |
| Time                    | Estimated minutes times the rate                                               | The same; the handyman sets the time freely (ruling 287)                                                                                                                                                                         |
| Urgency                 | 10 to 50% by the model; 25% booking rule; £95 emergency segment                | Priority date tier (25% in the commercial policy); emergency rate setting, no default                                                                                                                                            |
| Evening and weekend     | 15 to 25% by the model; £25 Saturday and next-day fees                         | Commercial policy, £10 each, off                                                                                                                                                                                                 |
| Returning customer      | 5 to 10% off by the model; capped 15% above previous                           | `returning_cap` at 15%, off                                                                                                                                                                                                      |
| Several jobs in a visit | Up to 15% off                                                                  | `time_block`: 5% off at 4 hours, 10% at 8, on; commercial bundle discount, off                                                                                                                                                   |
| Flexible date           | 10% setting, later no rebate; firm date £30 plus 6%                            | Flex 10 to 15% off, Relax 15 to 20% off, on; arrival window £30 plus 6%                                                                                                                                                          |
| Segment                 | A rate per segment, then words to the model                                    | `job_context` rules by account type, off and empty                                                                                                                                                                               |
| Structural costs        | £25, £20 and travel bands, never switched on                                   | `structural_costs`, the same figures, off                                                                                                                                                                                        |
| Margin guard            | £60 an hour per line                                                           | `minimum_margin` at £60, off; the final contribution floor, always on                                                                                                                                                            |
| Rounding                | Whole pounds                                                                   | `whole_pounds`, off                                                                                                                                                                                                              |
| Materials               | Cost plus 27%                                                                  | Cost plus 27%                                                                                                                                                                                                                    |
| Deposit, pay in full    | 30%, 3% off                                                                    | 30%, 3% off                                                                                                                                                                                                                      |
| Handyman pay            | 45 to 55% of labour, £16 to £28 floor, £40 to £60 a visit                      | £25 an hour, or his own card's rate                                                                                                                                                                                              |
| Profit rule             | A margin warning, never a block                                                | At least £20 and 20% of net sales after VAT, pay, card fees and reserve, or the quote is held                                                                                                                                    |

## Deriving a rate card from EVE

Handy OS's quote agent prices by rules, with no model in the price. So the differentiator the old
model added case by case has to sit in the card. The rule used:

> **A category's hourly rate is its reference rate plus £32, and never under £60.**

- **£32** is the smallest differentiator EVE put on a target segment (the landlord's). A card that
  does not know the customer's segment should charge what every target segment was shown to bear.
- **£60** is EVE's own hourly floor. It sets flat pack, waste removal, garden maintenance and
  silicone sealant, whose reference plus £32 is under it.
- The result agrees with the prices customers accepted. Per hour, the accepted ranges come to about
  £60 to £70 for door hanging (card £67), £73 to £87 for a socket (£82), £60 to £70 for gutters
  (£67), £65 to £85 for a TV (£67), £60 to £80 for tiling (£72), £75 to £90 for a toilet repair
  (£77). The three where accepted prices sat under the rule (flat pack, painting, pressure washing,
  about £40 to £60 an hour) are the ones EVE's £60 floor already overrode.
- The customer pays the EVE figure. It is not grossed up for VAT: EVE measures what the customer
  will pay, and the customer does not care who keeps the VAT.

## The card as set

Customer figures include VAT. "Reference" is `CATEGORY_RATES` (no VAT). The hourly rate is EVE's:
the reference plus £32, never under £60. **The minimum charge departs from EVE, on the founder's
decision of 14 November 2026**: every category is charged at least £95, and a category whose EVE
minimum is higher keeps it (bathroom fitting £150, kitchen fitting £200), and minor plumbing and
minor electrical are charged at least £102 (below). EVE's own minimum was the
category's reference minimum, never under its £55 global minimum. **A TV mount is charged at least
£120**, on the founder's decision of November 2026, and the time its extras take (cable work,
taking down an old mount) is charged at the TV rate on top of that minimum. These are the code defaults
(`DEFAULT_PRICE_CARD`, version 4). A business holding its own stored card keeps the minimum it
saved until the founder sets the TV mounting minimum in settings.

| Category           | Reference hourly | **Hourly (EVE)** | EVE minimum | **Minimum (as set)** | Pay tier   | Inside CIS |
| ------------------ | ---------------- | ---------------- | ----------- | -------------------- | ---------- | ---------- |
| general_fixing     | £30              | **£62**          | £55         | **£95**              | general    | yes        |
| flat_pack          | £28              | **£60**          | £55         | **£95**              | general    | no         |
| tv_mounting        | £35              | **£67**          | £55         | **£120**             | general    | yes        |
| carpentry          | £40              | **£72**          | £55         | **£95**              | skilled    | yes        |
| curtain_blinds     | £30              | **£62**          | £55         | **£95**              | general    | no         |
| door_fitting       | £35              | **£67**          | £60         | **£95**              | skilled    | yes        |
| plumbing_minor     | £45              | **£77**          | £60         | **£102**             | specialist | no         |
| electrical_minor   | £50              | **£82**          | £65         | **£102**             | specialist | no         |
| painting           | £30              | **£62**          | £80         | **£95**              | general    | yes        |
| tiling             | £40              | **£72**          | £60         | **£95**              | skilled    | yes        |
| waste_removal      | £25              | **£60**          | £55         | **£95**              | outdoor    | no         |
| plastering         | £40              | **£72**          | £60         | **£95**              | skilled    | yes        |
| lock_change        | £50              | **£82**          | £70         | **£95**              | skilled    | yes        |
| guttering          | £35              | **£67**          | £55         | **£95**              | outdoor    | yes        |
| pressure_washing   | £30              | **£62**          | £55         | **£95**              | outdoor    | no         |
| shelving           | £30              | **£62**          | £55         | **£95**              | general    | yes        |
| silicone_sealant   | £25              | **£60**          | £55         | **£95**              | general    | yes        |
| fencing            | £35              | **£67**          | £55         | **£95**              | outdoor    | yes        |
| flooring           | £30              | **£62**          | £80         | **£95**              | outdoor    | yes        |
| furniture_repair   | £30              | **£62**          | £55         | **£95**              | general    | no         |
| garden_maintenance | £25              | **£60**          | £55         | **£95**              | outdoor    | no         |
| bathroom_fitting   | £50              | **£82**          | £150        | **£150**             | specialist | yes        |
| kitchen_fitting    | £50              | **£82**          | £200        | **£200**             | specialist | yes        |
| other              | £35              | **£67**          | £55         | **£95**              | general    | yes        |

The card-wide fallback, for a category the card does not name, is £67 an hour (the £35 general
reference plus £32) and the £95 minimum, which is also the least any job is charged.

Price factors, as defaults:

| Factor             | Switch           | Figures                              | Why                                                                                  |
| ------------------ | ---------------- | ------------------------------------ | ------------------------------------------------------------------------------------ |
| `category_floor`   | on (as before)   | the card's minimums                  | EVE's minimum charge                                                                 |
| `time_block`       | on (as before)   | 5% at 4 hours, 10% at 8, at most 15% | Stands in for EVE's batch discount, same 15% cap                                     |
| `tier_capacity`    | on (as before)   | Flex 10 to 15%, Relax 15 to 20%      | Not EVE's; the 27 October call                                                       |
| `whole_pounds`     | **on (was off)** | none                                 | EVE rounded every customer price to whole pounds                                     |
| `minimum_margin`   | off              | £60 an hour                          | EVE's floor is already in every rate; switched on it would overrule a card set lower |
| `returning_cap`    | off              | 15% above the previous average       | EVE's figure, but the cap is per line, not per hour                                  |
| `structural_costs` | off              | £25, £20, travel bands               | EVE's figures, and EVE never switched them on                                        |
| `job_context`      | off              | empty                                | Segment pricing: a decision below                                                    |
| `commercial`       | off              | as before                            | Not EVE's                                                                            |

## The pay model, as built

EVE's pay, figure for figure (`DEFAULT_PAY_TIERS` and `tierPay` in `packages/domain/src/pay-tiers.ts`,
the `quoting.pay_tiers` setting, `payAtTiers` in `packages/quoting/src/pay.ts`).

| Tier       | Share of labour | Hourly floor | Visit minimum |
| ---------- | --------------- | ------------ | ------------- |
| Specialist | 55%             | £28          | £60           |
| Skilled    | 50%             | £22          | £50           |
| General    | 45%             | £18          | £40           |
| Outdoor    | 45%             | £16          | £40           |

- **Each line** pays the larger of his tier's share of the line's labour price and his tier's
  hourly floor on the line's time.
- **The job** pays at least the visit minimum of the highest tier on it: one visit, one minimum.
  The total is in whole pounds, plus what his receipts cost him.
- **The labour price is the customer's, before any discount.** The time block, the date tiers and
  pay in full never reduce his pay, as before. It is the price with the VAT inside it: EVE's rule
  was a share of the customer's labour price, and the pounds he sees are EVE's. The setting can
  take the VAT out first (`shareOf: labour_net_of_vat`); that is a lever, not the default.
- **Which basis pays a quote**, in order: the handyman's own hourly card; an hourly card the
  business has stored (`quoting.rate_card`); the pay tiers while they are switched on; else the
  default hourly card. So his own card still overrides.
- **A quote keeps its basis.** A new draft records the tiers it was priced with
  (`pricing.payTiers`). A version priced before this change keeps its recorded hourly card or its
  labour share, and pays as it did.
- **A welcome gift** pays as a line of the visit: his tier's share of its list price, or his floor
  on its time.
- **Shown to him**: the quote check's hourly figure is what each line pays over its time.

Not carried, and listed as decisions: the core contractor's 5 points, the lead's 15%, the 10% launch
bonus on the first ten jobs, and the top-up when a job runs past 1.5 times its estimate.

## Where EVE's price and EVE's pay fail the contribution floor

The floor (`packages/quoting/README.md`, "Final contribution floor"): Handy keeps at least £20
**and** at least 20% of net sales, after VAT due, the handyman's pay, card fees and reserve.

**What was tested**: every category at half an hour and at 1, 2, 4 and 8 hours; Handy
unregistered, on standard VAT, and on the Flat Rate Scheme at 14.5% and 16.5%; the handyman VAT
registered or not; the standard price, Priority, Pick a Day (with and without the dearest route
band), Flex at 10% off and Relax at 15% off; deposit then balance, and pay in full at 3% off. That
is 96 cases for each category and length, 11,520 in all. One line of work, no materials. The whole
map, with the pounds short in every failing case, is
`packages/quoting/src/default-pricing.fail-map.json`, and `default-pricing.test.ts` fails if the
real result ever differs from it.

**The result with all four decisions.** The gate now costs a handyman with no tax profile as not
VAT registered, so the 11,520 cases split in two.

| Handyman                                                     | Failing      | Standard price, Priority or Pick a Day failing   |
| ------------------------------------------------------------ | ------------ | ------------------------------------------------ |
| Not VAT registered: recorded so, or no profile (the default) | 281 of 5,760 | 8, all a far route band paid in full             |
| On record as VAT registered                                  | 724 of 5,760 | 180, among them 18 standard prices that are held |

The whole map is 1,005 of 11,520. It was 4,269 at the start, with every handyman costed as
registered when unprofiled.

**With the handyman not VAT registered**, by job length: 83 of 1,152 fail at half an hour, 83 at
one hour, 10 at two hours, 32 at four and 73 at eight. By Handy's VAT position: none unregistered,
107 of 1,440 on standard VAT, 78 on the Flat Rate Scheme at 14.5% and 96 at 16.5%. In no case does
Handy keep less than nothing. Nothing is held.

Each cell is the standard price, his pay, and how many of the 48 cases fail with the handyman not
VAT registered, with the most Handy falls short by:

| Category           | Half an hour             | 1 hour                   | 2 hours                 | 4 hours                  | 8 hours                   |
| ------------------ | ------------------------ | ------------------------ | ----------------------- | ------------------------ | ------------------------- |
| general_fixing     | £95 / £43 / 0            | £95 / £43 / 0            | £124 / £56 / 0          | £236 / £112 / 0          | £446 / £223 / 0           |
| flat_pack          | £95 / £43 / 0            | £95 / £43 / 0            | £120 / £54 / 0          | £228 / £108 / 0          | £432 / £216 / 0           |
| tv_mounting        | £120 / £54 / 0           | £120 / £54 / 0           | £134 / £60 / 0          | £255 / £121 / 0          | £482 / £241 / 0           |
| carpentry          | £95 / £50 / 10 (£5.91)   | £95 / £50 / 10 (£5.91)   | £144 / £72 / 0          | £274 / £144 / 0          | £518 / £288 / 5 (£10.07)  |
| plumbing_minor     | £102 / £60 / 14 (£11.15) | £102 / £60 / 14 (£11.15) | £154 / £85 / 4 (£2.40)  | £293 / £169 / 8 (£11.81) | £554 / £339 / 12 (£41.48) |
| electrical_minor   | £102 / £60 / 14 (£11.15) | £102 / £60 / 14 (£11.15) | £164 / £90 / 2 (£2.34)  | £312 / £180 / 8 (£12.70) | £590 / £361 / 12 (£43.88) |
| painting           | £95 / £43 / 0            | £95 / £43 / 0            | £124 / £56 / 0          | £236 / £112 / 0          | £446 / £223 / 0           |
| tiling             | £95 / £50 / 10 (£5.91)   | £95 / £50 / 10 (£5.91)   | £144 / £72 / 0          | £274 / £144 / 0          | £518 / £288 / 5 (£10.07)  |
| plastering         | £95 / £50 / 10 (£5.91)   | £95 / £50 / 10 (£5.91)   | £144 / £72 / 0          | £274 / £144 / 0          | £518 / £288 / 5 (£10.07)  |
| lock_change        | £95 / £50 / 10 (£5.91)   | £95 / £50 / 10 (£5.91)   | £164 / £82 / 0          | £312 / £164 / 0          | £590 / £328 / 5 (£10.88)  |
| guttering          | £95 / £43 / 0            | £95 / £43 / 0            | £134 / £60 / 0          | £255 / £121 / 0          | £482 / £241 / 0           |
| pressure_washing   | £95 / £43 / 0            | £95 / £43 / 0            | £124 / £56 / 0          | £236 / £112 / 0          | £446 / £223 / 0           |
| fencing            | £95 / £43 / 0            | £95 / £43 / 0            | £134 / £60 / 0          | £255 / £121 / 0          | £482 / £241 / 0           |
| garden_maintenance | £95 / £43 / 0            | £95 / £43 / 0            | £120 / £54 / 0          | £228 / £108 / 0          | £432 / £216 / 0           |
| bathroom_fitting   | £150 / £83 / 3 (£2.29)   | £150 / £83 / 3 (£2.29)   | £164 / £90 / 2 (£2.34)  | £312 / £180 / 8 (£12.70) | £590 / £361 / 12 (£43.88) |
| kitchen_fitting    | £200 / £110 / 2 (£2.74)  | £200 / £110 / 2 (£2.74)  | £200 / £110 / 2 (£2.74) | £312 / £180 / 8 (£12.70) | £590 / £361 / 12 (£43.88) |
| door_fitting       | £95 / £50 / 10 (£5.91)   | £95 / £50 / 10 (£5.91)   | £134 / £67 / 0          | £255 / £134 / 0          | £482 / £268 / 5 (£9.04)   |
| flooring           | £95 / £43 / 0            | £95 / £43 / 0            | £124 / £56 / 0          | £236 / £112 / 0          | £446 / £223 / 0           |
| curtain_blinds     | £95 / £43 / 0            | £95 / £43 / 0            | £124 / £56 / 0          | £236 / £112 / 0          | £446 / £223 / 0           |
| silicone_sealant   | £95 / £43 / 0            | £95 / £43 / 0            | £120 / £54 / 0          | £228 / £108 / 0          | £432 / £216 / 0           |
| shelving           | £95 / £43 / 0            | £95 / £43 / 0            | £124 / £56 / 0          | £236 / £112 / 0          | £446 / £223 / 0           |
| furniture_repair   | £95 / £43 / 0            | £95 / £43 / 0            | £124 / £56 / 0          | £236 / £112 / 0          | £446 / £223 / 0           |
| waste_removal      | £95 / £43 / 0            | £95 / £43 / 0            | £120 / £54 / 0          | £228 / £108 / 0          | £432 / £216 / 0           |
| other              | £95 / £43 / 0            | £95 / £43 / 0            | £134 / £60 / 0          | £255 / £121 / 0          | £482 / £241 / 0           |

A job of an hour or less is charged the minimum, so half an hour and one hour price and fail
alike. His pay on it is his share of the minimum, or his visit minimum where that is more: £43 for
general and outdoor work, £50 for skilled, £60 for a specialist.

**What still fails, and why**, with the handyman not VAT registered:

| Work                                                                    | Under two hours | Two hours and more | Which cases                                                                              | Most short by       |
| ----------------------------------------------------------------------- | --------------- | ------------------ | ---------------------------------------------------------------------------------------- | ------------------- |
| General and outdoor work, inside CIS or not (15 categories)             | 0 of 1,440      | 0 of 2,160         | none                                                                                     |                     |
| Skilled work (carpentry, tiling, plastering, door fitting, lock change) | 100 of 480      | 25 of 720          | Under two hours Flex and Relax; from two hours Relax only; never with Handy unregistered | £10.88, 2.8 points  |
| Bathroom and kitchen fitting                                            | 10 of 192       | 44 of 288          | Relax, and from two hours Flex too; never with Handy unregistered                        | £43.88, 10.8 points |
| Minor plumbing and electrical                                           | 56 of 192       | 46 of 288          | Flex and Relax; and a far route band paid in full, under two hours                       | £43.88, 10.9 points |

- **It is all discounts.** A discount never reduces his pay. EVE pays a share of the full labour
  price, so 10% or 15% off the customer's price comes wholly out of Handy's part, and where his
  share is 50 or 55% there is not room for it. The gate withdraws the discount and sends the quote.
- **With Handy unregistered nothing fails at all.**
- **The 8 route-band cases** are minor plumbing and electrical on a job of an hour or less, Pick a
  Day on a new day far away, paid in full: the 3% discount is withdrawn and the quote is sent.

**With the handyman on record as VAT registered** the picture is the earlier one: 724 of 5,760
fail, and 18 standard prices are held, all minor plumbing or electrical with Handy on the Flat
Rate Scheme. The next section explains why no figure fixes those.

## Minor plumbing and electrical: what a higher rate can and cannot do

The founder's third decision of 14 November 2026 was to raise these two above EVE so their quotes
send without waiting on the desk. Worked out for each of Handy's VAT positions and for the
handyman VAT registered or not, with EVE's pay unchanged (55% share, £28 hourly floor, £60 visit
minimum). "Sends" means the standard price, Pick a Day and Priority pass on a deposit.

| Handy's VAT position    | Handyman           | Lowest hourly rate that sends at 2, 4 and 8 hours | Lowest minimum that sends at half an hour and 1 hour | With pay in full passing too |
| ----------------------- | ------------------ | ------------------------------------------------- | ---------------------------------------------------- | ---------------------------- |
| Not registered          | VAT registered     | EVE's (£77 and £82)                               | £109                                                 | £128                         |
| Not registered          | not VAT registered | EVE's                                             | £95                                                  | £95                          |
| Standard VAT            | either             | EVE's                                             | £102                                                 | £105                         |
| Flat Rate Scheme, 14.5% | VAT registered     | **none: no rate passes**                          | none                                                 | none                         |
| Flat Rate Scheme, 14.5% | not VAT registered | EVE's                                             | £98                                                  | £102                         |
| Flat Rate Scheme, 16.5% | VAT registered     | **none: no rate passes**                          | none                                                 | none                         |
| Flat Rate Scheme, 16.5% | not VAT registered | EVE's                                             | £101                                                 | £105                         |

The figures are the same for both categories.

**Why no rate passes on the Flat Rate Scheme with a VAT-registered handyman.** His pay is a share
of the price, so raising the rate raises his pay in step and the proportions never change. Of each
£100 the customer pays at 16.5%: Handy's net sales are £83.50; he is paid £55 and charges £11 of
VAT on it that Handy cannot recover, because the work is outside CIS and the Flat Rate Scheme
recovers no input VAT; card fees are about £1.50. Handy keeps about £16, which is 19.1% of net
sales, under the 20% the floor needs. At four and eight hours the time-block discount takes 5% and
10% off the customer's price and nothing off his pay, so it is worse. What Handy keeps, as a share
of net sales, at any rate however high:

| Flat Rate Scheme, handyman VAT registered | 2 hours | 4 hours | 8 hours |
| ----------------------------------------- | ------- | ------- | ------- |
| 14.5%                                     | 21.0%   | 17.0%   | 12.5%   |
| 16.5%                                     | 19.1%   | 15.0%   | 10.4%   |

**What does make that position pass**, each on its own:

- **The handyman on record as not VAT registered.** EVE's rates then send, with a minimum of £98
  at 14.5% and £101 at 16.5%. Most handymen are under the VAT threshold; the gate assumes
  registered only because no tax profile is recorded.
- **Handy's own VAT position.** On standard VAT his VAT is recovered and EVE's rates send with a
  £102 minimum. Unregistered, they send with £109.
- **The share itself.** At EVE's rates a specialist share of 48% passes at 14.5% and 47% at 16.5%
  (from two hours), against EVE's 55%. That is a cut to EVE's pay, so it is not proposed.
- **Not the rate, and not the minimum.**

**What was applied.** The hourly rates stay EVE's, £77 and £82: no position needs more, and none
is helped by more. With an unprofiled handyman now costed as not VAT registered (the fourth
decision), the minimum for both is **£102**, departing from EVE on the founder's decision of
14 November 2026: £7 and 7% above the £95 most categories are charged, and £42 and £37 above
EVE's own £60 and £65. It is the lowest minimum that sends the standard price, Pick a Day and
Priority in every VAT position of Handy's with the handyman not VAT registered: £95 unregistered,
£102 on standard VAT, £98 and £101 on the Flat Rate Scheme. It was £109 for a few hours, while the
handyman was still assumed registered.

**The other minimums, checked the same way.** £95 holds for every other category, with room:

| Work                          | Lowest minimum that sends | Lowest that also carries Flex and Relax | Set                    |
| ----------------------------- | ------------------------- | --------------------------------------- | ---------------------- |
| General and outdoor (15)      | £75                       | £89                                     | £95 (TV mounting £120) |
| Skilled (5)                   | £87                       | £116                                    | £95                    |
| Minor plumbing and electrical | £102                      | none                                    | £102                   |
| Bathroom and kitchen fitting  | £102                      | none                                    | £150 and £200 (EVE's)  |

So no category needs more than it has. General and outdoor work could go as low as £75 and still
send, and as low as £89 and still carry both discounts. Skilled work would need £116 to carry them
on a job of an hour or less. Nothing has been lowered: £95 is the founder's figure. TV mounting, one
of the general categories, was raised to £120 in November 2026 as a price, not to carry the floor.

## The assumption about a handyman's VAT, and its risk

The founder's fourth decision, 14 November 2026, in his words: "Each handyman I assume won't be VAT
registered." Until then a handyman with no tax profile was costed as VAT registered, the upper
bound. Now he is costed as not registered. A recorded profile still wins: a handyman on record as
VAT registered is costed as registered.

It is a setting, not a hard-coded flip: `unprofiledHandymanVat` in `quoting.cost_assumptions`
(`not_registered` by default, or `registered`), changed through `setCostAssumptions` like the rest
of the cost assumptions. The default cost assumptions are now version 2. Each economics basis still
records `contractorVatRegistered: null` when the position was assumed and not known, beside the
full assumptions it was costed under, so an audit can tell an assumed position from a recorded one.

**The risk.** A handyman who is VAT registered but has no profile recorded is under-costed until
Ben records it. What that costs Handy is the VAT on his pay, 20% of it, wherever Handy cannot
recover it. On standard VAT Handy recovers it, and inside CIS the reverse charge applies, so there
is no cost. On the Flat Rate Scheme it is a real cost on the eight categories outside CIS: £8.60 on
an hour of flat pack, curtains, furniture repair, garden work, waste or pressure washing; £12 on an
hour of minor plumbing or electrical; £43 to £45 on a day of the general ones; £68 on a day of
plumbing and £72 on a day of electrical. The six general categories would still have cleared the
floor at the standard price. Minor plumbing and electrical would not: those are exactly the quotes
the earlier assumption held. With Handy unregistered the same VAT is a cost on every category, £9
to £72 a job, though every standard price still clears the floor. The cure is one record per
handyman, made when he is taken on.

## The levers

**Chosen by the founder, 14 November 2026:**

1. **The minimum charge, at £95** (lever 4 in the table of what was costed). It departs from EVE's
   minimums of £55 to £80. It took the failing cases from 4,269 to 1,790 and the held standard
   prices from 169 to 22.
2. **Flex and Relax at their published depths, 10% and 15% off labour** (lever 2a). It gives up
   Flex while thin, the 27 October day-packer call that deepened them to 15% and 20% while the
   diary's forward utilisation was under 60%: a quiet diary no longer buys a bigger discount to
   fill it. The mechanism stays (`tier_capacity` in `DEFAULT_PRICE_FACTORS`, with its bounds); it
   is switched off, and switching it on restores the deepening. It took the failing cases from
   1,790 to 1,109.

3. **Minor plumbing and electrical above EVE.** No hourly rate above EVE's helps, so the rates
   stay EVE's and the minimum for the two is £102. The section above has the working.
4. **An unprofiled handyman is costed as not VAT registered** (lever 1). It took the held standard
   prices from 18 to none. Its risk is in the section above.

**Still the founder's to choose, and not applied**: the floor's own figures. With the handyman not
VAT registered, a floor of £15 and 15% leaves 100 of 5,760 failing, £10 and 10% leaves 16, and £0
and 0% leaves none. They would let Flex and Relax stand on more of the specialist and skilled work.

**As costed before the decision**, against EVE's own minimums (4,269 failing: 3,537 on jobs under
two hours, 732 on longer ones; 169 held). "Short jobs" is the 4,608 cases under two hours; "long
jobs" is the 6,912 of two hours and more.

| Lever                                                                 | Failing after                                                               | Held after               | What it costs                                                                                                                                   |
| --------------------------------------------------------------------- | --------------------------------------------------------------------------- | ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| **1. Stop assuming a handyman with no tax profile is VAT registered** | 1,923 of the 5,760 not-registered cases; long jobs 223 of 3,456 against 509 | unchanged for short jobs | Nothing in money if he truly is not registered; a profile to record for each handyman. Does nothing on standard VAT, and nothing for short jobs |
| **2a. Date tiers at their published depths** (Flex 10%, Relax 15%)    | 3,914 (long 451)                                                            | 169                      | The thin-diary deepening of 27 October is given up                                                                                              |
| **2b. No Flex or Relax discount**                                     | 2,139 of the 7,680 cases left (long 74 of 4,608)                            | 169                      | No price reward for a flexible date; the day-packing strategy loses its lever                                                                   |
| **2c. No pay-in-full discount**                                       | 2,045 of the 5,760 deposit cases                                            | 169                      | The 3% incentive to pay up front                                                                                                                |
| **3. Lower the floor's figures**: £15 and 15%                         | 3,620 (long 421)                                                            | 152                      | Less kept per job                                                                                                                               |
| £10 and 10%                                                           | 2,820 (long 167)                                                            | 115                      | Half the protection                                                                                                                             |
| £0 and 0% (never lose money on a job)                                 | 1,302 (long 34)                                                             | 37                       | No floor at all, and 1,302 cases still lose money                                                                                               |
| **4. Raise the minimum charge** to £75                                | 3,286 (short 2,554)                                                         | 89                       | Departs from EVE's minimums; a small job costs the customer more                                                                                |
| to £85                                                                | 2,566 (short 1,834)                                                         | 46                       |                                                                                                                                                 |
| to £95                                                                | 1,790 (short 1,058)                                                         | 22                       | All 22 held are minor plumbing and electrical                                                                                                   |
| to £105                                                               | 1,436 (short 704)                                                           | 18                       |                                                                                                                                                 |
| to £120                                                               | 1,158 (short 426)                                                           | 14                       | The 14 held are minor plumbing and electrical on the Flat Rate Scheme. The old app's own analysis recommended about £120                        |

Two more levers sit on the pay side. They are EVE's own figures, so they are listed for
completeness, not proposed:

| Lever                                | Failing after       | Held after | What it costs                                                     |
| ------------------------------------ | ------------------- | ---------- | ----------------------------------------------------------------- |
| No visit minimum in pay              | 2,967 (short 2,235) | 74         | A half-hour general job pays him £25, not £40                     |
| The share taken of labour net of VAT | 3,604 (long 135)    | 159        | A sixth off every share-paid job whenever Handy is VAT registered |

What those figures said: the floor's own figures could not fix short jobs (1,302 cases lost money
outright); only the minimum charge cleared them while leaving EVE's pay alone; and the date-tier
depths clear most long jobs.

## Mechanisms EVE had that Handy OS still lacks

None is built here. Each is a decision.

1. **Pay extras**: the core contractor's 5 points, the lead's 15%, the 10% launch bonus, and the
   top-up when a job runs past 1.5 times its estimate.
2. **A model placing the price from context.** By design the quote agent has no model in the
   price. The engine drafter (`quoting.drafter = engine`) still has EVE's model, guardrails and
   prompt, ported on 6 October.
3. **Access and capacity premiums** (loft and high ceilings; a 5 to 10% premium when the diary is
   over 80% full). The tier-capacity hook only ever moves a discount.
4. **The reference contingency** (a percentage uplift on every rate). The price card's area hook
   is the nearest, and it is by postcode.
5. **Next-day and Saturday fees** of £25. The commercial policy holds weekend and evening
   figures of £10, off.
6. **A per-hour returning-customer cap.** The factor that exists caps per line.

## For the founder to decide

1. **Nothing is blocking.** Left open: the floor's own figures, and whether Flex and Relax should
   be offered at all on specialist and skilled work, where they are withdrawn in most cases. Until then minor plumbing and electrical quotes are held for the desk in the cases
   above, and failing discounts are withdrawn.
2. **Segment pricing.** EVE charged a property manager 7% more than a landlord and a small
   business 21% more. `job_context` can do this by account type with no new mechanism. It is off.
3. **An emergency rate.** `quoting.emergency_rate` has no default, so emergency quoting is
   unavailable until one is set. EVE's figure was £95 an hour.
4. **Whole pounds on.** It changes the 22 October launch set by one switch, to match EVE.
5. **The pay extras** listed above.

## Classification pass

Nothing was copied from `handyservices-app` but figures and rules. The source was read only; nothing
in it or its data was touched.

|                   |                                                                |
| ----------------- | -------------------------------------------------------------- |
| Source repository | `handyservices-app`                                            |
| Source commit     | `2b71ca17` (14 Sep 2026, the commit the reference copy was at) |
| Read              | 14 Nov 2026                                                    |

**Read in full**: `server/eve-pricing-engine.ts`, `client/src/lib/eve-pricing.ts`,
`server/lane-pricing.ts`, `server/revenue-share-tiers.ts`, `server/scheduling-fees.ts`,
`server/lib/contractor-pay.ts`, `server/contextual-pricing/engine.ts`, `guardrails.ts` and
`llm-pricer.ts`, `docs/PRICING_SYSTEM_FLOW.md`, `docs/PRICE-BARRIER-ANALYSIS-2026-07-02.md`.

**Read in part, for constants and rules**: `server/contextual-pricing/reference-rates.ts`,
`multi-line-engine.ts` and `multi-line-llm.ts`, `shared/pricing-settings.ts`,
`server/value-pricing-engine.ts`, `server/margin-engine.ts`, `server/pricing-loop.ts`. The other
files that mention EVE or contextual pricing were located by search and not opened.

**Taken**: the segment rates and the £35 reference; the £60 hourly floor, the ceiling multiples, the
£55 global minimum, the batch, urgency, timing and returning-customer percentages; the lane, fee,
deposit and structural-cost figures; the pay tiers, floors, visit minimums and extras; the margin
bands; and one conclusion of the price-barrier analysis. All are prices and rules of the business.

| Found in the source                                                                                 | Class                      | What was done                                                                   |
| --------------------------------------------------------------------------------------------------- | -------------------------- | ------------------------------------------------------------------------------- |
| `PRICING_SYSTEM_FLOW.md`: a worked margin preview headed with a customer's first name and initial   | customer identifier        | not copied; no worked example here is anyone's job                              |
| `PRICE-BARRIER-ANALYSIS-2026-07-02.md`: counts of quotes viewed and paid by price band              | derived from customer data | not copied; only the conclusion (small quotes convert worse, raise the minimum) |
| `shared/pricing-settings.ts`: the add-on menu and comments citing production quotes                 | derived from customer data | not copied (as on 6 October, [pricing-provenance.md](pricing-provenance.md))    |
| `pricing-loop.ts`: a filter that tells test quotes from real ones by phone, email and name patterns | test-data rule             | not copied; nothing here needs it                                               |
| The first names of the people who run the business, in documents and comments                       | staff                      | not copied                                                                      |
| The segment names "older woman", "DIY deferrer"                                                     | business vocabulary        | figures kept; the first is written "older customer" here                        |
| The public review count, rating and insurance cover in prompts and settings                         | business's public wording  | not taken; already covered on 6 October                                         |
| No phone number, email address, postcode, quote reference, photo or credential in anything taken    |                            | nothing to remove                                                               |

**Left out on purpose**: the multiplier engine and its three-tier packages; the quote page's offer
screens and welcome gift; the segment scheduling rules; the earlier flat hourly pay card; the
contractor value score. They are superseded in the old app or belong to other parts of this one.
