# Handy Services system design

As of 21 October 2026. This is the target shape of the business the repository is building, the
decisions taken on that day, and where the repository stands against it. The PRD (`PRD.md`) is the
requirements of record for the first release and wins where they disagree; this document says
where the first release is going next and why. The editable source is the Claude Doc "Handy
Services — Proposed System Design"; the two are kept in step.

## 1. Stance

Handy Services runs as a central brain coordinating self-directed handymen, with a human in the
loop only for what the brain cannot carry: accountability and exceptions. The pyramid's middle is
removed, not thinned.

| Function             | Where it sits                                                                                      | Not here                                   |
| -------------------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| Accountability       | Handy Services as principal: the brand sells the job, carries the guarantee and the complaint      | A marketplace that disclaims the work      |
| Coordination         | The brain: intake, scoping, quoting, offering, booking, routing, chasing, paying                   | A human office relaying messages           |
| Authority on the job | The handyman: confirms the quote inside the envelope, resolves changes with the customer directly | An estimator signing off every variation   |

What this deliberately is not: a dispatcher UI a human drives all day; a gig marketplace with
platform-set prices; a field-service tool that automates a pyramid and keeps it. Rates are the one
thing the handyman does not set, because the brand's guarantee depends on them.

The reasoning behind this comes from one observation: a one-man-band handyman already has every
property of a flat network (broad role, no coordination layer, decisions made where the
information is) and only lacks scale; a conventional handyman business has the scale and loses
every one of his advantages to the layers between the customer and the person on site. The brain
is the way to have both. The analogy that explains it fastest: a traffic light (one controller,
everyone waits), a roundabout (one shared rule, nobody stops), and a satnav in every car (guided,
still driving). Light, reversible work runs on the roundabout; heavy, irreversible work gets a
light attached to that junction only.

## 2. Shape

```mermaid
flowchart TB
  O["Owner<br/>rules, rates, thresholds, liability"]
  B["Central brain<br/>intake, scoping, quoting, offers, booking,<br/>routing, chasing, paying; decides within the rules"]
  Ben["Ben: exceptions desk<br/>takes what the brain escalates"]
  PM["Project manager, lane B<br/>attached to one heavy job"]
  H1["Handyman"] ; H2["Handyman"] ; H3["Handyman"]
  C1["Customer"] ; C2["Customer"] ; C3["Customer"]
  O --> B
  B -. escalates .-> Ben
  B --> H1 & H2 & H3
  H1 --> C1
  H2 --> C2
  H3 --> C3
  PM -.-> H1
```

Three levels, and the middle one is software. The owner sets the rules and carries the guarantee.
The brain applies the rules to every enquiry and job at once. Handymen hold authority on the job
and deal with the customer on a masked number. Ben takes only what the brain escalates. A project
manager appears for a heavy job and disappears with it.

## 3. Lanes

The lane is a property of the job, decided at scoping. A job can move down a lane on its own but
never up: a SKU job that turns out bespoke on site becomes lane A with the customer re-approving;
a lane A job never becomes SKU without the owner adding it to the catalogue.

| | Lane S: SKU | Lane A: light, bespoke | Lane B: heavy |
| --- | --- | --- | --- |
| Typical job | Catalogue items with a fixed price and time: tap or toilet swap, TV mount, door adjustment, flat-pack | Repairs and small installs that need a look: most bespoke tasks under a day or two | Multi-day, regulated or notifiable, anything a customer cannot undo |
| Coordination | Brain end to end; quote sent by the system | Brain end to end; handyman confirms the quote | Brain for admin; a named human owns sequencing and sign-off |
| Authority | System quotes; handyman accepts or declines the job | Handyman | Project manager, with handymen deciding inside their task |
| Target share | Growing as the catalogue proves accurate | Most, at first | Few |

### Lane A

