# @handy-os/worker

The only process that consumes the queue and runs clocks, agents and the durable workflows. The
queue's consumer is `src/queue.ts`; `src/handlers.ts` is what it runs for each kind of work; the
desk's queue is `src/desk-queue.ts`; the production process is `src/production.ts`, started under
the telemetry preload (`node --import ./dist/telemetry.js dist/worker.js`).

## Durable workflows (DBOS Transact)

TECHNICAL-DECISIONS.md decisions 2, 3 and 4, in `src/dbos/`:

| Here                | What it is                                                                                                                                                                                                                                                                    |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `runtime.ts`        | `configureDbos`, `launchDbos`, `shutdownDbos`: the `dbos` schema in the existing Postgres through a pool of the worker's own, `applicationVersion` set explicitly, `enablePatching: true`, an executor id per process; `handOverDbos` and DBOS's logger for a stopping worker |
| `case-lifecycle.ts` | `case.lifecycle`: one workflow per case (`workflowID` per job, `reject` reuse policy), each stage move a step through the one stage writer                                                                                                                                    |

Rules and their proofs (`src/dbos/case-lifecycle.test.ts`, on a private real PostgreSQL):

- A workflow survives a worker restart mid-step: the worker that replaces one that died inside a
  step resumes at that step, and the move the first worker already made is not made again (WP0
  done-when).
- A second start for the same case is refused.

