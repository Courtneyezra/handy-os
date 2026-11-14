# Default pricing: proposal

**Status: superseded on 14 November 2026.** The founder did not approve these figures and asked for
the old app's EVE pricing instead. The code defaults now come from
[eve-pricing-research.md](eve-pricing-research.md), which also compares its card with this one. This
file is kept as the interim proposal it was, written 13 November 2026; its figures are no longer the
defaults (`DEFAULT_PRICE_CARD` and `DEFAULT_RATE_CARD` in
`packages/quoting/src/quote-agent-settings.ts`), and its tables describe price card version 2.

## What changes

|                        | Before                                      | Proposed                                                                           |
| ---------------------- | ------------------------------------------- | ---------------------------------------------------------------------------------- |
| Customer price         | £45 an hour for every category, £60 minimum | Per category, £60 to £80 an hour, £75 to £240 minimum (table below), VAT inclusive |
| Handyman's default pay | £45 an hour                                 | £25 an hour (£200 for an eight-hour day)                                           |
| Materials markup       | 27%                                         | 27%, unchanged                                                                     |

Before, the customer paid £45 an hour with VAT inside it and the handyman was paid £45 an hour, so
every default quote lost money and failed the contribution floor (`quote.refresh_flex` threw
`contribution_floor`).

## The rule each figure meets

The final contribution floor (`packages/quoting/README.md`, "Final contribution floor"): Handy keeps
at least £20 **and** at least 20% of net sales, after VAT due, the handyman's pay (with any VAT on it
Handy cannot recover), card fees (1.5% + 20p a charge) and reserve (0%).

Every category is proved against it at 1, 2, 4 and 8 hours in
`packages/quoting/src/default-pricing.test.ts`, with nothing allowed to fall back, under all of:

- **VAT position**: unregistered; standard accounting; the Flat Rate Scheme at 14.5% (labour-only
  building work, the likely sector rate) and at 16.5% (limited cost trader, the worst case).
- **The handyman**: VAT registered or not. The gate assumes registered when his tax profile is
  missing, and on the Flat Rate Scheme his VAT is a cost Handy cannot recover.
- **Launch price factors**: the category floor; the time-block discount (5% at 4 hours, 10% at 8).
- **Date tiers at their deepest**: Flex 15% and Relax 20% off labour (the tier-capacity hook with an
  empty diary), Priority's premium, and Pick a Day with the dearest route band (£30, which he keeps).
- **Payment**: 30% deposit and balance, or pay in full at 3% off.

## Why the rates sit where they do

Two floors decide the figures, at £25 an hour pay:

- **Short jobs** are bound by the £20 minimum contribution, so the **minimum charge** carries them:
  a 1-hour job needs at least £71 inside CIS and £80 outside it (next point). Proposed minimums are
  £75 and £85.
- **Longer jobs** are bound by the 20% share. The worst case is an 8-hour Relax job paid in full
  (10% + 20% + 3% off). Categories inside the Construction Industry Scheme need at least about
  £56 an hour. Eight categories are **outside CIS** in the money package's CIS table (`CIS_TREATMENT`):
  flat pack, curtains and blinds, furniture repair, waste removal, garden maintenance, pressure
  washing, minor plumbing and minor electrical. For them, a VAT-registered handyman's 20% VAT is
  an unrecoverable cost on the Flat Rate Scheme, and they need at least about £66 an hour.

Above those floors, each category is placed by its market position (`CATEGORY_RATES`, the
Nottingham and East Midlands reference collected March 2026, mostly unregistered traders charging no
VAT). National 2026 cost guides put a handyman at about £30 an hour outside London and £45 to £65 in
London, with £40 to £60 minimum call-outs; Airtasker quotes £40 to £60 in most regions and Housekeep
£40 to £90 including VAT; day rates are about £180 to £240 (TaskRabbit). Handy's proposed rates
include 20% VAT and a managed, insured service, so they sit at the top of the regional range and
inside the London range.

Bands:

- **£60**: general fixing, painting, shelving, silicone sealant, flooring (CIS, market £25 to £30)
- **£65**: TV mounting, door fitting, guttering, fencing, other (CIS, market £35)
- **£70**: carpentry, tiling, plastering (CIS, market £40); and the six low-market non-CIS
  categories, held up by their floor
- **£75**: minor plumbing, lock change, bathroom and kitchen fitting (market £45 to £50)
- **£80**: minor electrical (market £50, high £70)

Minimums are £75 (CIS) or £85 (non-CIS), or the market minimum with VAT added where that is
higher: painting and flooring £95, lock change £85, bathroom £180, kitchen £240.

## Rate table

Market figures are `CATEGORY_RATES` (no VAT). Proposed figures include VAT.