Decided 21 Oct: the customer sees a provisional price before a handyman is named; the offer chain
runs in parallel with the customer's decision rather than ahead of it. This supersedes the PRD's
order (handyman approves, then the customer sees a price) and needs a ruling superseding 261 and
PRD non-negotiable 3 before it is built.

```mermaid
flowchart TB
  s1["1. Enquiry arrives<br/>WhatsApp, call, webform; one thread"]
  s2["2. Agent scopes<br/>reads photos and voice, asks, sets lane"]
  s3["3. Quote drafted<br/>lines, times, materials, route-aware dates"]
  s4["4. Provisional price shown<br/>customer can approve and pick dates; soft hold"]
  s5["5. Offered to one handyman<br/>short expiry, then the next; none left, Ben"]
  s6["6. Handyman confirms or adjusts<br/>inside the envelope; customer re-approves only changed lines"]
  s7["7. Booked and packed<br/>placed on the route with nearby jobs"]
  s8["8. On site<br/>changes agreed direct; Handy Buddy records"]
  s9["9. Done and signed off<br/>photos in, customer confirms"]
  s10["10. Invoiced; handyman paid weekly"]
  Ben["Ben: exceptions desk"]
  s1 --> s2 --> s3 --> s4 --> s5 --> s6 --> s7 --> s8 --> s9 --> s10
  s2 -. stalled .-> Ben
  s5 -. no taker .-> Ben
  s8 -. flag .-> Ben
```

The only three places the brain gives up: scoping that stalls past its limit, an offer round that
exhausts the eligible handymen, a flag raised on site.

### Lane S

For catalogue jobs the order is the same and nobody approves the quote: the catalogue already fixed
the price and time. The agent matches the enquiry to a SKU with a confidence score; below the
threshold the job continues as lane A. The quote is contextual: the SKU fixes the base price and
time, and the brain builds the rest from data points on the lead and customer (postcode and
access, property type, photos, urgency, jobs nearby, history). The flexibility tiers are options
on that quote, priced from the same context; lane S does not depend on Flex.

The handyman gets a job offer, not a quote to edit: fixed scope, fixed price, the photos, the
window. Declines are logged with a reason, because a SKU handymen keep declining is mispriced. On
site, if the job is not the SKU, he flags; the brain re-quotes it as lane A and the customer
re-approves before work continues. When match confidence was above threshold, Handy eats the
callout; below threshold the job was never lane S.

What lane S needs: an owner-maintained catalogue (scope in and out, price, time, materials,
required photos, eligible flag, threshold); per-line confidence; a soft hold with a confirmation
promise (customer approved, no handyman yet); no-taker-in-time to Ben; a read-only offer; the
re-quote path; catalogue feedback (completed at quoted price, decline reasons, time against
estimate).

### Lane B

Triggers, any one of which is enough: runs longer than a set number of days, or needs more than
one person on site at once (capacity, not skill: most handymen are multi-trade, and a multi-skill
job stays in lane A); a certified or notifiable element (Gas Safe, Part P, structural, building
control); value above a threshold, or staged payments make sense; a customer cannot undo it
cheaply; the customer asks for one point of contact, or a third party is involved.

```mermaid
flowchart TB
  v["1. Site visit in Handy Buddy<br/>video, measurements, voice notes feed the quoting agent"]
  p["2. Plan and staged quote<br/>brain drafts, project manager approves"]
  a["3. First stage offered and done"]
  g1{"Certificate logged?"}
  b["4. Next stage offered and done<br/>stage payment released"]
  g2{"Inspection passed?"}
  f["5. Finishing stages<br/>packed like lane A work"]
  z["6. Final sign-off, role closes"]
  v --> p --> a --> g1 --> b --> g2 --> f --> z
```

The brain holds the gates: no offer for the next stage until the record is logged, and stage
payments release only through a passed gate. A human cannot skip it. Nothing about lane B leaks
into lane A: a lane B rule applying to lane A jobs is the pyramid regrowing.

## 4. The brain

Two halves, by design.

