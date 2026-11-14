# EVE pricing: what the old app did, and the rate card Handy OS now prices from

**Status: a recommendation awaiting the founder's sign-off.** Written 14 November 2026. The figures
in "The rate card to sign off" are the code defaults from this change (`DEFAULT_PRICE_CARD`,
`DEFAULT_RATE_CARD`, `DEFAULT_PRICE_FACTORS`). They replace the interim proposal of 13 November
([pricing-defaults-proposal.md](pricing-defaults-proposal.md)), which the founder did not approve.

## The short version

- **EVE is "market reference plus the value of what makes us different".** The old app priced
  labour at the Nottingham reference rate for the kind of work, plus a differentiator worth £32 to
  £46 an hour for its target customers, and never under £60 an hour. A model placed each quote
  inside that range from the job's context.
- **Handy OS now prices from it without a model**: each category's rate is its reference plus £32,
  the least EVE put on any target segment, floored at £60. That gives £60 to £82 an hour.
- **EVE's own figures fail the contribution floor in two places**, both because Handy OS carries
  costs EVE never had (VAT inside the price, date-tier discounts, a VAT-registered handyman assumed
  when his tax profile is missing). Six categories outside CIS move up to £67, and every minimum
  charge moves up to £75 or £80. Nothing moves down.
- **Pay stays £25 an hour.** EVE paid a share of the labour price by trade tier. The pay card
  holds one hourly figure, so tiered pay is listed as a decision, not built.
- **Three decisions are the founder's** (last section): tiered pay, segment pricing, and the two
  profitability assumptions that push six categories above EVE.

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

| Input                   | EVE (old app)                                                                  | Handy OS before this change                                                                   |
| ----------------------- | ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------- |
| Customer rate           | Reference plus differentiator, placed by a model; at least £60 an hour; no VAT | Interim card, £60 to £80 an hour by category, VAT inside                                      |
| Reference rates         | 24 categories, £25 to £50 an hour                                              | The same 24, `CATEGORY_RATES`, used by the engine drafter and as the minimum of last resort   |
| Minimum charge          | £50 to £200 by category, £55 global                                            | £75 to £240 by category                                                                       |
| Time                    | Estimated minutes times the rate                                               | The same; the handyman sets the time freely (ruling 287)                                      |
| Urgency                 | 10 to 50% by the model; 25% booking rule; £95 emergency segment                | Priority date tier (25% in the commercial policy); emergency rate setting, no default         |
| Evening and weekend     | 15 to 25% by the model; £25 Saturday and next-day fees                         | Commercial policy, £10 each, off                                                              |
| Returning customer      | 5 to 10% off by the model; capped 15% above previous                           | `returning_cap` at 15%, off                                                                   |
| Several jobs in a visit | Up to 15% off                                                                  | `time_block`: 5% off at 4 hours, 10% at 8, on; commercial bundle discount, off                |
| Flexible date           | 10% setting, later no rebate; firm date £30 plus 6%                            | Flex 10 to 15% off, Relax 15 to 20% off, on; arrival window £30 plus 6%                       |
| Segment                 | A rate per segment, then words to the model                                    | `job_context` rules by account type, off and empty                                            |
| Structural costs        | £25, £20 and travel bands, never switched on                                   | `structural_costs`, the same figures, off                                                     |
| Margin guard            | £60 an hour per line                                                           | `minimum_margin` at £60, off; the final contribution floor, always on                         |
| Rounding                | Whole pounds                                                                   | `whole_pounds`, off                                                                           |
| Materials               | Cost plus 27%                                                                  | Cost plus 27%                                                                                 |
| Deposit, pay in full    | 30%, 3% off                                                                    | 30%, 3% off                                                                                   |
| Handyman pay            | 45 to 55% of labour, £16 to £28 floor, £40 to £60 a visit                      | £25 an hour, or his own card's rate                                                           |
| Profit rule             | A margin warning, never a block                                                | At least £20 and 20% of net sales after VAT, pay, card fees and reserve, or the quote is held |

## Deriving a rate card from EVE

Handy OS's quote agent prices by rules, with no model in the price. So the differentiator the old
model added case by case has to sit in the card. The rule used:

> **A category's hourly rate is its reference rate plus £32, and never under £60.**

- **£32** is the smallest differentiator EVE put on a target segment (the landlord's). A card that
  does not know the customer's segment should charge what every target segment was shown to bear.
- **£60** is EVE's own hourly floor. It sets silicone sealant, and would have set flat pack, waste
  removal and garden maintenance had they not moved for the reason below.
- The result agrees with the prices customers accepted. Per hour, the accepted ranges come to about
  £60 to £70 for door hanging (card £67), £73 to £87 for a socket (£82), £60 to £70 for gutters
  (£67), £65 to £85 for a TV (£67), £60 to £80 for tiling (£72), £75 to £90 for a toilet repair
  (£77). The three where accepted prices sat under the rule (flat pack, painting, pressure washing,
  about £40 to £60 an hour) are the ones EVE's £60 floor already overrode.
- The customer pays the EVE figure. It is not grossed up for VAT: EVE measures what the customer
  will pay, and the customer does not care who keeps the VAT.

## Where EVE's figures fail the contribution floor

The floor (`packages/quoting/README.md`, "Final contribution floor"): Handy keeps at least £20
**and** at least 20% of net sales, after VAT due, the handyman's pay, card fees and reserve.

**As EVE ran, it very nearly passes.** EVE rates, EVE minimums, EVE's share pay, no date tiers, pay
in full at 3% off: 91 of 96 category and length cases pass under every VAT position. The five that
fail are one-hour jobs in flat pack, garden maintenance, waste removal (7p short), minor plumbing
(95p short) and minor electrical (57p short), and only on the Flat Rate Scheme at 16.5% with a
VAT-registered handyman.

**Under Handy OS's rules, at £25 an hour pay, it fails in two places.** The proof
(`default-pricing.test.ts`) stacks what EVE never had: every VAT position, a VAT-registered handyman,
the time-block discount, Flex and Relax at their deepest (15% and 20% off labour), and pay in full.

| Category           | EVE hourly | Needed hourly | EVE minimum | Needed minimum |
| ------------------ | ---------- | ------------- | ----------- | -------------- |
| general_fixing     | £62        | passes        | £55         | **£71**        |
| flat_pack          | £60        | **£66**       | £55         | **£80**        |
| tv_mounting        | £67        | passes        | £55         | **£71**        |
| carpentry          | £72        | passes        | £55         | passes         |
| plumbing_minor     | £77        | passes        | £60         | **£80**        |
| electrical_minor   | £82        | passes        | £65         | passes         |
| painting           | £62        | passes        | £80         | passes         |
| tiling             | £72        | passes        | £60         | passes         |
| plastering         | £72        | passes        | £60         | passes         |
| lock_change        | £82        | passes        | £70         | passes         |
| guttering          | £67        | passes        | £55         | **£71**        |
| pressure_washing   | £62        | **£66**       | £55         | **£80**        |
| fencing            | £67        | passes        | £55         | **£71**        |
| garden_maintenance | £60        | **£66**       | £55         | **£80**        |
| bathroom_fitting   | £82        | passes        | £150        | passes         |
| kitchen_fitting    | £82        | passes        | £200        | passes         |
| door_fitting       | £67        | passes        | £60         | **£71**        |
| flooring           | £62        | passes        | £80         | passes         |
| curtain_blinds     | £62        | **£66**       | £55         | **£80**        |
| silicone_sealant   | £60        | passes        | £55         | **£71**        |
| shelving           | £62        | passes        | £55         | **£71**        |
| furniture_repair   | £62        | **£66**       | £55         | **£80**        |
| waste_removal      | £60        | **£66**       | £55         | **£80**        |
| other              | £67        | passes        | £55         | **£71**        |

1. **Six categories fail on the hourly rate**: flat pack, curtains and blinds, pressure washing,
   garden maintenance, furniture repair and waste removal need £66 against EVE's £60 to £62. They
   are outside the Construction Industry Scheme, so on the Flat Rate Scheme a VAT-registered
   handyman's VAT is a cost Handy cannot recover, and the worst case (an 8-hour Relax job paid in
   full) drops under 20%.
