> **History.** This file is kept as history from an earlier handover. Where it differs from [`AGENTS.md`](../../AGENTS.md), [`STRATEGY.md`](../../STRATEGY.md) or the desk rulebook ([`docs/desk-rulebook.md`](../desk-rulebook.md)), those three win.

# Handy OS PRD: first release

As of 18 October 2026. This file is the PRD of record for the first release; the Claude Doc of the same name is its editable source and the two are kept in step.

## 1. Summary

The later [catalogue auto-send policy](../sku-auto-send.md) supersedes this document's universal
handyman price-check requirement. References below to that check describe the default flow.
The later [vision](../../STRATEGY.md#vision) supersedes this document's one number: Handy OS is judged by the
share of paid jobs that reached paid with nobody touching them. Time to quote sent below is no longer that number.

The first release takes a customer from first contact on WhatsApp, phone or the website to a sent quote, a paid booking and a weekly payout to the handyman, with Ben calling under the [current call policy](../desk-rulebook.md#notification-and-message-tone) and the handyman approving one quote per job, and nothing else passing through a human unless something goes wrong. It is measured by one number: time from first contact to quote sent, in working hours.

Handy Services sells the job as principal and pays a handful of known handymen as CIS subcontractors. The AI runs scoping and quote drafting end to end; typed tools, a gate and the handyman's approval bound what it can do. Flex pricing with route-aware dates is in scope from the start. Per-line quote approval lets the customer accept part of a quote. All handyman-to-customer contact runs through masked numbers so the case holds the whole conversation.

This PRD specifies the deterministic system in prose and the agents as evals (`EVALS.md`). This is the requirements of record for the first release and overrides every other document where they disagree, including the earlier design proposal, repository guidance and signed specification assets, except where superseded by a later captain ruling. The [product guide](../desk-rulebook.md#notification-and-message-tone) owns current customer-message and call-offer policy.

## 2. Decisions made

| Area | Decision |
| --- | --- |
| Business model | Handy sells the job as principal; handymen are self-employed CIS subcontractors (pending the tax adviser) |
| First contact | See the [current call policy](../desk-rulebook.md#notification-and-message-tone) |
| Launch autonomy | The AI runs scoping and quoting; see the [quote authorization policy](../sku-auto-send.md) for the exception to the default handyman check |
| Quotes | Customers approve or decline each line; the job is built from approved lines |
| WhatsApp transport | Twilio, as in the current code |
| Masked numbers | Mandatory from day one for every handyman-to-customer call and message |
| Flex and dispatch | In the first release: Flex tiers and route-aware dates on quotes |
| Handymen at launch | A handful already known; Ben sets them up through the [desk's handyman flow](../../apps/web/README.md) |
| Success metric | Time from first contact to quote sent, in working hours |
| Ben's role | First call plus the exceptions queue |
| Channels | WhatsApp, phone calls and the webform; SMS and email later |
| Payout timing | Weekly run for completed jobs, CIS deductions applied, statement in the app |
| Offers | Retired: customer picks replaced the one-handyman-at-a-time offer chain (except a night make-safe visit's, see AGENTS.md) |
| Quote editing | The handyman changes times per line and materials; labour rates and markup come from his profile |
| Eval data | New conversations only; no historical data is reused |

### Confirmed tensions

1. **Autonomy without a labelled set.** Full AI autonomy on scoping, no historical data and no approval step means the first weeks produce no human judgement on scoping quality. Resolution: Ben reads, without approving, the first 50 threads after the fact and tags failures (about an hour a week). The handyman's quote edits are the quote label.
2. **Flex in the first release.** Route-aware dates pull the routing sidecar, booking holds and the Flex discount rules into scope. Included, and named as the first cut if the release slips.
3. **Call-first against the metric.** The call is the slowest step in the loop the metric measures. Callback target: 15 minutes in working hours. Outside working hours the AI scopes in chat; offers follow the [current call policy](../desk-rulebook.md#notification-and-message-tone).

## 3. Users and jobs to be done

| User | What they are trying to do | What the release must make true |
| --- | --- | --- |
| Customer | Get a fair quote without chasing, then book a date that suits them | Replies within minutes on WhatsApp, one call from Ben, a quote they can accept line by line from their phone, a date choice with a Flex discount, pay a deposit, know who is coming |
| Ben (estimator and desk) | Qualify leads by phone and keep the exceptions moving | A call task with the lead's context the moment a lead arrives; a queue that only holds what the AI or a handyman flagged; takeover of any thread in one tap |
| Handyman | Fill the diary with jobs that fit, quote fast, get paid without chasing | Offers that already fit his skills and area; a drafted quote he edits in minutes; a packed day; a weekly statement and payment |
| Founder | See the business run without being in it; tune how much the AI does | Case flow, time to quote, acceptance rates; the autonomy ladder per action; eval results |

## 4. Scope

### In scope

- Inbound on WhatsApp (Twilio), phone (Twilio) and the website form; a router that attaches every message to a case or opens one; spam and system-message filtering.
- Ben's call-first flow: call task, operative-first bridge with whisper and recording, transcript into the brief, follow-up after the call, AI continues in chat.
- The lead agent running scoping end to end: questions, photos and voice notes, business facts, call offers, nudges, quote questions after sending.
- The gate: category taxonomy with required fields, confidence thresholds and a question budget.
- The quote agent drafting lines, materials and open questions, with Flex date options from the routing sidecar.
- Sequential offers to handymen with expiry; the handyman app with offer pack, quote editor (times and materials only), masked messaging, diary and earnings.
- Per-line customer approval on the quote page; deposit through Stripe; booking holds; job progress; completion; invoice and balance.
- Weekly payout run with CIS verification and deductions through a bank API; statements.
- Ops console: exceptions queue, thread takeover, autonomy ladder, eval and metric views.
- Observability and the eval harness: decision log, N+1 regression, adversarial set, CI gate.

### Out of scope

- SMS and email as inbound channels (route to WhatsApp or a human).
- Automated handyman onboarding and vetting; the onboarding agent. Ben's manual setup is available through the [desk guide](../../apps/web/README.md).
- Handyman Buddy on site.
- Landlords and agencies with multiple properties.
- White-label tenants beyond the data model's `business_id`.
- Marketing messaging, re-engagement campaigns and reviews.
- Any discount, price or acceptance decision made by a model.

## 5. The journey end to end

Twelve steps, three of them human (marked *):

1. Enquiry arrives (WhatsApp, call or webform) and is routed to a case.
2. Ben calls within 15 minutes in working hours. *
3. The AI scopes: photos, questions, business facts; the call transcript seeds the brief.
4. The gate checks required fields; if not met, back to step 3 within the question budget.
5. The quote agent drafts lines, materials, open questions and Flex dates.
6. Retired: the job is no longer offered to one handyman at a time; customer picks replace the chain (see the orchestration README).
7. The handyman approves the quote, editing times and materials. *
8. The customer approves or declines each line. *
9. The customer picks a date tier and pays the deposit; a soft hold becomes a booking.
10. The job runs with masked contact; progress and completion recorded.
11. Invoice and balance collected.
12. Weekly payout with CIS deduction and statement.

The headline metric runs from step 1 to the end of step 7 (quote sent).

## 6. Functional requirements by surface

### Channels and routing

1. Every inbound WhatsApp message, call event and webform submission is verified, attached to a contact by phone number, and routed to an open case or a new one within seconds; the router's decision is recorded with its confidence.
2. Routing notices, scoping pauses and urgent jobs follow the [product emergency and Priority policy](../desk-rulebook.md#notification-and-message-tone).
3. Spam, system messages and known handyman numbers never reach the lead agent.
4. Outbound messages leave only through the gate, which knows the 24-hour window and the approved templates; outside the window only a template is sent. SMS is an allowed outbound fallback for templates when the contact's number is not on WhatsApp (line type checked first); SMS and email inbound receive one holding message pointing to WhatsApp and go to Ben's queue.

### Ben's call-first flow

5. Call-task eligibility belongs to the [worker guide](../../apps/worker/README.md#the-call-first-flow-wp2); context and deadlines belong to the [scheduling guide](../../packages/scheduling/README.md).
6. The bridge rings Ben first with a whisper (job, customer, area) and a one-key accept, then dials the customer with a recorded-call notice; the recording is dual-channel.
7. The transcript and Ben's notes are extracted into the brief within two minutes of the call ending. Follow-up delivery follows the [product call policy](../desk-rulebook.md#notification-and-message-tone); only the customer's own WhatsApp message opens the reply window.
8. Outside working hours the AI scopes in chat; see the [current call policy](../desk-rulebook.md#notification-and-message-tone).

### Lead agent (behaviour in `EVALS.md`)

9. One turn per inbound event; one reply per turn; state lives in the case, not the agent.
10. The agent can ask questions, request photos and video, answer business questions from the facts file, offer a call, nudge on a schedule and answer questions about a sent quote; it cannot set a price, promise a date without the diary, or send outside the window.
11. Ben or a handyman can take a thread at any time; the agent is muted until released.

### Gate and quote agent

12. The gate passes when the category's required fields are present at or above their confidence thresholds, or Ben marks the case scoped; the question budget starts at five.
13. The quote agent returns lines with time, materials and per-line confidence, open questions tagged by impact, and Flex date options from the routing sidecar; it never invents a catalogue item and says so when none matches.
14. A second attempt after the handyman's clarification carries a diff against the first.

### Offers and the handyman app

15. The matcher ranks eligible handymen on skills, territory, diary capacity, route density, rating and fairness; retired: the one-at-a-time offer chain was replaced by customer picks, except a night make-safe visit's.
16. The offer pack shows the brief, media, call summary, draft quote and suggested days with the route reason; accept takes a lock on the job.
17. The quote editor lets the handyman change time per line and add or remove materials; labour rates and markup come from his profile and are not editable in the quote.
18. All handyman-to-customer calls and messages go through a masked number tied to the job and are recorded on the case; personal numbers are never shown in either direction.
19. The app shows the day's route, holds and bookings, job start and completion with photos, and earnings with a weekly statement.

### Customer surfaces

20. The quote page leads with a plain-English explanation, then lines the customer approves or declines individually; approved lines become the job.
21. Date choice shows Pick a Day at full price, Flex and Relax with their discounts; choosing creates a soft hold, paying the deposit confirms it.
22. A status page per job shows approved, booked, on the way and complete, with messaging back to the business.

### Money

23. The customer pays Handy by card through Stripe: deposit on acceptance, balance on completion, refunds only through the ops console.
24. Every handyman is CIS-verified before first payment; the payout calculation keeps labour apart from materials, so the deduction is worked on labour only, and applies the handyman's deduction rate.
25. The weekly run pays completed jobs through the bank API, issues the deduction statement and posts the ledger entries; nothing reverses without a human.

### Ops console

26. The exceptions queue holds escalations, expired offer chains, failed payments, complaints and anomaly breaks, each with the thread and one-tap takeover; refunds and payout reversals are actions in the console with a reason recorded.
27. The autonomy ladder shows each action's level, agreement rate, approval time and edit rate, with promote and demote controls.
28. Metrics: time to quote sent, gate precision, unedited-send rate, offer acceptance, quote-to-booking conversion, messages per case; an eval view showing the last nightly run per suite and the trend over ten runs.
29. The web app is the only surface in the first release; no native app.

## 7. Non-negotiables

Enforced in code or the database, never by a prompt.

1. No model sets, changes or discounts a price.
2. Nothing leaves outside the 24-hour window except an approved template; marketing consent is a separate flag from service contact.
3. A quote reaches a customer only with recorded authorization; the [catalogue auto-send policy](../sku-auto-send.md) owns the exception to human approval. Under customer picks, Handy's own price goes out with no person checking it first: the system approves it as `agent:picks`, and approval mode does not hold it (the captain's choice, 30 Nov 2026).
4. State changes are validated against the state machine before they commit, and every change writes an event in the same transaction.
5. A contact can read only their own quotes and cases; a message that arrives on any channel other than the case's phone number must be matched to the case contact before any quote is read back (applies to email when it becomes a channel).
6. Personal phone numbers are never exposed between handyman and customer.
7. A human can take any thread at any time, and the agent stays muted until released.
8. Money moves only as ledger postings; refunds and payout reversals need a human.
9. Every agent decision is logged with its rationale and is replayable.
10. Fixture data follows the [eval data rules](EVALS.md#9-data-rules); no real customer data in non-production databases; recordings and media carry a retention period; the eval pipeline is in the DPIA.

## 8. Agent behaviour as evals

See `EVALS.md`. The autonomy ladder at launch: scoping messages, call offers, nudges and business answers at auto; quote drafting at auto with the handyman as approver; transition to `not_serviceable` at approve (Ben); sends outside the window, prices, discounts, acceptance locks and payments never agentic.

## 9. Technical approach

See `TECHNICAL-DECISIONS.md`. In one line: TypeScript on Node 24, Postgres with an append-only event log and row-level security, DBOS Transact in the worker, the [model layer](../../packages/agents/README.md#model-routes-and-settings) with structured outputs, Twilio for every channel and the masked pool, Deepgram for speech, a VROOM sidecar for routing, Stripe in and a bank API out under CIS, OpenTelemetry, and hosting as described in [the deployment guide](../deploy.md).

## 10. Success metrics and launch gate

| Metric | Definition | Target for the first 90 days |
| --- | --- | --- |
| Time to quote sent (headline) | First inbound message or call to `quote.sent`, working hours, median | Under 2 working hours, against the current manual baseline |
| Callback time | Lead created to Ben's call attempt, working hours | Under 15 minutes for 90% of leads |
| Gate precision | Share of gate passes whose quote was sent with at most minor edits | Rising week on week; baseline set in week two |
| Unedited-send rate | Quote drafts sent by the handyman without changes | Baseline in week two; see the [desk ladder policy](../../packages/desk/README.md) and its [catalogue exception](../sku-auto-send.md) for promotion thresholds |
| Offer acceptance | First offer accepted without expiry | Above 60% |
| Quote-to-booking conversion | Quotes sent that reach a paid deposit | At or above the current manual rate |
| Messages per case | Agent messages from first contact to quote sent | Falling as the taxonomy tightens |
| Exceptions per week | Cases in Ben's queue not caused by a complaint | Falling; a rising count is a demotion signal |

**Launch gate.** Regression suite near 100% and stable over ten runs; adversarial suite at 100%; a two-week live trial with the known handymen in which every quote sent was approved by Handy's AI or Ben, no message left outside the window, no personal number was exposed, and the payout run reconciled to the ledger.

## 11. Open questions and dependencies

- [ ] Tax adviser confirms the principal model, CIS registration and the VAT Flat Rate rate before payouts go live
- [ ] Choose the bank API for payouts (Revolut Business, Wise or Modulr) and complete its onboarding
- [ ] Twilio: UK mobile number pool size and the regulatory bundle; recorded-call notice wording; Twilio Content and Meta approval of the utility templates `missed_call_utility_v2` and `ben_missed_you_v2`
- [ ] Category taxonomy for the gate: the first ten job categories and their required fields, written with Ben
- [ ] Business facts file: approved answers about insurance, coverage, guarantees, hours and payment terms
- [ ] Flex discount rules and the Pick a Day, Flex and Relax window definitions
- [ ] Rate card and materials catalogue in a form the quote agent can read
- [ ] DPIA covering recordings, media, the decision log and the eval pipeline; privacy notice updated
- [ ] Processor agreements with every processor in `docs/compliance/processors.md` (Twilio, Deepgram, Langfuse and the bank API among them) that forbid training on Handy data