```mermaid
flowchart LR
  A["Agentic: reads and proposes<br/>understands media; scopes and nurtures;<br/>matches SKUs, drafts quotes, scores confidence;<br/>proposes the lane and the escalation; Handy Buddy"]
  D["Deterministic: checks and commits<br/>state transitions and holds; offers, expiries, calendar, routes;<br/>rate and threshold checks; invoices, payouts, refunds;<br/>escalation on the closed trigger list only"]
  R["Rules, rates, thresholds and the catalogue: owner-set data"]
  A -- proposal --> D
  D -- state, rules --> A
  R --> D
```

What it never decides: rates (the owner sets, the brain applies); whether a bespoke quote goes out
(the handyman confirms it); anything outside its rules (it escalates, it does not guess); a
complaint, dispute or refund above a threshold. Every rule in the protocol is a check the system
runs, not a thing a manager reminds people of.

This is already the repository's architecture: `agents` cannot import `db`, the database refuses a
row change without its event, a price is written in one file. See `AGENTS.md`.

## 5. The protocol

Eight rules a handyman holds in his head, each enforced by the system. If the list passes about
ten, something should move into the system instead.

| Rule the handyman holds | How the brain enforces it |
| --- | --- |
| Answer an offer before it expires, or it goes to the next person | Offers carry an expiry; silence equals decline |
| Quote what you can see; if unsure, ask the customer before sending | Approval refused while the draft carries an unanswered high-impact question |
| Rates are fixed; times and materials are yours to set within the envelope (one step either way); outside it the quote is held for Ben | Rate fields read-only; the envelope in `packages/domain` |
| Agree changes with the customer on the job, in the thread, before doing them | A variation is logged and customer-acknowledged before it can be invoiced |
| All contact goes through the masked number and the thread | Direct numbers never shown; off-thread contact is a flag |
| Photo in, photo out on every job | A job cannot reach done without before and after photos |
| Raise a flag the moment a job stops being what was quoted | One tap in Handy Buddy; pauses the clock |
| Do the next thing that is ready; do not wait to be told | Next job and route always visible; no dispatcher |

## 6. Humans, escalation, exception budget

| Role | Who | Holds | Must not |
| --- | --- | --- | --- |
| Owner | Courtnee | Rules, rates, thresholds, lane criteria, the guarantee, the money | Decide individual jobs |
| Exceptions desk | Ben | What the brain escalates; tags every case with a reason code | Become a step every job passes through |
| Project manager, lane B | Ben or owner now; lead handymen later | One heavy job at a time | Carry rules into lane A |

The brain escalates on a closed list and nothing else. To Ben: scoping stalls; the customer asks
for a human; a quote line below the confidence threshold; an offer round exhausted; a flag on site
or a variation over the limit; a refund or complaint under the owner's threshold. To the owner:
liability, large refunds, a handyman rule-breach pattern, and the weekly review of reason codes.
The rulings also require a human for trust doubt, regulated work, anger or stress, identity,
minors, abuse, legal matters and any-hour emergencies; the closed list includes these. Reason codes
split into designed-out and irreducible; the owner's weekly review reads the first set only.

The exception budget is the health rule of the design: the share of lane S and A jobs that complete
with zero office touches, where a touch is a card Ben opened or changed (a card raised and cleared
automatically does not count). Every escalation is a defect to design out; each resolved case
carries a reason code; the owner turns the most frequent code into a rule. The budget is paired
with complaints per 100 jobs, so fewer touches never means less looking.

## 7. Health metrics

| Metric | What it tells you | Direction |
| --- | --- | --- |
| First contact to quote sent | The headline; the wait the customer feels most | Down |
| Share of lane S and A jobs with zero office touches | Whether the pyramid is regrowing | Up, then stable |
| Escalations per 100 jobs, by reason code | Which rule is missing | Down |
| First-handyman offer acceptance | Whether offers match criteria | Up |
| Quote to booking conversion | Whether quotes land | Up |
| Variations logged before invoiced | Protocol adherence on site | Toward 100% |
| Handyman idle gap between route jobs | Waiting between tasks | Down |
| Complaints and refunds per 100 jobs | The cost of variance; the brake | Flat or down |