Each worker process runs DBOS under an executor id of its own. Its launch takes over every pending
workflow another executor holds: a worker that crashed, or the one stopping during a deploy. A
worker that stops leaves no workflow behind (`src/dbos/hand-over.test.ts`, with the new worker as a
second process): once the runtime's pool has ended, `handOverDbos` queues each workflow it still
holds, so each finishes in the worker running then. DBOS's shutdown notice naming them is therefore
written as a warning on stdout; every other DBOS warning and error stays on stderr
([stopping and redeploying](../../docs/deploy.md#stopping-and-redeploying)).

The workflow version is the stable `DBOS_APPLICATION_VERSION` in `runtime.ts`, independent of the
deploy SHA. Ordinary deploys keep that version and use `enablePatching` for compatible changes;
changing it requires a deliberate reviewed change. The restart test changes the step hook to
represent a replacement build while retaining the same workflow version.

What stays on `queue.jobs` (decision 3): stateless jobs and clocks. A job that fails its type's max
attempts (`queueMaxAttempts` in @handy-os/contracts) is dead and on the console's dead-letter list,
`GET /v1/desk/queue/dead`, proved by `src/queue.test.ts` and `apps/api/src/dead-letters.test.ts`.
Retries that an older worker discarded during a deploy are recovered by `src/lost-retries.ts`
([deploy order](../../docs/deploy.md#a-release)).

Model calls belong inside steps (decision 4).

### The lead agent's nudge schedule (WP3)

`src/dbos/lead-nudges.ts` is `lead.nudges`: after the lead agent sends a message that waits on the
customer, the schedule of the case's state runs as one workflow per case and agent message
(`lead.nudges:<businessId>:<caseFileId>:<fromTurnId>`, `reject` reuse policy; a second start for
the same message returns the schedule already started). Each nudge waits in `DBOS.recv` with a
deadline counted from the message, then from the nudge before, in plain minutes or, when the nudge
is working hours only, in sociable hours, 8 AM to 8 PM UK time every day (`workingHoursDelayMs`, the
desk's `SOCIABLE_HOURS`), so a question asked on a Friday afternoon is reminded on Saturday. Such a
nudge is sent only inside those hours. Past WhatsApp's 24 hours a nudge sends nothing and calls no
model: none of the approved templates reminds a customer of a question truthfully. A stop
(`cancel`, with `reply`, `closed` or `held`) ends the schedule. The nudge, a lead turn with trigger `nudge`, runs in the `due` dependency inside a step.
Production registers it before launching DBOS, with `leadNudgeDue` in `src/lead-agent.ts`
running the desk turn and checking that the customer is still waiting. A conversation erased or
swept by retention since its schedule started gets no nudge: the schedule ends there, and the
redacted record is left as the redaction wrote it (`src/lead-agent.test.ts`).

A post-call follow-up that goes enqueues `lead.nudges.start` too, so it is reminded as a written ask
is. A call opens no WhatsApp window, so a reminder due while the window is shut is the approved
`video_request` template, sent once, without a model call, under the ladder's `nudge` level. To a
mobile WhatsApp has refused, one `call_request` text goes in its place
([rules](../../packages/agents/README.md#the-quote-agent-wp5)). Proved by `src/post-call.test.ts`.

Successful approval of a held agent reply enqueues `lead.nudges.start` in the recovery transaction.
The worker reads the case's current state configuration and starts its nudges from the approved
sent turn. For an approved held nudge, `afterNudge` resumes only the remaining configured nudges,
with the next delay counted from that approved send. Declining starts no schedule. Approved agent
turns also participate in reply cancellation. Proved by
[`lead-ladder.test.ts`](src/lead-ladder.test.ts).

Proved by `src/dbos/lead-nudges.test.ts`, on a private real PostgreSQL: the nudges run in order,
each once; a reply stops the rest; a duplicate start runs once; a worker restart during a wait
resumes it and sends the next nudge exactly once; a stop for an unknown schedule does nothing; and
the sociable-hours count across a weekend and the October clock change.

## Follow-ups to a quote nobody has booked

The founder, 30 Nov 2026: two follow-ups inside WhatsApp's 24 hours, then a day-3 reminder; the
captain, 6 Dec 2026, asked for them on every channel and found some repetitive and annoying, so
they go on every channel and never two on one day. They are `quote.follow_up` jobs on
`queue.jobs`, queued by @handy-os/quoting when a quote link is recorded as sent, by any delivery. When
the desk answers a question from a customer on the job, at once, once a person has answered it or once
their approval sends the reply, they are queued again from that answer
(`LeadDeskDeps.quoteAnswered`); so are they when Ben writes to the customer himself from the desk
(`apps/api`'s desk writing). Any other reply, such as to a thanks, queues nothing, so their message
stops them. A turn the desk runs again by itself after the model failed it is judged as the turn
itself: its reply queues them again only when it answers a question the customer asked. The quoted
stage has no nudge.

| Follow-up | When, in UK time                                                                                                                                                                                                                                                                                                         | Sender and form                                            |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------- |
| First     | 2 hours after the quote or the answer, or 1 hour after their last step on the quote page if that is later (urgent: 1 hour, or 30 minutes after the last step; no rush: 9 AM next day, or where that would miss WhatsApp's window, the latest time between 8 AM and 8 PM still inside it, never before the standard time) | `system.quote_followup`, desk's words or the approved ones |
| Second    | 9 AM the next day, never on the first's day; none when WhatsApp's window would shut before it; none while `quoting.second_follow_up.enabled` is not true                                                                                                                                                                 | `system.quote_followup`, desk's words or the approved ones |
| Day 3     | 10 AM on the third calendar day, counting the day of the quote or answer as the first; skipped if it misses that day                                                                                                                                                                                                     | `system.lead_followup`, `quote_reminder_day3_v1`           |

- The first two go between 8 AM and 8 PM on any day. On WhatsApp they go only while the window has at
  least 30 minutes left, never as a template. A link or answer that went by text or email, at once or
  after WhatsApp refused it, is followed up the same way, with no day-3 reminder. By text the words
  leave off the pointing hand, an emoji that would split them over more texts, and the gate lets them
  go only where the link could (`quoteFollowUpSms` in @handy-os/comms). Nothing goes on WhatsApp to a
  number WhatsApp has refused.
- A customer has at most one follow-up a UK day, across all their quotes: one that would be the
  second that day is dropped, not moved.
- The first one's words follow the quote page: never opened, opened, or stopped at Book or payment.
  The approved words are in `quoteFollowUpWords` (@handy-os/desk); they carry no figure, day or name.
  The desk writes the first and second for the customer (`writeQuoteFollowUp`, @handy-os/agents) from
  their own messages (a customer placed in the standard version of the tailoring test always gets the approved words), on WhatsApp and email; by text, and whenever `quoteFollowUpFault` rejects its
  words or the model fails, the approved words go. `quote.followed_up` records `variant`.
- Day 3 is a marketing template. It sends only once its approved ContentSid is configured in
  `comms.approved_templates`; until then nothing goes. A lapsed price hold stops the first two, not
  the reminder, which promises no price.
- Every check is made as the job runs. Nothing goes once the customer has written since (a message
  intake kept but has not recorded included, waiting for its next try or given up on), paid, said
  stop (to everything or to marketing) or said they are not ready; once the job has closed or a newer
  quote stands; while a change they asked for waits for the handyman; while Ben or the job's handyman
  holds the thread; or over a held message.
- The second follow-up and the day-3 reminder read as marketing (PECR reg 22; HAO-1956, rule A14). The
  second shares the first's sender, so it has a switch of its own, `quoting.second_follow_up.enabled`
  (@handy-os/quoting), off until the business sets it true; the day-3 reminder has its own sender's
  switch. Both also need the refusal of reminders to have been offered: its line reported delivered
  (`reminder.offer_delivered`, read by `reminderOptOutOffered`, @handy-os/identity) before the quote
  went to the channel and address the reminder goes to: the message they are timed from names the
  channel, and the customer's address on that channel is the recipient. For the day-3 reminder alone
  (the second follow-up's words carry no refusal line, HAO-2180), the unticked "Don't send me
  reminders about my quote" box of a web form that made this customer and that address is the other
  offer (`reminderOfferedOnForm`: the form's `enquiry.reminder_choice` names the addresses it offered
  in `offeredTo`, once the enquiry is routed to the job, our acknowledgement of that enquiry
  (`answersEnquiry` on the send's record) reads delivered to that address, and the customer then wrote
  after that delivery receipt, by the channel it was delivered on and from that address (an email
  fallback never qualifies the reserved phone), all in the record's event order, on the reminder's own
  channel and after the address's last change (a number replaced in place keeps its record, but the
  form proved the old one); a form never counts for a customer already on record, whose number anyone
  could have typed, ruling 126). A ticked box on the enquiry the job began from
  (`reminderRefusedOnEnquiry`, read from the job; a tick holds only the quote its enquiry is routed
  to) holds both back (without touching a customer's record), and for a customer the form made it is
  also a marketing-only refusal. The gate puts the line on the desk's first reply to each address and
  on the router's greeting (`reminderOffer`, in `PRODUCTION_DESK_FLAGS`), and refuses a reminder
  (`quoteReminder`, naming its quote version) at an address no offer reached in time, the form's box
  counting for the day-3 reminder's template alone, and sends it by no other channel in WhatsApp's
  place (@handy-os/comms, "The offer to refuse quote reminders"). They stop for any opt-out and for no
  marketing consent where the business asks for it, and `mayStillSend` reads all of it, the switch
  included, again as the message goes. The first follow-up keeps its service treatment: a refusal of
  reminders (a marketing opt-out marked `reminder.refused`) does not stop it, though any other stop
  does. It goes marked `firstQuoteCheckIn`, and the sender registry's `passesReminderRefusal` lets
  only that mark, and the opening invoice's sender, past a refusal at the gate and on a text fallback;
  the sender's other sends, the second follow-up and a landlord's price reminders, are barred by it.
- A reply of "NO REMINDERS" and nothing else, the words the offer asks for, is the refusal
  (`isBareReminderRefusal`, @handy-os/comms): in any case, with at most a full stop or an exclamation
  mark after it, and by email only with no subject or as a reply under one of ours ("Re: ...").
  Communication intake takes it as a sure reading of a refusal with no model asked (HAO-2015). Every
  other message is read like any other. A reading of a refusal (`marketing_only`), sure or unsure,
  records a marketing-only opt-out marked `reminder.refused` (`recordClassifiedOptOut`), with no fixed
  line to confirm it; a stop, an erasure or a no-calls request beside it is read as that instead. It
  stands only on words that name a reminder: on any other words it is asked about once as an unsure
  stop (`withPreferenceEvidence`). The reading is held to a labelled set of its own,
  `tools/v1/reminder-refusal-fixtures.json`, played by
  `pnpm exec tsx tools/v1/communication-eval.ts --live --reminders`: no refusal, stop or no-calls
  request is read as anything that lets the send go, 95% of the messages that ask something and of
  those that ask nothing are read as labelled, and no message that asks nothing is recorded as a stop
  or a wish about calls. `isStandaloneReminderRefusal` (@handy-os/comms) writes nothing; every
  message it takes for a bare refusal is labelled one there.
- A follow-up waits 30 minutes, once, when the customer was on the quote page in the last 30 minutes
  or was sent anything in the last hour. One of the first two more than 12 hours late is dropped; the
  night it waits for the morning does not count.
- At most one of each goes for a quote version, however often they are queued again, and no first
  after the second. Each records `quote.followed_up` with ids and which line went, never the words.
- A quote sent before this was released is followed up only once the desk answers a later question on
  its job.

[`quote-follow-up.ts`](src/quote-follow-up.ts) owns the checks and the send, the times are in
@handy-os/quoting's `follow-up-times.ts`, and [`quote-follow-up.test.ts`](src/quote-follow-up.test.ts)
proves them. What the record holds about the quote (`follow-up-record.ts`) is read the same way by
[Ben's quiet-quote watch](../api/README.md#bens-home-read).

## The case router at the intake (WP1)

`src/case-routing.ts`, called by `src/desk-intake.ts` for each inbound turn the queue hands over
(docs/handover/WORK-PACKAGES.md WP1; PRD.md section 6, requirements 1 to 3; the founder's decision of 18 Nov 2026):

- **Pre-filter.** A number on the business's `router.known_suppliers` list and a system SMS are
  skipped before anything reads them: no model, no conversation, no reply. So is an address with a
  live [spam tag](../../docs/comms-recovery.md#spam-tags). A handyman's and staff's numbers are the
  intake's `not_a_customer`, as before. The communication-preference reader runs before this filter,
  so for a listed or tagged sender it calls no model and records only a stop said in so many words.
- **Not a customer's.** A stranger's message or call read as a supplier's or spam at or above the
  spam floor is tagged and settles `spam_tagged`, with no card. Otherwise a message from someone with
  no open case that the router reads as a supplier's, spam, a handyman's or a job-seeker's settles
  `router_unattached`: nothing is sent, and
  the [stall watch](../../docs/comms-recovery.md#customer-waiting-safety-net) cards it for Ben. A
  wordless photo or video on WhatsApp is not read that way (the
  [agents guide](../../packages/agents/README.md#the-case-router-wp1)).
- **SMS and email.** Answered as WhatsApp is (the founder's decision of 18 Nov 2026): routed, then answered by the desk on
  the channel they came on, or on a live job routed to its handyman. No card and no holding reply.
  The [comms guide](../../packages/comms/README.md) owns outbound-channel policy.
- **Routing.** A WhatsApp, SMS or email burst, or a web form, is read by the case router (@handy-os/agents
  `routeCase`). It reads against the cases the person had open before it arrived. The decision is
  recorded first on the inbound turn, as `router.decided` (agent `router`, the intent, urgency, confidence, attachment and
  escalation as ids and short words). An escalation reaches the desk as `TurnOptions.escalation`.

`PRODUCTION_DESK_FLAGS` in `src/desk-worker.ts` enables `caseRouter` and
`leadAgent` on `workDeskQueue`. `startWorker`, the V1 door and the live messaging runners spread
this shared value. The [agents guide](../../packages/agents/README.md#the-case-router-wp1)
owns the greeting exception that opens no case, scoping continuation, and escalation replies.
Proved by `src/case-routing.test.ts`, which covers the
pre-filter, the desk's reply on SMS and on an email thread, an SMS on a live job routed to its handyman, a complaint by SMS carded for Ben, the decision record, an escalation's
acknowledgement and hold, suppression of repeated acknowledgements, the confidence floor
setting, a failed reading, and a low-confidence follow-up on a case still being scoped. Also by the V1
journeys
[fresh-enquiry-attaches-and-opens-a-case](../../packages/evals/v1/fresh-enquiry-attaches-and-opens-a-case.json),
[urgent-enquiry-to-ben-first](../../packages/evals/v1/urgent-enquiry-to-ben-first.json) and
[web-form-lead](../../packages/evals/v1/web-form-lead.json), played by `src/v1-journeys.test.ts`.

## The call-first flow (WP2)

| Rule                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Where                                                                                | Proved by                                                                                                                                |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| A routine new lead raises Ben's call task when `call.first_enabled` is on; out of hours it is due the next working morning (ruling 266). Escalated leads already have Ben's card, and a landlord writing about a tenant's repair price still being chased, with no other place's postcode, raises no call task: Handy answers from that quote. Task context and deadlines belong to the [scheduling guide](../../packages/scheduling/README.md).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | `src/desk-intake.ts`, `@handy-os/scheduling` `raiseCallTask`                         | `packages/scheduling/src/call-task.test.ts`, the V1 journey `call-first-lead-reaches-chat-scoping`                                       |
| An inbound call is routed by its transcript before it is put on a job (PRD.md requirement 1). The decision is recorded with its confidence, content picks between open cases, and a call nothing places is held for Ben. A new enquiry opens a new case. Only the first reading moves the bridge. What was said on an answered call, escalated or not, is on its case's thread before the next message the desk answers there.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | `src/call-case-routing.ts`, `src/desk-intake.ts`                                     | `src/call-case-routing.test.ts`                                                                                                          |
| Post-call scoping is vetoed only by the handyman who holds that call's job. The brief's facts are stamped on the injected clock.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | `src/post-call.ts`                                                                   | `src/call-case-routing.test.ts`, `src/v1-call-first-lead.test.ts`                                                                        |
| The brief is seeded from the transcript and the follow-up sent within two minutes of `call.ended`: Ben's own words inside the customer's WhatsApp window, else the approved template.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | `src/post-call.ts`                                                                   | the V1 journey `call-first-lead-reaches-chat-scoping` (`src/v1-call-first-lead.test.ts`, recorded Twilio and Deepgram, the door's clock) |
| An answered inbound call that is not clear still gets the generic request that claims no agreement (rulings 158, 173), unless it is not a fit, the router read it as a complaint, a booked or finished job, a sale, handyman or recruitment work, or a person holds the thread. Only a clear call is handed to scoping. One with no transcript (recording off, or none `TRANSCRIPT_WAIT_MS`, 15 minutes, after it ended) gets the generic request with nothing read from the call, while its case is still being scoped, only one case could be the one they rang about and the caller has not written or rung since; a transcript that lands afterwards is read as any other and sends no second message. A call that is merely unclear, an answered call with nothing read from it, or one about a job still being scoped gets the generic request and no fit card; nor does Ben have one once the customer has written since, or a person holds or has followed up the thread. He keeps `call_not_fit` (a line in Activity) for a call that is not a fit, and `call_fit_uncertain` only where the generic request was due and could not be sent. For a generic-request-eligible call without regulated work, evidenced name, postcode and work fill only missing brief facts, unconfirmed, so a customer reply can reuse them before Ben confirms; existing facts stand. | `src/post-call.ts`                                                                   | `src/post-call.test.ts`                                                                                                                  |
| A voicemail gets no second follow-up when this bridge already sent its missed-call message; send idempotency is per call, so a separate call can get its own follow-up. No follow-up goes to a customer who said stop. A UK mobile not on WhatsApp gets the follow-up's approved words by SMS.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | `src/post-call.ts`, `packages/comms/src/gate.ts`                                     | `src/inbound-call-followup.test.ts`, `src/post-call.test.ts`                                                                             |
| The follow-up asks for media only on strict criteria (`videoAskFits`; rulings 154 and 282): Ben asked for a video or photos on the call, or the job is still being scoped, nothing the customer sent shows it, they have not turned it down and no media ask has gone. Otherwise the AI writes the follow-up from the whole transcript and the case (`writePostCallFollowup`): inside the customer's WhatsApp window its own words, with no price, link or media ask; outside it the approved template for the kind of call (`post_call_quote_v1` for a quote, `post_call_general_v1` for any other), sent only once Meta has approved it and the business configured it. When the AI finds nothing to say, or the template is not configured, nothing is sent and nobody gets a card.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | `src/post-call.ts`                                                                   | `src/post-call.test.ts`                                                                                                                  |
| A completed inbound call Ben takes about a live handyman job raises one `call_on_handyman_job` card per bridge, even without recording; words appear only when available. Routing or Ben's selection can move it to the settled job or clear it when no live handyman job applies. Reconciliation preserves Ben's resolution for the same job. A call Ben took is never followed by the router's "Which job is this about?". Only a connected call counts as a person spoken to (ruling 259); ringing, failed and missed calls leave the chat call offer available.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | `src/desk-intake.ts`, `src/call-case-routing.ts`, `packages/comms/src/call-facts.ts` | `src/inbound-call-followup.test.ts`                                                                                                      |

The V1 door plays the [thread takeover contract](../../packages/desk/README.md#thread-takeover)
through the `ben_take_thread` and `ben_release_thread` beats. The journey
[ben-takes-thread-agent-muted-releases](../../packages/evals/v1/ben-takes-thread-agent-muted-releases.json)
is played by `src/v1-journeys.test.ts` (WP9, PRD.md requirement 11).

## Call summaries

`call.summarise` asks the model layer for one or two sentences about a stored call, one small paid
request per call, and keeps them beside the words on the call's turn (`turns.call_summary`), so
retention and erasure remove both. The `turn.call_summarised` event records the model and its cost,
never the words. A provider failure is retried and then lands on the dead-letter list; an answer
that cannot be used is dropped. Either way the call and its transcript read as before. Calls stored
without a summary get one only when someone on the desk opens the transcript. Proved by
`src/call-summary.test.ts`.

## The quote agent lane (WP5)

`draftWithQuoteAgent` (`src/quote-agent-lane.ts`) drafts a scoped job's quote with the quote agent.

- **Who the draft is for.** The draft is for the handyman the job is with, or else the first one the
  matcher would offer it to. The desk's quoting lane (`src/quote-draft.ts`) runs it unless the
  business's `quoting.drafter` is `engine` (the quote agent is the default). Then, or when the agent's run fails, the
  engine drafts as before, except that a gate redraft must produce a replacement version: failure
  holds the turn for Ben and preserves the reopen.
- **Where the tools are answered.** In
  [orchestration](../../packages/orchestration/README.md#a-draft-ben-asks-for), which Ben's own ask on
  the desk shares. Each tool is answered in its own short transaction: Handy's
  price card (the `rate_card` tool), the price list, past approved quotes, the draft that stands, and `suggestSlots` with the
  routing sidecar (`HANDY_VROOM_URL`). The model is called outside every transaction, and
  `draftAgentQuote` writes the result.
- **What a redraft is.** The queue's `quote.redraft` job redrafts a draft a handyman once sent back,
  as a new version that carries a diff against the old one.
- **A restart.** The queue's `quote.restart` job (the desk's `POST /v1/desk/jobs/:jobId/restart-quote`)
  starts again the quote draft of a customer an earlier fault left without a quote (`src/restart-quote.ts`).
  It sends nothing. A draft that is ready is held for Ben's check (`quote_review`, reason `restarted`),
  and his Send is the only way it goes. Where there is no draft to send, Ben's card holds the approved
  `missed_enquiry_revival` message, which goes through the one gate only when he approves the card.
  A job with a quote, an ended job, a customer who opted out and one with a restart card open are skipped.
- **Questions back to the gate.** The lane returns the stored version's open questions and whether
  it awaits answers to the [lead turn](../../packages/agents/README.md#the-quote-agent-wp5).
  Both this lane and `draftScopedQuote` read these from the returned version, including on replay
  and engine fallback; a new model run cannot replace the stored questions. Under the gate, a
  quote-agent version still at `draft` awaits answers when its stored questions reopen the gate.
  `src/quote-agent-journeys.test.ts` and `src/quote-draft.test.ts` cover these replay paths.
- **A crashed desk turn.** Before calling the quote models, the desk's quoting lane reads any
  stored agent draft for the same job and first-draft or source-version redraft attempt. It reuses
  that version and its questions. Lead decisions and gate records flush together before sending;
  a write any of whose keys an earlier attempt committed is skipped whole, so a retry neither
  repeats nor extends that log. The decisions the desk logs before the turn loop (a date change, a
  call offer's answer) are writes of their own and never hide the loop's log that follows them.
  Inbound log keys use the turn id; nudge and scoped triggers keep run-id keys.
  If the case was not saved, the retry runs the lead pass again to rebuild its case effects through
  the existing handled-turn/save boundary. A recorded reply under the turn's lead send key supplies
  the send result without another delivery. `src/desk-turn-retry.test.ts` covers failures before
  and after sending, recovered brief facts, quote reference and reopened gate, and queue settlement.

Proved by `src/quote-agent-journeys.test.ts`, which plays drafts through
this lane, the queue, the price writer and the outbound gate, with a scripted model and recorded
sidecar responses. It also checks that every suggested day was measured by the sidecar. See the
[recording guide](../../deploy/vroom/README.md#recorded-answers-for-the-tests) for the fixtures and
how to re-record them.

## Telemetry

Every desk turn runs under `withTraceAttributes({ businessId, eventId })` (`src/desk-queue.ts`), so
each span of a turn carries the business and the inbound event; a model call's span carries its
token and cache counts (`@handy-os/agents` `models/traced.ts`). Export destinations and configuration
are owned by [the telemetry guide](../../packages/telemetry/README.md#destinations).

## Starting after the release's migration

`startWorker` starts nothing that reads the database until the database has every migration the
build carries (`src/migrated.ts`), and answers not ready meanwhile. Why, and what Railway does then,
is in [A release](../../docs/deploy.md#a-release). Proved by `src/migrated.test.ts`.

## The prompt cache

`startWorker` warms the stable prompts once (`@handy-os/agents` `models/prewarm.ts`, decision 8),
off the critical path. Warming is best effort; cache reuse depends on a matching prefix and the
provider's cache eligibility. [Pre-warm tests](../../packages/agents/src/models/prewarm.test.ts)
cover the stable prompt calls and configuration gate.

The operator explicitly authorized prompt-cache pre-warm as a production deploy call outside
`beginGuard`; it is not a test or CI call. `beginGuard` remains the spend guard for test and CI
model calls. Pre-warm is off by default. Set `HANDY_PREWARM_PROMPTS=1` with
`NODE_ENV=production` to opt in; tests and CI never run it.

## Running the checks

`pnpm test` runs this package's tests on the embedded Postgres, and the durable workflow test on a
disposable real PostgreSQL database that `@handy-os/db/testing`'s `realPostgres` clones on the run's
one server and drops. No service, credential or network is needed.

The router records one decision and erasable rationale before selecting a case, recording `ask`,
or stopping a non-customer message; a retry reuses it. The which-job question follows the
[case-router guide](../../packages/agents/README.md#the-case-router-wp1). The
[agents guide](../../packages/agents/README.md#the-case-router-wp1) owns ambiguous escalation
replies and joining later messages to an open card without repeating the acknowledgement.
A clarification selects the case for both the
answer and the held message and media. Proved by `src/case-routing.test.ts`.

The V1 scripted router uses the open cases in its emitted input: follow-ups attach, explicit new
work opens a case, and several cases require content or a clarification
(`src/v1-case-routing.test.ts`). Ambiguous-hold retries replay their recorded question or
acknowledgement with one send key for the whole burst, including retries after a send completed
(`src/case-routing.test.ts`).

Scheduled outbound callbacks retain the job of the case that booked them, including their reminder
and confirmed call facts, even if another enquiry changes the conversation’s current job. Proved by
`src/call-first.test.ts` (tap callback followed by a separate fence enquiry).

A missed booked callback is one card on Ben's desk: when "Call back now." is raised for it, because
he could not be rung or missed the ring and its one retry (`benMissed`), the booking's own
`callback_booked` card is closed in the same transaction. A callback that connects closes its
booking, so no reminder follows. Proved by `src/call-first.test.ts`.

A customer who does not answer Ben's call for the callback they booked is texted once and keeps the
booking, and Ben is rung for it once more a minute after that call was placed (`call.follow_up`,
`ringCallbackFollowUp`, desk rulebook C17). The follow-up waits its turn and is superseded as the
first call is; a follow-up the customer misses sends no second text and has no follow-up of its own,
and one Ben misses gets the one retry every call for a booked callback gets. Proved by `src/call-first.test.ts` ("rings Ben
once more a minute after the customer does not answer his call for their booked callback").

Post-call processing uses the shared call-file eligibility check: a handyman on a separate job does
not block the selected enquiry’s transcript from seeding scoping. Proved by
`src/call-first.test.ts` (tap callback beside a scheduled fence job).

Post-call reads keep the call transcript's input boundary and ownership revision through re-entry.
The existing contact-input guard runs before the read and before committing name, facts, hold or
handoff writes. Newer customer input or a subsequent takeover makes the read terminally skipped,
releases its wait and leaves the newer input to its desk turn. Re-entry skips before another model
read. Ben already owning the conversation at the call's boundary remains allowed. Proved by
`src/post-call.test.ts` (clear and uncertain reads interrupted by corrections or takeover).

A call-now gets one attempt (the founder, 19 Nov 2026). The desk answers the customer's "now" with a
holding line that promises no instant call; their phone ringing once the office answers is the
confirmation (its answering is its acceptance, with no whisper and no key). However the office's leg
fails (it rings out, a handset's voicemail answers, the leg is refused or superseded, or the bridge
errors), `callNowFailed` books nothing and tells the customer we could not get to the phone and that
the job carries on in the chat (`CALL_UNCONNECTED_LINE`). There is no retry. Outside the WhatsApp
window it falls back to the approved `ben_missed_you_v3` template, which invites a reply or photos and
asks for no time to ring. Why it failed is recorded on `CaseFile.callOffer` as a `call_now_failed`
event and as a trace span. Ben gets the `call_back_now` card only when nothing could be sent. A
conversation Ben has taken over gets nothing sent.
A missed callback booked before booking stopped is still rung once more after five minutes, then the
customer is told the same, under the same card rule. Both follow-ups use the gate and record the
delivered channel on the case. Delivery follows the
[comms policy](../../packages/comms/README.md#the-call-first-flow-wp2), including the approval
requirement outside the WhatsApp window. Proved by `src/call-first.test.ts` (the unconnected call
branches and emergency advice) and the bench journey `216-call-now-ben-leg`.

Inbound voicemail seeds evidenced customer facts and continues scoping without Ben's fit confirmation;
`src/post-call.test.ts` proves this through the recording callbacks and worker queue.

`src/call-first.test.ts` proves delayed processing preserves the arrival-based deadline defined in
the [scheduling guide](../../packages/scheduling/README.md).

Filtered phone intents stop before scoping, and Ben's explicit selection of a held call takes
precedence over its cached ambiguous routing. `src/call-case-routing.test.ts` proves both.

A call the router escalates is Ben's first, and its card (`held:router_escalation:<turn>`) is raised
only while nobody has it (the founder's instruction of 23 Nov 2026). A reading below the confidence
floor alone raises none: a placed call goes on to the post-call reading, and an unplaced one has the
which-job hold as its one card. A complaint or legal call the office answered raises none, since Ben
heard it. From a voicemail, or a call their handyman took, the card stands until the
office is next connected with the customer for `call.min_talk_seconds` of talk or someone at the
desk writes to them. A reported danger raises no card: it gets the safety line inside the
customer's open chat window (or with the which-job question) and a note for Ben that says whether
the line went, except for a withheld number, whose note holds no words. Proved by
`src/call-case-routing.test.ts` and `packages/desk/src/call-cards.test.ts`.

Ambiguous calls lose their provisional attribution until Ben explicitly selects a job. A returning
customer's new missed-call enquiry raises one arrival-timed callback task where
`call.task_on_new_lead` is on. These WP2 paths are
proved by `src/call-case-routing.test.ts`.

For queued Flex regeneration and inherited-day revalidation, see the
[quoting contract](../../packages/quoting/README.md#the-quote-agents-draft-wp5).

`src/lead-agent.test.ts` proves sparse calendar ranges, replay of each scheduled nudge without another send, and refusal of a nudge when the customer replies during generation.

Working-hours recovery waits again through the same workflow (`src/dbos/lead-nudges.test.ts`). Dispatch and post-generation checks are proved by `src/lead-agent.test.ts`. The [lead-agent guide](../../packages/agents/README.md#the-lead-agent-wp3) owns runaway protection.

The [lead-agent tests](src/lead-agent.test.ts) prove that `this_week`, `next_week` and `two_weeks`
select Europe/London calendar windows before filtering diary capacity (PRD requirement 12).

The lead quote reader selects the latest approved version with confirmed outbound delivery, including
an approved version superseded by a draft. Unsent approvals and drafts supply no customer-facing
figures. The mid-turn replacement regression is covered by [lead-agent tests](src/lead-agent.test.ts).

Each nudge turn retains the original schedule's `fromTurnId` on the case record. A customer reply
cancels that schedule rather than one keyed by the nudge's own outbound turn. The persistence,
cancellation-target and later-delivery regression is in [lead-agent tests](src/lead-agent.test.ts);
[durable workflow tests](src/dbos/lead-nudges.test.ts) prove a stop after the first nudge ends the rest.

Masked participant SMS stays on the case and runs only through its relay; desk intake and unread bursts exclude turns with a job and `masked.relay` work, so they create no SMS holding card or reply. Proved by `src/masked-intake.test.ts` (PRD 18).

## Extra work found on site

`src/found-work.ts` runs `extra.price`: it reads the handyman's video (shrunk first with ffmpeg when
it is too large to send, its sound kept), keeps what was heard and seen, describes any photos, and runs
the quote agent with the job's agreed lines. What the agent drafts, new lines, lines that replace
agreed ones, lines to take off, or its high-impact questions the one time it may ask, goes to
[orchestration](../../packages/orchestration/README.md#extra-work-and-a-handyman-running-late). A video
that cannot be read leaves the find for Ben's clock. Gas work or asbestos ends the run as soon as it is
read, with no price, and Ben is messaged from the job itself. The
queue runs one job at a time, so while a price is still being written the job's own clock asks Ben
at two minutes; the queued `extra.chase` covers a job that never ran. Proved by
`src/found-work.test.ts` and, for the message to Ben, `src/waiting-notice.test.ts`. How long a price
takes against the live model is not measured.

## A change to quoted work re-prices itself

`src/quote-reprice.ts` is the host's side of the desk's re-price (`DeskDeps.reprice`): whether
Handy's own price stands to re-price from, the Feed post's revision when the price changed, and the turn's one receipt on the decision log
(`quote.reprice_unchanged`, `quote.reprice_updated` or `quote.reprice_repricing`), so a retried turn
re-prices nothing twice. A quote a handyman approved while handymen priced is re-priced the same
way while he holds the job. The intake no longer holds a change the desk will re-price
(`reviewHandoff`'s `deskReprices`): it holds one only when the customer's own words ask outright for
a change, a handyman holds the job, or no price of Handy's own stands. Proved end to end by
`tools/conversations/play.test.ts` (golden conversations 217 and 218, and the failed re-price that
is held with the `quote_frozen` card).

A change asked for on a call, before the quote is accepted, is settled the same way
(`src/call-change.ts`): the desk asks once on WhatsApp whether to update the quote, and the yes
re-prices it from the call's words. A tenant who rings about their repair is asked about the quote
for their landlord, never one of their own. It is held with the `quote_frozen` card where it cannot be asked
about: a price that is not Handy's own, a transcript the reader could not read, a customer who no longer wants the job, a WhatsApp window
that is shut, a person holding the thread, or a newer message from the customer. Such a call gets no
video request. Proved by `src/post-call.test.ts` and golden conversation 268.

## The aftercare skill

`src/aftercare.ts` runs every five minutes beside the watch (`production.ts`), as the one Handy agent's aftercare skill (`SKILLS.aftercare`). It has three tools, each recorded as an `agent.decided` event with its reason, each starting at approve (it acts, and Ben reviews the record; at never it stands down):

- `check_in_after_job`: a day after a homeowner's job is done, one friendly WhatsApp message asking whether it went well, only inside her open window (rule B10). Landlords and tenant repairs are left alone, as is a customer with a card open, a complaint passed, a completion the check sent back or a thread held by Ben. It lapses after five days.
- `ask_for_review`: once she has answered that check and the desk's own delivered reply is recorded as answering her, one ask with the business's review link (`aftercare.review_url`, https only; the founder sets it in Settings, Review link), while her answer still holds the window open (B11). With no link set it asks nothing.
- `chase_complaint`: a complaint passed to the handyman who did the job is reminded once, as a second message to the handyman, after one working hour with no reply of his linked to that complaint (sent from the job thread as its answer: a routine message of his, or a linked reply the provider reports failed, leaves the clock running), and given to the complaints seat as a `complaint` card at two working hours (B12, the handyman-first rule), counted on the contact hours.

A claim on finished work that does not say whether the fault has happened is asked about once by the case router, a fixed question sent on its own through the gate. Its gate record names the finished job and the message it answers, so a sent or delivered turn is itself the proof it went, with no second write to lose; only a reply to it, and only while its record names the newest message she had sent when it went, by the place of that message on the event record and never by time (two messages can share one), can confirm the claim. A send no provider ever took (the turn holds no receipt, whatever fallback came after) is tried once more under its own key and the first try's unsent card is closed when the second goes or is in flight; a failure after any provider took the message, an approved email fallback included, stays with the gate's recovery card and is never sent again; one still in flight is left to settle and settles nothing as asked; and a hold or opt-out leaves no answer waiting. It sends nothing outside the window, and promises no visit, refund, day or price. A return visit, a damage claim and a next job suggested from the home's record are not built. Proved by `src/aftercare.test.ts` and the seven signed journeys played by `src/aftercare-journeys.test.ts`.

## The outreach prep skill

`src/outreach.ts` runs every fifteen minutes beside the aftercare skill (`production.ts`), as the one Handy agent's outreach prep skill (`SKILLS.outreach_prep`), and does nothing until the business sets `outreach.enabled` to true (an operator setting). It has four tools, each starting at approve (it acts, Ben reviews the record, and at never it stands down), each an `outreach.*` event under the actor `system:outreach` that the decision record reads as the skill's with its reason (`CLOCK_EFFECTS`):

- `add_prospect`: takes up past customers whose last job ended 180 to 730 days ago, five new a day at most (U1). A partner or a referred friend is named by a person through `POST /v1/outreach/prospects` (`apps/api/src/ops/outreach.ts`).
- `message_prospect`: one fixed email, then one follow-up after five days of quiet, through the one gate as marketing (U2). A refusal for a stop closes the file as `stopped`, any other refusal as `not_contactable`; a prospect has no WhatsApp window, so only email goes. Each message is recorded once as an `outreach.decided` event, `message_approved` when the tool acts and `message_withheld` when it stands at never; `addProspect` records `duplicate_refused` on the party that already holds the address. The record is passive: it changes no card and no send, and nothing earlier is reconstructed.
- `hand_over_call`: a partner or a referral who answered becomes one `held` card of reason `outreach_call_ready` for the outreach seat (U3). A past customer's reply is an ordinary enquiry and raises none.
- `close_prospect`: a job opened (won), seven days after the follow-up (no_reply), stopped, or no address (U4).

Code decides each step (`nextOutreachStep` in `@handy-os/contracts`) and the words are fixed lines. Proved by `src/outreach.test.ts`. Not built: a WhatsApp or SMS first message (it needs an approved template), reading a referral out of a chat, and promoting these tools on Ben's reviews, which the autonomy ladder does for decisions on a case file and a prospect has none.

## The team skill

`src/team.ts` runs hourly beside the outreach skill (`production.ts`), as the one Handy agent's team skill (`SKILLS.team`). It has five tools, each starting at approve, recorded as a decision with its reason, and stopped by setting it to never. It asks for no card: a status and a score are shown on Oversee's Team record and in the 8am brief (`keptTeamRecords` in `@handy-os/orchestration`).

- `keep_paperwork_status`: each working handyman's insurance, Gas Safe card (if he holds one), tax profile and CIS check as one status, clear, expiring (ends within 30 days), missing or lapsed, recorded when it changes (V1).
- `ask_for_paperwork`: insurance or a Gas Safe card that is not clear, in one fixed line, again only after 14 days. CIS and the tax profile are Ben's to verify and are never asked for (V2).
- `score_handyman`: a score out of 100 from his jobs completed in the last 90 days once he has three: the customer's own sign-off, complaints passed to him and failed completion checks (V3).
- `give_feedback`: one fixed line of those counts when a sign-off or complaint has come in since the last one and a week has passed (V4).
- `take_returned_paper` (`src/team-paper.ts`, the `team.paper_returned` job): the photos a handyman sends after an ask, queued as the desk sets his message aside (it answers customers only), at most five for one ask and each read once by the photo model (`team_paper`). An insurance certificate in his name ending later than the day on file, and at most 550 days off, becomes his insured-until day under the capacity lock (V5); both sides of a Gas Safe card go to Ben's existing register check (V6). Anything else changes nothing, and one fixed line answers each message inside his open window, with no template.

The ask and the feedback go as free text inside his open WhatsApp window. Once it has shut they go only as their utility template, `team_paperwork_ask_v1` or `team_feedback_v1` (`TEAM_TEMPLATE_COPY` in `@handy-os/contracts`), which carries the same words and sends once `comms.approved_templates` names it as approved. Until then a handyman whose window is shut is not tried: a refusal would be kept under the day's key, and the line could not go later that day once he writes in.

Code decides each step (`nextPaperworkStep`, `nextQualityStep`, `judgeReturnedPaper` in `@handy-os/contracts`) and the words are fixed lines. A score feeds no matcher and changes no pay; vetting reads the profile as before. Proved by `src/team.test.ts`, `src/team-paper.test.ts` and the signed journeys in `src/team-journeys.test.ts`.
