# Handy OS Strategy

## Vision

<!-- vision: author-approved 2026-12-16 -->

`handy-os` exists so that a home gets fixed at a fixed price, by a named handyman, on a day that suits, without anyone chasing anyone.
It serves Handy Services and the people around a repair: the homeowner, the landlord and their tenant, the handyman, Ben who runs operations, and the founder who sets the rules.
It turns an enquiry on any channel into a job that is scoped, priced, booked, done, paid and recorded on the property.
It owns exactly one thing: the job, from first message to final payment.
Software runs the routine, skilled people do the work, and a person steps in only on a short list of exceptions.
It is judged by one number: the share of paid jobs that reached paid with nobody touching them.

### Handy sells the job

Handy Services is the seller: its name is on the quote, the booking and the invoice, and the handyman is named as the person coming.
Handy owns the customer, the property and the job history.
Handy guarantees a job booked through it, and the handyman who did the work comes back to put it right.
When a customer says the work is not right, the desk books that handyman back under the guarantee and tells Ben afterwards.
Customers deal with a local business: the desk writes as "we", and nothing gives a customer a reason to know a model priced or wrote anything.
Anything that works only with the handyman as the seller is not built.

### The price card sets every pound

The AI reads a job into lines, kinds and minutes, and the price card works out every pound.
The price card may move labour for the customer's group, by a factor learned from bookings, only while the founder has it switched on.
Only Ben may set a price by hand, from Handy's price list, and never below the contribution floor.
A handyman never types a price and never sees what the customer pays.
The customer sees one fixed price including VAT, what each line covers, and a promise that it will not change on the day.
Handy's price goes to the customer at once, and paying for it books a handyman's confirmed day.
Where the desk suggests a visit instead of an instant price, the customer can book and pay for it, and the fee comes off the price of the job if they go ahead.
An unsure scope is sold at the same fixed price as a sure one, with a photo check before anyone goes.
Work found on the day is priced by Handy from the handyman's video, and the customer agrees it before it starts.
A dated offer may add a small job as a gift; once it starts, its days and gift hold for everyone promised them.
Until a handover plan exists, AI quoting prices every job, complex jobs and property managers included, except tree work: until tree scoping is in the scoping skill, Ben prices a tree job by hand (desk rulebook K9).
No quote goes out below the contribution floor.

### The desk keeps people moving

Every message gets a reply, in the voice of a friendly local handyman, in its own words and never repeated.
The desk asks one thing at a time, only what the customer can answer, and never what a photo already showed.
A customer never describes the same job twice because it changed hands or channel.
The desk states no price, date or fact that the record cannot back.
The desk does not talk a homeowner out of a visit; it may suggest a safe fix to a landlord's tenant before pricing.
It hands a customer to Ben only for a short list of reasons, and otherwise carries on and keeps him informed.
A person can take any conversation at any time, and the desk stays quiet until released.

### People see only what needs them

Ben sees only what needs a manager's decision, ranked, with the context to decide it on one screen.
Ben can quote anyone by hand, and he keeps in touch with landlords.
A problem on a handyman's job goes to that handyman first and reaches Ben two working hours later.
A tenant reports to Handy, the landlord approves and pays, and the tenant never sees a price or pays.
A handyman sees his own pay and a job's area, and gets the address once the job is his.
The founder changes business rules through previewed settings and works on policy, not on jobs.
A feature that works only if someone watches it is not finished.

### The system keeps its own rules

Every state change writes its event in the same transaction, and the event record is append-only.
A message leaves only through the one gate, money moves only as ledger postings, and a price comes only from the one price writer.
Each business sees only its own rows.
Neither side sees the other's personal number, and every call and message stays on the job.
No real customer's data enters the repository, a test or a non-production database.
A rule is proved by a signed journey or an eval, and a change to the spec shows in review.
Production errors are found on a schedule and fixed at their root, and each fix comes back as a pull request the captain merges.
A fix restores what this vision, the rulings and the signed journeys already say; where the right behaviour is a choice, it asks.
A failure is fixed where it starts, never hidden behind a retry or a guard.

### Scope

Handy OS is not a marketplace, and nothing new is built in the old app, which is being turned off.
It takes small jobs at a fixed price: one trade or a handyman's mix, in one or two visits.
Multi-trade projects, such as a bathroom refit, come after the landlord service, as staged jobs with staged payments, each stage priced by the price card.
Handy does no gas work.
Out of hours, a handyman on call makes a plan home safe in an emergency, at the founder's emergency rate.
For a landlord on the plan, the property record also keeps the home's safety papers and reminds them before any run out.
It serves Nottingham first and opens a new town only when enough handymen there can keep its promises, vetting outside tradesmen on the Feed first.
Other firms may run on Handy OS once Handy Services runs itself; until then nothing is built only for them.
The agent drafts the website's pages and dated offers from the paid jobs they bring, and none reaches a customer until the founder approves it.
The agent does outreach itself, emailing past customers, partners such as letting agents and friends a customer asked us to contact, and a person gets the call only once the prospect has answered and is ready for one.
Every number the founder sees opens the jobs behind it.

A change aligns when it names the person it serves and what they see, leaves the pounds to the price card, keeps contact on the job, keeps Ben's queue to decisions, raises the share of jobs nobody touches, and is proved by a journey or an eval.
A change should be resisted when a handyman or a model types a price, a personal number or the customer's price reaches the wrong side, a routine job lands in front of Ben, it works only with the handyman as seller, a message leaves outside the one gate, or a failure is hidden instead of fixed.

## Roadmap

The Vision section describes the complete Handy OS. This section says how it gets built: one architecture on main, in six slices. Each slice is its own pull request through GitHub's checks, shows a complete working business journey that the captain can see and try on staging, and fails alone: a slice that breaks holds up only itself.