## 8. Decisions taken 21 October 2026

| Decision | Choice | Consequence |
| --- | --- | --- |
| Lane S timing | Phase 1, narrow catalogue (about ten SKUs, conservative threshold) | Some soft-hold promises will lapse on a thin pool; Ben books by hand when the clock runs out; the lapse rate gates widening the catalogue |
| Handyman freedom | Keep the envelope: one step either way, outside it held for Ben | Protocol rule 3 is the repository's envelope |
| Offer order, lane A | Provisional price shown before a handyman is named | Needs a ruling superseding 261 and PRD non-negotiable 3, a provisional quote state, pool capacity, a hold with no contractor. The same machinery lane S needs: build it once |
| What counts as a touch | A card Ben opened or changed | Zero-touch share is measurable from day one |
| Bank | Revolut Business | Client built behind `sendPayout` (`packages/money/src/bank/revolut.ts`) |

Risks carried with a named mitigation: Ben as a single point of failure (a named second before
phase 2); rule 5 is not detectable (the economics must make staying inside Handy worth more than
leaving; state the margin split in the sub pitch); contextual pricing looks like surge (base price
per SKU is the headline; context moves dates and discount only); vetting, onboarding and
offboarding are absent (phase 2); a brain outage stops the business (a written degraded mode: Ben
takes threads); phase gates drift (a fortnightly gate review by the owner, remote).

## 9. Where the repository stands

Scoped on 21 Oct 2026 at commit `4032c80`, three passes over the repository. Headline: the
architecture the design asks for is already the repository's architecture, enforced by lint and
database. Lane A is largely built. Lane S cannot exist under two current invariants, the owner
cannot edit rules from the console, and the escalation vocabulary is wide rather than closed.

| Area | Status | Evidence | Gap |
| --- | --- | --- | --- |
| Propose vs commit | Built | `boundaries.config.mjs`; `appendEvent`; `price-writer.ts` | Proposal carries no lane field |
| Scoping gate | Built | `packages/domain/src/gate.ts`, the gate taxonomy | Stall limits are scattered constants |
| Quoting agent, confidence, second pass | Built | `packages/quoting/src/quote-agent.ts`, `handyman_clarify` | Confidence flags a line; it does not route |
| Offer chain | Built | `packages/orchestration/src/offers.ts` | No decline reasons; timeout is a constant |
| Envelope on edits | Built, stricter than first drafted | `quote-edit.ts`, `packages/domain/src/envelope.ts` | Decision: keep |
| Rule 2 server-side | Built 21 Oct | `priceEdit` in `price-writer.ts` | — |
| Customer per-line approval, flex tiers, deposit | Built | `QuoteLines.tsx`, `DateChoice.tsx`, `money/checkout.ts` | Relax 24-hour confirmation stored but never sent |
| Route-aware dates | Built | `suggest-slots.ts`, VROOM | No nightly re-pack; multi-day excluded |
| Photos to reach done; variations before invoice | Built | `completion-gate.ts`; `extra_work` | Over-limit threshold; metric |
| Masked numbers | Partial | `comms/pool-lines.ts` | `masked_sessions` not built; no off-thread detection |
| Exceptions queue, brief, founder week | Built | `DeskExceptions.tsx`, `founder.ts` | No by-reason-code breakdown |
| Escalation closed list | Partial | Five enums, about sixty reasons with `other` | One canonical enum; required `reasonCode` on `exception.resolved` |
| Ben on the happy path | Contradicts | `desk-intake.ts` raises a call task per routine lead (ruling 250) | Phase 2 flips `call.first_enabled`; needs a ruling |
| Lane field | Missing | `jobs.complexity`, `regulated_flags` unread | `jobs.lane` set at scoping |
| Provisional price, pool capacity, hold without contractor | Contradicts | Resolver, `holdSlot`, quote page keyed on one contractor; approver must be a person | Ruling first, then build once for lanes S and A |
| SKU catalogue | Partial | `skus` table priced by the engine | Scope, photos, eligibility, threshold, write route, match step |
| Rules as owner data | Partial | `settings` table | Read-only console; several clocks and limits are constants |
| Lane B gates, staged payments, PM role | Missing | `tasks`, `task_dependencies`, `specialist`, `certificate` kind exist unused | Phase 3 |
| Handy Buddy, site capture, flag, protocol screen | Missing | PRD out of scope | Extend file kinds; `job.flagged`; protocol as agreement clauses |
| Weekly payout | Built 21 Oct | `bank/revolut.ts` | Revolut onboarding is a person's job |
| Metrics | Partial | `ops-metrics.ts` | Zero-touch share, per-100 by reason, idle gap, complaints per 100 |
| Phase 5 scaffolding | Partial | `properties`, landlord and tenant roles | Tenancies, mandates, compliance schedule, subscriptions |