2. **Fifteen categories fail on the minimum charge.** A one-hour job has to bring in £71 inside
   CIS and £80 outside it for Handy to keep £20 after a Relax discount. EVE's minimums were £50 to
   £60 for most work. Of the nine that pass, five (carpentry, tiling, plastering, minor electrical,
   lock change) pass only because an hour at their rate is already above the need; the other four
   have a high EVE minimum (painting, flooring, bathroom, kitchen).

**EVE's share pay does not survive Handy OS's date tiers.** With pay at 45 to 55% of the labour
price and the date tiers on, 46 of 96 cases fail. A customer discount never reduces agreed pay
here, so a share of the full price is paid out of a discounted one.

**What would have to move** for EVE's figures to stand unchanged, any one of:

- record every handyman's tax profile (most are under the VAT threshold), which removes the
  assumed unrecoverable VAT and lets the six categories sit at EVE's £60 to £62;
- cap Relax at 15% or exclude it from pay in full for those six categories;
- pay those six categories under £25 an hour (EVE's outdoor floor was £16, its general floor £18).

None of these lowers the minimum charge need: that one is the £20 floor itself against a one-hour
job, and the old app's own analysis supports a higher minimum.

## The rate card to sign off

Customer figures include VAT. "Reference" is `CATEGORY_RATES` (no VAT). "EVE minimum" is
the reference minimum held to EVE's £55 global minimum. "Most pay it carries" is the
highest hourly pay at which the category still clears the floor at 2, 4 and 8 hours in every case.

| Category           | Reference hourly | Reference minimum | EVE hourly | EVE minimum | Interim hourly / minimum | **Hourly** | **Minimum** | Inside CIS | Most pay it carries |
| ------------------ | ---------------- | ----------------- | ---------- | ----------- | ------------------------ | ---------- | ----------- | ---------- | ------------------- |
| general_fixing     | £30              | £55               | £62        | £55         | £60 / £75                | **£62**    | **£75**     | yes        | £28                 |
| flat_pack          | £28              | £55               | £60        | £55         | £70 / £85                | **£67**    | **£80**     | no         | £25                 |
| tv_mounting        | £35              | £50               | £67        | £55         | £65 / £75                | **£67**    | **£75**     | yes        | £30                 |
| carpentry          | £40              | £55               | £72        | £55         | £70 / £75                | **£72**    | **£75**     | yes        | £32                 |
| plumbing_minor     | £45              | £60               | £77        | £60         | £75 / £85                | **£77**    | **£80**     | no         | £29                 |
| electrical_minor   | £50              | £65               | £82        | £65         | £80 / £85                | **£82**    | **£80**     | no         | £31                 |
| painting           | £30              | £80               | £62        | £80         | £60 / £95                | **£62**    | **£80**     | yes        | £28                 |
| tiling             | £40              | £60               | £72        | £60         | £70 / £75                | **£72**    | **£75**     | yes        | £32                 |
| plastering         | £40              | £60               | £72        | £60         | £70 / £75                | **£72**    | **£75**     | yes        | £32                 |
| lock_change        | £50              | £70               | £82        | £70         | £75 / £85                | **£82**    | **£75**     | yes        | £37                 |
| guttering          | £35              | £50               | £67        | £55         | £65 / £75                | **£67**    | **£75**     | yes        | £30                 |
| pressure_washing   | £30              | £50               | £62        | £55         | £70 / £85                | **£67**    | **£80**     | no         | £25                 |
| fencing            | £35              | £50               | £67        | £55         | £65 / £75                | **£67**    | **£75**     | yes        | £30                 |
| garden_maintenance | £25              | £50               | £60        | £55         | £70 / £85                | **£67**    | **£80**     | no         | £25                 |
| bathroom_fitting   | £50              | £150              | £82        | £150        | £75 / £180               | **£82**    | **£150**    | yes        | £37                 |
| kitchen_fitting    | £50              | £200              | £82        | £200        | £75 / £240               | **£82**    | **£200**    | yes        | £37                 |
| door_fitting       | £35              | £60               | £67        | £60         | £65 / £75                | **£67**    | **£75**     | yes        | £30                 |
| flooring           | £30              | £80               | £62        | £80         | £60 / £95                | **£62**    | **£80**     | yes        | £28                 |
| curtain_blinds     | £30              | £55               | £62        | £55         | £70 / £85                | **£67**    | **£80**     | no         | £25                 |
| silicone_sealant   | £25              | £55               | £60        | £55         | £60 / £75                | **£60**    | **£75**     | yes        | £27                 |
| shelving           | £30              | £55               | £62        | £55         | £60 / £75                | **£62**    | **£75**     | yes        | £28                 |
| furniture_repair   | £30              | £55               | £62        | £55         | £70 / £85                | **£67**    | **£80**     | no         | £25                 |
| waste_removal      | £25              | £55               | £60        | £55         | £70 / £85                | **£67**    | **£80**     | no         | £25                 |
| other              | £35              | £50               | £67        | £55         | £65 / £75                | **£67**    | **£75**     | yes        | £30                 |

- **Card-wide fallback**, for a category the card does not name: £67 an hour (the £35 general
  reference plus £32, the landlord's EVE rate) and a £75 minimum, which is also the least any job
  is charged. Price card version 3.
- **Where it differs from EVE**: the six categories above, at £67 (the next step of the EVE ladder
  above the £66 they need); and the minimums, at £75 inside CIS and £80 outside, or EVE's own where
  that is higher (painting and flooring £80, bathroom £150, kitchen £200).
- **Against the interim card**: fourteen categories rise by £2 an hour; lock change, bathroom and
  kitchen fitting rise by £7; the six non-CIS categories named above fall from £70 to £67; silicone
  sealant is unchanged. Minimums fall or hold: outside CIS £85 to £80, painting and flooring £95 to
  £80, lock change £85 to £75, bathroom £180 to £150, kitchen £240 to £200, the rest £75 as before.

**Handyman pay: £25 an hour** (£200 for an eight-hour day), unchanged from the interim card. It is
EVE's general-tier share once the VAT is out of the price (45% of £67 less VAT is £25.13), and it is
above EVE's hourly floors for general (£18), outdoor (£16) and skilled (£22) work. It is under EVE's
specialist floor of £28, and well under EVE's specialist share. A handyman's own card overrides it,
and the last column shows how far each category's rate can carry one: £27 to £37 everywhere except
the six non-CIS categories, which carry £25 and no more.

**Price factors:**

| Factor             | Switch           | Figures                              | Why                                                                                                                 |
| ------------------ | ---------------- | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| `category_floor`   | on (as before)   | the card's minimums                  | EVE's minimum charge                                                                                                |
| `time_block`       | on (as before)   | 5% at 4 hours, 10% at 8, at most 15% | Stands in for EVE's batch discount, same 15% cap                                                                    |
| `tier_capacity`    | on (as before)   | Flex 10 to 15%, Relax 15 to 20%      | Not EVE's; the 27 October call. The card is proved against its deepest                                              |
| `whole_pounds`     | **on (was off)** | none                                 | EVE rounded every customer price to whole pounds                                                                    |
| `minimum_margin`   | off              | £60 an hour                          | EVE's floor is already in every rate. Switched on, it would overrule a card the business later sets lower           |
| `returning_cap`    | off              | 15% above the previous average       | EVE's figure, but the cap is per line, not per hour: a small first job would cap a later day's work under the floor |
| `structural_costs` | off              | £25, £20, travel bands               | EVE's figures, and EVE never switched them on                                                                       |
| `job_context`      | off              | empty                                | Segment pricing: a decision below                                                                                   |
| `commercial`       | off              | as before                            | Not EVE's                                                                                                           |

## Proof

`packages/quoting/src/default-pricing.test.ts` prices every category at half an hour and at 1, 2, 4
and 8 hours and requires the floor to pass with nothing falling back, under: unregistered, standard
and Flat Rate Scheme VAT (14.5% and 16.5%); the handyman VAT registered or not; the time block;
Flex and Relax at their deepest; Priority; Pick a Day with the dearest route band; deposit then
balance, and pay in full.

The standard price (Pick a Day, no route band, deposit then balance, Flat Rate Scheme at 14.5%,
handyman assumed VAT registered) with Handy's contribution and its share of net sales, and the
tightest headroom above the floor across every case tested:

| Category           | 1 hour                 | 2 hours                | 4 hours                | 8 hours                | Tightest headroom |
| ------------------ | ---------------------- | ---------------------- | ---------------------- | ---------------------- | ----------------- |
| general_fixing     | £75.00 (£37.59, 59%)   | £124.00 (£53.74, 51%)  | £236.00 (£97.82, 48%)  | £446.00 (£174.24, 46%) | £2.43 at 1h       |
| flat_pack          | £80.00 (£36.80, 54%)   | £134.00 (£52.16, 46%)  | £255.00 (£93.79, 43%)  | £482.00 (£164.46, 40%) | £0.71 at 1h       |
| tv_mounting        | £75.00 (£37.59, 59%)   | £134.00 (£62.16, 54%)  | £255.00 (£113.79, 52%) | £482.00 (£204.46, 50%) | £2.43 at 1h       |
| carpentry          | £75.00 (£37.59, 59%)   | £144.00 (£70.54, 57%)  | £274.00 (£129.76, 55%) | £518.00 (£234.70, 53%) | £2.43 at 1h       |
| plumbing_minor     | £80.00 (£36.80, 54%)   | £154.00 (£68.96, 52%)  | £293.00 (£125.71, 50%) | £554.00 (£224.96, 47%) | £0.71 at 1h       |
| electrical_minor   | £82.00 (£38.46, 55%)   | £164.00 (£77.34, 55%)  | £312.00 (£141.68, 53%) | £590.00 (£255.18, 51%) | £2.30 at 1h       |
| painting           | £80.00 (£41.80, 61%)   | £124.00 (£53.74, 51%)  | £236.00 (£97.82, 48%)  | £446.00 (£174.24, 46%) | £5.60 at 1h       |
| tiling             | £75.00 (£37.59, 59%)   | £144.00 (£70.54, 57%)  | £274.00 (£129.76, 55%) | £518.00 (£234.70, 53%) | £2.43 at 1h       |
| plastering         | £75.00 (£37.59, 59%)   | £144.00 (£70.54, 57%)  | £274.00 (£129.76, 55%) | £518.00 (£234.70, 53%) | £2.43 at 1h       |
| lock_change        | £82.00 (£43.46, 62%)   | £164.00 (£87.34, 62%)  | £312.00 (£161.68, 61%) | £590.00 (£295.18, 59%) | £7.19 at 1h       |
| guttering          | £75.00 (£37.59, 59%)   | £134.00 (£62.16, 54%)  | £255.00 (£113.79, 52%) | £482.00 (£204.46, 50%) | £2.43 at 1h       |
| pressure_washing   | £80.00 (£36.80, 54%)   | £134.00 (£52.16, 46%)  | £255.00 (£93.79, 43%)  | £482.00 (£164.46, 40%) | £0.71 at 1h       |
| fencing            | £75.00 (£37.59, 59%)   | £134.00 (£62.16, 54%)  | £255.00 (£113.79, 52%) | £482.00 (£204.46, 50%) | £2.43 at 1h       |
| garden_maintenance | £80.00 (£36.80, 54%)   | £134.00 (£52.16, 46%)  | £255.00 (£93.79, 43%)  | £482.00 (£164.46, 40%) | £0.71 at 1h       |
| bathroom_fitting   | £150.00 (£100.58, 78%) | £164.00 (£87.34, 62%)  | £312.00 (£161.68, 61%) | £590.00 (£295.18, 59%) | £32.60 at 2h      |
| kitchen_fitting    | £200.00 (£142.60, 83%) | £200.00 (£117.60, 69%) | £312.00 (£161.68, 61%) | £590.00 (£295.18, 59%) | £50.93 at 2h      |
| door_fitting       | £75.00 (£37.59, 59%)   | £134.00 (£62.16, 54%)  | £255.00 (£113.79, 52%) | £482.00 (£204.46, 50%) | £2.43 at 1h       |
| flooring           | £80.00 (£41.80, 61%)   | £124.00 (£53.74, 51%)  | £236.00 (£97.82, 48%)  | £446.00 (£174.24, 46%) | £5.60 at 1h       |
| curtain_blinds     | £80.00 (£36.80, 54%)   | £134.00 (£52.16, 46%)  | £255.00 (£93.79, 43%)  | £482.00 (£164.46, 40%) | £0.71 at 1h       |
| silicone_sealant   | £75.00 (£37.59, 59%)   | £120.00 (£50.40, 49%)  | £228.00 (£91.12, 47%)  | £432.00 (£162.48, 44%) | £2.43 at 1h       |
| shelving           | £75.00 (£37.59, 59%)   | £124.00 (£53.74, 51%)  | £236.00 (£97.82, 48%)  | £446.00 (£174.24, 46%) | £2.43 at 1h       |
| furniture_repair   | £80.00 (£36.80, 54%)   | £134.00 (£52.16, 46%)  | £255.00 (£93.79, 43%)  | £482.00 (£164.46, 40%) | £0.71 at 1h       |
| waste_removal      | £80.00 (£36.80, 54%)   | £134.00 (£52.16, 46%)  | £255.00 (£93.79, 43%)  | £482.00 (£164.46, 40%) | £0.71 at 1h       |
| other              | £75.00 (£37.59, 59%)   | £134.00 (£62.16, 54%)  | £255.00 (£113.79, 52%) | £482.00 (£204.46, 50%) | £2.43 at 1h       |

## Mechanisms EVE had that the factor engine lacks

None is built here. Each is a decision.

1. **Pay as a share of labour, by trade tier, with an hourly floor.** The pay card is one hourly
   figure per business or per handyman. EVE's 45, 50 and 55% tiers and their floors have nowhere to
   live for a price-card quote. The nearest thing today is a handyman's own card.
2. **A per-visit pay minimum** (£40 to £60). The pay card stores a minimum but pay is hourly rate
   times time; a 30-minute job pays £13.
3. **Pay extras**: the core contractor's 5 points, the lead's 15%, the 10% launch bonus, and the
   top-up when a job runs past 1.5 times its estimate.
4. **A model placing the price from context.** By design the quote agent has no model in the
   price. The engine drafter (`quoting.drafter = engine`) still has EVE's model, guardrails and
   prompt, ported on 6 October.
5. **Access and capacity premiums** (loft and high ceilings; a 5 to 10% premium when the diary is
   over 80% full). The tier-capacity hook only ever moves a discount.
6. **The reference contingency** (a percentage uplift on every rate). The price card's area hook
   is the nearest, and it is by postcode.
7. **Next-day and Saturday fees** of £25. The commercial policy holds weekend and evening
   figures of £10, off.
8. **A per-hour returning-customer cap.** The factor that exists caps per line.

## For the founder to decide

1. **Sign off the card and the £25 pay**, or name the figure to move. Recommended: sign off.
   Raising pay by £1 an hour needs about £2 an hour more on a CIS rate and £2.50 on a non-CIS one.
2. **Tiered pay.** Recommended: keep £25 as the default and give each specialist his own card at
   £28 to £31 now (minor electrical carries £31, minor plumbing £29, bathroom and kitchen £37),
   then build EVE's share tiers as a mechanism once the first jobs show what handymen accept.
3. **The six non-CIS categories at £67, against EVE's £60 to £62.** Recommended: accept £67 for
   launch, and drop them to EVE's figures once every handyman's tax profile is on record.
4. **Segment pricing.** EVE charged a property manager 7% more than a landlord and a small
   business 21% more. `job_context` can do this by account type (letting agent +7%, commercial
   +21%) with no new mechanism. Recommended: leave off for the soft launch, so every customer sees
   one card, and revisit with the first month's acceptance figures.
5. **An emergency rate.** `quoting.emergency_rate` has no default, so emergency quoting is
   unavailable until one is set. EVE's figure was £95 an hour. Recommended: set £95 an hour with a
   minimum of one hour.
6. **Whole pounds on.** It changes the 22 October launch set by one switch. Recommended: keep on;
   every EVE price was a whole pound and the card's figures are too.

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
