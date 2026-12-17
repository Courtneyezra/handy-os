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
Every number the founder sees opens the jobs behind it.

A change aligns when it names the person it serves and what they see, leaves the pounds to the price card, keeps contact on the job, keeps Ben's queue to decisions, raises the share of jobs nobody touches, and is proved by a journey or an eval.
A change should be resisted when a handyman or a model types a price, a personal number or the customer's price reaches the wrong side, a routine job lands in front of Ben, it works only with the handyman as seller, a message leaves outside the one gate, or a failure is hidden instead of fixed.

## Roadmap

The Vision section describes the complete Handy OS, and this section gives the order the rest of it arrives in.
Something still ahead on this list is a feature to build in its turn, not a production error.

### Now: steady

Fix production errors and finish what is in flight, before starting anything new.

- Find production errors on a schedule and fix each at its root.
- Hold a customer for Ben only on the strict reasons.
- Finish the open security work.
- Finish quotes Ben makes by hand.
- Finish natural replies.
- Finish the landlord service.

### Next: convert

More enquiries end paid.
Building this stage starts after one week with no production error left without an owner and no needless card for Ben.
Planning it may go on before then.

- One-screen checkout on the quote page.
- A paid visit the customer can book where the desk suggests one instead of an instant price, its fee deducted from the job. Until it is built, the desk names no fee.
- A test of how the wording of the same job moves an AI quote.
- The desk books complaint returns.
- WhatsApp alerts for Ben, and an Ask the desk bar.
- Nightly agent tests back on.
- Visit counting confirmed on the live website.

### Next: one Handy agent

Handy OS runs one agent with a folder of skills, not one agent per stage. The job's stage picks the skill and its tools, every tool acts through the one-path rules, and a person plugs in at four seats: calls, complaints, outreach calls and sign-offs. Each piece is built, proved on signed journeys and promoted alone, foundation first. A skill's new tools start at approve, and Ben's pile stops getting the card kinds the skill resolves.

1. Foundation: the skill register in contracts, the desk agent's stage blocks in skill folders with its standing instructions kept whole beside them (a later piece splits those by skill), an owner on every live job, every action on the decision record with its skill, and the founder's week leading with the share of fully paid jobs nobody touched. Built.
2. Watch skill: the held and stuck work nobody owns.
3. Aftercare skill: the guarantee's return visits and complaints, up to the seat.
4. Booking skill: jobs nobody holds and paid jobs with no day.
5. Money skill: unallocated and failed payments, receipts, and the week's pay, which goes out on its own once the bank is connected and the checks pass (no weekly sign-off).
6. Team skill: the handymen's availability, paperwork and vetting up to the last call.
7. Outreach prep skill: landlords, letting agents and recruits messaged and prepared, with a person ringing once a prospect is ready for a call.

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

**9 December 2026.** 20 changes reached people: 12 served Now, 1 served Next, and 7 served nothing on this roadmap.

| Vision part                     | Since the day before | Why                                                                                                      |
| ------------------------------- | -------------------- | -------------------------------------------------------------------------------------------------------- |
| Handy sells the job             | Steady               | Nothing changed who sells, owns or guarantees a job.                                                     |
| The price card sets every pound | Closer, one question | A named part is costed from a shop price; prices that follow the customer's group are new to the Vision. |
| The desk keeps people moving    | Closer               | Seven changes make the quote and the replies around it carry on from the chat and the call.              |
| People see only what needs them | Closer               | The office is warned before a call we place, and Ben's 8am brief names who is on call.                   |
| The system keeps its own rules  | Closer               | Two production faults were fixed at their root.                                                          |
| Scope                           | Drifting             | Seasonal offers, a landlord's papers record and night cover are outside the scope the Vision sets.       |