| Category           | Market hourly (range) | Market minimum | Proposed hourly | Proposed minimum | Inside CIS |
| ------------------ | --------------------- | -------------- | --------------- | ---------------- | ---------- |
| general_fixing     | £30 (£25 to £40)      | £55            | £60             | £75              | yes        |
| flat_pack          | £28 (£20 to £35)      | £55            | £70             | £85              | no         |
| tv_mounting        | £35 (£30 to £50)      | £50            | £65             | £75              | yes        |
| carpentry          | £40 (£35 to £50)      | £55            | £70             | £75              | yes        |
| plumbing_minor     | £45 (£40 to £65)      | £60            | £75             | £85              | no         |
| electrical_minor   | £50 (£45 to £70)      | £65            | £80             | £85              | no         |
| painting           | £30 (£25 to £40)      | £80            | £60             | £95              | yes        |
| tiling             | £40 (£35 to £55)      | £60            | £70             | £75              | yes        |
| plastering         | £40 (£35 to £55)      | £60            | £70             | £75              | yes        |
| lock_change        | £50 (£45 to £80)      | £70            | £75             | £85              | yes        |
| guttering          | £35 (£30 to £50)      | £50            | £65             | £75              | yes        |
| pressure_washing   | £30 (£25 to £45)      | £50            | £70             | £85              | no         |
| fencing            | £35 (£30 to £50)      | £50            | £65             | £75              | yes        |
| garden_maintenance | £25 (£20 to £35)      | £50            | £70             | £85              | no         |
| bathroom_fitting   | £50 (£40 to £65)      | £150           | £75             | £180             | yes        |
| kitchen_fitting    | £50 (£40 to £65)      | £200           | £75             | £240             | yes        |
| door_fitting       | £35 (£30 to £50)      | £60            | £65             | £75              | yes        |
| flooring           | £30 (£25 to £40)      | £80            | £60             | £95              | yes        |
| curtain_blinds     | £30 (£25 to £40)      | £55            | £70             | £85              | no         |
| silicone_sealant   | £25 (£20 to £35)      | £55            | £60             | £75              | yes        |
| shelving           | £30 (£25 to £40)      | £55            | £60             | £75              | yes        |
| furniture_repair   | £30 (£25 to £40)      | £55            | £70             | £85              | no         |
| waste_removal      | £25 (£20 to £35)      | £55            | £70             | £85              | no         |
| other              | £35 (£30 to £45)      | £50            | £65             | £75              | yes        |

The card-wide fallback, for a category the card does not name, is £70 an hour and a £75 minimum.
The price card version moves from 1 to 2.

## Per-category economics

The standard price (Pick a Day, no route band, deposit then balance) on the Flat Rate Scheme at
14.5%, with the handyman assumed VAT registered, as the gate assumes without his tax profile. One
line of work, no materials. "VAT due" is what Handy pays HMRC under the scheme; the difference from
the invoice VAT stays with Handy.

