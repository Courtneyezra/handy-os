# Persona playbook

Who needs what. Every build step is checked against the people it serves: if a feature cannot name the
person it is for and what that person sees, it is not ready to build.

The personas are as set on 6 October 2026. They describe roles, not real people: no customer's name,
address, phone number or photo belongs in this document (see Data protection in `AGENTS.md`).

"V1" below is the first version real customers use. Phase 0 builds none of these screens yet; each
"sees in V1" list is the target a later phase is checked against, not a description of what exists.

**OPEN: merchant of record.** Who sells the job, Handy itself or the handyman with Handy as the
marketplace between him and the customer, is undecided pending tax advice. Nothing in this playbook
settles it. Where a persona pays, is paid, or gets an invoice, this document says what they need to
see and deliberately does not say who the seller is. Do not read an answer into it, and do not build
one (see Open questions in `AGENTS.md`).

## Homeowner (the V1 customer)

**Role and decisions.** The person whose home the work is in. They decide to trust us, accept the
quote, pick a date, pay, and afterwards rebook or recommend us.

**Needs.**

- A clear fixed price.
- Who is coming and when.
- What is included.
- Progress updates.

**Sees in V1.**

- One quote: a fixed price and what it includes.
- Dates to pick from, then a confirmation naming who is coming and when.
- Updates as the job moves: booked, on the way, done.
- A way to book again.

**V1 must never make them**

- work out the price themselves, or accept an estimate that can move after they have said yes;
- chase us to find out who is coming, when, or whether the job is still on;
- describe the same job twice because it changed hands or channel;
- guess whether something is included.

## Handyman (the core worker)

**Role and decisions.** The skilled person who does the job. He accepts or declines offers. On a quote
he adjusts the time by up to plus or minus 25% of the AI estimate and picks materials from the price
list; the engine sets the price, he does not. On the job he flags extra work.

**Needs.**

- Before arrival: the photos and the scope, plus the materials list (what to bring or pick up).
- His day: the system suggests a routed day by area, aiming for a £200 day. He accepts the offers.

**Sees in V1.**

- Offers he can accept or decline, each with photos, scope and the materials list.
- The quote for his approval: the time, adjustable within plus or minus 25% of the estimate, and
  materials chosen from the price list.
- A suggested day, routed by area, and what it adds up to against the £200 aim.
- A way to flag extra work found on the job.

**V1 must never make him**

- type in or negotiate a price: he sets time and materials, the engine prices them;
- arrive without the photos, the scope and the materials list;
- plan his own route across town or assemble his day from scattered jobs;
- ring the office to get a job's details, or to report extra work.

## Ben (operations)

**Role and decisions.** Ben runs operations and does not do jobs himself. He works the exceptions
queue: unassigned jobs, out-of-range quotes, complaints, and refunds up to £250. He recruits, vets
and onboards handymen. He quality-checks completed-work photos and decides on rework.

**Needs.**

- Only what needs him, ranked, with context.
- The recruitment pipeline.
- Completed-work photos to check.

**Sees in V1.**

- One exceptions queue, ranked, where each item carries the context to decide it: what happened, why
  it stopped, and what the options are.
- The recruitment pipeline: each candidate and their stage, from applied through vetted to onboarded.
- Completed-work photos awaiting his check, with the scope they are checked against.

**V1 must never make him**

- watch jobs that are going fine: a job that needs no decision does not appear in front of him;
- open several screens or threads to gather the context for one decision;
- do a job himself, or do by hand what the system should have done (scoping, matching, chasing);
- decide a refund over £250: that goes above him, it is not left in his queue as his to approve.

## Founder

**Role and decisions.** Sets the rules the business runs by: rulings (`docs/rulings.md`), pricing
policy, recruitment, expansion and investment.

**Needs.**

- Weekly, demand and conversion: enquiries, quote-to-booking rate, response times.
- Monthly, quality and growth: reviews, rework, repeat customers, the handyman roster.

**Sees in V1.**

- A weekly view of demand and conversion, and a monthly view of quality and growth, made of the
  numbers above.
- The questions only a ruling or a pricing-policy change can answer, brought to them as such.

**V1 must never make them**

- work the day-to-day queue: exceptions are Ben's, and the founder steps in on policy, not on jobs;
- assemble their numbers by hand from messages, spreadsheets or the database;
- re-answer a question a ruling has already settled.

## Investor or partner

**Role and decisions.** Decides whether to back or work with the business.

**Needs.** The model, unit economics, traction, risks and the roadmap.

**Sees in V1.** No screen of their own. They see a summary drawn from the founder's numbers, so
whatever is counted for the founder must be accurate and explainable enough to show outside.

**V1 must never make them**

- take a number on trust that cannot be traced to the record behind it;
- see anything that identifies a customer, a property or a handyman: what they are shown is totals,
  never a person's details.

## Later: landlord, tenant, letting agent

Not V1 customers. They are listed so that what is built now does not shut them out.

**Role and decisions.** A landlord or letting agent approves and pays for work on a property they do
not live in. A tenant lives there and gives access.

**Needs.** Approvals, reporting and access; the property's history and its costs.

**Sees in V1.** Nothing: no V1 screen is built for them.

**V1 must never**

- assume the person who asks, the person who approves, the person who pays and the person who lets the
  handyman in are always the same person;
- lose a property's history: completed work stays recorded against the property, so its history and
  costs can be reported later.

## The builder's checklist

Run this against any new feature before building it.

1. **Which persona does this serve?** Name one from this document. If the answer is "none" or "all of
   them", the feature is not scoped yet.
2. **What do they see?** Describe the screen or the message from their side, and check it against
   that persona's needs above.
3. **What does it cost Ben's attention?** Say what new items it can put in the exceptions queue, how
   often, and whether each arrives ranked and with the context to decide it. A feature that works
   only if Ben watches it is not finished.
4. **Does it make anyone do something their "must never" list forbids?** Check every persona, not
   only the one the feature is for.
5. **Does it assume who sells the job?** If it only works under one answer to the merchant-of-record
   question, stop: that question is OPEN.
