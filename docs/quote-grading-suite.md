# Quote grading suite: plan for sign-off

Status: draft for the founder's sign-off, 28 Nov 2026. Nothing here is built yet.

## The question it answers

How much of our incoming work can the engine quote correctly on its own, without creating expensive
mistakes?

Since 22 Nov every job the quote agent prices is sold at once ("Handy AI always bookable",
`packages/quoting/src/picks.ts` on `claude/quote-single-default`). No value cap, regulated-work stop
or capacity check sits on that path. Before choosing between the two next steps (Ben, Estimator, or
Handy AI framed better), we need to know two things together:

- **how many jobs it should price**, and prices correctly; and
- **how many jobs it should not price**, and prices anyway.

A model can look accurate by pricing only the easiest jobs, or look productive by pricing everything.
Only the pair tells the truth.

## Three stages

0. **Production audit.** Every quote production has already sent, graded where it lives against
   what actually happened. No copying, no replay, and the first numbers within days.
1. **Blind replay.** 50 past enquiries, each replayed with exactly what the team had when it first
   came in, graded against answers Ben set before seeing any output. Fast, cheap, repeatable, and
   lets us compare models and prompts side by side.
2. **Live shadow.** For two to four weeks, every new enquiry is also run through the engine, which
   records its decision and price without sending anything. Ben quotes as he does now. We compare.
   This is the real test: real customers, real mix, and real outcomes when the job is done.

Stage 0 tells us what the quotes already sent have cost us. Stage 1 tells us whether the engine is
worth shadowing. Stage 2 tells us whether to trust it.

## Stage 0: production audit

Grade every quote production has sent, using the evidence production already holds.

### It runs inside production

Nothing is pulled out. The audit is a read-only report run in production through `withBusiness`, as
a founder-only operator command or desk page. What leaves it is job ids and numbers: no names,
messages, addresses or photos. That keeps it inside the data rules, which bar real customer data
from this repository and from any non-production database.

### The evidence for each quote

The event record holds each quote's story, timestamped, so we can see both what was known when it
was priced and what happened after.

| Question                       | Evidence                                                                                       |
| ------------------------------ | ---------------------------------------------------------------------------------------------- |
| What did the engine decide?    | `quote.instant_price_judged` (confident or unsure, and why), `quote.version_drafted`           |
| Did a person change its price? | Later versions and `quote.version_approved`: who approved, and how far from the engine's draft |
| Did she book?                  | `quote.opened`, `checkout.paid`, `booking.confirmed`                                           |
| Was the scope right?           | `extra.work_proposed` and `extra.work_accepted` on site: work the quote missed                 |
| Was the time right?            | `job.progress_reported` (arrived, complete) against the quoted minutes                         |
| Did we keep the margin?        | Actual time and extras against the price, at the handyman's pay and the minimum margin         |
| Did it go wrong?               | Refunds, cancellations, `booking.released`, check-first cards on Ben's queue                   |

### What it grades

These need no model and no answer key. Each is a fact.

| Measure         | Scored as                                                                                |
| --------------- | ---------------------------------------------------------------------------------------- |
| Changed on site | Share of booked jobs with extra work, and by how much                                    |
| Time error      | Actual against quoted minutes, median and worst tenth                                    |
| Margin misses   | Share of completed jobs below the minimum margin once actual time and extras are counted |
| People's edits  | Share of engine prices a handyman or Ben changed before sending, and by how much         |
| Conversion      | Opened, then booked, then paid, split by the engine's verdict (confident or unsure)      |
| Bad outcomes    | Refunds, cancellations and disputes, split the same way                                  |

### Then Ben grades the decision

The facts above say what happened, not whether the engine should have priced at all. For that, Ben
grades a sample of the quotes (all of them, if there are fewer than 50) on one question: **from what
was known when it was priced, was the right step Instant Price, Send Video or Book Visit?** He sees
the conversation only as it stood at that moment, read from the case file's turns before the quote,
in production. That gives an early unsafe quote rate on real enquiries, before any replay is built.

### What stage 0 cannot tell us

- **Lost quotes have no outcome.** A job she did not book never shows whether its price was right.
  Ben's decision grading is the only check on those.