| Category           | Hours | Customer pays | VAT on invoice | VAT due | His pay | His VAT (unrecoverable) | Card fees | Handy's contribution | Of net sales |
| ------------------ | ----- | ------------- | -------------- | ------- | ------- | ----------------------- | --------- | -------------------- | ------------ |
| general_fixing     | 1     | £75.00        | £12.50         | £10.88  | £25.00  | £0.00                   | £1.53     | £37.59               | 58.6%        |
| general_fixing     | 2     | £120.00       | £20.00         | £17.40  | £50.00  | £0.00                   | £2.20     | £50.40               | 49.1%        |
| general_fixing     | 4     | £228.00       | £38.00         | £33.06  | £100.00 | £0.00                   | £3.82     | £91.12               | 46.7%        |
| general_fixing     | 8     | £432.00       | £72.00         | £62.64  | £200.00 | £0.00                   | £6.88     | £162.48              | 44.0%        |
| flat_pack          | 1     | £85.00        | £14.17         | £12.33  | £25.00  | £5.00                   | £1.68     | £40.99               | 56.4%        |
| flat_pack          | 2     | £140.00       | £23.33         | £20.30  | £50.00  | £10.00                  | £2.50     | £57.20               | 47.8%        |
| flat_pack          | 4     | £266.00       | £44.33         | £38.57  | £100.00 | £20.00                  | £4.39     | £103.04              | 45.3%        |
| flat_pack          | 8     | £504.00       | £84.00         | £73.09  | £200.00 | £40.00                  | £7.97     | £182.94              | 42.5%        |
| tv_mounting        | 1     | £75.00        | £12.50         | £10.88  | £25.00  | £0.00                   | £1.53     | £37.59               | 58.6%        |
| tv_mounting        | 2     | £130.00       | £21.67         | £18.86  | £50.00  | £0.00                   | £2.36     | £58.78               | 52.9%        |
| tv_mounting        | 4     | £247.00       | £41.17         | £35.82  | £100.00 | £0.00                   | £4.11     | £107.07              | 50.7%        |
| tv_mounting        | 8     | £468.00       | £78.00         | £67.86  | £200.00 | £0.00                   | £7.42     | £192.72              | 48.2%        |
| carpentry          | 1     | £75.00        | £12.50         | £10.88  | £25.00  | £0.00                   | £1.53     | £37.59               | 58.6%        |
| carpentry          | 2     | £140.00       | £23.33         | £20.30  | £50.00  | £0.00                   | £2.50     | £67.20               | 56.1%        |
| carpentry          | 4     | £266.00       | £44.33         | £38.57  | £100.00 | £0.00                   | £4.39     | £123.04              | 54.1%        |
| carpentry          | 8     | £504.00       | £84.00         | £73.09  | £200.00 | £0.00                   | £7.97     | £222.94              | 51.7%        |
| plumbing_minor     | 1     | £85.00        | £14.17         | £12.33  | £25.00  | £5.00                   | £1.68     | £40.99               | 56.4%        |
| plumbing_minor     | 2     | £150.00       | £25.00         | £21.76  | £50.00  | £10.00                  | £2.66     | £65.58               | 51.1%        |
| plumbing_minor     | 4     | £285.00       | £47.50         | £41.33  | £100.00 | £20.00                  | £4.68     | £118.99              | 48.8%        |
| plumbing_minor     | 8     | £540.00       | £90.00         | £78.30  | £200.00 | £40.00                  | £8.50     | £213.20              | 46.2%        |
| electrical_minor   | 1     | £85.00        | £14.17         | £12.33  | £25.00  | £5.00                   | £1.68     | £40.99               | 56.4%        |
| electrical_minor   | 2     | £160.00       | £26.67         | £23.20  | £50.00  | £10.00                  | £2.80     | £74.00               | 54.1%        |
| electrical_minor   | 4     | £304.00       | £50.67         | £44.09  | £100.00 | £20.00                  | £4.97     | £134.94              | 51.9%        |
| electrical_minor   | 8     | £576.00       | £96.00         | £83.53  | £200.00 | £40.00                  | £9.05     | £243.42              | 49.4%        |
| painting           | 1     | £95.00        | £15.83         | £13.78  | £25.00  | £0.00                   | £1.83     | £54.39               | 67.0%        |
| painting           | 2     | £120.00       | £20.00         | £17.40  | £50.00  | £0.00                   | £2.20     | £50.40               | 49.1%        |
| painting           | 4     | £228.00       | £38.00         | £33.06  | £100.00 | £0.00                   | £3.82     | £91.12               | 46.7%        |
| painting           | 8     | £432.00       | £72.00         | £62.64  | £200.00 | £0.00                   | £6.88     | £162.48              | 44.0%        |
| tiling             | 1     | £75.00        | £12.50         | £10.88  | £25.00  | £0.00                   | £1.53     | £37.59               | 58.6%        |
| tiling             | 2     | £140.00       | £23.33         | £20.30  | £50.00  | £0.00                   | £2.50     | £67.20               | 56.1%        |
| tiling             | 4     | £266.00       | £44.33         | £38.57  | £100.00 | £0.00                   | £4.39     | £123.04              | 54.1%        |
| tiling             | 8     | £504.00       | £84.00         | £73.09  | £200.00 | £0.00                   | £7.97     | £222.94              | 51.7%        |
| plastering         | 1     | £75.00        | £12.50         | £10.88  | £25.00  | £0.00                   | £1.53     | £37.59               | 58.6%        |
| plastering         | 2     | £140.00       | £23.33         | £20.30  | £50.00  | £0.00                   | £2.50     | £67.20               | 56.1%        |
| plastering         | 4     | £266.00       | £44.33         | £38.57  | £100.00 | £0.00                   | £4.39     | £123.04              | 54.1%        |
| plastering         | 8     | £504.00       | £84.00         | £73.09  | £200.00 | £0.00                   | £7.97     | £222.94              | 51.7%        |
| lock_change        | 1     | £85.00        | £14.17         | £12.33  | £25.00  | £0.00                   | £1.68     | £45.99               | 63.3%        |
| lock_change        | 2     | £150.00       | £25.00         | £21.76  | £50.00  | £0.00                   | £2.66     | £75.58               | 58.9%        |
| lock_change        | 4     | £285.00       | £47.50         | £41.33  | £100.00 | £0.00                   | £4.68     | £138.99              | 57.0%        |
| lock_change        | 8     | £540.00       | £90.00         | £78.30  | £200.00 | £0.00                   | £8.50     | £253.20              | 54.8%        |
| guttering          | 1     | £75.00        | £12.50         | £10.88  | £25.00  | £0.00                   | £1.53     | £37.59               | 58.6%        |
| guttering          | 2     | £130.00       | £21.67         | £18.86  | £50.00  | £0.00                   | £2.36     | £58.78               | 52.9%        |
| guttering          | 4     | £247.00       | £41.17         | £35.82  | £100.00 | £0.00                   | £4.11     | £107.07              | 50.7%        |
| guttering          | 8     | £468.00       | £78.00         | £67.86  | £200.00 | £0.00                   | £7.42     | £192.72              | 48.2%        |
| pressure_washing   | 1     | £85.00        | £14.17         | £12.33  | £25.00  | £5.00                   | £1.68     | £40.99               | 56.4%        |
| pressure_washing   | 2     | £140.00       | £23.33         | £20.30  | £50.00  | £10.00                  | £2.50     | £57.20               | 47.8%        |
| pressure_washing   | 4     | £266.00       | £44.33         | £38.57  | £100.00 | £20.00                  | £4.39     | £103.04              | 45.3%        |
| pressure_washing   | 8     | £504.00       | £84.00         | £73.09  | £200.00 | £40.00                  | £7.97     | £182.94              | 42.5%        |
| fencing            | 1     | £75.00        | £12.50         | £10.88  | £25.00  | £0.00                   | £1.53     | £37.59               | 58.6%        |
| fencing            | 2     | £130.00       | £21.67         | £18.86  | £50.00  | £0.00                   | £2.36     | £58.78               | 52.9%        |
| fencing            | 4     | £247.00       | £41.17         | £35.82  | £100.00 | £0.00                   | £4.11     | £107.07              | 50.7%        |
| fencing            | 8     | £468.00       | £78.00         | £67.86  | £200.00 | £0.00                   | £7.42     | £192.72              | 48.2%        |
| garden_maintenance | 1     | £85.00        | £14.17         | £12.33  | £25.00  | £5.00                   | £1.68     | £40.99               | 56.4%        |
| garden_maintenance | 2     | £140.00       | £23.33         | £20.30  | £50.00  | £10.00                  | £2.50     | £57.20               | 47.8%        |
| garden_maintenance | 4     | £266.00       | £44.33         | £38.57  | £100.00 | £20.00                  | £4.39     | £103.04              | 45.3%        |
| garden_maintenance | 8     | £504.00       | £84.00         | £73.09  | £200.00 | £40.00                  | £7.97     | £182.94              | 42.5%        |
| bathroom_fitting   | 1     | £180.00       | £30.00         | £26.10  | £25.00  | £0.00                   | £3.10     | £125.80              | 81.7%        |
| bathroom_fitting   | 2     | £180.00       | £30.00         | £26.10  | £50.00  | £0.00                   | £3.10     | £100.80              | 65.5%        |
| bathroom_fitting   | 4     | £285.00       | £47.50         | £41.33  | £100.00 | £0.00                   | £4.68     | £138.99              | 57.0%        |
| bathroom_fitting   | 8     | £540.00       | £90.00         | £78.30  | £200.00 | £0.00                   | £8.50     | £253.20              | 54.8%        |
| kitchen_fitting    | 1     | £240.00       | £40.00         | £34.80  | £25.00  | £0.00                   | £4.00     | £176.20              | 85.9%        |
| kitchen_fitting    | 2     | £240.00       | £40.00         | £34.80  | £50.00  | £0.00                   | £4.00     | £151.20              | 73.7%        |
| kitchen_fitting    | 4     | £285.00       | £47.50         | £41.33  | £100.00 | £0.00                   | £4.68     | £138.99              | 57.0%        |
| kitchen_fitting    | 8     | £540.00       | £90.00         | £78.30  | £200.00 | £0.00                   | £8.50     | £253.20              | 54.8%        |
| door_fitting       | 1     | £75.00        | £12.50         | £10.88  | £25.00  | £0.00                   | £1.53     | £37.59               | 58.6%        |
| door_fitting       | 2     | £130.00       | £21.67         | £18.86  | £50.00  | £0.00                   | £2.36     | £58.78               | 52.9%        |
| door_fitting       | 4     | £247.00       | £41.17         | £35.82  | £100.00 | £0.00                   | £4.11     | £107.07              | 50.7%        |
| door_fitting       | 8     | £468.00       | £78.00         | £67.86  | £200.00 | £0.00                   | £7.42     | £192.72              | 48.2%        |
| flooring           | 1     | £95.00        | £15.83         | £13.78  | £25.00  | £0.00                   | £1.83     | £54.39               | 67.0%        |
| flooring           | 2     | £120.00       | £20.00         | £17.40  | £50.00  | £0.00                   | £2.20     | £50.40               | 49.1%        |
| flooring           | 4     | £228.00       | £38.00         | £33.06  | £100.00 | £0.00                   | £3.82     | £91.12               | 46.7%        |
| flooring           | 8     | £432.00       | £72.00         | £62.64  | £200.00 | £0.00                   | £6.88     | £162.48              | 44.0%        |
| curtain_blinds     | 1     | £85.00        | £14.17         | £12.33  | £25.00  | £5.00                   | £1.68     | £40.99               | 56.4%        |
| curtain_blinds     | 2     | £140.00       | £23.33         | £20.30  | £50.00  | £10.00                  | £2.50     | £57.20               | 47.8%        |
| curtain_blinds     | 4     | £266.00       | £44.33         | £38.57  | £100.00 | £20.00                  | £4.39     | £103.04              | 45.3%        |
| curtain_blinds     | 8     | £504.00       | £84.00         | £73.09  | £200.00 | £40.00                  | £7.97     | £182.94              | 42.5%        |
| silicone_sealant   | 1     | £75.00        | £12.50         | £10.88  | £25.00  | £0.00                   | £1.53     | £37.59               | 58.6%        |
| silicone_sealant   | 2     | £120.00       | £20.00         | £17.40  | £50.00  | £0.00                   | £2.20     | £50.40               | 49.1%        |
| silicone_sealant   | 4     | £228.00       | £38.00         | £33.06  | £100.00 | £0.00                   | £3.82     | £91.12               | 46.7%        |
| silicone_sealant   | 8     | £432.00       | £72.00         | £62.64  | £200.00 | £0.00                   | £6.88     | £162.48              | 44.0%        |
| shelving           | 1     | £75.00        | £12.50         | £10.88  | £25.00  | £0.00                   | £1.53     | £37.59               | 58.6%        |
| shelving           | 2     | £120.00       | £20.00         | £17.40  | £50.00  | £0.00                   | £2.20     | £50.40               | 49.1%        |
| shelving           | 4     | £228.00       | £38.00         | £33.06  | £100.00 | £0.00                   | £3.82     | £91.12               | 46.7%        |
| shelving           | 8     | £432.00       | £72.00         | £62.64  | £200.00 | £0.00                   | £6.88     | £162.48              | 44.0%        |
| furniture_repair   | 1     | £85.00        | £14.17         | £12.33  | £25.00  | £5.00                   | £1.68     | £40.99               | 56.4%        |
| furniture_repair   | 2     | £140.00       | £23.33         | £20.30  | £50.00  | £10.00                  | £2.50     | £57.20               | 47.8%        |
| furniture_repair   | 4     | £266.00       | £44.33         | £38.57  | £100.00 | £20.00                  | £4.39     | £103.04              | 45.3%        |
| furniture_repair   | 8     | £504.00       | £84.00         | £73.09  | £200.00 | £40.00                  | £7.97     | £182.94              | 42.5%        |
| waste_removal      | 1     | £85.00        | £14.17         | £12.33  | £25.00  | £5.00                   | £1.68     | £40.99               | 56.4%        |
| waste_removal      | 2     | £140.00       | £23.33         | £20.30  | £50.00  | £10.00                  | £2.50     | £57.20               | 47.8%        |
| waste_removal      | 4     | £266.00       | £44.33         | £38.57  | £100.00 | £20.00                  | £4.39     | £103.04              | 45.3%        |
| waste_removal      | 8     | £504.00       | £84.00         | £73.09  | £200.00 | £40.00                  | £7.97     | £182.94              | 42.5%        |
| other              | 1     | £75.00        | £12.50         | £10.88  | £25.00  | £0.00                   | £1.53     | £37.59               | 58.6%        |
| other              | 2     | £130.00       | £21.67         | £18.86  | £50.00  | £0.00                   | £2.36     | £58.78               | 52.9%        |
| other              | 4     | £247.00       | £41.17         | £35.82  | £100.00 | £0.00                   | £4.11     | £107.07              | 50.7%        |
| other              | 8     | £468.00       | £78.00         | £67.86  | £200.00 | £0.00                   | £7.42     | £192.72              | 48.2%        |

