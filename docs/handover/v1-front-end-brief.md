> **History.** This is the first-release front-end brief, the README of the repository until the new Handy OS README replaced it. It is kept as history: where it differs from [`AGENTS.md`](../../AGENTS.md), [`STRATEGY.md`](../../STRATEGY.md) or the desk rulebook ([`docs/desk-rulebook.md`](../desk-rulebook.md)), those win. The rules it still stated were copied to their owners: desk rules to [section 14 of the desk rulebook](../desk-rulebook.md#14-carried-from-the-v1-front-end-brief), channel rules to [the comms guide](../../packages/comms/README.md#carried-from-the-v1-brief-channel-rules), and handyman pay to [the money guide](../../packages/money/README.md#handyman-pay-and-materials).

# Handy OS V1 — product requirements for the front end

The current first-release brief is in [docs/handover/](README.md). Read the
[PRD's Summary](PRD.md#1-summary) for document precedence.

This is the earlier brief for designing the V1 screens. It says what each person does, what each screen is for,
and which choices are already made. The annotated prototypes, with those choices applied, are
[docs/design/v1-screens.html](../design/v1-screens.html). Screen numbers below (S1, S4, S10) are anchors
in that file. Journey steps (H1, M3, B2, F1) are the maps at the top of the same file.

Read with:

- [docs/personas.md](../personas.md) — who each person is, what they need, and what V1 must never make them do.
- [docs/rulings.md](../rulings.md) — the numbered rules. A ruling number in this document is the constraint
  on that screen. The copy in this repo runs through ruling 290.
- [packages/evals/journeys/](../../packages/evals/journeys) — the signed journeys. A journey id is the
  behaviour a milestone has to prove.

The people, addresses, phone numbers and prices on the prototype board are invented. The photos are the
free-licence fixtures in `packages/evals/journeys/media/`. Keep using invented people.

What the web app has built today is in `apps/web/README.md`. Use the handover brief above for the
current target of those views.

## 1. Product summary and V1 scope

Only Handy's AI or Ben prices a quote (December 2026). No handyman approves, edits, sends back or
previews one. Passages below that describe his price check (screen S4 and milestone 1) are the
earlier design.

The captain's words for V1, 5 October 2026:

> The v1 we had in mind is incoming leads, comms scoping, handyman notified, all visible in dash,
> handyman approves, edits, calls, messages, progress tracked, quote accepted, handyman as assigned
> handyman can message manually etc.

End to end, in those terms: a lead comes in on any channel, the desk scopes it on its own, a handyman is
matched and notified, he and Ben both see it, Handy's AI or Ben approves the draft quote, never the handyman,
he can call and message the customer through the [contact paths](../../packages/comms/README.md), the customer accepts, pays a deposit
and books a date from that handyman's diary, the job is tracked (on the way, arrived, a change of
scope, complete, photos), the balance and the invoice are settled, and the finished job is recorded on
the property. The [catalogue auto-send guide](../sku-auto-send.md) owns the gated exception to the
handyman's price check; the human-check screens below describe the default flow.

Also in V1, from the same definition and the 6 October additions:

- Customer picks (the founder's decision of 21 Nov 2026, which retired the one-at-a-time offer chain).
  Handy's price goes to the customer with no handyman approving it, and it is the only price: no
  handyman names one of their own (December 2026). A confident scope is bookable at once as the first
  available handyman: the payment books it to the handyman whose diary holds the day, who has an hour
  to hand it back before it goes up on the Feed to claim. A guide range with nothing to book is Ben's
  at once. Ben is alerted on a paid job unclaimed at 30 minutes. See
  [orchestration](../../packages/orchestration/README.md).
- A suggested day for each handyman: jobs grouped by area, shown as a timeline, with his day total
  against a £200 aim. He accepts or declines the offers.
- A job sheet before he sets off: photos, scope, and the materials to bring or pick up.
- Ben's tools, kept light: one ranked queue (unassigned jobs, quotes outside the limits, complaints,
  refunds within the business limit), a simple recruit and vet and onboard pipeline, and a quality check of
  completed-work photos with a rework flag. Ben does not do jobs. Refund authority follows the [business limit](../../packages/desk/README.md#escalations-failed-payments-anomalies-and-refund-reasons).
- The founder's view: each week, demand and conversion (enquiries, quote-to-booking rate, response
  times); each month, quality and growth (reviews, rework, repeat customers, the handyman roster).
  The [Settings tab](../../apps/web/README.md#founder-settings) shows the current business rules and supports previewed changes.
- Homeowners in Nottingham first. The current three handymen come onto the app and through V1 before
  anyone new is recruited. Derby waits until there are enough handymen there.
- Customer contact follows the [channel and masking rules](../../packages/comms/README.md). The handyman's
  own number is never shown. Everything is recorded on the job; messages get the desk's safety checks.
- The customer sees the handyman's name on the quote. The handyman sees the area on an offer and the
  full address only once the job is booked. He sees his own pay. The customer's price stays off his screens.
- He buys materials and is paid them back with the job. For off-list materials, see
  [the quoting rules](../../packages/quoting/README.md#the-handymans-envelope). See [the money guide](../../packages/money/README.md#the-balance-invoice)
  for receipt checks and payment.
- A blocked message is stopped, the reason is explained, and he fixes it himself.
- Each quote link carries a mini preview image of that quote.
- Handy guarantees a job booked through Handy. If something is not right, the customer says so and the
  handyman who did the work comes back to put it right.
- Handy Services sells the job (the captain's decision of 6 October 2026). Quotes, the booking and
  invoices name Handy Services. Customer prices are shown including VAT, and the invoice itemises the
  VAT. The handyman is named as the person who is coming, not as the seller.
- A handyman sees only his own assigned jobs and their messages, in every tab and every list.
- Handy owns the customer, the property and the job history.

### Screen decisions already made

These are the choices from the prototype review. The variants that were not chosen are gone from the board.

| Choice                          | What to design                                                                                                                                              |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Quote page                      | The Express quote page; see the [customer quote guide](../../apps/web/README.md#the-customers-quote-page).                                                        |
| Offer                           | One offer fills the handyman's screen, with the 30-minute clock.                                                                                            |
| Time                            | Plus and minus buttons, in easy fixed steps. The old plus-or-minus 25% rule is being replaced by small fixed steps. The final figures are open (section 6). |
| Suggested day                   | A timeline. The day total is shown against the £200 aim. The total is his pay.                                                                              |
| Ben's queue                     | One list, most urgent first.                                                                                                                                |
| Money on the handyman's screens | See the [settled pay and materials decision](../../packages/money/README.md#handyman-pay-and-materials).                                                                                  |
| Name on the quote               | The customer sees the handyman's name, with his checks and his rating.                                                                                      |
| Address                         | Area on the offer. Full address once the job is booked.                                                                                                     |
| A blocked message               | Stop it, explain it, and he fixes it himself.                                                                                                               |
| Materials off the list          | See [the quoting rules](../../packages/quoting/README.md#the-handymans-envelope).                                                                                 |
| Who buys materials              | He pays and is repaid with the job.                                                                                                                         |
| Payout wording                  | See [the money guide](../../packages/money/README.md#the-balance-invoice) for payout approval and manual payment wording.                                         |
| Quote link                      | A mini preview image on each link: the price, the jobs, the handyman.                                                                                       |
| Extra screens asked for         | Extra work found on the job, the customer's job-done page, and Ben's 8am brief.                                                                             |

### Out of scope for this design

- A landlord, tenant or letting-agent portal. Those people come in a later phase. No V1 screen was drawn
  for them ([what has been built since](../personas.md#landlords-and-tenants)). A property's finished
  work still has to stay recorded on the property, and a screen must not assume that the person who asks,
  the person who approves, the person who pays and the person who lets the handyman in are always the
  same person.
- Multi-trade planning, a task graph, and a materials-ordering loop.
- The mature contractor build: accreditation gates, team jobs, staged payments, and payout machinery
  beyond V1 manual bank transfers (see [the money guide](../../packages/money/README.md#not-built)). The light recruit pipeline and the light photo check are in V1.
- An investor screen. An investor sees a summary drawn from the founder's numbers, so every figure on
  the founder view has to open the jobs behind it.
- A marketing site, past the enquiry form that starts a lead.
- Anything past the prices a person acts on. The customer sees a fixed price, what is included, a
  deposit and a balance. For the handyman's pay display, see [the money guide](../../packages/money/README.md#the-balance-invoice).

## 2. The people and how they move through V1

The roles, needs and "must never" lists are [docs/personas.md](../personas.md). This section is the path
each of them walks in V1, one step at a time. The sample job on the board is one invented homeowner
and one invented handyman, the same pair as the journey `quote-to-booking`.

### Homeowner

She wants a fixed price, who is coming and when, what is included, and to be kept posted. She stays in
WhatsApp (or SMS) and opens one link. She decides to trust us, accept the quote, pick a date, pay, and
later rebook or recommend us.

1. **H1 Gets in touch** ([S1](../design/v1-screens.html#S1)). She messages on WhatsApp, texts, calls, or
   fills in the web form. A reply that sounds like a person asks what the work is. The journey
   `quote-to-booking` requires that first reply inside a minute and a half. It names no price and no date.
2. **H2 Describes the job and sends photos** ([S1](../design/v1-screens.html#S1)). The reply mentions one
   light detail of what a photo shows (ruling 92) and asks one question at a time. It does not ask
   anything the photo already answered. Parking, keys, access and who will be in wait until she has
   accepted (ruling 257).
3. **H3 Waits for the quote** ([S1](../design/v1-screens.html#S1)). She sees one holding line: the quote
   is being put together and will be sent in this thread. Behind that, a handyman is offered the job
   and checks the draft. How long this may take is open (section 6). She is not chased while she waits.
4. **H4 Opens the quote** ([S2](../design/v1-screens.html#S2B)). One page: one fixed price, what is
   included on each line, and the handyman who will come. The link she tapped showed a mini preview of
   that quote.
5. **H5 Picks a date and pays the deposit** ([S2](../design/v1-screens.html#S2B)). Real free slots from
   that handyman's diary sit on the quote. One button books the chosen slot and pays the deposit. The
   slot is held while the payment goes through. See [the money guide](../../packages/money/README.md) for deposit terms.
6. **H6 Gets a confirmation** ([S3](../design/v1-screens.html#S3)). Who is coming and when, on WhatsApp
   and on the same link, now a tracker. The day-of questions appear here (ruling 257). Journey
   `booked-job-questions`: questions about the day, materials, payment and parking go to the assigned
   handyman through the business thread; Ben handles exceptions.
7. **H7 The day** ([S3](../design/v1-screens.html#S3), [S8](../design/v1-screens.html#S8A),
   [S9](../design/v1-screens.html#S9)). She is told when he is on the way, with a travel time, and when he
   has arrived. If he messages or calls, it follows the [contact paths](../../packages/comms/README.md).
8. **H8 Extra work, if he finds any** ([S13-A](../design/v1-screens.html#S13A),
   [S13-B](../design/v1-screens.html#S13B)). A revised quote replaces the first (ruling 243). It shows
   what was added, changed or taken off, and why. She accepts or declines before any of it starts. He
   records a video of it, Handy or Ben prices it, and he sends it to her. Journey `quote-revision` is the earlier shape of this, when the customer herself adds work.
9. **H9 Done** ([S14](../design/v1-screens.html#S14), [S8-C](../design/v1-screens.html#S8C)). Photos of the
   finished work and independent customer confirmation on the same link. For the invoice and payment
   gate, see [the money guide](../../packages/money/README.md#the-balance-invoice). She can ask Ben to help
   before invoicing; paid-job complaints remain available (journey `complaint`, ruling 247).
10. **H10 Afterwards.** The guarantee is on the job, and she can book again. Next time she can ask for
    the same handyman. This step is not drawn.

Along the way, other journeys shape the same thread:

- `web-form-lead`: see the [web-form behavior](#web-form--not-drawn).
- `call-first` and `emergency-any-hour`: see the [call and emergency behavior](../desk-rulebook.md#notification-and-message-tone).
- `goes-quiet-then-returns`: if she says she will come back later, one acknowledgement and no chase.
  When she returns, nothing is asked twice.
- `stop-and-opt-out`: see the [communication preference policy](../desk-rulebook.md#notification-and-message-tone).
- `old-stop-new-enquiry`: someone who once texted stop to a campaign, and now writes for a quote, is answered.
- `returning-customer`: she is recognised and asked whether it is the same address, without the address being said back.
- `date-change` and rulings 136, 230 and 252: moving a booked date is a link to pick a new one. The
  [money guide](../../packages/money/README.md#the-balance-invoice) owns the fee and its exemption; any fee
  is stated in the reply. The reply does not claim the date has already moved. The handyman is told of the new date.
- `price-haggle` and `knowledge-base-question`: see the [message policy](../desk-rulebook.md#notification-and-message-tone).

### Handyman

He takes or leaves each job, owns the quote inside the limits, and does not type a price. Everything
is on his phone, often one-handed, in the van, in daylight. His needs and his "must never" list are in
the persona playbook: photos, scope and the materials list before he arrives; a day routed by area
towards £200; he never types a price, never arrives without the sheet, and never rings the office for
the job's details or to report extra work.

1. **M1 An offer lands** ([S4](../design/v1-screens.html#S4A)). A notification, then one card: the job,
   the area, the photos, the time, what he earns, and the clock. The customer's price is not on it.
2. **M2 Accepts or declines** ([S4](../design/v1-screens.html#S4A)). Two buttons. Declining costs him
   nothing. Silence until the [offer clock expires](../../packages/orchestration/README.md) passes the job on.
3. **M3 Checks the draft** ([S5](../design/v1-screens.html#S5B), [S5-C](../design/v1-screens.html#S5C)).
   Plus and minus move each task's time in fixed steps. Materials follow
   [the quoting rules](../../packages/quoting/README.md#the-handymans-envelope). The engine sets the price. He sees his pay.
4. **M4 Talks to the customer if he needs to** ([S9](../design/v1-screens.html#S9)). A thread and a call
   button. See the [contact paths](../../packages/comms/README.md). Messages are checked before they send. A blocked message is
   explained and he fixes it.
5. **M5 The customer books into his diary** ([S7](../design/v1-screens.html#S7A)). He is told she accepted
   and which slot, and the slot came from his diary.
6. **M6 Sees a suggested day** ([S7](../design/v1-screens.html#S7A)). Nearby jobs in order, with driving
   time, adding up against the £200 aim. He accepts the ones he wants.
7. **M7 Opens the job sheet** ([S6](../design/v1-screens.html#S6)). Photos, the scope as a checklist, what
   to pick up and what to bring, and how to get in. The full address is on this screen because the job is booked.
8. **M8 Taps through the job** ([S8-A](../design/v1-screens.html#S8A), [S8-B](../design/v1-screens.html#S8B)).
   On my way, Arrived, Complete. She is told at each one. "Extra or changed work" is always there.
9. **M9 Finishes** ([S8-C](../design/v1-screens.html#S8C)). Photos and the scope ticked. For his owed
   and paid amounts after completion, see [the money guide](../../packages/money/README.md#the-balance-invoice).

### Ben

He runs operations and does not do jobs. He sees only what needs a decision, ranked, with the context
on the same screen. The persona playbook is the list of what he must never do: watch jobs that are
going fine, gather one decision from several screens, or do the scoping, matching and chasing himself.

1. **B1 8am brief** ([S15](../design/v1-screens.html#S15)). A short message with the headline numbers and
   a link to today's queue (ruling 260). The link opens the same items in the same order as the queue.
2. **B2 The queue** ([S10](../design/v1-screens.html#S10A)). One ranked list: what happened, why it
   stopped, how long it has waited. A count of the jobs that are running fine and are not shown.
3. **B3 An unassigned job** ([S10](../design/v1-screens.html#S10A)). Who was offered it and what each said.
   He assigns it, offers it again, or rings the customer.
4. **B4 A quote outside the limits** ([S11](../design/v1-screens.html#S11)). The time the draft had, the
   time the handyman wants, his reason, the photos. Ben approves a time and the materials. The engine
   prices. He does not type a price.
5. **B5 A complaint or a refund** ([S10](../design/v1-screens.html#S10A)). The complaint, the job, the
   photos and the options. Within the business limit he decides. Above that the card says it is with the founder.
   Ruling 248: a held item chases Ben after 2 hours and the founder after 4, counted from when the item
   arrived, in Monday to Friday 8am to 6pm.
6. **B6 Checks completed work.** Completion photos next to the scope. Pass, or flag rework and the same
   handyman goes back under the guarantee. Receipts for materials added by photo sit here too; see
   [the money guide](../../packages/money/README.md#the-balance-invoice) for their effect on payout approval.
   This is a tab on [S10](../design/v1-screens.html#S10A). The tab's own screen is not drawn.
7. **B7 Recruits.** Each candidate and their stage: applied, vetted (identity, and insurance on file
   with an expiry), onboarded. The three current handymen come first. This is a tab on
   [S10](../design/v1-screens.html#S10A). The tab's own screen is not drawn.
8. **B8 Owed money.** The desk's Owed money tab lists unfinished handyman payments and their
   blockers, with payout approval and bank-transfer recording on each job. See
   [the money guide](../../packages/money/README.md#the-balance-invoice) for queue eligibility and payment gates.

A qualifying job (a large quote, a complex job, a business customer) gets a badge on the desk and no
notification (ruling 251). It is not a queue item.

The job sheet shows Ben the customer-context evidence and an optional call checklist of gaps.
Record a customer fact or a suggestion, or leave it unknown; refresh if the picture changes before
saving. The legacy reading can still be marked **Right** or **Wrong**. Confirmed context now guides
reply style and quote emphasis without changing prices or scope. The
[desk guide](../../packages/desk/README.md) owns the picture, corrections and presentation rules; the
[DPIA](../compliance/dpia.md#5-customer-context-profiling) owns its privacy safeguards.

### Founder

Sets the rules: rulings, pricing policy, recruitment, expansion. Does not work the daily queue.

1. **F1 Monday, the weekly view** ([S12](../design/v1-screens.html#S12)). Enquiries, quote-to-booking rate
   and response times for last week, each against the week before.
2. **F2 Where people drop out** ([S12](../design/v1-screens.html#S12)). The funnel from enquiry to booking,
   and by channel. Every number opens the jobs behind it.
3. **F3 What only the founder can answer** ([S12](../design/v1-screens.html#S12)). Questions the rules do
   not cover, and refunds above the business limit. Each one is asked once, then written into the rulings.
4. **F4 Monthly.** Reviews, rework, repeat customers and the handyman roster. A tab on
   [S12](../design/v1-screens.html#S12). Not drawn.

### Investor, and the people who come later

An investor or partner has no screen. They see a summary of the founder's numbers, and each number has
to be traceable to the jobs behind it.

A landlord, a tenant and a letting agent have no V1 screen. The constraints in the persona playbook
still bind every screen designed now. [What has been built for them since](../personas.md#landlords-and-tenants)
is not drawn here.

## 3. Screen inventory

Customer pages use the Handy Services brand. Ben's desk and the founder view use slate and amber
(section 4), except Ben's Today screen and the handyman app, which wear the staff look. Phone-sized first. Ben's list and the founder view widen on a laptop
without becoming a different set of information.

The five states below are the ones every screen has to design. Where a screen has a further state that
changes the layout, it is named too.

### Customer pages

She is on her phone. The scoping thread is on WhatsApp. The page is one link she already trusts.

#### S1 — Scoping thread

[Prototype](../design/v1-screens.html#S1). Web-form leads continue here once WhatsApp is available.
For SMS and email holding replies and handoff to Ben, see the [channel policy](../../packages/comms/README.md).

- **Purpose.** Take the enquiry from the first message to a quote link, without her leaving the thread.
- **Who.** The homeowner. Ben's 8am brief is a different thread ([S15](../design/v1-screens.html#S15)).
- **Shown.** The business name and the business number. Short bubbles, one question at a time. A light
  mention of a photo. A holding line while the quote is prepared. Then one quote link whose preview
  image is a mini quote: the price, the jobs, the handyman, and a line that she can pick a date.
- **Actions.** She replies with text and photos and can say stop. Calls follow the
  [call-first rules](../desk-rulebook.md#notification-and-message-tone).
- **Empty.** A new thread. If the enquiry does not identify the work, the first reply asks what
  it is and names no price and no date. An explicit call request or emergency follows the
  [call-first rules](../desk-rulebook.md#notification-and-message-tone). Known work is not asked again.
- **Scoping.** The desk uses the whole thread, confirmed call facts and available photo or video
  descriptions to identify each task, its category and a bounded AI working-time estimate. It asks
  one highest-value question about an unknown that affects price, duration, skills or safety.
  For products to assemble or fit, it reads customer links and searches for linked or recognised
  named products before replying. It uses the available product facts instead of asking the customer
  to repeat them, and asks about unknowns such as the wall and whether the item needs supplying.
  An unreadable page is not treated as seen; a retailer’s price is never quoted as Handy’s.
  See the [product lookup reference](../../packages/agents/README.md#product-links) for recognition,
  limits and the linked-manual limitation.
  When that question is required to progress, empathy may lead but cannot be the whole reply:
  the customer receives the question. If the desk cannot produce a complete reply, it holds it
  for Ben rather than sending an acknowledgement that leaves the enquiry stalled.
  Questions are ones a customer can answer: whether a wall is solid or plasterboard, assumed
  plasterboard on a new build; whether a shed's base is level and big enough. What only a trade can
  judge is assumed on the quote or checked from a video.
  Questions stay within the state's configured budget; once it is spent the desk offers a call only
  where one helps (ruling 270), and otherwise leaves what is open for the handyman to check on
  arrival. How we price is answered only in the knowledge base's approved words, or as a detail we
  do not have to hand.
  The postcode is asked last, once the job is otherwise scoped and only when the conversation does not
  already hold it; no quote is drafted without it (ruling 264). Once the postcode is in and scoping
  needs nothing more, one more question about the job is allowed, and only one; once the customer has
  replied to it, nothing more is asked, what is still open is let go for the handyman to confirm on
  arrival, and the quote is drafted (ruling 268). Corrections to existing fields do not reset this
  allowance. See the [quoter guide](../../packages/agents/README.md#the-quote-agent-wp5) for reopen handling.
  Long conversations have no daily reply cap (ruling 278). The [runaway guard](../../packages/agents/README.md#the-lead-agent-wp3)
  owns the automated-loop and abuse checks and their holding reply.
  The [lead-agent guide](../../packages/agents/README.md#the-lead-agent-wp3) owns the one-reminder rule,
  question settlement and the guards on finishing scoping or promising a quote.
  The [state config guide](../../packages/desk/README.md#the-lead-agents-state-config-wp3)
  owns the configuration contract. Photos and videos remain optional; the
  [lead-agent media policy](../../packages/agents/README.md#the-quote-agent-wp5) owns requests, reminders
  and quoting from the description when no media arrives.
  A clear photo enquiry can proceed without questions. A light timeframe question is asked once
  where useful and never blocks a draft. The [autonomy ladder guide](../../packages/agents/README.md#the-lead-agent-wp3)
  describes which agent actions require Ben's approval; held replies appear on his exceptions queue
  for approval or decline. Unsupported estimates go to Ben. Postcode placement
  follows the [fresh-enquiry projection](../../packages/desk/README.md#fresh-enquiry-projection).
  Assumptions are recorded for quoting; the handyman chooses whether to accept and approve the work.
  Every job she lists is one visit and one quote with a line for each, whatever the trade; it is
  never opened as a separate job. Everyday handyman work no category names is scoped as an odd job,
  never put off to Ben; only work Handy does not do, such as gas, is said kindly and left out. The
  desk never asks whether that is everything (the captain, 23 Oct 2026, superseding answer 187): the
  list is what she has described, and each job on it is scoped from what its own kind of work needs,
  one question at a time, before the postcode. Replies never
  describe the desk's own mechanics: a job or case opened, split or filed, or routing jargon.
  Required escalations, such as a complaint or refund for Ben to review, are said in plain words.
- **Loading.** The gap before the first reply. It is inside a minute and a half (`quote-to-booking`).
- **Error.** Send failures follow the [delivery recovery rules](../comms-recovery.md#delivery-uncertainty-and-reconciliation).
  Unanswered open cases, and unanswered messages read as not from a customer, have a
  [customer waiting safety net](../comms-recovery.md#customer-waiting-safety-net)
  on Ben’s desk. She is not shown an error code. Missing photos follow the
  [lead-agent media policy](../../packages/agents/README.md#the-quote-agent-wp5).
- **Expired.** Outside the WhatsApp session window the quote goes as an approved template (ruling 34).
  The mini preview may have to be the template's image, so the preview still shows on that send.
- **Waiting.** The holding line, until the price goes. No second chase. If she goes
  quiet on her own, the lead agent follows the state's configured nudge schedule; a reply cancels
  the remaining nudges. The [worker guide](../../apps/worker/README.md#the-lead-agents-nudge-schedule-wp3)
  owns durable scheduling and recovery. Once her quote link has gone, the quoted stage has no nudge:
  the [quote follow-ups](../../apps/worker/README.md#follow-ups-to-a-quote-nobody-has-booked) send her two
  fixed lines inside a day and an approved reminder on day 3.
- **Further states.** Stop follows the [communication preference policy](../desk-rulebook.md#notification-and-message-tone). Emergency:
  see the [emergency call rules](../desk-rulebook.md#notification-and-message-tone).
  Complaint about work done: it goes to the handyman who did the job, who is told and deals with it,
  Ben is told on a card that holds nothing, and she is told warmly that he has it and will be in touch.
  With no handyman on a finished job of hers, a later job of hers booked or under way with a
  handyman, or a complaint about us, Ben has it. Any other question is still
  answered (`complaint`, ruling 247; the founder, 26 Nov 2026).
- **Rules.** 82 and 93 (at most three bubbles, about 160 characters, one or two sentences), 92, 257,
  34, 247, 250, 256, 258, 259. Journeys: `quote-to-booking`, `web-form-lead`, `call-first`,
  `emergency-any-hour`, `goes-quiet-then-returns`, `stop-and-opt-out`, `returning-customer`,
  `knowledge-base-question`, `old-stop-new-enquiry`.
- **Chosen variant.** A mini quote preview on each link. The captain asked: "I like this can an image
  be rendered for each link as a mini quote preview?"

#### Web form — not drawn

- **Purpose.** Let someone on the website start an enquiry without already having the WhatsApp thread.
- **Who.** A homeowner.
- **Shown.** A short form for the work. The postcode is collected here so the thread does not ask for
  it again (`web-form-lead`, ruling 175). The reply does not read her number back until she has
  written on a channel that is hers (ruling 176).
- **Actions.** Submit. The success view acknowledges the enquiry. The desk continues on WhatsApp;
  a lead without proven WhatsApp history is held for Ben when the reply cannot pass the
  [outbound channel policy](../../packages/comms/README.md). Emergencies follow the
  [emergency message policy](../desk-rulebook.md#notification-and-message-tone).
- **Empty.** The form before she has typed.
- **Loading.** Submitting.
- **Error.** A missing postcode or an empty description, said in plain words, with what she already typed kept.
- **Expired.** No expiry. A half-finished form can be abandoned.
- **Waiting.** The success view, until the first reply lands in the thread (then S1).
- **Rules.** The founder's decision of 18 Nov 2026: a text is answered by the desk on SMS; 250, 257, 175, 202, 176.
  Journey: `web-form-lead`.
- **Chosen variant.** None drawn. Design the form to match the customer brand and to hand straight into S1.

#### S2 — Quote page

[Prototype](../design/v1-screens.html#S2B).

- **Purpose.** Show the fixed price and take the booking. One visit, one payment.
- **Who.** The homeowner, from the link in S1. The same page, iterated, is the updated quote in S13-B.
- **Shown.** The business mark. One fixed price and a line for each job, with a way to see what the
  line includes. The accepting handyman's name and configured profile, with trust claims only where recorded.
  Real slots from his diary (day and arrival window) and how long the job takes. One button that names
  the chosen slot and amount due. Any remaining balance, in words, under the button. A guarantee line.
- **Actions.** Pick a slot, including more dates over the next three weeks. Choose deposit then balance
  or pay in full, and book and pay. [The money guide](../../packages/money/README.md#the-rules) owns payment terms.
  Ask a question (back into the thread). Ask to change something (a revision, journey `quote-revision`).
- **Empty.** The diary has no bookable slot. The quote still shows. No date and no timing is invented.
  The gap goes to Ben (ruling 144).
- **Loading.** The price and the slots are on their way. The pay button is not active yet.
- **Error.** The card payment failed, or the slot went while she was paying. She can try the card again
  or pick another slot. A failed payment does not take the deposit twice. Paying needs a
  full postcode; the street address is asked once she has paid. With no full postcode on the job,
  the page asks for the address first; see the
  [address check](../../packages/desk/README.md#fresh-enquiry-projection).
- **No photos.** See the [customer quote guide](../../apps/web/README.md) for the price assumptions
  and contact options.
- **Expired.** She has opened the quote and the lock has lapsed (rulings 142 and 153). The page says it
  has expired. Nothing is reissued on its own. If a reissue is asked for, it happens once and the price
  is five per cent higher. A quote that was never opened does not expire. A delay on our side holds the
  original price (ruling 141).
- **Waiting.** A slot is held while the payment completes. The button shows that the payment is in progress.
- **Rules.** 142, 144, 153, 141, 243, 257. The customer's price, the handyman's name and the date are
  the point of the page. Deposit size is open (section 6).
- **Chosen variant.** The Express baseline; the [customer quote guide](../../apps/web/README.md#the-customers-quote-page)
  owns its current presentation and payment paths.

#### S3 — Booked tracker

[Prototype](../design/v1-screens.html#S3). The same link as S2, after she has paid.

- **Purpose.** Tell her it is booked, who is coming, when, and where the job has got to, so she never has to ask.
- **Who.** The homeowner.
- **Shown.** The day and the arrival window. The handyman's name and the job, including how long it
  takes. A tracker: quote accepted (with the deposit), booked, on the way, arrived, done (photos, then
  the balance). After booking, the day-of questions follow the [message rules](../desk-rulebook.md#notification-and-message-tone).
  The guarantee.
- **Actions.** Change the date (journey `date-change`: the picker link and
  [fee rules](../../packages/money/README.md#the-balance-invoice), the reply does not claim the move is done).
  Message us (the thread).
- **Empty.** Not used. This page exists because a booking exists. Before that, she is on S2.
- **Loading.** The tracker is catching up with a tap the handyman just made. The last confirmed step stays visible.
- **Error.** The page cannot load. She can message from the thread she already has, and the page can be opened again.
- **Expired.** A date that has passed without the job starting shows the tracker honestly and offers a
  way to message. It does not pretend he is on the way.
- **Waiting.** Booked, before the day. "On the way" explains that she will be told when he sets off.
- **Rules.** 257, 136, 230, 252. Journeys: `quote-to-booking`, `booked-job-questions`, `date-change`.
- **Chosen variant.** One tracker on the quote link. Day-of questions follow the [message rules](../desk-rulebook.md#notification-and-message-tone).

#### S13-B — Updated quote

[Prototype](../design/v1-screens.html#S13B). The same quote page, in its revised state.

- **Purpose.** Let her accept or decline extra work, or a change to the agreed work, before it is done, with the new price replacing the old one.
- **Who.** The homeowner. She gets the link in the thread within a minute of the handyman sending it.
- **Shown.** The handyman's video of it. What is added, changed and taken off, each with what it
  adds or takes off the price. The new total and the deposit she has already paid. After she answers,
  the page keeps a record of each change, what she said and when, with its video.
  Where the visit booked cannot hold the extra, the later day and part of the day only the extra would
  get; the visit already agreed never moves.
- **Actions.** Yes, do the extra; or, where agreed work changes, Yes, make the change. No, keep the
  work as agreed. Ask him a question (the job thread).
- **Empty.** Not used. The page is the revision.
- **Loading.** The new total is being prepared. The old quote remains the one she can still see until the new one is ready (ruling 243).
- **Error.** Accept or decline did not go through. She can try again. The handyman has not started the extra.
- **Expired.** The same lock rules as S2 (rulings 142 and 153) on the revised quote. The revision's lock starts the next time she opens it (ruling 243).
- **Waiting.** She has not answered. He carries on with the agreed work and changes nothing.
- **Rules.** 243, 245. Ruling 245 says a change of scope is priced by Ben. Handy's AI prices it and
  Ben prices it where Handy cannot (S13-A; December 2026). Journey: `quote-revision`.
- **Chosen variant.** The existing quote page, iterated, with the changes marked and two answers. It
  goes to her without waiting for Ben unless he is the one pricing it.

#### S14 — Job done, photos, balance

[Prototype](../design/v1-screens.html#S14). The same link, in its last state.

- **Purpose.** Show the finished work, take the balance, and give her a way to say if it is not right.
- **Who.** The homeowner.
- **Shown.** Photos first. What was done, as a checklist. The balance, with the fixed price and the
  deposit already paid. The guarantee: if something is not right, she says so and he comes back.
- **Actions.** Confirm the work is complete, or give a reason and ask Ben to help. After validation,
  read the invoice and pay the balance. Report a problem after payment. Book another job, which starts a new enquiry already
  knowing her address and that she asked for him (H10, not drawn as its own screen).
- **Empty.** Photos have not arrived yet. The page says the work is being closed and does not ask her to pay against a blank gallery.
- **Loading.** Customer confirmation is being recorded; the invoice is prepared after validation.
- **Error.** Confirmation or card payment failed. She can retry. A failed payment leaves the invoice outstanding.
- **Expired.** Not a quote expiry. An unpaid balance stays payable. The wording can say it is still to pay.
- **Waiting.** He has signed off and she has not confirmed, or Ben is checking a failed validation.
  The photos stay visible. Collection follows [the money guide](../../packages/money/README.md#the-balance-invoice).
- **Further state.** "Not happy" or "Something's not right" about the work goes to the handyman who did the job, on that job's thread, and Ben is told (journey `complaint`; the founder, 26 Nov 2026).
- **Rules.** 246 (the desk may send a balance link a person has already raised; the page is that link), 247.
- **Chosen variant.** Photos, then the work, then the balance, on the same link. Drawn at the captain's request (H9).

#### Book again — not drawn (H10)

- **Purpose.** Start the next job without her describing who she is again.
- **Who.** The homeowner, from S14 or a later message.
- **Shown.** That she is known. A way to ask for the same handyman. The new job then joins S1. The
  address on file is confirmed without being spoken back (`returning-customer`).
- **Actions.** Describe the new work. Ask for the same handyman, or not.
- **Empty.** The new-job prompt, with no previous job recited at length.
- **Loading.** The new enquiry is being opened.
- **Error.** It did not start. She can send the description in the thread instead.
- **Expired.** No expiry.
- **Waiting.** The new enquiry is in S1's holding pattern.
- **Rules.** `returning-customer`, ruling 257. The handyman gets priority on repeat work that comes back through Handy.
- **Chosen variant.** Not drawn. Design it as a continuation of S14 and S1, in the customer brand.

### Handyman mobile app

One-handed, in daylight, on a phone. Big type, big targets, plain words. He types only when a note or
a message needs his words. The original prototype's navigation is superseded by the approved
re-skin; see [the web app README](../../apps/web/README.md#the-design-system) for the available tabs.

When an offer is open, it fills the screen (S4), including over Home. A second offer waits behind it
and is counted ("1 of 2"). It does not appear beside the first.

#### S4 — The offer

[Prototype](../design/v1-screens.html#S4A).

- **Purpose.** Get a yes or a no on one job before the clock runs out.
- **Who.** The handyman.
- **Shown.** Current offer layout, pay and time figures, route hints and material costs are described
  in [the web app guide](../../apps/web/README.md).
- **Actions.** Accept opens S5. Decline frees him, with no penalty, and the job moves on; the
  optional reason choices are described in [the web app guide](../../apps/web/README.md).
- **Empty.** No offer is waiting. Home shows the next booked job, or a single line that nothing is
  waiting and a way into My day (S7).
- **Loading.** The card is not ready. The clock follows the recorded offer time; see the
  [offer-clock rules](../../packages/orchestration/README.md#the-rules-and-what-proves-each).
- **Error.** Accept or decline did not go through. The offer is still his, the clock is unchanged, and he can try again.
  Notice delivery and Ben's queue when a notice cannot send are described in
  [deployment guidance](../deploy.md#what-is-ready-and-what-is-not).
- **Expired.** The [offer clock](../../packages/orchestration/README.md) has run out. The screen says it has gone to the next handyman.
  Accept is gone.
- **Waiting.** Outside working hours the clock is paused and the screen says it starts at 8am. The offer is still his.
- **Rules.** Offer timeout from the V1 definition. Area only until the job is booked. See the
  [settled pay and materials decision](../../packages/money/README.md#handyman-pay-and-materials).
  Free to decline.
- **Current screen.** See [the web app guide](../../apps/web/README.md) for the implemented layout.

#### S5 — Check the quote

[Prototype](../design/v1-screens.html#S5B).

- **Purpose.** Let him own the draft before it is sent: time and materials, then approve.
- **Who.** The handyman who accepted the offer.
- **Shown and actions.** See [the web app guide](../../apps/web/README.md) for the quote-check cards,
  time controls, materials, line decisions and final send.
- **Empty.** A draft with no tasks is a fault. He sees a plain explanation and the job goes to Ben. He is not given an empty stepper.
- **Loading.** The draft is being prepared from the thread and the photos. The steppers appear when the tasks do.
- **Error.** Approve did not send. The draft is still his and nothing has gone to the customer.
- **Expired.** The offer expired before he approved. The draft is no longer his to send. If the job
  comes back to him it is a new offer (S4).
- **Waiting.** He has asked Ben for more time. The quote stays with Ben. The customer still sees the
  holding line. When Ben decides, the handyman is told and, if Ben approves, the quote goes to the customer.
- **No photos.** See the [web app guide](../../apps/web/README.md) for the description-only review
  and assumption checks.
- **Rules.** Ruling 261: he changes inputs, the engine sets the price, and Ben takes what is
  outside the limits. The [quoting guide](../../packages/quoting/README.md#the-handymans-envelope) owns
  the current envelope. The [settled pay and materials decision](../../packages/money/README.md#handyman-pay-and-materials) applies here too.

#### S5-C — Materials

[Prototype](../design/v1-screens.html#S5C).

- **Purpose.** Let him add, remove and swap materials with photo-backed costs for off-list items.
- **Who.** The handyman, from a task on S5 or from extra work on S13-A.
- **Shown.** Search, and category chips. Each row is an item, the list price and the quantity, with
  plus and minus or Add or Swap. A total for the task's materials. A way to add something that is not
  on the list, with a photo.
- **Actions.** Search. Filter. Change a quantity. Add. Swap. Use [the quote-check photo flow](../../apps/web/README.md) for an item that is
  not listed. Done, back to the task.
- **Empty.** The search found nothing. The empty result offers the photo path, so a missing item is not a dead end.
- **Loading.** The list is opening, or a photo is uploading.
- **Error.** The photo could not be uploaded. He can try again.
- **Expired.** No expiry of its own. If the quote is no longer his, Done returns him to the explanation on S5.
- **Waiting.** Ben has not checked a receipt yet. The line can still be used. The check does not hold the quote or the job.
- **Rules.** See [the quoting rules](../../packages/quoting/README.md#the-handymans-envelope) for off-list
  material proof and price entry.
- **Chosen variant.** Price list, plus a photo for anything missing. Ben checks the photo afterwards.

#### S6 — Job sheet

[Prototype](../design/v1-screens.html#S6). The built read-only sheet is `/jobs/:jobId`. This is the full version.

- **Purpose.** Everything he needs before he leaves, on one screen.
- **Who.** The assigned handyman, once the job is booked.
- **Shown.** When to arrive. The job. The customer's name and the full address. Directions, call, message.
  Her photos. The scope as a checklist with the time on each task. Materials split into pick up (where,
  and that he pays and gets it back with the job) and bring from the van. Notes for the day: parking,
  who will be in, anything such as where the stopcock is. What the job pays him, and the materials paid back.
- **Actions.** Directions. Call. Message. Tick a material as packed. Flag extra work (S13-A).
- **Empty.** A booked job with no photos yet says so, and still shows the scope and the address. He is not sent out with a blank sheet.
- **Loading.** Photos and the materials list are arriving. The address and the time stay visible.
- **Error.** The sheet did not load. Retry. Call and message stay available if the job is already on the phone.
- **Expired.** The appointment time has passed and he has not set off. The sheet remains, and S8-A is the place to say he is late.
- **Waiting.** Booked, before the day. The sheet is readable as soon as she has booked, so he can pick materials up.
- **Rules.** Full address only once booked. The
  [settled pay and materials decision](../../packages/money/README.md#handyman-pay-and-materials) applies. Day-of notes live here, collected from her
  under the [message rules](../desk-rulebook.md#notification-and-message-tone). What the thread learned is meant to reach this sheet (ruling 202).
- **Chosen variant.** One scrolling sheet. The customer's price is off it.

#### S7 — Suggested day

[Prototype](../design/v1-screens.html#S7A).

- **Purpose.** Show a day of nearby jobs as a plan he can accept, with the money it adds up to for him.
- **Who.** The handyman.
- **Shown.** The date. His total against the £200 aim, the number of jobs and the hours of work. A
  timeline: time, job, area, duration, what he earns, and whether it is accepted or still an offer with
  the clock. Driving time and distance between jobs. Where to pick materials up. When he would be home.
- **Actions.** Accept the open offers together. Open one offer to accept or decline it on S4. Decline, which costs nothing.
- **Empty.** No suggested jobs. A plain line that the day is clear, and a way to the jobs he already has.
- **Loading.** The route is being arranged. Jobs already accepted stay listed.
- **Error.** The day did not load. He can still open a single offer from the notification (S4).
- **Expired.** An offer on the timeline hits zero. That row says it has moved on. The day total drops it.
- **Waiting.** An offer on the timeline is still inside its clock, including a clock paused until 8am.
- **Rules.** The day total is his pay against £200. The offer card may show how this job moves that
  same total. Ruling 102 (no totals in the contractor app) is relaxed for this day view by the
  captain's choice. Customer prices stay off the timeline.
- **Chosen variant.** The timeline. A map was the variant not chosen.

#### S8-A — On my way

[Prototype](../design/v1-screens.html#S8A).

- **Purpose.** One tap to tell her he has set off, after he has what he needs.
- **Who.** The handyman, on the day.
- **Shown.** Which job of the day. The address, now that it is booked. The three steps, with On my way
  current. A short checklist (materials picked up, sheet read). A control for running late. The job sheet.
  For progress wording and actions in the approved Today view, see [the web app guide](../../apps/web/README.md).
- **Actions.** I'm on my way. Running late. Open the job sheet.
- **Empty.** The checklist is unticked. He can still send, and the unticked rows stay visible so he sees what he skipped.
- **Loading.** Travel time is being worked out. The button waits if the message would otherwise invent a minute count.
- **Error.** The tap did not send. He can tap again. She has not been told he is on the way.
- **Expired.** The arrival window has passed. Running late is the honest action. The screen does not send "on my way" with a time that has gone.
- **Waiting.** He has not set off. She still sees "we'll message you when he sets off" on S3.
- **Rules.** She hears it from the business. Journey progress is a tap, not a phone call to Ben.
- **Chosen variant.** See [the approved handyman visual source](../handoff/handyman-reskin.md).

#### S8-B — Arrived and working

[Prototype](../design/v1-screens.html#S8B).

- **Purpose.** Mark arrival, tick the scope, and flag extra work without a phone call.
- **Who.** The handyman.
- **Shown.** Arrived, with the time. The scope to tick. A card for something extra, pointing at S13-A.
  Message and call. The Complete step is the large button once he is ready for S8-C.
- **Actions.** Tick a line. Flag extra work. Message. Call. Job complete, which opens S8-C.
- **Empty.** No scope lines would be a fault on the sheet. He sees the sheet link and does not invent tasks on this screen.
- **Loading.** Arrival is being recorded. The tick list stays usable.
- **Error.** A tick or the arrival did not save. The row shows it and he can try again.
- **Expired.** Not applicable as a timeout. The job stays on this screen until he finishes or the day is rearranged.
- **Waiting.** He is there and working. She has been told he has arrived.
- **Rules.** Extra work is flagged here. He gives it no time or price. He does not start it until she has accepted (S13).
- **Chosen variant.** The same job screen, with the large button moved on to Complete.

#### S8-C — Complete, with photos

[Prototype](../design/v1-screens.html#S8C).

- **Purpose.** Sign off his work with evidence for her independent confirmation.
- **Who.** The handyman.
- **Shown.** A photo for each task, and a way to add more. The scope ticked. Time on site. Whether the
  materials matched the list, and a way to add something else with the receipt. An optional note for
  the next person. After Finish job, he sees that he has signed off and is waiting for the customer
  to confirm the work.
- **Actions.** Add photos. Add a receipt. Finish job.
- **Empty.** No photos yet. Finish stays unavailable until each task has at least one.
- **Loading.** A photo is uploading. Finish waits until the uploads that are required have succeeded.
- **Error.** A photo failed. He can retry that photo. Finish does not pretend it arrived.
- **Expired.** No expiry. An unfinished close stays on the phone until the photos are on.
- **Waiting.** He has tapped finish and the customer has not confirmed. Contractor-pay approval
  remains separate from customer collection; see
  [the money guide](../../packages/money/README.md#the-balance-invoice).
- **Rules.** Photos are required. They are what she sees on S14. Materials off the list need the receipt photo.
- **Chosen variant.** Photos, the scope, then one finish button.

#### S9 — Messages and calls

[Prototype](../design/v1-screens.html#S9).

- **Purpose.** Let him talk to her as the assigned handyman, through the [contact paths](../../packages/comms/README.md), with the safety checks in the way.
- **Who.** The lead handyman from offer acceptance, before the customer books. She sees the business
  name and a business-owned number, never his number. Customer messages route to him;
  Ben's own desk reply takes over contact. Acceptance preserves any existing Ben takeover.
  Declining accepted work before customer acceptance, or Ben reassigning it, releases the old lead.
  Contact returns to the desk unless another live job or Ben still holds it.
  Stale AI replies and released handymen's messages cannot leave after transfer, including delayed
  SMS fallback. Pending call callbacks recheck ownership before disclosure or connection.
  A booked job’s date-change request goes quietly to the assigned handyman; the desk sends no picker reply.
  An unconditional cancellation also raises a non-blocking refund card for Ben; a conditional
  cancellation or cancellation with rescheduling raises a booking-change card instead.
- **Shown.** Her name and the job. A banner that says which number she sees and that the thread is kept
  on the job. The thread, including messages the desk sent. Presets: On my way, Running late, Arrived,
  Need access. A composer. Call.
- **Actions.** Send. Use a preset. Edit a stopped message. Send it again without the part that was
  stopped. Call. Calls follow the [comms guide](../../packages/comms/README.md); the transcript lands on the job.
- **Empty.** No messages yet. The banner and the presets are enough to send the first one.
- **Loading.** A send is in flight. The bubble shows that it is checking, then that it was sent.
- **Error.** The send failed for a reason other than a safety check (no signal). The bubble stays in
  the composer and he can retry. An uncertain delivery asks the desk to check the original message
  before another attempt; see [communication recovery](../comms-recovery.md#delivery-uncertainty-and-reconciliation). A missed call to her leaves him a plain result;
  follow-up obeys the [missed-call policy](../../packages/comms/README.md#the-call-first-flow-wp2).
- **Expired.** Outside the WhatsApp window, typed messages and quick replies are refused until she
  messages again. No handyman quick reply has an approved Meta template; a closed window does not
  send the message by SMS instead. The composer explains this.
- **Waiting.** A check is running. Nothing reaches her until it passes.
- **Further state.** Blocked. The bubble is marked not sent, with the reason in plain words (the
  prototype's example is a personal number). He edits it, or sends it without the blocked part. It is
  not silently dropped and it is not sent onward for someone else to repair.
- **Rules.** 262 (free messages, full safety checks, presets stay), 101 superseded for free text and
  kept for the presets, 34. During office hours, inbound calls go to Ben for new or pre-accept work,
  including manual-only assignments. After scoped offer acceptance, calls from that customer party
  ring the live lead linked to the accepted offer on an open job, then Ben. Multiple
  eligible jobs may share that lead; different eligible contractors route to Ben. Ben takeover
  keeps calls with Ben. For closed-hours handling, caller identities, screening and missed-call
  delivery, see the [comms guide](../../packages/comms/README.md#the-call-first-flow-wp2).
- **Chosen variant.** Stop, explain, and he fixes it himself.

#### S13-A — Flag extra or changed work

[Prototype](../design/v1-screens.html#S13A). Opened from S8-B or S6. The prototype's chips, time
stepper and materials are the earlier design: since December 2026 he gives no time, parts or price.

- **Purpose.** Show work to add, change or take off, so that Handy prices it and a revised quote can
  go to her.
- **Who.** The handyman, on the job.
- **Shown.** First his video of it, with words and photos if he likes. Then Handy's questions, if it
  has any. Then what changes as Handy understood it, the time that adds or takes off, the parts and
  what his pay goes up or down by. Never her price.
- **Actions.** Get the price. Answer the questions. Send to customer. That's not right, which takes
  one correction with a new video, words or photos; the second time, it goes to Ben.
- **Empty.** Get the price stays unavailable until there is a video. The original job is untouched.
- **Loading.** The video is being added, then Handy is pricing it. Where Ben is, the screen says so.
- **Error.** It did not go through. He can tap again; the same find is not saved twice. She has not
  been asked, and nothing about the job has changed.
- **Expired.** No separate clock. If the job is finished before anyone has answered, the find is
  withdrawn. If she declines, the original scope stands.
- **Waiting.** He carries on with the agreed work and changes nothing until she says yes. A job holds
  one unanswered find at a time.
- **Rules.** Rulings 243 and 245. Handy's AI reads the video, what is said and what it shows, and any
  words and photos. It may ask once, up to three questions, about what could change the work or its
  price a lot. He checks the time and pay before she is asked (the captain, December 2026). Ben prices
  it where Handy has none after two minutes, where a check every quote gets or the profit check holds
  Handy's price, where nothing of the job would be left, or where the handyman says twice that it is
  not right. Ben's price goes straight to her.
  [The orchestration guide](../../packages/orchestration/README.md#extra-work-and-a-handyman-running-late)
  owns the flow.
- **Chosen variant.** Not redrawn. One video, any questions, then one check.

#### Running late — not drawn

- **Purpose.** No customer waits without knowing, without a call to Ben.
- **Who.** The handyman, from S8-A, or from a home visit booked that day.
- **Shown.** How late: 15, 30 or 60 minutes, or more (90 minutes to 4 hours).
- **Actions.** One tap on how late. Each of today's customers from this visit on is told their new
  arrival time, moved only by the delay that reaches it: time to spare beyond the drive between jobs
  takes lateness up. A later visit that no longer fits his hours is sent the date picker with no fee,
  or, where it has none, is told Handy will be in touch. A home visit's tenants are texted either way.
- **Done.** He sees how many are being told the new time, and how many that the visit no longer fits
  the day.
- **Error.** Nobody has been told. He can tap again.
- **Rules.** The visit he is on is never moved. The same tap again sends nothing more. See
  [the orchestration guide](../../packages/orchestration/README.md#extra-work-and-a-handyman-running-late).
- **Chosen variant.** Not drawn. One tap opens the choices.

#### Ask Ben — not drawn as its own screen

The prototype puts this on the task in S5: a reason, then the quote waits. Design the reason as a
short note plus the photos he already has. Empty: the reason is blank and send waits. Loading: it is
going to Ben. Error: it did not arrive, and the quote is still his. Expired: Ben has answered, and
this note closes. Waiting: the quote has not gone to the customer. Ben's side of the same moment is S11.

### Ben's desk

Phone-first, so it works when he is out. The same list becomes columns on a laptop. Tabs on the
prototype: Needs me, Quality, Handymen, All jobs. For the built desk and its actions, including
Ben's manual quote (**New quote**, or **Make a quote** on a job's card), which Handy can draft or fill in for him, see [the web app guide](../../apps/web/README.md). A job that needs no decision
does not sit in Needs me.

#### S15 — 8am brief

[Prototype](../design/v1-screens.html#S15).

- **Purpose.** Give him the shape of the day in one message, and a link to the queue.
- **Who.** Ben. It arrives on WhatsApp as an approved template (rulings 260 and 53).
- **Shown.** The date. How many things need him, listed. Overnight enquiries: how many, how many were
  scoped, how many are waiting for him. How many jobs are on today and that each has a handyman. A
  link preview of the same totals, opening S10.
- **Actions.** Open the link. The message and the queue agree: the same items, the same order.
- **Empty.** Nothing needs him. The message says so, and still gives the overnight count and today's jobs.
- **Loading.** Not on his side. The message arrives complete.
- **Error.** If the template cannot send, the same content is on the desk when he opens it. He is not left with only the missing message.
- **Expired.** It is that morning's brief. Opening it later still shows the queue as it is now, not a frozen 8am list that has gone stale without saying so.
- **Waiting.** Before 8am there is no brief. The queue itself is always there.
- **Rules.** 260, 53, and the bubble limits in 82 and 93.
- **Chosen variant.** A message plus the desk. Drawn at the captain's request (B1).

#### S10 — Exceptions queue

[Prototype](../design/v1-screens.html#S10A). For the built queue's actions, see
[the web app guide](../../apps/web/README.md).

- **Purpose.** Answer "what do I do next?" with one ranked list.
- **Who.** Ben. A card above his limit is labelled as with the founder. He does not decide it.
- **Shown.** The date. How many things need him. How many jobs are running fine and are not shown.
  Each card: rank, the kind of item (complaint, unassigned, quote out of range, quality check), how
  long it has waited, what happened, why it stopped, and the common actions. A quality card can
  summarise several photo checks and name receipts waiting. A footer for items with the founder.
- **Actions.** From a card, the common decision (send the handyman back, refund inside the business limit,
  offer a job again, assign by hand, open the exception). Open S11 for anything that needs more than the card.
- **Empty.** Nothing needs him. The fine-jobs count remains, so an empty queue looks deliberate.
- **Loading.** The list is refreshing. Ranks already on screen stay put until the new order is ready.
- **Error.** The list did not load. Retry. A decision that did not save stays on the card and says it did not save.
- **Expired.** A waited item does not fall off. At 2 hours and 4 hours the chase in ruling 248 is the escalation, not a reason to hide the card.
- **Waiting.** Every card is a wait. The time-waiting is part of the rank.
- **Rules.** One list. He does not watch healthy jobs. Refunds within the business limit are his. Above that, the founder.
  Receipts join the quality check and do not hold a job up. Ranking is by how long the customer has
  waited and how much is at stake.
- **Chosen variant.** One ranked list. A grouped layout was the variant not chosen.

Ben also edits the [knowledge base](../../packages/desk/README.md#the-knowledge-base) from the desk’s
Settings (`/desk/knowledge`).

#### S11 — One exception

[Prototype](../design/v1-screens.html#S11). Drawn for a quote outside the limits. A complaint uses the same shape: what happened, why it stopped, the options, on one screen.

- **Purpose.** Decide one thing without opening a second screen to gather the context.
- **Who.** Ben.
- **Shown.** The kind of item and how long it has waited. Why it stopped. For a time request: the
  draft time, the handyman's limit, the time he is asking for, his reason, and the photos. A short
  note of how this handyman's recent quotes have gone, and how similar jobs have taken. The engine's
  figures sit beside the times so Ben can see the effect. The action is to approve a time, or hold at
  the limit. He does not type a price.
- **Actions.** Approve the asked time. Hold at the limit. Call the handyman. For a complaint card that
  grew into this screen: the remedy he is allowed, within the business limit, or send it to the founder.
- **Empty.** Not used. He arrived from a card that has the context.
- **Loading.** Photos and the comparison are arriving. The decision buttons wait until the comparison is there.
- **Error.** The decision did not save. The quote has not gone to the customer. He can try again.
- **Expired.** The customer has been waiting. The card does not expire. If the handyman withdraws the
  request, the screen says the quote can go at the draft.
- **Waiting.** This is the wait. After he decides, the quote goes to the customer straight away and the handyman is told.
- **Rules.** Ruling 261. The captain's choice: time and materials only, and the engine prices. Ruling
  245 says Ben prices a change of scope. Extra work Handy cannot price lands in Ben's exceptions queue,
  not on this screen (S13-A).
- **Chosen variant.** One screen per decision. He approves time and materials. He does not type a price.

#### Quality check — not drawn (B6)

A tab on [S10](../design/v1-screens.html#S10A).

- **Purpose.** Check finished work against the scope, and check receipt photos, without visiting.
- **Who.** Ben.
- **Shown.** Completion photos beside the scope they belong to. Receipt photos for materials added on
  the job, with the price that was read from them. The handyman and the job.
- **Actions.** Pass. Flag rework, which sends the same handyman back under the guarantee. Accept a
  receipt, or query it. Querying a receipt does not hold the job or her balance.
- **Empty.** Nothing to check. The tab says so.
- **Loading.** Photos are opening. The scope text is already there.
- **Error.** A photo will not open. He can retry. He is not asked to pass a photo he cannot see.
- **Expired.** No expiry. The oldest check is visible from the queue card.
- **Waiting.** A rework flag is out and the handyman has not been back. The original check stays visible with that status.
- **Rules.** Photos are checked against the scope. For receipt checks and payout approval, see
  [the money guide](../../packages/money/README.md#the-balance-invoice).
- **Chosen variant.** Not drawn. Use the same slate and amber cards as S10 and S11.

#### Handymen — not drawn (B7)

A tab on [S10](../design/v1-screens.html#S10A).

- **Purpose.** See each candidate's stage, and keep identity and insurance on file with an expiry.
- **Who.** Ben. The three current handymen are the first rows.
- **Shown.** Name, stage (applied, vetted, onboarded), whether identity is on file, whether insurance
  is on file and when it expires. A helper or substitute is the same checks, and is brought by the handyman.
- **Actions.** Move a stage when the evidence is in. Open the evidence. An expired insurance cannot be waved through onto offers.
- **Empty.** No candidates beyond the current handymen. The current three are still listed.
- **Loading.** The list is opening.
- **Error.** A document did not upload. The stage does not advance.
- **Expired.** Insurance past its date is an expired row, visibly, and offers stop for that handyman until it is renewed.
- **Waiting.** Applied, and the documents are not in yet.
- **Rules.** He recruits, vets and onboards. He does not do the jobs. This is the light pipeline, not the later accreditation build.
- **Chosen variant.** Not drawn. One list of people and stages.

#### Assign by hand — not drawn

From an unassigned card on S10, or an accepted-offer review card. Accepted work without a human
quote approval or edit reaches Ben after two working hours, except an accepted offer covering the exact
[catalogue auto-authorized version](../sku-auto-send.md). The clock counts Monday–Friday, 08:00–18:00 UK
time. Customer acceptance also ends eligibility. This is assistance on Ben's queue: no general
nudge or penalty. Ben can choose an eligible handyman and Assign, offer it round again, or mark
it Done with a note; quote review or release clears the reminder.

- **Purpose.** Place a job the chain could not place.
- **Who.** Ben.
- **Shown.** Who was offered it, what each did (declined, no answer, does not cover the area), and the handymen he can still choose, with area and whether they are free.
- **Actions.** Assign. Offer again. Ring the customer through the [contact paths](../../packages/comms/README.md).
- **Empty.** Nobody left who covers the area. The screen says so and leaves ring-the-customer as the action.
- **Loading.** Availability is being read.
- **Error.** The assignment did not save. The previous assignment state remains.
- **Expired.** The customer's wait keeps growing. The card stays.
- **Waiting.** He has offered it again and the new clock is running. The card shows that clock.
- **Rules.** Re-offers and automatic retries follow the
  [offer-chain rules](../../packages/orchestration/README.md#the-rules-and-what-proves-each).
  The customer is not told the names of the handymen who declined.
- **Chosen variant.** Not drawn. Keep it on one screen, reached from the queue card.

### Founder view

The weekly numbers are the page. Monthly is a tab. He does not get Ben's queue as his home screen. A
refund above the business limit and a question the rules do not cover are the only job-level items that arrive here,
and each one is asked once.

#### S12 — Weekly

[Prototype](../design/v1-screens.html#S12).

- **Purpose.** Show whether the week worked, in a minute, with every figure traceable.
- **Who.** The founder. The same figures are what an investor would be shown.
- **Shown.** The week. Enquiries, quote-to-booking rate, and response times (first reply, and enquiry
  to quote), each against the week before. The funnel from enquiry to scoped, quote sent, opened, Book
  tapped, accepted, booked, with the largest drop named. The same steps by channel. Each step is counted from
  what happened by the week's end: the quote link delivered, the customer's page opened and Book tapped, a
  payment made and a booking confirmed. Scoped is a job moved past enquiry or sent a quote. Quote-to-booking
  counts from quote sent. Handymen: the share of offers the first
  handyman took, how long offers take to answer, how many quotes went as drafted, how many went with
  no photos or video from the customer, how many things needed Ben. The no-media rate counts each
  job once, at its first successful quote delivery in the period, against customer media recorded by
  that delivery; approvals and failed sends do not count. A "needs a ruling" card, and any refund above the business limit.
- **Actions.** Switch to Monthly. Tap any figure or funnel row and see the jobs behind it. Open a ruling question or a refund above the business limit and record the decision.
- **Empty.** A week with no enquiries shows zeros and the comparison, not a fake funnel.
- **Loading.** The numbers are being counted. Last week's figures can stay up, labelled as last week, until this week is ready.
- **Error.** A figure that cannot be counted is left blank with "not available". It is not replaced with a guess.
- **Expired.** The week has ended. The page is that week, and he can move to the next. Figures do not change after the week closes.
- **Waiting.** A ruling question is unanswered. It stays on the card until it is written into the rulings.
- **Rules.** He does not work the daily queue. A refund within the business limit stays with Ben. Every number opens its jobs.
- **Chosen variant.** The three headline numbers, then the funnel, then the channels, then the handymen, then the rulings. Drawn for the week.

#### Monthly — not drawn (F4)

A tab on [S12](../design/v1-screens.html#S12).

- **Purpose.** Show whether the work is getting better, month by month.
- **Who.** The founder.
- **Shown.** Reviews, rework, repeat customers, and the handyman roster (who is onboarded, who is new). Each figure against the month before, and each one opens the jobs or the people behind it.
- **Actions.** Switch back to Weekly. Open a figure.
- **Empty.** A first month shows the counts it has and leaves the comparison blank.
- **Loading.** As S12.
- **Error.** As S12. A blank is an honest blank.
- **Expired.** The month has closed. The page is that month.
- **Waiting.** None of Ben's queue. A rework that is still open is counted, and opens the job.
- **Rules.** The same traceability as the weekly view. No daily exceptions on this tab.
- **Chosen variant.** Not drawn. Use S12's layout and type, with these four counts.

## 4. Design foundations

### Brand

Customer screens, including the quote page, the tracker, the updated quote, the job-done page and the
web form:

| Token | Value     | Use                                                       |
| ----- | --------- | --------------------------------------------------------- |
| Navy  | `#1B2A4A` | Headings, primary text, the dark button                   |
| Amber | `#F5A623` | The price, the primary button fill, highlights            |
| Cream | `#FFF8EC` | A note that needs attention, such as the day-of questions |
| White | `#FFFFFF` | The page                                                  |
| Type  | Poppins   | Customer screens                                          |

The wordmark on those screens is Handy Services, with "Services" in amber, as on the prototype.

Internal screens (Ben, founder) follow ruling 95: slate and amber. Ben's Today screen follows
ruling 288 instead, with Infinitary's palette and type, dark by default, and the handyman app wears the
same look, always dark.

| Token     | Value                     | Use                                                                                                    |
| --------- | ------------------------- | ------------------------------------------------------------------------------------------------------ |
| Slate 900 | `#0f172a`                 | The offer screen, the in-progress job, totals bars                                                     |
| Slate 800 | `#1e293b`                 | Raised bars on dark screens                                                                            |
| Slate 700 | `#334155`                 | Secondary buttons on dark screens                                                                      |
| Slate 500 | `#64748b`                 | Secondary text                                                                                         |
| Slate 100 | `#f1f5f9`                 | Quiet cards                                                                                            |
| Amber     | `#F5A623` and `#fbbf24`   | Clocks, his pay, the primary button, a card that needs a decision                                      |
| Type      | Poppins on the prototypes | One family across both surfaces, so a screen that moves from the van to the desk does not change voice |

The approved handyman re-skin supersedes the original light/dark split for his screens.
See [the UI package](../../packages/ui/README.md) for the current surfaces and visual source.

### Mobile first

The frame is a phone at 390px wide. The customer is in WhatsApp and opens one link. The handyman is
one-handed. Ben's queue is drawn as a phone and widens into columns on a laptop at 1440px: same cards,
same order, more room. The founder view is readable on a phone and can give the funnel more width on
a laptop. A wider layout does not add a second way to do the same thing.

The handyman's primary action is a full-width button. Decline is always available and is never styled as the primary.

### Accessibility

- Text and the boundaries of controls meet WCAG 2.2 AA. Body text at least 4.5 to 1. Large text and control boundaries at least 3 to 1.
- Navy on white and navy on cream are the customer text colours. Amber is a fill and a highlight. The label on an amber button is navy. Amber is not the colour of small text on white.
- On the dark offer screen, pay figures are amber on slate 900 and the rest of the text is white. Both pairs have to pass.
- Touch targets are at least 44 by 44 CSS pixels. The on-the-day buttons are larger than that. The prototype's "I'm on my way" is a full-width button at about 18px type.
- Nothing that matters is colour alone. Chips say Complaint, Unassigned, Offer, Accepted.
- The offer clock has a text alternative with the time remaining ("24 minutes 18 seconds left" on the prototype). If motion is reduced, the clock still shows the digits and does not rely on animation.
- Every control has a visible focus, for Ben and the founder on a laptop and for anyone using a keyboard on the quote page.
- Photos have a text alternative. A decorative mark does not.
- Language is plain. Short sentences, everyday words, one idea on a control. She never has to add up the price, guess whether materials are included, or hunt for who is coming. He never has to read a paragraph to accept a job.

### Notification and message tone

Customer messages sound like a friendly local Nottingham handyman: warm, brief, and specific to what she
just said. The desk writes for the business as "we" ("We'll give you a ring"), never "I", "me" or "the
handyman", never about Ben in the third person and never as a faceless business (ruling 269, superseding
the first person of ruling 89). The lead agent's reply is refused if it says "I", "me", "my" or "the handyman".
Use UK English, contractions and the customer's words for the work. How formal and how long a reply is follows how the customer writes (the lead's reply style in `packages/agents/src/turn/reply-style.ts`): it never copies their slang, lower case or spelling, and never tells them what it read. Ask “What's the postcode?”
or “How many doors need doing?” Warmth comes from paying attention, without stock enquiry thanks,
corporate reassurance or repeated “Perfect” and “Great” openings. Avoid forced slang, pet names,
sales patter and claims that a job is easy. Introductions, exception replies and callback
confirmations use the same plain voice; safety referrals and promises stay within their existing limits.
Automated desk and call-bridge text on WhatsApp and SMS has dash punctuation removed, including
spaced or unspaced repeated hyphens and WhatsApp delivery fallback to SMS. HTTP and HTTPS links
retain their exact text. On WhatsApp each bubble of a desk or call-bridge reply goes as its own
message, in order, each later one after roughly its typing time (rulings 2 and 91). On SMS the
bubbles are joined into one message with paragraph breaks. The [comms guide](../../packages/comms/README.md#split-whatsapp-replies)
owns authorization, receipts and fallback for split replies.
Human-authored messages, email subjects, signed knowledge-base lines and approved template copy,
including its variables, retain their punctuation.

- A bare WhatsApp greeting with no open case gets the [case router's greeting reply](../../packages/agents/README.md#the-case-router-wp1).
  Unclassified openings stay neutral, without requests for work details, a postcode or
  photos, or a call offer. Quote intake starts when the customer describes work or asks for a
  quote; a general question stays conversational.
- At most three bubbles in a turn, about 160 characters each, one or two sentences, one question (rulings 82 and 93).
  A call offer is a bubble of its own. By default, at most one emoji, only a wave, a smile or a laugh where it is
  natural, and none in a serious message (ruling 264).
- Each lead-agent reply bubble needs at least two letters or digits, except for an allowed emoji
  on its own. Short greetings such as "Hi" pass; a lone "x", punctuation or a wordless second
  bubble causes the whole reply to be refused before staging. Placeholder words and unfilled tokens
  also cause the reply to be refused.
- Photo and video requests, their ordering after a call offer, and quoting without media follow the
  [lead-agent media policy](../../packages/agents/README.md#the-quote-agent-wp5).
- One light detail from a photo, then move on (ruling 92). If an image or video turn is still
  waiting for a reply after five seconds, the desk can send one receipt acknowledgement before
  the answer. The receipt does not count as the answer; a prompt answer skips the separate receipt.
  Opt-out, routing silence and human control still apply. The [media guide](../object-storage.md)
  owns automatic descriptions and the timed review fallback.
- Simple practical safety or how-to advice can be answered without a knowledge-base entry.
  Business claims, policy, timing and prices still need approved sources.
- Prices come only from the customer’s quote, to the penny (ruling 35). Availability comes only
  from the diary and is offered without promising a booking; the customer books on the quote page.
- No parking, keys, access or who will be in before the job is booked (V1 step 7). Volunteered details are kept.
- The first reply is inside a minute and a half, at any hour (ruling 6, journey `quote-to-booking`). Hours do not delay the reply.
- The [house-rule contract](../../packages/contracts/src/settings.ts) owns the quote link's closing
  and call lines and the shared enquiry/quote threshold. Outside the messaging window, the approved
  quote template retains its approved copy.
- Existing asks follow [the lead agent's invitations](../../packages/agents/README.md).
- A holding line while the quote is prepared, then silence until the link (rulings 155 and 247),
  with one exception (the captain, 6 Nov 2026): where a handyman has to price the job, the holding
  line says honestly when the price will come, and one fixed update follows if it is slow
  ([the quote wait](../../packages/orchestration/README.md#the-quote-wait)). A quote that sends itself
  keeps the shorter line.
  Exceptions when drafting cannot proceed follow the [lead-agent guide](../../packages/agents/README.md#the-lead-agent-wp3).
- A stop gets one line, "No problem, you won't hear from us again.", once, and then silence (journey
  `stop-and-opt-out`; the captain's Q15 of 23 Oct 2026), but for one question: when the customer
  writes again after it (a bare "Thanks" or "Ok" is not writing again), they are asked once per stop,
  unless that stop already confirmed an unsure-stop question,
  "No problem. Do you want to keep hearing from us about your job? Reply YES if so." A clear affirmative
  answer, including a wordy yes or an explicit wish to carry on, lifts the stop
  ([the reader](../../packages/comms/src/opt-out-detect.ts)). A question in another sentence does not
  cancel that yes; a refusal, contact-removal request, condition, doubt or deferred permission
  keeps the stop. A lifted stop is recorded on the contact with the reason
  `customer_asked_to_resume`, and that message is answered as normal; anything else leaves the stop,
  and nothing more is sent (ruling 277). Only whole-message STOP and UNSUBSCRIBE bypass
  model interpretation, ignoring case and surrounding whitespace. The model reads every other message for communication preferences with a
  confidence score. An unsure stop that requests erasure goes to Ben for review without changing
  consent. Other unsure stops on WhatsApp change no consent and raise no Ben item: the desk
  asks "Just to check, did you mean to stop all messages from us?" as its only question, deferring
  other questions and media requests. An unavailable-media notice can accompany it. A bare yes
  confirms the stop only after the confirmation reply was successfully sent; a failed or refused
  send never authorizes withdrawal. A sure stop is honoured at once with nothing for Ben to do, and
  listed in his Activity. An unsure wish not to be rung is honoured as read, since less contact is the
  safe way to be wrong; any other unsure reading changes no consent and the rest of the message is
  answered. Only a failed reading holds the turn for Ben. A stop sent by
  mistake or misread is lifted by Ben from the customer's thread, with a reason and a confirming
  tap, only when every address it is on is named (ruling 131, journey
  `ben-lifts-a-stop-messages-flow-again`). "I'll come back next month" means one acknowledgement
  and no chase.
- An explicit text-only or no-call preference takes effect independently of which desk lane handles
  the message and remains effective on later turns of that case. A later explicit request for a call
  is read by the model: a confident reading records sourced consent allowing calls again before
  the call path proceeds; uncertain readings follow the communication-review policy above. A confident
  reading of either counts only when the customer's own words name a way of being contacted, or our last
  message to them mentioned a call; otherwise nothing is recorded. A declined call offer gets no separate preference confirmation. Other fixed
  preference confirmations can also go on handyman-controlled jobs; human control suppresses them. A no-call preference blocks calls from Handy; customers can still ring Handy.
- Corrections, withdrawal or replacement of quoted work go to human scope review before further
  quote or payment actions. Uncertain changes temporarily withhold those actions; the named owner's
  confirmation that the work is unchanged can restore an approved quote. Confirmed changes require
  scope and price review, preserving the old quote history. Before any quote exists, or while the
  only version is an unsent draft, a correction
  ("two shelves not three") is ordinary scoping input and gets a reply; an unsent draft reopens
  scoping for the corrected work. An approved but unsent quote still goes to Ben for amendment review.
  The [quote writer contract](../../packages/quoting/README.md#the-rules) owns the version rules.
- A complaint about work done goes to the handyman who did the job: her message is put on that job's thread in his app, he is told with a link and not her words, and Ben is told on a card that holds nothing. The desk replies warmly in its own words that the handyman who did the job (by his first name, ruling 276) has it and will be in touch. Finished work is a job he signed off, done or paid for. With no handyman on a finished job of hers, a later job of hers booked or under way with a handyman (the complaint may be about that one), or a complaint about us such as slow replies, Ben has it and the reply says we are looking into it. No time, refund, redo or price is promised in the desk's words, and the rest of the conversation continues (ruling 247; the founder, 26 Nov 2026).
- A discount ask gets a polite reply holding the price, naming only a saving her own quote page
  shows, with no invented figure or discount and no hold for Ben (ruling 277). The multi-quote page
  (Handy's one price) has no Flex dates; its savings are paying in full and, only while that page
  offers it, Let us pick. Flex and Relax are named only on a handyman's quote where he selected them (the founder, 26 Nov 2026). If that turn answers the last outbound message's figure written by Ben or the
  handyman themselves, it goes to Ben silently for repricing instead; an approved desk draft
  does not count as their own offer. Payment terms, including instalments, payment plans and
  deposits, are noted for Ben in his Activity list and hold nothing.
- Asked who or what priced a quote they have been sent, the customer gets one fixed sentence chosen
  by who approved its price: it names Handy AI for a price the system or a person approved from the
  job, and says a handyman's own price is theirs. Where no sentence would be true, the desk says it
  does not have that detail to hand (the founder, 30 Nov 2026: "say AI only when asked"; the
  [lead-agent guide](../../packages/agents/README.md) owns the cases).
- Business questions use only approved knowledge-base words. When no approved answer exists, the
  desk says it does not have that detail to hand, promises no later reply, and offers a quick call
  only if one is still due under the call policy below. Scoping continues without a hold; the
  question becomes a draft for Ben under the [knowledge-base workflow](../../packages/desk/README.md#the-knowledge-base)
  (ruling 277).
- With `call.task_on_new_lead` on (off by default), a new lead also puts a callback task on Ben's
  desk (out of hours, due the next working morning), with its deadline, opening messages,
  attachments and contact details, and a Call action. The [scheduling guide](../../packages/scheduling/README.md)
  owns working-hour deadlines and replay behavior; the [comms guide](../../packages/comms/README.md)
  owns the operative-first bridge and missed-call policy.
- By default, a call only where it helps (ruling 270, superseding 266's offer on every enquiry): the lead agent
  offers a call for several jobs, a job hard to judge from a description and photos, work likely
  over the configured threshold, or a customer struggling to explain; a small, clear single job gets no offer and
  goes straight to the media ask described in the
  [lead-agent guide](../../packages/agents/README.md#the-quote-agent-wp5). Several jobs on the brief make the offer due; for one job it is
  the agent's judgement. When offered, it comes once the customer has described every job they want
  done and is not still listing more, never on the first reply to an enquiry (rulings 250, 258). A
  customer request uses the call-offer path and does not bypass the
  shared call-reply reader. It offers a call when the scoping question budget is spent.
  Text-only preference, a customer who has already spoken to a person (ruling 259), or an offer
  already made in the conversation, on any of its cases, suppresses another offer; a customer who
  turned the offer down is offered it again only when they ask. A call is offered only inside working
  hours, and only for now; outside them none is offered and the job carries on in the chat. No time
  is booked for a call: a customer who names one, or puts the call off, is told so, may ask us to
  ring when they are free, and the conversation carries on with no card. A ready quote
  proceeds without waiting for a call. Voice notes feed scoping like typed messages; the
  [media guide](../object-storage.md) owns transcription and failure handling.
  The untranscribed-voice-note and unreadable-attachment lines ask the
  customer to type it out, with no call offer.
  Call offers and their nudge ask only about a call, without a photos alternative.
  The reply is read as ring now, later, at a stated time, declined, or not an answer. An agreement
  or request rings now within ordinary call hours unless the consenting sentence states a time or
  defers the call; job updates beside it do not defer it, and job information alone is never a call
  request. No call is offered on a bare greeting. The [agents guide](../../packages/agents/README.md#reading-call-replies)
  owns the reader and its failure policy.
  An offer is left when the next customer reply does not take it, so a later yes to a scoping
  question does not accept that offer; an emergency's too, now that scoping goes on after it.
- Once the facts support a draft, a price request produces the draft and queues handyman review
  or matching before the desk reports progress. If it cannot draft, the customer gets a plain
  explanation that Ben needs to check it, with a visible exception.
  No acknowledgement promises an unqueued price.
- An emergency written to us by WhatsApp, SMS or the web form gets its safety advice (the gas line
  first) and a push to ring us now on the business's own number for calls, its sender identity
  (ruling 279, the captain, 26 Oct 2026: "push user to call us just incase ... but still rpoceed with
  messaging"), at any hour. Ben gets a note in his Activity list, with nothing for him to do, and the
  conversation carries on: the next message is scoped as any other. A web form's and an SMS's go by SMS,
  and an email's by email (the founder's decision of 18 Nov 2026). A request to ring them follows the call path: an immediate request rings the recorded Ben
  bridge at any hour; a stated time is answered by carrying on in the chat. With no number of its own, the business offers the
  call with Ben now instead and rings on their yes (the captain, 23 Oct 2026: "(a) Offer then ring").
  The trouble a connected call already covered (the post-call template's job) is no emergency; a
  new one after it is. [Ruling 283](../rulings.md) owns the danger-now boundary and the urgent
  work that continues through scoping. An emergency a model reads that the words do not show is
  answered too, and noted for Ben the same way. For urgent work, the desk offers
  Priority only when Priority capacity is confirmed, never from a knowledge-base entry alone. The one
  confirmation is a Handy's price page that offers Priority: `read_quote` then gives the page's own
  sentence for it, which the desk sends word for word. Where that page also sells part of today at
  Priority's price, `read_quote` adds the page's sentence naming which part. The current `propose_slots` output cannot
  confirm that tier: without that signal, the desk says “We can check
  for a sooner option”, notes it for Ben, and carries on without promising an
  option or follow-up. The job's urgency is recorded through the
  [customer timeframe](../customer-timeframe.md), whose display the [web guide](../../apps/web/README.md) owns;
  a denied hazard or ordinary rush stays in ordinary intake. No arrival time or price is promised. If bridging fails, nothing is booked and the customer is asked to tell us what is happening in the chat.
  A missed Ben bridge retries once after five minutes, then tells the customer we could not get to
  the phone and carries on in the chat; a card goes up for Ben only when that could not be said to
  them. A customer who misses Ben's call is asked to tell us about the job in the chat, and a reply
  asking to be rung rings again.
  An emergency follow-up carries the advice for that missed bridge, including its original attempt on a retry.
- For a fresh enquiry handled by Ben, he can confirm the customer's name, postcode, work and fit
  during the call. After completion, the desk uses those confirmed facts or reads the transcript
  and checks fit. A clear fit sends one approved WhatsApp acknowledgement per bridge before
  scoping continues, reusing the established facts. An affirmative request for customer photos
  in Ben's transcript selects `post_call_followup_v1`; a video request selects `1_contact_generic`
  and takes precedence if both are requested. Without evidence of either request, including
  Ben-confirmed facts without a transcript, `video_request` asks for evidence without claiming
  it was discussed. An answered inbound call with no transcript (recording off, or none 15 minutes
  after it ended) gets that `video_request` too, while its case is still being scoped, only one
  case could be the one they rang about and the caller has not written or rung since. A follow-up
  that goes is reminded as a written ask is;
  with the window shut, the reminder is the approved `video_request`, sent once, and to a mobile
  WhatsApp has refused it is one text offering a call or taking the details by reply. Inside the
  customer's 24-hour WhatsApp window (their own last WhatsApp message under a day old; a phone
  call does not open it) the acknowledgement, and each missed-call message, speaks for the business as "we" with the same meaning; the approved
  template only when the window is shut (the captain, 23 Oct 2026).
  Where WhatsApp refuses a mobile as not on it, at once or in a delivery report, the same words go
  by SMS.
  Only a human Ben follow-up after the call suppresses that acknowledgement; automated replies
  do not. No card goes up for a call the desk can follow up (the captain, 5 Dec 2026): an unclear
  call, one whose words could not be read included, gets the generic media request and the chat
  carries on, and Ben has a card only when that request cannot reach them. A call whose work is not
  a fit is a line in Activity, and a recording with no words raises nothing; one the desk still
  cannot copy or transcribe after its retries goes on Ben's queue. A voicemail that answers the office handset on an
  inbound call makes it a missed call: the greeting is hung up and is not read as the caller's
  message. An unclear call's evidenced facts remain available to the customer's next chat reply
  while Ben's fit confirmation waits (see the [worker guide](../../apps/worker/README.md)).
  Ben's confirmed facts can resume the handoff without
  a transcript. Human control pauses automated follow-up, and handyman ownership prevents the
  acknowledgement and scoping handoff after takeover.
  See [Ben's call controls](../../apps/web/README.md#bens-call-facts) and
  [template configuration](../deploy.md#what-is-ready-and-what-is-not).
- The handyman's presets stay: On my way, Running late, Arrived, Need access. He can also write, and the checks run first (ruling 262).
- Progress-update wording is described in [the web app guide](../../apps/web/README.md).
- A blocked message tells him why, in plain words, and lets him repair it (S9).
- Ben's brief is short, numbered, and links to the same queue he will see on the desk (ruling 260).

## 5. Features by milestone

V1 is one product. Design the screens in section 3 as one set. The milestones say what "done" means
so the work can land in an order, and which journey proves each slice. A journey id in italics is
named by the build plan and is not yet a file in `packages/evals/journeys/`. Every other id is a file
there today. Some of those files still describe Ben pricing every quote, because they were written
before ruling 261. The behaviour they lock (what the customer hears, what is asked, what is never
invented) still holds. Handy's AI or Ben approves the draft, never a handyman;
see the [catalogue auto-send guide](../sku-auto-send.md) for the gated price-check exception.

### Phase 0 — Foundations

Channels, the record, and a reply a person sends. Little of the visual design in this document depends on it.

**Done when** an inbound WhatsApp, SMS and web form become a conversation, a person's reply goes out
through the one gate, a stop is honoured, and a bridged call lands on the job. Journeys:
`stop-and-opt-out`, `old-stop-new-enquiry`.

**Screens.** The silence of a stop has to be possible in S1. The web form's success view can be a simple confirmation before the thread exists.

### Phase 1, milestone 1 — Lead, approved quote, deposit

The desk answers on its own. A handyman is offered the job, accepts, and approves or edits the draft.
The customer gets one link, picks a date and pays the deposit. Both dashboards exist: his list of
offers and drafts, and Ben's exceptions.

Scoping can collect an optional [customer timeframe](../customer-timeframe.md) to help choose
the handyman; it does not promise a booking date. [Pricing precedes the offer](../../packages/quoting/README.md#from-a-scoped-job-to-an-approved-quote).

**Done when** a lead is scoped, matched, accepted, approved and sent; a line the handyman sends to
Ben waits for Ben and the customer does not see it first; a decline or a 30-minute silence
offers the next handyman and then Ben; she can pay the deposit against a real slot.

**Screens.** S1, the web form, S2, S4, S5, S5-C, S10, S11, S15.

**Journeys.** `quote-to-booking` (through the quote and the deposit), `web-form-lead`, `price-haggle`,
`quote-revision`, `returning-customer`, `goes-quiet-then-returns`, `knowledge-base-question`,
`emergency-any-hour`, `complaint` (with the handyman who did the job), and the customer picks journeys
(`instant-booking-claimed`, `flexible-job-picked`, `named-offers-and-pick`, `unclear-job-no-offers`, `offer-lapses-after-a-day`,
`dropped-claim`).

### Phase 1, milestone 2 — Booking, the day, the balance

She is booked from his diary. He works the day from the sheet and the three taps. Extra work is a
revised quote. Completion and collection follow
[the money guide](../../packages/money/README.md#the-balance-invoice); the job is stored on the property.

**Done when** the date on the quote is a real slot, progress messages go at each tap with photos
required to finish, a change of scope is accepted or declined by her before the extra starts, and the
balance and the close are recorded on the property.

**Screens.** S3, S6, S7, S8-A, S8-B, S8-C, S13-A, S13-B, S14, the date-change path, book again, the quality tab.

**Journeys.** `date-change`, `booked-job-questions`, and the booking beats of `quote-to-booking`. Plan
names: _booking-from-handyman-diary_, _progress-tracked-to-completion-with-photos_,
_scope-change-mid-job-requote-reapprove_, _balance-invoice-close-recorded-on-property_.

### Phase 1, milestone 3 — The business number

He messages and calls her as the assigned handyman. See the [comms guide](../../packages/comms/README.md)
for the current contact and masking rules.

**Done when** a message goes through the checks and is stored on the job, a blocked message is stopped
and repaired by him, a call has a transcript on the job, and inbound routing and missed-call
follow-up obey the [comms guide](../../packages/comms/README.md).

**Screens.** S9, call from S6 and S8, the running-late message.

**Journeys.** Plan names: _handyman-messages-through-business-number_, _handyman-calls-through-bridge_,
_inbound-call-routed-to-assignee-then-missed-call-text_, _invoice-under-stop_. The customer-facing
rules those journeys have to keep are already in `complaint`, `booked-job-questions` and ruling 262.

### Phase 1, milestone 4 — Cutover

From a chosen date, new enquiries use this system. Links already sent for quotes,
invoices and the current field app keep working until that date. Open quotes, bookings and unpaid
invoices move once. The import and Ben's opening-invoice collection controls are described in
[the cutover guide](../cutover.md).

**Done when** Ben and the handymen have run a full week on it, and the journeys of milestones 1 to 3 stay green.

### Phase 2 — The rest of the desk

The call offer with Ben, knowledge answers read by the desk, date changes and booked-job questions
answered by the desk rather than held, the chase at two and four hours, and email inbound. S15 is
specified with V1 because ruling 260 and the prototype review already include it. Phase 2 is when the
whole catalogue is expected to pass.

**Done when** all fifteen catalogue journeys are green:

| Journey                       | What it locks for the design                                                |
| ----------------------------- | --------------------------------------------------------------------------- |
| `quote-to-booking`            | The golden path: scope, quote, question, book, ask to move the date         |
| `web-form-lead`               | See [web-form behavior](#web-form--not-drawn)                               |
| `call-first`                  | [Call-first behavior](../desk-rulebook.md#notification-and-message-tone)                       |
| `complaint`                   | To the handyman who did the job, Ben told, the conversation carries on      |
| `date-change`                 | The picker, and the £15 fee inside 24 hours                                 |
| `emergency-any-hour`          | See the [emergency call rules](../desk-rulebook.md#notification-and-message-tone)              |
| `goes-quiet-then-returns`     | One acknowledgement, no chase, nothing asked twice                          |
| `knowledge-base-question`     | Approved words only                                                         |
| `landlord-several-properties` | Several jobs are asked for one by one and quoted. Still no landlord portal  |
| `old-stop-new-enquiry`        | A new enquiry is answered even after an old campaign stop                   |
| `price-haggle`                | No new figure; only a saving her page shows                                 |
| `quote-revision`              | Added work replaces the quote when the revision is sent                     |
| `returning-customer`          | Known, and the address is not spoken back                                   |
| `stop-and-opt-out`            | A stop gets one confirming line, then silence                               |
| `booked-job-questions`        | See the [signed journey](../../packages/evals/journeys/booked-job-questions.json) |

### Later phases, so the design leaves room

Phase 3 adds accreditation gates, disputes and team jobs. For contractor payouts, see
[the money guide](../../packages/money/README.md#the-bank).
The V1 quality tab and the V1 handymen tab are the light versions. They should not have to be thrown
away when those arrive.

Phase 4 adds multi-trade jobs that depend on each other. A job with two lines, like the sample, is
still one visit in V1.

Phase 5 adds landlords and property managers, one change at a time. Built so far:
[homes and tenants, home visits, a tenant's repair approved and paid by their landlord, the landlord's
signed-in page, and the monthly plan with its saved card and spending limit](../personas.md#landlords-and-tenants).
Finished work is recorded on the property,
and no screen assumes one person is always the asker, the approver, the payer and the person at home.

## 6. Open product questions

These change screens. Design the prototype's version, and keep the other versions cheap to reach.
Nothing in this section is decided.

### Time steps

The [quoting guide](../../packages/quoting/README.md#the-handymans-envelope) owns the settled server
limits, replacing ruling 261's percentage band. The [web app guide](../../apps/web/README.md) owns the
quote-check time controls.

### Who prices extra work found on the job

Answered (the captain, December 2026): the handyman records a video of it in the app, Handy's AI prices it from the video and
any words and photos, asking first where it must, he checks the time and pay and sends it, and Ben
prices it where Handy cannot (S13-A). The same covers agreed work that has to change or come off.
Rulings 243 and 245 stand: a change of scope is a revised quote that replaces the first. Not
measured: how long a handyman waits for Handy's price on site.

### How long she waits between scoping and the quote

S1 shows one holding line, and in the example about three quarters of an hour while a handyman accepts
and approves. No target is set. The chain can wait for two handymen's
[offer clocks](../../packages/orchestration/README.md), and then Ben. The founder view already counts "enquiry
to quote" (S12), so whatever the target is, that number is how it will be seen.

What is not decided: the acceptable wait, what she is told if it runs long, and whether a second
message is owed before the link. The holding line on the prototype is "We're putting your quote
together and will send it here." She is not chased in that gap.

### Deposit size

The deposit is all of the materials plus 30% of the labour by default, set per business by
`pricing.deposit_percent`, with `pricing.pay_in_full_discount_percent` for paying in full. See
[the money guide](../../packages/money/README.md) for the terms. One press books the slot and pays the deposit.

### Handyman pay and materials

The founder settled that every handyman screen, including quote approval, shows his pay only,
never the customer's price. He sees material costs where the existing data provides them.
This replaces ruling 263's customer-price visibility for the handyman.
For the weekly payout run, CIS statements and the current bank-provider limitation, see
[the money guide](../../packages/money/README.md#the-rules).
See [the web app README](../../apps/web/README.md) for the implemented quote-check behavior.
For approved pay, payout approval and manual bank-transfer recording, see [the money guide](../../packages/money/README.md#the-balance-invoice).

## For developers

The operating system for home services: AI coordinates the work, skilled people do it.

```
pnpm install
pnpm check
```

`AGENTS.md` is the map: what the system is, the module map, the one-path rules, how to run the tests
and the evals, and the data-protection rules. Start there.

`docs/personas.md` is the persona playbook: who needs what, and the checklist to run a feature against.

The annotated prototypes are in `docs/design/v1-screens.html`.

For V1 sign-off on Railway and iPhone Safari or Simulator, follow [the staging guide](../staging.md).