Stack as found, which this design adopts: DBOS Transact in the worker (Temporal rejected), VROOM
sidecar (OR-Tools rejected), own Postgres conversation store with Twilio as transport, handyman
surface as mobile web in `apps/web`.

## 10. Build order

Each item is a bounded task a coding agent takes from a spec table: tests green, journey added and
signed, nothing outside the spec's named files. Shadow mode before any agent behaviour flips live.
Items 4 onward wait for the rulings in section 11.

1. One `ESCALATION_TRIGGER` enum in `packages/contracts`; required `reasonCode` on
   `exception.resolved`; every raise site mapped; `other` removed from the lead agent.
2. Settings write route guarded by `settings.manage`; console editor; promote the hardcoded clocks
   and limits (offer timeout, hold window, refund limit, envelope steps, stall limits) to `settings`.
3. `jobs.lane` set at scoping; offer decline reasons on the offer and its event; the five missing
   metrics in `ops-metrics.ts`.
4. Provisional quote state, hold with no contractor, pool capacity through the one resolver,
   catalogue columns and write route, SKU match with confidence, a system-stamped approval for
   lane S. One spec, one change.
5. `masked_sessions` and off-thread flagging.
6. Handy Buddy: extended job file kinds, site-visit capture feeding the quote agent, one-tap flag,
   protocol screen as `contractor_agreements` clauses.

Done 21 Oct 2026 (pull request `before-production/rule-2-and-revolut-payouts`): rule 2 on the
server, and the Revolut Business payout client.

## 11. Rulings needed before item 4

- Superseding 261 and PRD non-negotiable 3: a customer may see a provisional price before a
  handyman is named; the assigned handyman confirms or adjusts inside the envelope; a catalogue
  item carries the owner's standing approval.
- Superseding 250: Ben's call is offered, not bridged by default; his call task is raised only when
  the customer accepts the offer.
- The touch definition and the designed-out versus irreducible split, as stated above.

## 12. Later phases

Phases are gated on the exception budget, not on dates. 1: lane A with provisional prices, lane S
on a narrow catalogue, known handymen, Ben's call offered, protocol screen, reason codes. 2: Ben's
call opt-in, wider pool, owner edits rules in the console, catalogue grows, vetting and offboarding.
3: lane B with Ben or the owner as project manager, staged payments, compliance gates. 4: lead
handymen as project managers; white-label considered. 5: landlords and tenants: landlord accounts,
properties, tenancies, a per-property mandate (auto-approved SKUs, per-job ceiling, monthly cap,
exclusions), a property-linked tenant channel, a silent-landlord minimum-safe-fix rule written into
the subscription, a compliance calendar (Gas Safety, EICR, alarms) raised by the brain, per-property
reporting, subscription tiered by property count with jobs billed per job at member rates.