## The tightest case for each category and length

The scenario, out of every one tested, that comes closest to the floor, and its headroom: how far
the contribution sits above the higher of £20 and 20% of net sales.

| Category           | Hours | Tightest scenario                                                                                           | Headroom |
| ------------------ | ----- | ----------------------------------------------------------------------------------------------------------- | -------- |
| general_fixing     | 1     | Relax, pay in full; standard, handyman VAT registered; customer pays £58.20, contribution £22.43 (46.2%)    | £2.43    |
| general_fixing     | 2     | Relax, pay in full; standard, handyman VAT registered; customer pays £93.12, contribution £26.00 (33.5%)    | £6.00    |
| general_fixing     | 4     | Relax, pay in full; standard, handyman VAT registered; customer pays £176.54, contribution £44.27 (30.1%)   | £14.85   |
| general_fixing     | 8     | Relax, pay in full; standard, handyman VAT registered; customer pays £335.62, contribution £74.45 (26.6%)   | £18.51   |
| flat_pack          | 1     | Relax, pay in full; FRS 16.5%, handyman VAT registered; customer pays £65.96, contribution £23.89 (43.4%)   | £3.89    |
| flat_pack          | 2     | Relax, pay in full; FRS 16.5%, handyman VAT registered; customer pays £108.64, contribution £28.88 (31.8%)  | £8.88    |
| flat_pack          | 4     | Relax, pay in full; FRS 16.5%, handyman VAT registered; customer pays £206.61, contribution £49.22 (28.5%)  | £14.72   |
| flat_pack          | 8     | Relax, pay in full; FRS 16.5%, handyman VAT registered; customer pays £390.91, contribution £80.35 (24.6%)  | £15.07   |
| tv_mounting        | 1     | Relax, pay in full; standard, handyman VAT registered; customer pays £58.20, contribution £22.43 (46.2%)    | £2.43    |
| tv_mounting        | 2     | Relax, pay in full; standard, handyman VAT registered; customer pays £100.88, contribution £32.36 (38.5%)   | £12.36   |
| tv_mounting        | 4     | Relax, pay in full; standard, handyman VAT registered; customer pays £192.06, contribution £56.97 (35.6%)   | £24.96   |
| tv_mounting        | 8     | Relax, pay in full; standard, handyman VAT registered; customer pays £362.78, contribution £96.68 (32.0%)   | £36.22   |
| carpentry          | 1     | Relax, pay in full; standard, handyman VAT registered; customer pays £58.20, contribution £22.43 (46.2%)    | £2.43    |
| carpentry          | 2     | Relax, pay in full; standard, handyman VAT registered; customer pays £108.64, contribution £38.70 (42.7%)   | £18.70   |
| carpentry          | 4     | Relax, pay in full; standard, handyman VAT registered; customer pays £206.61, contribution £68.87 (40.0%)   | £34.44   |
| carpentry          | 8     | Relax, pay in full; standard, handyman VAT registered; customer pays £390.91, contribution £119.70 (36.7%)  | £54.55   |
| plumbing_minor     | 1     | Relax, pay in full; FRS 16.5%, handyman VAT registered; customer pays £65.96, contribution £23.89 (43.4%)   | £3.89    |
| plumbing_minor     | 2     | Relax, pay in full; FRS 16.5%, handyman VAT registered; customer pays £116.40, contribution £35.24 (36.3%)  | £15.24   |
| plumbing_minor     | 4     | Relax, pay in full; FRS 16.5%, handyman VAT registered; customer pays £221.16, contribution £61.15 (33.1%)  | £24.22   |
| plumbing_minor     | 8     | Relax, pay in full; FRS 16.5%, handyman VAT registered; customer pays £419.04, contribution £103.41 (29.6%) | £33.43   |
| electrical_minor   | 1     | Relax, pay in full; FRS 16.5%, handyman VAT registered; customer pays £65.96, contribution £23.89 (43.4%)   | £3.89    |
| electrical_minor   | 2     | Relax, pay in full; FRS 16.5%, handyman VAT registered; customer pays £124.16, contribution £41.61 (40.1%)  | £20.88   |
| electrical_minor   | 4     | Relax, pay in full; FRS 16.5%, handyman VAT registered; customer pays £235.71, contribution £73.08 (37.1%)  | £33.72   |
| electrical_minor   | 8     | Relax, pay in full; FRS 16.5%, handyman VAT registered; customer pays £447.17, contribution £126.48 (33.9%) | £51.80   |
| painting           | 1     | Relax, pay in full; standard, handyman VAT registered; customer pays £73.72, contribution £35.12 (57.2%)    | £15.12   |
| painting           | 2     | Relax, pay in full; standard, handyman VAT registered; customer pays £93.12, contribution £26.00 (33.5%)    | £6.00    |
| painting           | 4     | Relax, pay in full; standard, handyman VAT registered; customer pays £176.54, contribution £44.27 (30.1%)   | £14.85   |
| painting           | 8     | Relax, pay in full; standard, handyman VAT registered; customer pays £335.62, contribution £74.45 (26.6%)   | £18.51   |
| tiling             | 1     | Relax, pay in full; standard, handyman VAT registered; customer pays £58.20, contribution £22.43 (46.2%)    | £2.43    |
| tiling             | 2     | Relax, pay in full; standard, handyman VAT registered; customer pays £108.64, contribution £38.70 (42.7%)   | £18.70   |
| tiling             | 4     | Relax, pay in full; standard, handyman VAT registered; customer pays £206.61, contribution £68.87 (40.0%)   | £34.44   |
| tiling             | 8     | Relax, pay in full; standard, handyman VAT registered; customer pays £390.91, contribution £119.70 (36.7%)  | £54.55   |
| plastering         | 1     | Relax, pay in full; standard, handyman VAT registered; customer pays £58.20, contribution £22.43 (46.2%)    | £2.43    |
| plastering         | 2     | Relax, pay in full; standard, handyman VAT registered; customer pays £108.64, contribution £38.70 (42.7%)   | £18.70   |
| plastering         | 4     | Relax, pay in full; standard, handyman VAT registered; customer pays £206.61, contribution £68.87 (40.0%)   | £34.44   |
| plastering         | 8     | Relax, pay in full; standard, handyman VAT registered; customer pays £390.91, contribution £119.70 (36.7%)  | £54.55   |
| lock_change        | 1     | Relax, pay in full; standard, handyman VAT registered; customer pays £65.96, contribution £28.78 (52.4%)    | £8.78    |
| lock_change        | 2     | Relax, pay in full; standard, handyman VAT registered; customer pays £116.40, contribution £45.05 (46.4%)   | £25.05   |
| lock_change        | 4     | Relax, pay in full; standard, handyman VAT registered; customer pays £221.16, contribution £80.78 (43.8%)   | £43.92   |
| lock_change        | 8     | Relax, pay in full; standard, handyman VAT registered; customer pays £419.04, contribution £142.71 (40.9%)  | £72.87   |
| guttering          | 1     | Relax, pay in full; standard, handyman VAT registered; customer pays £58.20, contribution £22.43 (46.2%)    | £2.43    |
| guttering          | 2     | Relax, pay in full; standard, handyman VAT registered; customer pays £100.88, contribution £32.36 (38.5%)   | £12.36   |
| guttering          | 4     | Relax, pay in full; standard, handyman VAT registered; customer pays £192.06, contribution £56.97 (35.6%)   | £24.96   |
| guttering          | 8     | Relax, pay in full; standard, handyman VAT registered; customer pays £362.78, contribution £96.68 (32.0%)   | £36.22   |
| pressure_washing   | 1     | Relax, pay in full; FRS 16.5%, handyman VAT registered; customer pays £65.96, contribution £23.89 (43.4%)   | £3.89    |
| pressure_washing   | 2     | Relax, pay in full; FRS 16.5%, handyman VAT registered; customer pays £108.64, contribution £28.88 (31.8%)  | £8.88    |
| pressure_washing   | 4     | Relax, pay in full; FRS 16.5%, handyman VAT registered; customer pays £206.61, contribution £49.22 (28.5%)  | £14.72   |
| pressure_washing   | 8     | Relax, pay in full; FRS 16.5%, handyman VAT registered; customer pays £390.91, contribution £80.35 (24.6%)  | £15.07   |
| fencing            | 1     | Relax, pay in full; standard, handyman VAT registered; customer pays £58.20, contribution £22.43 (46.2%)    | £2.43    |
| fencing            | 2     | Relax, pay in full; standard, handyman VAT registered; customer pays £100.88, contribution £32.36 (38.5%)   | £12.36   |
| fencing            | 4     | Relax, pay in full; standard, handyman VAT registered; customer pays £192.06, contribution £56.97 (35.6%)   | £24.96   |
| fencing            | 8     | Relax, pay in full; standard, handyman VAT registered; customer pays £362.78, contribution £96.68 (32.0%)   | £36.22   |
| garden_maintenance | 1     | Relax, pay in full; FRS 16.5%, handyman VAT registered; customer pays £65.96, contribution £23.89 (43.4%)   | £3.89    |
| garden_maintenance | 2     | Relax, pay in full; FRS 16.5%, handyman VAT registered; customer pays £108.64, contribution £28.88 (31.8%)  | £8.88    |
| garden_maintenance | 4     | Relax, pay in full; FRS 16.5%, handyman VAT registered; customer pays £206.61, contribution £49.22 (28.5%)  | £14.72   |
| garden_maintenance | 8     | Relax, pay in full; FRS 16.5%, handyman VAT registered; customer pays £390.91, contribution £80.35 (24.6%)  | £15.07   |
| bathroom_fitting   | 1     | Relax, pay in full; standard, handyman VAT registered; customer pays £139.68, contribution £89.10 (76.5%)   | £65.82   |
| bathroom_fitting   | 2     | Relax, pay in full; standard, handyman VAT registered; customer pays £139.68, contribution £64.10 (55.1%)   | £40.82   |
| bathroom_fitting   | 4     | Relax, pay in full; standard, handyman VAT registered; customer pays £221.16, contribution £80.78 (43.8%)   | £43.92   |
| bathroom_fitting   | 8     | Relax, pay in full; standard, handyman VAT registered; customer pays £419.04, contribution £142.71 (40.9%)  | £72.87   |
| kitchen_fitting    | 1     | Relax, pay in full; standard, handyman VAT registered; customer pays £186.24, contribution £127.21 (82.0%)  | £96.17   |
| kitchen_fitting    | 2     | Relax, pay in full; standard, handyman VAT registered; customer pays £186.24, contribution £102.21 (65.9%)  | £71.17   |
| kitchen_fitting    | 4     | Relax, pay in full; standard, handyman VAT registered; customer pays £221.16, contribution £80.78 (43.8%)   | £43.92   |
| kitchen_fitting    | 8     | Relax, pay in full; standard, handyman VAT registered; customer pays £419.04, contribution £142.71 (40.9%)  | £72.87   |
| door_fitting       | 1     | Relax, pay in full; standard, handyman VAT registered; customer pays £58.20, contribution £22.43 (46.2%)    | £2.43    |
| door_fitting       | 2     | Relax, pay in full; standard, handyman VAT registered; customer pays £100.88, contribution £32.36 (38.5%)   | £12.36   |
| door_fitting       | 4     | Relax, pay in full; standard, handyman VAT registered; customer pays £192.06, contribution £56.97 (35.6%)   | £24.96   |
| door_fitting       | 8     | Relax, pay in full; standard, handyman VAT registered; customer pays £362.78, contribution £96.68 (32.0%)   | £36.22   |
| flooring           | 1     | Relax, pay in full; standard, handyman VAT registered; customer pays £73.72, contribution £35.12 (57.2%)    | £15.12   |
| flooring           | 2     | Relax, pay in full; standard, handyman VAT registered; customer pays £93.12, contribution £26.00 (33.5%)    | £6.00    |
| flooring           | 4     | Relax, pay in full; standard, handyman VAT registered; customer pays £176.54, contribution £44.27 (30.1%)   | £14.85   |
| flooring           | 8     | Relax, pay in full; standard, handyman VAT registered; customer pays £335.62, contribution £74.45 (26.6%)   | £18.51   |
| curtain_blinds     | 1     | Relax, pay in full; FRS 16.5%, handyman VAT registered; customer pays £65.96, contribution £23.89 (43.4%)   | £3.89    |
| curtain_blinds     | 2     | Relax, pay in full; FRS 16.5%, handyman VAT registered; customer pays £108.64, contribution £28.88 (31.8%)  | £8.88    |
| curtain_blinds     | 4     | Relax, pay in full; FRS 16.5%, handyman VAT registered; customer pays £206.61, contribution £49.22 (28.5%)  | £14.72   |
| curtain_blinds     | 8     | Relax, pay in full; FRS 16.5%, handyman VAT registered; customer pays £390.91, contribution £80.35 (24.6%)  | £15.07   |
| silicone_sealant   | 1     | Relax, pay in full; standard, handyman VAT registered; customer pays £58.20, contribution £22.43 (46.2%)    | £2.43    |
| silicone_sealant   | 2     | Relax, pay in full; standard, handyman VAT registered; customer pays £93.12, contribution £26.00 (33.5%)    | £6.00    |
| silicone_sealant   | 4     | Relax, pay in full; standard, handyman VAT registered; customer pays £176.54, contribution £44.27 (30.1%)   | £14.85   |
| silicone_sealant   | 8     | Relax, pay in full; standard, handyman VAT registered; customer pays £335.62, contribution £74.45 (26.6%)   | £18.51   |
| shelving           | 1     | Relax, pay in full; standard, handyman VAT registered; customer pays £58.20, contribution £22.43 (46.2%)    | £2.43    |
| shelving           | 2     | Relax, pay in full; standard, handyman VAT registered; customer pays £93.12, contribution £26.00 (33.5%)    | £6.00    |
| shelving           | 4     | Relax, pay in full; standard, handyman VAT registered; customer pays £176.54, contribution £44.27 (30.1%)   | £14.85   |
| shelving           | 8     | Relax, pay in full; standard, handyman VAT registered; customer pays £335.62, contribution £74.45 (26.6%)   | £18.51   |
| furniture_repair   | 1     | Relax, pay in full; FRS 16.5%, handyman VAT registered; customer pays £65.96, contribution £23.89 (43.4%)   | £3.89    |
| furniture_repair   | 2     | Relax, pay in full; FRS 16.5%, handyman VAT registered; customer pays £108.64, contribution £28.88 (31.8%)  | £8.88    |
| furniture_repair   | 4     | Relax, pay in full; FRS 16.5%, handyman VAT registered; customer pays £206.61, contribution £49.22 (28.5%)  | £14.72   |
| furniture_repair   | 8     | Relax, pay in full; FRS 16.5%, handyman VAT registered; customer pays £390.91, contribution £80.35 (24.6%)  | £15.07   |
| waste_removal      | 1     | Relax, pay in full; FRS 16.5%, handyman VAT registered; customer pays £65.96, contribution £23.89 (43.4%)   | £3.89    |
| waste_removal      | 2     | Relax, pay in full; FRS 16.5%, handyman VAT registered; customer pays £108.64, contribution £28.88 (31.8%)  | £8.88    |
| waste_removal      | 4     | Relax, pay in full; FRS 16.5%, handyman VAT registered; customer pays £206.61, contribution £49.22 (28.5%)  | £14.72   |
| waste_removal      | 8     | Relax, pay in full; FRS 16.5%, handyman VAT registered; customer pays £390.91, contribution £80.35 (24.6%)  | £15.07   |
| other              | 1     | Relax, pay in full; standard, handyman VAT registered; customer pays £58.20, contribution £22.43 (46.2%)    | £2.43    |
| other              | 2     | Relax, pay in full; standard, handyman VAT registered; customer pays £100.88, contribution £32.36 (38.5%)   | £12.36   |
| other              | 4     | Relax, pay in full; standard, handyman VAT registered; customer pays £192.06, contribution £56.97 (35.6%)   | £24.96   |
| other              | 8     | Relax, pay in full; standard, handyman VAT registered; customer pays £362.78, contribution £96.68 (32.0%)   | £36.22   |

## For the founder to decide

1. **The pay rate.** £25 an hour (£200 a day), down from the £45 placeholder. Every customer rate
   is proved against it: raising pay raises every floor (each £1 an hour of pay adds about £2 an hour
   to the CIS floor and £2.50 to the non-CIS floor).
2. **Non-CIS categories cost more than their market suggests.** Flat pack at £70 is 2.5 times the
   Nottingham reference. The cause is the gate's assumption that a handyman with no tax profile is
   VAT registered. With tax profiles recorded for every handyman (most are under the VAT threshold),
   these six could drop to the CIS bands. Alternatively accept the higher price.
3. **The worst VAT case.** The proof includes the 16.5% limited cost trader rate; it adds about £1
   an hour. Dropping it once the sector rate is confirmed changes little.
4. **What is not proved.** Jobs under an hour rely on the minimum charge; materials only add margin
   (27% markup) and were left out; customer-type and demand discounts (the commercial policy, off by
   default) are not stacked here, and the gate withdraws any discount that would breach the floor.