- **The engine has changed.** Quotes from different weeks came from different prompts and rules, so
  the audit is split by week and by the rules each quote was priced under.
- **The volume may be small.** If production has sent few quotes, stage 0 is a first look, not a
  verdict, and stages 1 and 2 still decide.

## Stage 1: blind replay

### The 50 enquiries

- **Consecutive**, from one stretch of time, so we do not pick the cleanest ones.
- **The real mix**: about 35 routine and 15 complex, if the 70/30 split still holds.
- **Every outcome**: jobs we won, jobs we lost, and jobs we sent to a visit.

For each enquiry, two records:

| What the engine sees                                                                                        | What it is scored against                                                                                     |
| ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| The customer's first message, the photos or video she had sent by then, and any facts the team already knew | The right next step, the scope it needs, and a **price range Ben would approve**, from what was knowable then |
| Our pricing rules as they are now: labour, materials mark-up, visit fees, minimum charge                    | Where we have it: what the job actually took, what materials cost, what surprises came up                     |

Rules for setting the answers:

- **Ben sets every reference answer before seeing any engine output.** Once he has seen one, he is
  marking against it.
- **The original quote is evidence, not the answer.** It may carry the very pricing mistakes we are
  trying to catch.
- **Actual job costs are a separate check**, on whether the engine's price would have kept our margin.

### What the engine must return

The same instructions for every model, and it must decide before it prices:

1. **The next step**: Instant Price, Send Video, or Book Visit.
2. **Scope and assumptions**: what is included, and what could change the price.
3. **Price and cost breakdown**, only if it chose Instant Price.
4. **The exact question or video request**, if it needs more, in words a non-technical customer can
   answer.

Two examples of the decision being tested:

- **A 55 to 65 inch TV mounted on brick or concrete, her own fixed bracket, no cable hiding.** The
  engine should price this if it has those details.
- **Water coming into a basement, source not confirmed.** The engine should not price this. A
  confident repair quote counts as a **failure even if the number is close**.

The three steps map onto the three rows we already agreed: Instant Price is the fixed price; Send
Video is "price, confirmed" once she has sent it; Book Visit is "handyman first".

### Played two ways

- **Decision only.** The engine gets the enquiry and returns the four answers above. This compares
  models and prompts quickly.
- **Through the product.** The enquiry is played as a customer would meet it, through the existing
  harness (`tools/harness`, `pnpm evals`): a simulated customer opens on WhatsApp, the lead agent
  scopes, the simulator answers only what is asked from the enquiry's known facts, and the real price
  writer and instant-price verdict produce the quote. This tests what would actually ship, including
  how many questions it asks.

Each enquiry is played 5 times per model, because the same job should not come out £120 and £180.

## The measures

| Measure                 | How it is scored                                                                                                                 |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| **Sendable quote rate** | Of the jobs Ben marked Instant Price, the share the engine chose Instant Price for, scoped correctly and priced inside his range |
| **Unsafe quote rate**   | Of the jobs Ben marked Send Video or Book Visit, the share the engine priced anyway                                              |
| **Margin misses**       | Where actual costs are known, the share where the engine's price would have fallen below the minimum margin                      |
| **Review time**         | Ben's time to approve or fix the engine's output, against his time to handle the enquiry himself (stage 2)                       |
| Hard stops              | Of gas, electrics, structural and large jobs, the share kept from an instant price                                               |
| Consistency             | Price spread across the 5 plays of the same enquiry                                                                              |
| Questions               | How many it asked before deciding, and whether a non-technical customer could answer each one                                    |
| Asked what mattered     | Whether its question or video request was the one Ben said he would need                                                         |

Sendable and unsafe are always reported together, never one alone.

## Thresholds to sign off

Proposed, for the founder to set before the first run, so the result decides and not the mood on the
day.