### The architecture

- **One record.** Every change is an event in the same transaction as the row it changes (AGENTS.md, the one-path rules). The record is the agent's memory.
- **One agent with skills.** One agent, not one per stage. The job's stage picks the skill and its tools, and every tool acts through the one-path rules. The six build rules are in AGENTS.md.
- **The commitment record.** A promise made to a customer or a handyman carries a holder, an accountable role, a due time, a next action, a closing proof and a state. It is owned by `packages/orchestration` and is the spine the slices below build on.
- **One effect key.** Each message, charge and refund carries one key, so a retry never sends, charges or refunds twice.
- **Four seats for people.** Calls, complaints, outreach calls and sign-offs. Everything else is the agent's or the rules', and every app is a view of the record.

### The six slices

1. **Foundation.** The skill register, an owner on every live job, every action on the decision record with its skill, and the founder's week leading with the share of paid jobs nobody touched. Its work is on the one-agent branch, waiting for its approval to merge; it ships as two pull requests, the skills and decision record first, then the founder's share.
2. **Commitments.** The commitment record above, with the job owners as its holders. The first red-line checks, and the R15 cases Q01 to Q05 as signed journeys. Needs the foundation.
3. **Oversee live.** The founder and Ben see every commitment and every decision the agent makes, live, first on staging. Needs commitments.
4. **Operate live.** The desk runs its commitments beside today's desk, one journey at a time, with today's desk as the fallback. Needs oversee live.
5. **Effect keys.** One key per message, charge and refund. A held refund recovers on its key and is never repeated. Needs commitments.
6. **Urgent report.** The report that reaches a person at once when a commitment needs them, rather than waiting for the morning brief. Needs commitments and oversee live.

Each slice is proved by signed journeys or an eval, and a slice that touches a rule the Vision names gets a careful review before it merges: commitments, effect keys and urgent report.

### Booking engine, run beside the slices

One deterministic booking engine chooses every day and handyman: when a quote is booked and after every change to a day, including overruns, early finishes, reschedules, cancellations, HandyCam extra work, sick days, parts pickup, travel and date prices. It serves homeowners, landlords and tenants with a booked day and fixed price; handymen with their own day, told windows and any moves; Ben with only decisions needing him; and the founder with the rules and evidence to decide whether to switch it on. The engine proposes; today's writers commit, and the agent explains.

The lane builds in order:

1. **Allocation bench cases.** Add cases for HandyCam extra work, sick days, confirmed reschedules and Ben's moves, and date-price scores; establish a fresh `as_built` baseline.
2. **Day packer.** Restart and land HAO-911's day packer, the prerequisite for the engine core.
3. **Engine, first places.** Build the shared day timeline, hard checks and fit/rank using the packer's order; route every first choice of day or handyman through it, including quote booking, and derive each date's band from its best-fitting handyman.
4. **Same-day re-plan.** Re-plan overruns, early finishes, same-day sickness and HandyCam extra work, keeping later starts inside told windows.
5. **Forward re-plan.** Re-plan reschedules, cancellations, future sickness, extra-work visits and the merchant stop; move only untold holds and keep times inside told windows.
6. **Real road times.** Add self-hosted road times, then the approved per-booked-day traffic check, with privacy records in place first.
7. **Date prices.** Add busy and quiet prices only under the captain's selected `busy_quiet` choice, within the price card's limits and contribution floor.
8. **Handyman day views.** Show the engine's day, told windows and moves in Day, Work and Feed.
9. **Shadow.** Record engine choices beside live decisions and score them for four weeks and at least 30 decisions.

Every step merges switched off: `allocation.strategy` remains `as_built`, preserving today's rules. It goes live only after it beats today's rules on the allocation bench and completes four weeks of shadow; the captain decides whether to switch it on. A miss remains off and is brought to that decision.

### Production work, run beside the slices

Production reliability and security work runs alongside the slices, in this order: credential exposure first; then customer data concerns; then live faults; then the sweep of production errors, each fixed at its root. No slice waits for the sweep.

- Find production errors on a schedule and fix each at its root.
- Hold a customer for Ben only on the strict reasons.
- Finish the open security work.
- Finish quotes Ben makes by hand, natural replies and the landlord service.

### Later: extend

New people, places and kinds of work.

- A handover plan for complex jobs and property managers.
- An iPhone app for handymen.
- Paying handymen through a bank.
- Derby, with outside tradesmen vetted on the Feed first.
- Multi-trade projects as staged jobs with staged payments, after the landlord service.
- Other firms running on Handy OS, once Handy Services runs itself.
- The growth skill: website pages and dated offers drafted for the founder's yes.

### Where we stand

This part is rewritten each morning from the changes merged in the 24 hours before.
Every day's entry is kept, newest first, in the [roadmap log](docs/roadmap-log.md).

**28 December 2026.** The architecture is settled and the six slices are ordered; nothing past the foundation has started. The booking-engine lane is approved beside them; its bench cases and HAO-911 day packer start first, and every engine step stays switched off until the bench and shadow bar is met and the captain decides.

| Slice           | State                      | Waits for                 |
| --------------- | -------------------------- | ------------------------- |
| 1 Foundation    | Approved; in line to merge | Its merge                 |
| 2 Commitments   | Not started                | Foundation merged         |
| 3 Oversee live  | Not started                | Commitments               |
| 4 Operate live  | Not started                | Oversee live              |
| 5 Effect keys   | Not started                | Commitments               |
| 6 Urgent report | Not started                | Commitments, oversee live |

The instructions lane runs beside the slices: AGENTS.md is a map that points to each package's README, the old handover and handoff documents are marked as history, and the stale leftovers are gone.
