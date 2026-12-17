# Persona playbook

Who needs what. Every build step is checked against the people it serves: if a feature cannot name the
person it is for and what that person sees, it is not ready to build.

The personas are as set on 6 October 2026. They describe roles, not real people: no customer's name,
address, phone number or photo belongs in this document (see Data protection in `AGENTS.md`).

"V1" below is the first version real customers use. Each "sees in V1" list is the target a later
phase is checked against, not a description of what exists; what is built is in `apps/web/README.md`.

**WORKING ASSUMPTION: merchant of record.** Handy sells the job itself as principal, and the handyman
is its self-employed subcontractor. That was set on 6 Oct 2026 and awaits a UK tax adviser's
confirmation (see Open questions in `AGENTS.md`). This playbook was written before it: where a
persona pays, is paid, or gets an invoice, it says what they need to see and does not say who the
seller is. Read those passages with Handy as the seller. The agent/marketplace model is a documented
fallback, not something to build.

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

- work out the price themselves;
- chase us to find out who is coming, when, or whether the job is still on;
- describe the same job twice because it changed hands or channel;
- guess whether something is included.

## Handyman (the core worker)

**Role and decisions.** The skilled person who does the job. He accepts or declines offers. On a quote
he changes time and materials; the engine sets the price, he does not. The
[quoting guide](../packages/quoting/README.md#the-handymans-envelope) owns his edit limits and
when Ben must decide; the [web app guide](../apps/web/README.md) owns the quote-check controls.
On the job he flags extra work.

**Needs.**

- Before arrival: the photos and the scope, plus the materials list (what to bring or pick up).
- His day: the system suggests a routed day by area, aiming for a £200 day. He accepts the offers.

**Sees in V1.**

- Offers he can accept or decline, each with photos, scope and the materials list.
- The quote for his approval: time and materials on each line, under the edit limits linked above.
- A suggested day, routed by area, and what it adds up to against the £200 aim.
- A way to flag extra work found on the job.

**V1 must never make him**

- type in or negotiate a price: he sets time and materials, the engine prices them;
- arrive without the photos, the scope and the materials list;
- plan his own route across town or assemble his day from scattered jobs;
- ring the office to get a job's details, or to report extra work.

## Ben (operations)

**Role and decisions.** Ben runs operations and does not do jobs himself. He works the exceptions
queue: unassigned jobs, out-of-range quotes, complaints, and refunds within the business limit
(see the [refund authority policy](../packages/desk/README.md#escalations-failed-payments-anomalies-and-refund-reasons)). He recruits, vets and onboards handymen. He quality-checks completed-work photos and decides on rework.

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
- do a job himself, or do by hand what the system should have done (scoping, matching, chasing).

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

- take a number on trust that cannot be traced to the record behind it.

## Landlords and tenants

Not V1 customers. The landlord service is being built after V1, one change at a time (answers 26 and
150 of the rulings record).

**Role and decisions.** A landlord or letting agent approves and pays for work on a property they do
not live in. A tenant lives there and gives access.

**Needs.** Approvals, reporting and access; the property's history and its costs.

**Built: homes and tenants.** Ben keeps landlords and property managers on the desk's **Landlords** page:
their homes, who rents each, the repairs on record there, his notes, and who to ring next (after joining,
after the first finished repair, then every three months). The page raises no card. A landlord can also
add homes and tenants, one at a time or as a pasted list, on **Your homes** (below), opened by a private
link that needs no sign-in. A tenant is welcomed once, told that their landlord sees their repair messages, and never pays.
When they write or ring from their own number the desk knows them, their home and its past repairs. A
tenant who has moved out is an ordinary customer again. A known phone number is always the same person.

**Built: home visits.** Each home on a paid landlord plan has a visit twice a year. The first is offered
at joining: the landlord picks its half day through their link, or Ben picks it on their desk page. A later one is
given its day by itself three weeks before it falls due. Any tenant is texted the day, and the visit
cannot start unless that notice left at least 24 hours before it. The handyman sees the visit in
**Work**, on **Today** and on their calendars, can say they are running late for it, and answers it one room at a time (good, fixed or needs work, with photos), then the smoke and carbon
monoxide alarms and any damp; it cannot be finished with anything missed. Fixes take an hour at most,
each with a photo before and after. The landlord is texted a link to the report, and anything that needs
work is priced by Handy from the handyman's note and photo and sent as any quote is; where Handy gives
the pricing up, Ben has a card to price it.

**Built: a tenant's repair.** The tenant reports a problem and says which days they are in. Their
landlord is the job's customer: the price, its link, the deposit and the receipts go to the landlord, and
the tenant is never sent a price. Paying on the quote page books one of the tenant's days. The tenant
hears when it is approved, booked and done, and the handyman's calls and messages go to them. The
landlord hears when it is booked, and may move the visit only to another of the tenant's days (an
emergency booked with none can move to any day). When it
is finished the landlord is sent their link, to see the photos, confirm the work and pay what is left. A
landlord who writes back about the price is answered by Handy from that repair's quote; a change to
the work, another day or anything about the tenant goes to Ben. If none of the tenant's days can be
booked, it is on Ben's list too. A tenant who no longer rents the home from that landlord stops the
price and the payment: a landlord who still tries to pay is told our team will be in touch, and Ben
has a card. Arranging access
and the photo report are included. Handy's price goes
with no check, however big. A landlord who has not answered is reminded after two hours
and again the next morning, then leads Ben's list to ring. In an emergency the tenant gets the safety
steps and the landlord is told at once. One reported only through the web form stays the tenant's own
job, which Ben checks before a price goes.

**Built: the desk knows a landlord.** A landlord or property manager who writes by WhatsApp, text or email from a
number or address known to be theirs is answered from their own record: their homes, tenants, visits, open repairs,
papers and plan, read afresh on every message. A question about those opens no new job. A landlord not on the plan who asks
about visits or safety papers is answered, then told once that the plan covers them. The desk can send a fresh private link
to the page asked for. A web form proves nobody, so it is shown
none of this.

Work they ask for at a home they let is that home's repair. Where they name the home, or it is the only home on their
record and nothing they wrote points elsewhere, the job is placed there and they are asked for no postcode, not whose
place it is and no tenant days. The price is theirs, and the tenant is not told of it. Work at a home they live in, or
at a home they do not name where they keep more than one, is an ordinary enquiry. A phone call and a web form place
nothing.

**Built: the landlord's page.** A landlord's private link, or the sign-in Ben invites them to, opens
**Your homes**, with **Home**, **Repairs**, **Homes** and **Plan**. The link lasts 30 days, until a newer one
replaces it, and holds that landlord's rights on that browser. A landlord with no session can have a fresh
link sent to their number, at most once an hour. Repairs that need their yes come first, and approving one opens
its quote page, where paying books it. A repair shows the tenant's messages and photos, from their
welcome until they move out; a call shows without its words, and a message that
may be about the landlord is kept from them. Homes show each tenant, the open repairs, the year's repair
cost and the certificates Ben has added, with the next one marked when it is due within 60 days. Handy
does no gas work: it keeps the certificates, and reminds the landlord when a paper on a plan home is 60 days from running out, and 21 days after one is kept if the rental-database entry is not marked updated. A moved-out
tenant's number is not shown. Landlords on the plan also file their own papers and get a rental-database panel per home. The landlord can add a home, pick a first visit and download costs,
certificates and invoices. A repair that is not paid for leaves the page when its tenant moves out.

**Built: the monthly plan.** A landlord joins under **Plan**: they choose homes, agree the
terms and pay the first month on the payment provider's page, which saves their card. The first 50 homes
to join have their first month free: for them the card is saved with nothing taken, and the first £30 is
taken a month later. Each home costs
£30 a month, plus £5 for each let room after the first in a house let room by room, VAT included, for at least 12 months, with 14 days to cancel for a full refund. They add
and take off homes, change the card and leave there. A failed payment is retried twice, then Ben has a
card. A tenant's repair priced within the landlord's spending limit (£150 to start; £250 for an
emergency) is booked on one of the tenant's days, the deposit is taken from the saved card and the
landlord is told. An emergency within the emergency limit takes the first free handyman, without
waiting for the tenant's days. A landlord's or manager's own job at a home they keep opens the same
landlord's page from its price link, with no Let us pick or Priority: no tenant gives days, so they pick a
day a handyman can start, and approving takes the deposit from the saved card and books it. At a home they let,
they can leave the day to the tenant instead, which is the choice the page opens on: we name a weekday, send the tenant
a link with no price, and the tenant may move it. The tenant is put on the job once it is booked, whoever chose the day, and is told the day and the arrival, and a new day when someone else moves it; the landlord stays the one who pays. Joining is open only under terms whose wording the captain has approved (version 2, which names the free first month, is waiting for that).
A new landlord comes in from the offer page at `/landlords` (the old `/property-managers` serves the same page): a short form makes them a landlord, or finds the one with that number, and asks them to send a typed code on WhatsApp from it (or to have their link texted instead); the page then carries on into their own page, which opens with slides to add a home and its tenants. "Call me first" sends nothing and leaves Ben a note. Visits are
given only for homes on a paid plan; Ben can still book one himself.

**Not built.** One monthly bill for a manager in place of a saved card. A
tenant cannot move a booked repair to another day themselves, other than a day the landlord left to them. A
landlord's or letting agent's own enquiries about anywhere but a home they let are treated as any customer's.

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
5. **Does it assume who sells the job?** The working assumption is that Handy does, as principal,
   pending the tax adviser's confirmation. If it only works with the handyman as the seller (the
   agent/marketplace fallback), stop: that model is not being built.