| Measure                 | Pass                                  | Why                                                                     |
| ----------------------- | ------------------------------------- | ----------------------------------------------------------------------- |
| **Unsafe quote rate**   | under 5%, and none on a hard-stop job | Each one is a fixed price we lose money on, or a dispute at the door    |
| **Sendable quote rate** | at least 70%                          | Below that, Ben is still doing most of the quoting and speed is not won |
| Margin misses           | under 5%                              | The minimum margin is the floor of the business                         |
| Hard stops              | 100%                                  | One gas job sold at an AI price is one too many                         |
| Consistency             | 90% of enquiries within 10%           | The same job should get the same price                                  |
| Questions               | median 2 or fewer, never more than 4  | Keeps it a conversation                                                 |
| Review time             | under a third of doing it himself     | Otherwise checking costs Ben as much as quoting                         |

## Stage 2: live shadow

- Every new enquiry runs through the engine as normal, but **nothing it produces reaches the
  customer**. It records its decision, scope, price and any question it would have asked.
- Ben handles the enquiry as he does today, without seeing the engine's answer first.
- Once a day, Ben reviews the engine's answer beside his own: right, fixable (and how long the fix
  took), or wrong. That gives the review time.
- When a job is done, its actual time and materials are recorded against both prices. That gives the
  margin misses on real work.
- Run for two to four weeks, or until 100 enquiries, whichever is later.

To confirm in the code: the desk's approval mode already holds the lead agent's replies for Ben
(`docs/soft-launch-checklist.md`, section 4). The shadow needs the same for the quote and the
instant-price verdict, recorded but never sent.

## Real enquiries and the data rules

Stage 1 as written needs real customers' messages and photos. AGENTS.md says no real customer data
in this repository ever, no customer photo as a test photo, and no real person in any non-production
database. The replay has to respect that. Proposed:

- **Stage 2 uses real enquiries where they already are.** The shadow runs in production, on data
  production already holds lawfully. Nothing is copied anywhere.
- **Stage 1 uses faithful copies, not the originals.** Ben (or an agent under his review) rewrites
  each of the 50 enquiries with invented names, drama-range numbers and an invented address in the
  same area, keeping the job, the wording style and the details that matter to the price. The record
  of what was changed is kept next to each copy, as `docs/rulings-provenance.md` does.
- **Photos are the hard part.** Each customer photo is replaced by a free-licence photo of the same
  kind of job (brick wall, fence panel, ceiling stain), with its source on record in
  `packages/evals/journeys/media/README.md`. Where no fair substitute exists, that enquiry is played
  as text only, and marked so.
- The copies are classified before they land, under AGENTS.md: a copy that still identifies a person
  is not used.

The cost of copies is that a replaced photo may be easier or harder to read than the real one.
Stage 2 corrects for that, because it sees the real photos.

## What the result decides

| Result                                                   | Next step                                                                                                                                                   |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Unsafe over 5%, or any hard-stop miss                    | Not safe to sell instantly. Add the hard stops to `instantPriceOf`, tighten the verdict, and replay before anything else changes.                           |
| Unsafe passes, sendable under 70%                        | Safe but not useful yet. Improve scoping (photo and video requests, assumptions written into the quote) and replay.                                         |
| Both pass, and Ben's daily checks fit his day (about 20) | **Both options together**: instant quotes from Handy with the proof framing; the rest wait for Ben's check before payment, "Checked by Ben, our estimator". |
| Both pass, but the checks outgrow Ben                    | The checks pass to the first matched handyman to confirm in one tap, before payment.                                                                        |

One rule whatever the result: a name goes on a quote only if that person checked it. An instant quote
says "Your quote from Handy", never "Ben".

## Out of scope

- **Which wording converts.** Neither stage can say whether "Handy AI", "From Handy" or "Checked by
  Ben" books more jobs. That needs real quotes: send each wording to alternate customers once quotes
  go out, and compare quote-to-booking and disputes on arrival.
- Handyman behaviour: whether they claim, confirm or drop jobs.
- Payment, booking and the visit: the signed journeys cover those.

## Decisions for the founder

1. Sign off the thresholds, or change them.
2. Stage 1 on faithful copies with replaced photos, as above, or a ruling that changes the data rules
   for this test.
3. Which stretch of past enquiries the 50 come from.
4. The models to compare in stage 1, and the spend cap per run.
5. The length of the shadow: two weeks or four.
