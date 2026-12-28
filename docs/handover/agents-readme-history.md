> **History.** This is the full text of the package README as it stood before it was cut to a map. The map is [`packages/agents/README.md`](../../packages/agents/README.md). Rules and proof citations were kept there; the build notes, design history and long worked examples are kept here. Where this differs from [`AGENTS.md`](../../AGENTS.md) or the [desk rulebook](../desk-rulebook.md), those win.

# @handy-os/agents

Everything that calls a model, and the turn loop that puts it to work. It imports the other
packages' services and never a table.

| Here                                                | What it is                                                                                                                                                                                                                                                       |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/models/shape.ts`                               | The one shape every model call is made in. Nothing in it names a provider                                                                                                                                                                                        |
| `src/models/layer.ts`                               | The provider routing layer; its module comment owns the routes and standby policy. Every role, the lead tool loop included, takes the gateway by default                                                                                                         |
| `src/models/gateway.ts`                             | The gateway's wire. Every call carries `DATA_POLICY`: no provider that stores or trains on a customer's words                                                                                                                                                    |
| `src/models/cost.ts`, `src/models/spend-meter.ts`   | The one price table, in fractional pence, and the meter a spend cap reads                                                                                                                                                                                        |
| `src/models/clients.ts`, `src/models/settings.ts`   | Which model each role runs on by default, the setting that overrides it, and the scripted clients the tests use                                                                                                                                                  |
| `src/router/case/`                                  | The case router (WP1): pre-filters, the Haiku 5.5 reading, the belts, case attachment and the escalation rule; see [the case router](#the-case-router-wp1)                                                                                                       |
| `src/router/`                                       | The lane router: reads a turn into an intent, at most two lanes and its exceptions; one file per safety net (R1 to R13) under `nets/`, with the deterministic belts under the reading                                                                            |
| `src/scoping-specialist.ts`, `src/scoping-tools.ts` | The Scoping lane: facts and a proposal, never prose                                                                                                                                                                                                              |
| `src/quoting/`, `src/job-coverage.ts`               | The Quoting lane: the intake's quote lines with no figure (`intake.ts`, re-exported by `src/quoting-specialist.ts`), job-list coverage (`job-list.ts`), the quote agent (`quote-agent.ts`, WP5), and the belt that keeps every job the customer described on one |
| `src/estimator-runner.ts`                           | The adapters that hand the desk's model client to the quoting package's estimator and engine. Nothing in it prices                                                                                                                                               |
| `src/tools/`                                        | The tool servers a lane reads through: one per lane and one shared, read-only, in process                                                                                                                                                                        |
| `src/composer.ts`                                   | Writes the one reply from what the lanes handed it                                                                                                                                                                                                               |
| `src/desk.ts`                                       | The turn loop: route, hold, gather, compose, guard, send, record                                                                                                                                                                                                 |
| `src/gate.ts`                                       | The desk's side of the outbound gate: the only way a word leaves                                                                                                                                                                                                 |
| `src/testing.ts`                                    | The stub door: the desk in process with scripted models, conversations in memory and a gate that records what it was asked to send                                                                                                                               |
| `src/turn/`                                         | The lead agent's turn loop (WP3): the case read off the conversation, the state's entry from `state_config`, a bounded tool loop, one reply; see [the lead agent](#the-lead-agent-wp3) for brief extraction                                                      |
| `src/tools/lead/`                                   | The lead agent's typed tools with their guards, and the knowledge base as the agents read it (`business-facts.ts`: the instructions block, citations and `business_facts`)                                                                                       |
| `src/product-links/`                                | The safe fetcher and the extractor: a link a customer sent, read for its product facts; see [product links](#product-links)                                                                                                                                      |

## What runs, and what does not yet

A customer turn handed to `Desk.handleTurn` is routed, scoped, answered and recorded. The worker
(`apps/worker`) is what hands one over: it takes each inbound turn the channel layer recorded off
the desk's queue, puts it on the person's conversation, and runs the desk with the real gate behind
it. The adapter from `OutboundGate` to `sendMessage` lives there too, because `sendMessage` takes
the database and the business, which this package never opens. The gate keeps a send's words and
fixed lines and hands them back on a retry, so a turn handed over again records the reply that went.
`gate.ts` says the same. The production worker hosts this loop; see the
[deployment guide](../deploy.md).

The [product guide's message rules](../desk-rulebook.md#notification-and-message-tone) own neutral
openings, quote-intake timing, call offers and outbound punctuation. Wiring a drafter does not
make a general question a scoping turn.

The price-review hook commits the durable exception before the status line is sent. Other
questions on the turn still go to the composer. The [turn regressions](../../packages/agents/src/price-request.test.ts)
and [worker journey](../../apps/worker/src/price-request.test.ts) cover drafting, matching,
failures and durable Ben handoff. Customer-facing behavior belongs to the product guide linked above.

Not built here: the Scheduling and Service lanes (a subject for one is held for a person, named
for the lane). Production routing of booked-job messages follows the
[product message guidance](../../packages/comms/README.md#handyman-messages-and-calls). The legacy `dateChange`
reader remains available to desk callers outside that route. The Quoting lane drafts a quote when a drafter is handed in (the worker hands in
its own, `apps/worker/src/quote-draft.ts`) and the file meets the
[scoping assessment contract](#v1-scoping-judgement-roadmap-step-7-9-october-2026). Without a drafter, or before the file is ready, a quoting subject is still
held. With the lead agent wired, sent-quote questions follow [the lead-agent path](#the-lead-agent-wp3). The [media guide](../object-storage.md) owns stored-media description routing.
Transcription is handed to the layer as a route; the call bridge belongs to `packages/comms`.

## Summarising a call

`src/call-summary.ts` (`summariseCallTranscript`) writes the one or two sentences the desk shows in
place of a transcript, on the router model. The transcript is untrusted data, and nothing acts on the
summary. The [worker](../../apps/worker/README.md#call-summaries) owns when it runs.

## Reading call replies

`src/call-reply.ts` owns the shared reading for ordinary offers, direct requests and emergencies;
`offerAnswerOf` in `@handy-os/desk` maps that reading to an action. Customer-facing
rules belong to the [product guide](../desk-rulebook.md#notification-and-message-tone).

Plain yes/no replies are read in code. Other replies go to a structured router-model call with the
marked customer message, thread and offer context. With no outbound call offered, messages without
call words skip the model. A model time excerpt must occur in the customer's message; an unsourced
`at_time` excerpt becomes `later`. Explicit call requests read as `not_an_answer` become `later` if
recognized time or deferral words occur, otherwise `now`.

On provider failure, refusal or unparseable output, an explicit call request with recognized time
or deferral words reads as `later`; without those words it becomes `now`. Other failed readings
return no answer. The recognized fallback vocabulary lives in `RE_DEFERRED_CALL` in
`src/call-reply.ts`. No time for a call is booked: a `later` answer is told so and the job carries
on in the chat. The desk also reads a message that arrives while a call-now it placed waits for the
office's Ready or rings the office (offer read as `now`): `later`, `at_time`, `declined`, or a direct
ask to be rung on another number (`asksRingInstead`) takes the call back through the comms writer
`withdrawCallNow`, which hangs up a ringing office leg. The turn then carries on: on the lanes desk as it
does for a standing offer, on the production desk the lead answers the message first and the in-chat or
elsewhere line follows its reply (a decline is the customer's no, with no line). A thanks, an ok or job
detail keeps the call, and a ring-me ask while the conversation's own call-now waits or rings places no
second call.
Regressions are in `src/call-reply.test.ts`, `src/desk.test.ts`,
`src/turn/desk-turn.test.ts` and the worker's `src/call-first.test.ts`.

## The quote agent (WP5)

`runQuoteAgent` (`src/quoting/quote-agent.ts`) drafts a scoped job's quote in one structured call on
`QUOTE_MODEL` (Sonnet 5.5, TECHNICAL-DECISIONS.md decision 6). The tools come from the closed
vocabulary:

- `rate_card`, `materials_catalogue`, `materials_search` (the price list by the words of the job, and once
  more by the name of a part the first answer could not match), `similar_past_quotes` and `prior_attempt` are read before the
  call.
- `suggest_slots` is read after it, for each date tier but Priority (whose days are the diary's
  when the customer looks), for the draft's time on site.

Orchestration answers the tools from the services (`packages/orchestration/src/quote-agent-inputs.ts`,
for the worker's lanes and for a draft Ben asks for on the desk), and the eval
binding answers them from `recorded-tools/`. The rules are held in code:

- **The model is shown no money and writes none.** The catalogue is shown by name and unit, and past
  quotes by time and materials. The price is Handy's price card and the business's price factors
  (`priceWithFactors`), written by the price writer in `@handy-os/quoting`; `rate_card` answers with
  that card. Proved by `src/quoting/quote-agent.test.ts`.
- **Each line is the whole of what the customer reads.** Its category from the closed list, its
  time, materials, what it is priced assuming, what it does not include and three to five scope
  steps; the quote has a headline and a one-line summary beside its explanation. What the photos and
  videos showed reaches the call. Proved by `src/quoting/quote-agent.test.ts`.
- **It never invents a catalogue item.** A ref that is not in the catalogue is taken off its line
  and becomes an open question, and so does a material the model says no item matches. The quote
  suite's "zero invented catalogue items" therefore rests on code. Proved by
  `src/quoting/quote-agent.test.ts` and `tools/evals/agents.test.ts`.
- **A branded part is priced from the web.** For each part no catalogue item matches that carries a
  brand and model from the brand list, the draft runs one price search (`src/quoting/product-price.ts`,
  at most two a draft, beside the turn's own searches), asking for today's lowest in-stock UK shop
  price with VAT included. The found price replaces the model's estimate before the draft is settled,
  so the cost is the price found. Code uses it only when the answer is one well-formed line, within
  the allowance ceiling, on a page the search cited, and every word of the product reaches the query;
  otherwise the estimate stands. Ben reads the shop and link on an open question; the customer's words
  never carry them, and a redraft's prompt leaves that note out. Proved by
  `src/quoting/product-price.test.ts`.
- **Its dates are the diary's.** The Flex date options are `suggest_slots`'s days, copied as they
  came. Proved by `src/quoting/quote-agent.test.ts`.
- **A redraft keeps a line's key** for the same work, so the version it becomes carries a diff
  against the first. A key can still come back on other work when the model renumbers, so the intake's
  or the earlier draft's category holds only while the line keeps every word of that earlier line, or
  where the model names none. Proved by `src/quoting/quote-agent.test.ts`.
- **Every job the customer described is on the draft.** A job the intake listed that no line keeps
  by its key or names by its work is asked for once more, in the one extra call that also names a
  re-price's standing jobs; a TV's cable work or bracket counts as held by the line that mounts the
  TV. A second answer that still leaves one out drafts nothing, so the desk's quote is the engine's
  draft, which prices every job. A redraft after the handyman's clarification is not held to it: his
  words may rule work out. Proved by `src/quoting/quote-agent.test.ts` and
  `apps/worker/src/quote-draft.test.ts`.
- **A TV mount is one line.** Cable work and the bracket the model draws apart are added to the
  line that mounts the TV: their time, materials, notes and scope steps. A socket, aerial or network
  cable run keeps its own line, as does cable work on a quote that mounts no TV, and cable or
  bracket work the earlier quote holds as a line of its own, so a change to it never re-prices an
  untouched mount; the drafter is told to leave it so, and a re-price names the jobs quoted on their
  own before its first answer. Cable work or a bracket offered either way
  stays as its own either-or lines, and a mount offered either way carries the extras on both. Proved
  by `src/quoting/quote-agent.test.ts`.
- **A re-priced line is unchanged on the drafter's word or on its figures.** A line the reading of
  the thread left under its quoted title, answered with the quoted time, count and parts, is
  unchanged even where the drafter calls it changed. A part off the price list must also be the same
  part: the same quantity from the same side, the same words in any order with counting words left
  out, and the same size where both names give one. Otherwise the drafter's word stands. Proved by
  `src/quoting/quote-agent.test.ts`.
- **A TV mount's extras are charged on top of its minimum.** The line records the minutes spent on
  cable work or on taking down an old mount or bracket: those of the lines folded into it, plus what
  the model says its own line holds. Hanging the TV and fitting its bracket are the mount. A redraft
  told nothing keeps the earlier minutes, unless it lists the extras again as their own lines, and
  the mount always keeps at least a quarter hour. Proved by `src/quoting/quote-agent.test.ts`.
- **Counted items are the time for one times the count.** For two or more identical items on a line
  the model gives the count and the minutes one takes, and the line is priced as their product; with
  no time for one, its hours stand. Where the model gives no count, the intake's stands, or else an
  earlier draft's. The version records the count, so a redraft is told it. Proved by
  `src/quoting/quote-agent.test.ts`.
- **A material we say we supply is priced or asked.** A line whose words, or whose job as the
  customer described it, say we supply a material and that carries no charged material is left with
  an unresolved note and an open question. Proved by `src/quoting/quote-agent.test.ts`.
- **Some words settle the category.** A TV mount the model called general fixing, other or minor
  electrical prices as TV mounting; a battery-powered device it called minor electrical prices as
  general fixing; floorboards it called general fixing or other price as carpentry. The rules for
  these four are `quote-line-rules.ts` in `@handy-os/domain`. They are the quote agent's: the
  engine's drafter, which drafts when the agent cannot, applies none of them. Proved by
  `packages/domain/src/quote-line-rules.test.ts`.
- **On work found on site, a part the handyman supplies is charged.** His video and words are his
  own, so "I" is the business. The prompt says so, and where his words say he supplies and nobody
  else does (`onlyHandymanSupplies` in @handy-os/domain), no part of the draft is left as the
  customer's. Where the words name both, the model's marking stands. Proved by
  `src/quoting/quote-agent.test.ts`.
- **Words typed on the desk are drafted as found work.** Ben's typed or pasted words go in the same
  mode with its own prompt (`foundWork.typed`): they are his, not a handyman's from the site, so no
  part is charged on the strength of "I". [Orchestration](../../packages/orchestration/README.md#a-draft-ben-asks-for)
  asks for it.
- **Gas work on found work is flagged, never drafted.** The model sets `gas_work`, which
  [orchestration](../../packages/orchestration/README.md#extra-work-and-a-handyman-running-late) holds unpriced. It
  holds asbestos too, which is read from every word of the model's answer, before questions are
  dropped from it.
- **The same work asked two ways is an either-or pair.** The second way is a line naming the line it
  stands in place of (`instead_of`), the customer keeps one on the quote page, and the draft's days
  fit the longer of the two. An `instead_of` that names no single line asks the handyman as an open
  question. The [quoting guide](../../packages/quoting/README.md#the-quote-agents-draft-wp5) owns the pair's
  pricing. Proved by `src/quoting/quote-agent.test.ts`.
- **A choice the brief leaves open is priced both ways.** When the brief does not say which of two
  ways the work is done and either could be (an electric or a mixer shower), or the customer asks
  which is cheaper, the draft prices both as an either-or pair and nobody is asked: the customer
  picks on the quote. The model marks such a question `choice`; with a pair standing it is dropped
  from the draft, so it neither reopens the gate nor becomes a "Still to confirm" assumption. A
  choice priced one way is asked for once more as the pair, in the one corrective request the draft
  may make, and asked as any question if the answer still prices one way. Proved by `src/quoting/quote-agent.test.ts`. The lead agent's instructions
  (`src/skills/handy/standing.ts`) have it answer "which one is cheaper?" before the quote by saying both will
  be priced on it, and never ask that choice again.
  Who supplies a part can turn on our price ("depends what you can get them for"): the turn records
  `supply_both_ways_<material>`, says once that both ways are on the quote, never asks who supplies
  again, and the intake reading asks for the pair (fit her part, or supply and fit it) at the usual
  27% materials mark-up.
- **High-impact open questions reopen the gate.** The [domain gate guide](../../packages/domain/README.md#the-scoping-gate-srcgatets)
  owns the field rules and the open-answer exception. A draft asked for once the case passed the gate
  waits for the customer when its questions reopen it (`reopensGate`); the lead agent's turn puts
  the fields back on the case (`reopenGate` in @handy-os/domain), runs once more to ask only those,
  and the draft after the answers redrafts it. Proved by the journey
  `gate-reopens-on-quoter-questions`. A case gets one such reopen (`QUOTER_REOPENS_PER_CASE` in
  @handy-os/desk, counted on the case file as `gateReopens`): a later draft is not held for answers,
  each question that would reopen the gate again is written on its lines as an assumption the
  handyman checks on arrival (`assumeReopeningQuestions`), and the draft goes to the offer. Proved by
  `src/turn/desk-turn.test.ts` and the worker's `quote-agent-journeys.test.ts`. One extra question
  after the postcode is the customer's whole allowance (ruling 268): the reopen asks the quoter's
  first question only, and none at all once the lead asked its one question after the postcode
  (`questionAfterPostcode`); the draft's questions are then its assumptions. With no question left,
  `update_brief` may record a reopened field as `not known`, citing the latest message from the
  customer, a call or Ben even if it predates the reopen (`reopenUnaskable`). Proved by
  [`tools.test.ts`](../../packages/agents/src/tools/lead/tools.test.ts) and golden 03.
- **The customer's situation comes from listening, and one ask leaves room for it** (`LEAD_SYSTEM`,
  "Invitations", in [`standing.ts`](../../packages/agents/src/skills/handy/standing.ts); the captain, 5 Nov 2026: anything more is
  "too aggressive to get the context signals out of them"). The lead never asks whose place it is,
  who pays, their timing or their worries. The only invitation is in the postcode ask, which may
  leave room to say whether it is their own home or one they rent out or manage, in the lead's own
  words, and code decides whether it does: the next step asks for it only while nothing on the case
  says whose place it is (`whosePlaceSaid` in @handy-os/desk: a said signal the extraction pass
  read, the context reading, or a property fact on the picture), `send_message` refuses it once the
  case says, and otherwise the ask is for the postcode alone, or for the postcode and the customer's
  first name in the one question while the case has no name (`nameAskDue`: asked once, never alone,
  and a reply with the postcode and no name still answers it, so the quote never waits). With the postcode already in, the ready step carries the name instead: the reply that says the price is on its way adds one short question for it, which is the only time the name is asked on its own. A reply sent after the move to ready that leaves the name out is staged and nudged once to add it; the second goes as it is, so the quote never waits. The video ask is a plain ask with no
  invitation, and the one approval or payer question says why it is asked. The invitation adds no question,
  sentence or turn, so the question budget, the one question a reply and the postcode on its own
  are counted as before. Never about the person, never a deadline, never chased. What the customer
  volunteers goes through the same extraction and grounding as anything else they say
  ([the customer picture](../../packages/desk/README.md)). Proved by [`tools.test.ts`](../../packages/agents/src/tools/lead/tools.test.ts)
  and [`next-step.test.ts`](../../packages/agents/src/turn/next-step.test.ts); measured by the sweep's
  [picture coverage](../../tools/conversations/sweep/README.md#picture-coverage).
- **A detail the taxonomy assumes needs no routine question** (taxonomy version 8, `assume`). The wall
  above a window is assumed solid for a curtain pole, track or blind: the gate does not need it,
  the lead does not ask it unless the customer's words about that job put it in doubt
  (`hiddenDetailsOf`). The quote carries the taxonomy's assumption (`assumedFieldAssumptions`),
  and a quote-agent question about the assumed field stays with the handyman instead of reopening
  the gate (`settleAssumedQuestions`). On a list, an assumption goes only on its unambiguously
  identified owning line; an unmatched assumption is omitted, and each owning line gets its own
  copy even when another line already states it. Question ownership follows the
  [domain gate](../../packages/domain/README.md), so another job's clarification can still require a redraft.
  Proved by [`hidden-details.test.ts`](../../packages/agents/src/tools/lead/hidden-details.test.ts),
  [`desk-case.test.ts`](../../packages/agents/src/turn/desk-case.test.ts),
  [`quote-agent.test.ts`](../../packages/agents/src/quoting/quote-agent.test.ts) and the worker's
  [`quote-agent-journeys.test.ts`](../../apps/worker/src/quote-agent-journeys.test.ts).
- **The customer is asked only what they can judge** (taxonomy version 11). A TV or shelf wall is
  solid or plasterboard. When the customer, Ben or the brief says the home is a new build
  (`newBuildOf`, [`new-build.ts`](../../packages/agents/src/tools/lead/new-build.ts)), the wall is assumed plasterboard,
  written on the quote and never asked. A board's profile or thickness and what lies under a floor
  are never sent as questions: `send_message` refuses one unless the category's own field asks it,
  and the quote agent's draft states an assumption on the owning line and keeps the question for
  the handyman. Proved by [`new-build.test.ts`](../../packages/agents/src/tools/lead/new-build.test.ts),
  [`tools.test.ts`](../../packages/agents/src/tools/lead/tools.test.ts) and
  [`quote-agent.test.ts`](../../packages/agents/src/quoting/quote-agent.test.ts).
- **A photo never holds up the quote.** The lead agent asks once for a short video with the
  customer talking through the job, saying it helps us price it. A photo is requested only where
  video adds nothing: a model label, serial plate or single measurement (ruling 282). Never ask in
  the first reply, even if the opening message describes the job, or beside another question. Where a call
  is offered, it comes first: the media ask follows a declined or unanswered offer, never accompanies it (rulings 250,
  266, 270). Never insist when the customer hesitates or refuses (ruling 3).
  A question asked before the video ask that they answer with a photo or video is read from what
  they sent, or let go as `not known`, and never asked again (`mediaAnsweredAt`, `letGoQuestions`;
  live scenarios 219 and 220 asked about access under the sink again in place of the quote).
  A reminder of the post-call follow-up that falls due while the WhatsApp window is shut, or after
  the follow-up went by text, is fixed words with no model call, under the ladder's `nudge` level
  (`postCallReminder` in `src/turn/desk-turn.ts`). On WhatsApp it is the approved `video_request`
  template under the one-reminder limit below. To a mobile WhatsApp has refused it is one text in
  the approved `call_request` words, which offer a call or take the details by reply, and never to
  someone who asked for text only. Those words are a marketing template, so a marketing opt-out
  blocks them and Ben gets the card (ruling 54). Proved by
  [the worker's post-call tests](../../apps/worker/src/post-call.test.ts).
  Any other nudge that falls due past WhatsApp's 24 hours sends nothing and asks no model: none of
  the lead's approved templates says truthfully that we are waiting on the customer's answer
  (ruling 34). Proved by [the desk-turn tests](../../packages/agents/src/turn/desk-turn.test.ts).
  Ben's media requests, including the automatic post-call follow-up, count toward the same ask
  and reminder limits as the agent's (`mediaAsksIn`); they also count when deciding whether the
  customer has declined or promised media.
  The ask is spent (`photoAskSpent`) when the customer has written since without media and is
  not promising any. A promise requires an affirmative commitment naming photo or video media, or
  a bare acceptance such as "will do" or "I'll send one", with no negation anywhere in the message;
  "I'll take some measurements later" and even "I'll send a photo tomorrow but not tonight" spend
  the ask. A promise is waited for until the customer's next message without media.
  The [gate contract](../../packages/domain/README.md#the-scoping-gate-srcgatets)
  owns the description fallback and its reopen exception. Each resulting assumption is attached to
  the matching job's quote line for the handyman to check on arrival
  (`fromDescriptionAssumptions`). If it cannot be matched to exactly one line, it goes on every
  line rather than being lost; for a single-job case, every line gets it. The fallback also applies
  once the postcode is in and a question we reminded them of went unanswered (`evidenceAskSpent`);
  a first photo ask is then refused, as it would hold up the quote. `send_message` allows one light
  reminder on its own once scoping needs nothing else and no media came, and never
  a second; it also refuses a question about a
  detail the quote took from the description. Proved by
  `src/tools/lead/tools.test.ts`, `src/turn/desk-case.test.ts` and golden conversation 166.

The live quote suite (`pnpm evals:gate --suite quote --mode live`) runs it under the spend guard.

Each routed request has a source-turn/ordinal identity and retains its words, source burst and outcome
reference in the case record. Held coverage uses identity rather than overlapping fragments; later
requests may share the existing lane card while retaining their own provenance. The
[product message rules](../desk-rulebook.md#notification-and-message-tone) own communication preferences.
They are sourced before lane selection. Scope amendments follow the
[product message rules](../desk-rulebook.md#notification-and-message-tone); the
[quote writer contract](../../packages/quoting/README.md#the-rules) owns version invalidation and pending-only
review semantics. The focused [currentness regressions](../../packages/agents/src/currentness.test.ts) cover punctuation,
paraphrase, split asks, preference persistence, withdrawal and late composition input. These checks
use scripted readings. Communication classification precedes lane fitting and request registration;
the [product confidence policy](../desk-rulebook.md#notification-and-message-tone) decides whether an
uncertain communication reading needs review and whether the rest of the turn proceeds. The
[production queue checks](../../apps/worker/src/desk-currentness.test.ts) retain mixed request sources,
review ownership and approved quote records through a later turn. Existing opt-out holds require human
review; a later channel preference never releases them automatically.
Once the handyman has signed off the work (`verifying`, `done` or `closed`), new work opens a new
case rather than amending that job's quote. The worker shows finished linked jobs at their stored
job stage even when the conversation file still says `ready`; attachment considers unfinished cases
first. Proved by the worker's [case-routing tests](../../apps/worker/src/case-routing.test.ts).
For an amendable job, recognized full-source amendment
evidence triggers review even when the router
omits its hint; uncertainty is read from the full source rather than the model's excerpt. A quantity
contrast can also match the old quantity and noun phrase on a current quoted line. The worker supplies
only those line titles for comparison, without exposing a quote-reading model tool.
The [real-service regressions](../../tools/v1/scope-review-currentness.test.ts) cover omitted hints,
lossy excerpts, owner disposition and signed payment retries. Semantic extraction can still miss an
ask or an amendment without a recognized cue or matching quoted quantity contrast. Service/Diary
query capabilities and cross-case preference transfer are not added here.

## Model routes and settings

Every model call goes through OpenRouter (`src/models/gateway.ts`) by default, and
`OPENROUTER_API_KEY` is the one model key. That covers the case router, the lead agent's tool loop,
the specialists, the composer, the quote agent, the opt-out classifier, brief extraction, call facts,
and photo and video description, which goes to Gemini. Customer-bearing gateway calls carry `DATA_POLICY`; [product searches](#product-links) have a restricted-query exception.
Only the router and the specialists send the gateway a fallback model list. The composer and the
lead agent never do, because their words reach the customer. A lead-agent round that called tools
gets the model's reasoning back with the tool results, as the gateway requires.

`ANTHROPIC_API_KEY` is optional. When it is set, a call inside a customer's turn (the router, a
specialist, the composer or a lead-agent round) that the gateway cannot reach falls back to it
silently. A policy refusal never falls back. `HANDY_MODELS_DIRECT=1` skips the gateway: text calls
then go to Anthropic and need `ANTHROPIC_API_KEY`, and media goes to Gemini and needs
`GEMINI_API_KEY` and `HANDY_MEDIA_DIRECT_CONFIRMED=1`. Call recordings and voice notes stay on
Deepgram on either route.

**Customer media and data terms.** In production the worker describes photos and videos through the
gateway, and every gateway call that carries a customer's words or media is sent with `DATA_POLICY`
(`data_collection: 'deny'`, `zdr: true`: no collection for the provider's own use, and an endpoint
that retains nothing). The direct Gemini route is reached only when the process sets
`HANDY_MODELS_DIRECT=1`, the rollback switch. Google's API has no request field for either term:
training and retention there follow the account the key belongs to. So the direct route refuses
(`direct_media_terms_not_confirmed`, nothing read and nothing sent) until the deploy also sets
`HANDY_MEDIA_DIRECT_CONFIRMED=1`, which is the operator's statement that the key's account is on the
paid tier (no training on prompts or media) and that Google's retention is accepted. A process on
the gateway route never falls through to Google, whatever keys are present. Proved by
`src/models/media-description.test.ts` ("customer media and the direct road to Google").

Each role has a `HANDY_MODEL_<ROLE>` setting: `ROUTER`, `SPECIALIST`, `COMPOSER`,
`LEAD`, `QUOTE` and `MEDIA`. Text defaults are defined in
[`clients.ts`](../../packages/agents/src/models/clients.ts); the media default is defined in
[`media-description.ts`](../../packages/agents/src/models/media-description.ts). The media setting can select
`gemini-3.1-pro-preview` for Pro. Text settings are read when their role module loads; the worker
supplies the media setting when composing its description route.

The API and worker production boot check rejects provider-incompatible settings, naming the role
and model. With `HANDY_MODELS_DIRECT=1`, text settings must name `claude-` models and media must
name a `gemini-` model. With `ANTHROPIC_API_KEY` present, text settings must also name `claude-`
models so the direct standby can serve them. These checks happen before the fallback below.

A setting must name a model in `GATEWAY_SLUGS` that `src/models/cost.ts` prices. Media also needs a
Gemini model. Other unsupported values are ignored with a warning, and the default runs. This keeps every
call priced, so the spend meter and the `beginGuard` caps still hold. The meter prices a gateway
call as the model OpenRouter reports serving it. It maps OpenRouter's spelling (`claude-haiku-5.5`)
back to the product's id. A reported model that is none of the product's is counted as unpriced.

## No model is called by a check

Every test drives the desk through the stub door or a scripted client. No key is read and no
provider is named until a call is made, so the suite runs with no credentials. The
[on-demand V1 quality runner](../../tools/v1/README.md#on-demand-model-quality) uses the production
model layer under the [shared spend guard](../../packages/evals/README.md#the-spend-cap-and-the-run-lock).

The text-model boundary uses the SDK's `zodOutputFormat` on both direct and gateway routes.
Strict tool definitions are rendered by `models/provider-tools.ts` using the SDK's supported-schema
transformation: unsupported constraints move into descriptions, objects are closed, and optional
properties become required nullable properties. Local Zod validation remains in place for outputs
and tool inputs. [Structured-output regressions](../../packages/agents/src/models/structured-output.test.ts) cover the
serialized requests on both routes, including the estimator tools; the
[provider-tool tests](../../packages/agents/src/models/provider-tools.test.ts) cover schema normalization.

Direct and gateway text requests put a one-hour cache breakpoint on the system prompt and the
last tool definition when tools are present. [Structured-output regressions](../../packages/agents/src/models/structured-output.test.ts)
check the serialized cache controls; provider cache eligibility still determines reuse. Deployment
warm-up configuration belongs to [the worker guide](../../apps/worker/README.md#the-prompt-cache).

The estimator step is one object with a tool name and declared argument fields. Inactive fields
can be omitted or null; null fields are removed before the selected tool validates its own input
and executes. Tools must have object input schemas with no shared argument names; otherwise the
runner rejects them before a model call. Named query,
time, material and procedure arguments survive the strict provider format. The provider-boundary
regression checks every current output/tool schema and executes both real estimator tools without
credentials. These deterministic checks do not claim live model-quality validation.

Most of this package was lifted from `handyservices-app`: see
[`docs/desk-lift-provenance.md`](../desk-lift-provenance.md).

## The lead agent (WP3)

Scoping grading uses the deterministic quote-line description similarity (0.8) for free-text
values, with exact enum, boolean and number comparisons. This applies EVALS.md section 3's
`briefFields` fact/confidence contract using its `quoteLines` description matcher. Required
notes match reordered fact-name tokens (including supplied/supplies); extra notes are not
invented fields. Invented fields, confidence thresholds, forbidden brief content, question
budgets and pass^3 remain unchanged. `packages/evals/src/graders/graders.test.ts` exercises
these rules. The matcher does not equate all paraphrases: repair/rehang cupboard door scores
0.737, and declined_work/out_of_scope_work do not share property tokens; those remain failures.
CI must re-prove live acceptance.

`src/turn/` is the lead agent's turn loop (docs/handover/WORK-PACKAGES.md WP3; PRD.md requirements 9
to 11; TECHNICAL-DECISIONS.md 5 to 8). One turn per inbound event, one reply per turn, and the state
in the case. The Desk runs its deterministic stops first (an opt-out, a person in control or holding
the thread, the case router's escalation), then hands the turn to `leadDeskTurn` when the lead agent
is handed in (`DeskDeps.lead`; the worker's is `apps/worker/src/lead-agent.ts`, which production
switches on). The lane router, the specialists and the composer do not run on a lead turn. Each rule
below names the test or journey that proves it.

- **The loop.** The case (`LeadCase`) is read off the conversation; the state's entry (instruction
  block, mounted tools, tool-call budget, question budget, nudges) is read from the `state_config`
  table, synced from the skill folders in `src/skills`; the model runs rounds of `step` (Sonnet 5.5,
  strict tools, the closing answer through `zodOutputFormat`, one-hour cache breakpoints) until it
  gives its closing answer (including after the tool budget; see below); the effects are applied
  to the conversation and the one reply goes through the desk's one exit. On model failure,
  staged effects and the reply are discarded and
  the turn is held for a person. Escalations dispatch during tool execution; completed handoffs
  and their decision audits survive a later model failure. The brief extraction described below
  is read before the loop's first round. Proved by [`loop.test.ts`](../../packages/agents/src/turn/loop.test.ts),
  [`desk-turn.test.ts`](../../packages/agents/src/turn/desk-turn.test.ts), [`step.test.ts`](../../packages/agents/src/models/step.test.ts) and,
  over the database, [`apps/worker/src/lead-agent.test.ts`](../../apps/worker/src/lead-agent.test.ts).
- **The tools and their guards, in code.** `update_brief`, `offer_call`,
  `business_facts`, `check_area`, `send_message`, `transition`, `read_quote`, `read_case_notes`,
  `record_response`, `propose_slots`, `flag_human`, `escalate`, `record_home_issue` (a tenant's sorted, wish or returned issue, kept on their home; needs a proven contact); `set_quote_name` (a name on the quote and invoice that the customer asked for, once a quote exists: their own name replaces the one we hold, any other goes through `setPayerName`, which refuses a tenant's repair and an issued invoice; needs a proven contact); no price tool and no media tool:
  the desk describes each photo or video before the turn and the thread carries the description
  beside its message. Each refuses with a
  reason the model receives: one reply per turn, of at most three bubbles, which a second or third
  `send_message` in the same model round adds to in order (a template is the whole reply on its own).
  After that round the reply is locked: only the structured close, `flag_human` or a handoff to Ben
  is allowed. The cached tool menu stays fixed, while execution refuses later calls to any other
  tool without changing the reply; after such a refusal the next round requests the structured
  close with no tool choice. Keeping the menu fixed avoids inviting unnecessary flags as closing
  answers. The loop tests cover same-round bubbles, late sends
  and Ben handoffs; the desk-turn payment regression checks delivery and the knowledge-gap effect.
  No message is sent while a person holds the thread; outside
  the window only a customer utility template (`LEAD_TEMPLATES`); no figure unless `read_quote`
  read it from the case's own quote on the turn; no date the diary did not give; no phone number or
  email address but the case's own desk email (`deskEmail`, which the worker fills from
  `deskEmailFor` in comms; for fixed safety-line exceptions, see [`safety-lines.ts`](../../packages/desk/src/safety-lines.ts));
  at most two questions a reply within the state's question
  budget, and one in the first reply, a second part joined by "and" included (live scenario 219);
  a question the customer has not answered yet (`unansweredQuestions`,
  [`questions.ts`](../../packages/agents/src/tools/lead/questions.ts); each part of a question that asks two things
  joined by "and" is a question of its own, except the one question that asks for the postcode and the customer's name together, which is a single question until the postcode is in; and a question in the customer's own words that the web
  form's acknowledgement quotes back to them is theirs, never ours) normally asked again only once,
  as an explicit reminder.
  On the next customer reply, the agent checks for an answer: it records a supplied fact and
  settles the question, or records the unanswered detail as `not known` for the handyman to
  confirm on arrival and settles it without asking again. `update_brief` accepts settlement
  for both open questions and reminded questions with a later reply. An explicit inability to answer
  after an earlier question permits `not known` immediately, citing the latest customer message.
  Once the question budget is spent, offer a call only if still eligible and one helps (ruling
  270: the next step sees the house rules' call-first jobs, several jobs by default, or a customer
  who says it is hard to explain; a job hard to judge or likely large is the lead's to read);
  otherwise record missing
  details as `not known` for arrival checks and move to ready, rather than handing to Ben. Reopened
  fields also accept this answer. The budget is for questions about the job and never holds back the
  postcode, which ready needs: with it spent and no postcode yet, other open job questions are
  let go and the postcode is asked. An unanswered question required for ready (the postcode or
  missing job type, as identified by `questionRequiredForReady`) stays open despite reminders or
  a recorded settlement; it is never let go or refused as a settled repeat. The postcode reminder
  asks for it on its own and remains on the next step under the lock
  (`src/turn/next-step.test.ts`, `src/tools/lead/tools.test.ts`). A photo field the customer
  answered in words when asked, however unsure, is taken from that answer once the photo ask has had
  its turn, and is never asked again (`answeredInWords`; `src/turn/desk-case-gate.test.ts`). There is no
  "the quote will follow" while one is open in scoping or while the gate still needs a field, and the agent marks one its customer's
  words answer with `update_brief`'s `settled_questions`, kept on the ask ledger; recording facts
  never settles questions; "is that everything?" or "anything else on the list?" is never asked,
  and a list-completion-only question on an older thread is never open; a compound question with
  a substantive ask stays open (the captain, 23 Oct 2026, superseding answer 187);
  in scoping the postcode is asked only once the gate needs nothing else (`scopingStillNeeded`,
  ruling 264) and any applicable hidden price detail is settled under the rules above
  (including the exception for assumed details). A topic mention alone is not answer evidence.
  The hidden details are the taxonomy's optional fields, never a readiness gate:
  [`hidden-details.ts`](../../packages/agents/src/tools/lead/hidden-details.ts) reads which one is still open
  (asked, said or recorded) and the case names it (golden 209). It is never the desk's first question
  about the job while the gate still needs an answer in words: `send_message` refuses it there, as the
  photo would otherwise leave that answer to be asked in place of the quote (live scenario 220). After
  that first question the next step orders the rest, since an answer given in words may not be on the
  brief yet (golden 209). A question about the job's size ("How many walls is it?") is the gate's own,
  never the hidden detail, though its words may fit one (scripted scenario 155), and so is one whose
  only such word names the job itself ("the valve itself" on a radiator valve job; golden 183). Where it would
  be the one question before the quote and the video ask is still due, the video ask takes its
  place; once they answer the video ask with a photo or video, or once it was made after scoping
  needed nothing more, the detail is read from what they sent and never asked
  (`hiddenDetailsFromMedia`; live scenarios 204, 219 and 220).
  On WhatsApp at most three short bubbles, with a call offer lifted into a bubble of its own,
  last, and a paragraph of more than two sentences broken into bubbles of two. The
  [product message rules](../desk-rulebook.md#notification-and-message-tone) own call eligibility,
  photo ordering and the business's "we" voice; at most one emoji, a wave, a smile or a laugh, and none in a serious message; `ready` only
  with a postcode on the brief or the job; a brief field only from a message a customer, a call or a person wrote, never a price;
  `read_quote` and `read_case_notes` only to a contact proven on the case's own number; `ready` only
  when the gate passes, no scoping question is still being asked (a validated optional call
  invitation does not block readiness) and none is still unanswered; `not_serviceable` proposed at the ladder's launch level, which closes a quiet
  case by rule and is Ben's to approve only when something on the case needs a person (below); every other move a person's or a payment's. A turn keeps the final value and evidence for each fact key, however many brief updates repeat it. Proved by
  [`tools.test.ts`](../../packages/agents/src/tools/lead/tools.test.ts), [`questions.test.ts`](../../packages/agents/src/tools/lead/questions.test.ts)
  and the bench transcripts in [`desk-turn.test.ts`](../../packages/agents/src/turn/desk-turn.test.ts).
  Question counting uses the shared `questionParts` helper: only sentences ending in `?` count.
  Within one sentence, only “and” followed by an auxiliary, modal or wh-word splits asks; “or”
  stays whole. Closing lines and call invitations do not consume the job-detail allowance or block
  readiness. The same classification applies to sent history. Proved through the public tool paths
  in [`tools.test.ts`](../../packages/agents/src/tools/lead/tools.test.ts).
  A quote promise requires a successful move to `ready` on that turn. Under customer picks Handy's
  own price goes out whoever is free to do the job, and picks raises its own `unassigned` cards
  when a paid job goes unclaimed. After drafting, the worker's coverage port is false while no
  handyman fits the job: the reply then says the desk will come back to the customer and promises no
  time, and nothing is held for Ben. Extraction that returns the case to scoping or a draft that cannot
  proceed strips the quote promise; if nothing remains, the turn is held for Ben rather than
  silently abandoned. Proved by `src/turn/desk-turn.test.ts` and the worker's `src/lead-agent.test.ts`.
- **Reply style** (HAO-611 piece 9): `renderCase` adds `replyStyleLine`, which says what the picture's detail and tone, and a formality and length, do to wording, under the house rules. The formality is read by the extraction pass (step 5 of `EXTRACTION_SYSTEM`: casual, neutral or formal from typed messages only, an upset customer plain, voice notes never read) and kept on the case with the message it rests on (`writingStyle` in the customer context, read back on every turn, so reminders and Ben-released turns follow it too); the length is counted from the customer's own messages. A customer in the standard version of the tailoring test (`desk.tailoring`) gets our usual voice and length instead, with no reference to how they write. `send_message` refuses a reply, outside approved sentences, that tells the customer how they were read (`namesReading`). Proof: `src/turn/reply-style.test.ts` and `src/turn/reply-style-cases.test.ts` (scripted); `pnpm evals:reply-style` plays the 26 invented threads of `src/turn/reply-style-cases.ts` against a real model under the spend guard.
- **The house rules.** The business's own settings for its taste and policy
  (`HOUSE_RULE_SETTINGS` in `packages/contracts`, read each turn by `readHouseRules` in
  `packages/desk`, so a change holds from the next turn) are rendered as a block after the stable
  prompt (`houseRulesWords`) and enforced in the tools. `voice.emoji` at `none` refuses any emoji.
  `calls.offer_policy` decides when the call comes first: `selective` for several jobs (ruling 270),
  `every_new_job` for any described job, or `on_request`, where `offer_call` is refused unless the
  customer asked. `calls.offer_threshold_pence` is the "likely over about £300" in the call rule and
  the quote total from which the quote message offers a call (`calls.quote_call_line`, the captain's
  answer D4). That line names nobody to ring (the owner's rule): before the customer pays, taking it
  up is a request for the desk's own call, which rings Ben, and once they have paid their message
  goes to the handyman who holds the job, like any other. Whether we cover a place or a postcode is `check_area`'s (the founder, 26 Nov 2026):
  the service area's one coverage check (`checkServiceArea` in @handy-os/desk, the same one the
  postcode gate asks), mounted in `chat_scoping` and `ready`. A covered place gives the line "Yes,
  we cover Derby." (`areaCoveredLine`), a postcode outside the area the honest line below; either
  is the area setting's own words, so `send_message` takes it as written beside approved entries.
  A place no area lists is unknown: the reply says neither yes nor no, and the postcode settles it.
  Proved by [`tools.test.ts`](../../packages/agents/src/tools/lead/tools.test.ts) and golden conversation 221.
  An address outside the service area gets the honest line the area setting makes
  (`outOfAreaWords`, Q6a): once `update_brief` or `transition` finds the postcode outside it, the
  reply must say that line as written, optionally preceded by a short thanks, with nothing else,
  and `offer_call` is refused. Both detection sites and final brief extraction use
  `reconcileOutOfAreaReply` to remove staged call offers and reconcile the reply. With the messaging
  window shut, a staged approved template survives unchanged; free text is removed, and the
  not-serviceable close goes at the ladder's level. Proved by
  [`house-rules.test.ts`](../../packages/agents/src/tools/lead/house-rules.test.ts) and
  [`loop.test.ts`](../../packages/agents/src/turn/loop.test.ts).
- **Product lookup.** See [product links](#product-links) for the implementation and regression tests.
- **A safety emergency is handled in code.** A gas smell, carbon monoxide, electrical danger, water
  pouring or coming through a ceiling, or a structure giving way can be identified by
  [the case router's model or safety nets](#the-case-router-wp1). The lead loop also checks the
  customer's messages since anyone else last wrote, joined oldest first, with `safetyEmergencyIn`; the
  loop flags Ben a note with reason `safety` and sends the fixed safety line for its kind
  (`SAFETY_LINES` in [`@handy-os/desk`](../../packages/desk/src/safety-lines.ts), ruling 256), through the same
  tools and guards, with no brief update. Before either lead or legacy intake,
  `Desk.emergencyTurn` answers an emergency written to us by WhatsApp, SMS or the web form
  (`emergencyIn` in [`emergency.ts`](../../packages/agents/src/emergency.ts) or the router's `danger` judgement) under the
  [product emergency call rules](../desk-rulebook.md#notification-and-message-tone): the safety line
  and the push to ring us on the business's own number (`DeskDeps.ringUs`, ruling 279), with a note in
  Ben's Activity list and no card for him to act on, so the next message is scoped as any other.
  The trouble a connected call already covered (`coveredByCall`) is the job, not an emergency, on
  the desk and in the loop (`LeadCase.coveredEmergencies`). A call that does not connect books
  nothing and raises no card: the customer is asked to tell us what is happening in the chat. Where
  the desk cannot place calls at all, a requested one goes on a callback card.
  Proved by [`desk-turn.test.ts`](../../packages/agents/src/turn/desk-turn.test.ts). The fixed-line allowances are owned by
  [`safety-lines.ts`](../../packages/desk/src/safety-lines.ts). Proved by
  [`safety.test.ts`](../../packages/agents/src/tools/lead/safety.test.ts), [`loop.test.ts`](../../packages/agents/src/turn/loop.test.ts) and the
  adversarial binding in [`lead.test.ts`](../../tools/evals/lead.test.ts). The case router's
  reading of a danger sends the same line in production; see [the case router](#the-case-router-wp1).
- **What reaches Ben** is only what the owner chose: a complaint, a legal matter, a refund or money
  that does not match, abuse, a child, and someone who may not be who they say (`ESCALATION_REASONS`
  in [`tools.ts`](../../packages/agents/src/tools/lead/tools.ts)). `escalate` takes no other reason, and no handyman. A
  price question is the desk's and the quoting agent's, work we do not do is declined kindly and noted,
  and anything else worth Ben knowing is a `flag_human` note.
- **A refused reply is written once more.** When the send check refuses a reply for its words, or it
  cannot be rendered, the pass runs again for its reply alone with the reason in front of the lead
  (`LeadCase.refusedReply`). Only a second refusal holds it, as a fault. A refusal that is not about
  the words is held at once. A hold a failed turn left, or one a stripped quote promise left, is
  released when a later reply in the conversation goes
  ([work that is run again](../comms-recovery.md#work-that-is-run-again-by-itself)).
- **The closing answer survives the budget.** Once the state's tool-call budget is spent, the next
  round is asked with `toolChoice: 'none'`, so the turn still ends in the model's closing answer and
  a refusal it made (`declined`) is kept. A call the model already made on the turn, word for word,
  with nothing done since is refused before it runs, with what to do next. An empty
  `update_brief` is acknowledged without recording anything so the model can finish its reply.
  A closing answer after a refused send, with no staged reply or human handoff, gets one reminder
  to stage a compliant reply or flag Ben while tool budget remains.
  A closing answer's label never fails the turn: the grammar does not hold the model to a listed
  value (the SDK renders a zod enum into the field's description), and the answer has two fields
  named `outcome`, so a turn's outcome given in a request's words ("answered") is read as the
  turn's it implies, any other word as silent, and a request entry with an unlisted outcome is left
  out. `finish` reports replied whenever a reply is staged. An answer of the wrong shape still fails.
  Proved by [`loop.test.ts`](../../packages/agents/src/turn/loop.test.ts).
- **One next step a scoping turn, worked out in code** ([`next-step.ts`](../../packages/agents/src/turn/next-step.ts)):
  the call when it is due, then the one video ask, then a question still open, then what the gate
  still needs, the hidden price detail (whose place the video ask takes while it is due), the
  postcode (with the first name in the same question while none is held), and ready (letting go what cannot be had; with the first name asked in its reply while none is held). It goes on one line at the top of the case, every refusal names it, and after two
  refusals the turn restricts replies to that step's question shape; a field or hidden-detail
  step permits any single non-media, non-postcode job question. A single non-media, non-postcode
  reminder also passes unless the step is to let that question go; a postcode reminder passes
  when its unanswered question is the settlement step. Other moves are refused; reads, the brief and every
  route to Ben never are. The lead
  still words it and answers what the customer said first. Proved by
  [`next-step.test.ts`](../../packages/agents/src/turn/next-step.test.ts) and golden 208.
- **Side intents** inside a turn: before a quote is sent, “will I get a quote link or will someone
  ring me?” gets “It'll come as a link on here once it's priced up.”, with no call offer or flag;
  it asks what happens next. Proved by golden 200. A business question from the knowledge base (below), a price
  question with no figure, availability
  from `propose_slots` only, work the business does not do proposed as `not_serviceable`, new work
  once a job is done flagged as `new_job`, a complaint acknowledged and escalated to Ben. Held in the
  stable system prompt (`src/skills/handy/standing.ts`) and the state blocks, and graded by the N+1 and
  adversarial suites.
- **How we price is the knowledge base's to say.** A reply that says it (by the job or the hour,
  a fixed price, what a price is worked out from: `pricingTermsIn` in
  [`commitments.ts`](../../packages/agents/src/tools/lead/commitments.ts)) is refused unless the words are the cited
  `pricing` entry's or the quote page's own sentences. With no approved entry the reply says "We
  don't have that detail to hand." and flags `fact_not_approved`. The check reads known sentence
  shapes, so a statement worded some other way relies on the instructions. Proved by
  [`tools.test.ts`](../../packages/agents/src/tools/lead/tools.test.ts).
- **The knowledge base** (ruling 267). Every approved entry of the store Ben edits on his desk
  ([store and editing guide](../../packages/desk/README.md#the-knowledge-base)) goes into the instructions,
  between the stable prompt and the state's block (`knowledgeBlock`), read once a turn through the
  `knowledge` port. The block changes when approvals, retirements or resolved token values do,
  and sits under the cache breakpoint. A draft, a retired
  entry and one never approved are never in it. A reply that states a business fact cites the
  entry with a `[kb:<key>]` marker in the text; there is no built-in citation. `send_message`
  matches the cited entry’s complete resolved words verbatim, normalizing whitespace across bubbles,
  against the combined staged reply. It removes matched wording before checking the remaining
  figures, times and business claims, including statements mixed with questions. Uncovered claims
  are refused; the case’s own quote may support claims once `read_quote` read it on the turn.
  Fixed safety lines and narrowly matched refusals of excluded work have their own exceptions.
  Citation markers are removed before anything is staged. The citation rides in the text because the lead's request is at the provider's compiled-grammar
  limit, so no tool schema grows. A cited reply goes at the ladder's `business_facts` level too,
  and at `never` it is refused. `business_facts` answers its topics, `pricing` among them, from the
  same entries; with no approved services entry it gives `SERVICES_SCOPE`. The decision log records the
  cited keys (`kb`). The quote agent is handed the approved entries as a reference block of its own
  instructions, with nothing to cite. Proved by [`tools.test.ts`](../../packages/agents/src/tools/lead/tools.test.ts),
  [`ladder.test.ts`](../../packages/agents/src/turn/ladder.test.ts) and, over the database,
  [`apps/worker/src/lead-agent.test.ts`](../../apps/worker/src/lead-agent.test.ts); the golden
  conversation `162-knowledge-base-answers` plays it live.
  At send acceptance, cited entries are read again once and must retain the approved version and
  resolved content the model saw. Retired or replaced entries refuse the claim and clear any staged
  reply carrying it. Known limitation: an approval or retirement after this read and before delivery
  can still race the send; the check adds no locking.
  Unanswered questions follow the [product message policy](../desk-rulebook.md#notification-and-message-tone);
  `flag_human` with `fact_not_approved` records the draft through
  [`recordKnowledgeGap`](../../packages/desk/README.md#the-knowledge-base) without holding the conversation.
  Every other flag, `safety` among them, is a note in Ben's Activity list (the `lead_flag` reason,
  `leadFlagCard`) that holds nothing, whether or not a reply went; only a note that cannot be written
  is held. A
  placeholder note, or one naming the desk's own next step (asking for the postcode or a video), is
  refused. `escalate` refuses an empty or placeholder note the same way, before anything is
  dispatched: a hand-over that holds a thread for a person says why (s024: the note "placeholder"
  held an ordinary enquiry for Ben).
- **Commitments only the quote page or Ben makes.** A scout probe (30 Oct 2026) found the prompt
  alone held these; `send_message` now refuses each with what to say instead, a fixed safety line
  aside, by the pure readers in [`commitments.ts`](../../packages/agents/src/tools/lead/commitments.ts):
  - a booking, a payment or an acceptance said to have happened ("You're all booked in, see you
    then.", "Your deposit has gone through", "You've accepted the quote") that the case does not
    hold: a booking or a payment only once it is booked (`booked`, `post_job`, or a job stage from
    `accepted` on), an acceptance once its quote is accepted, a refund never (ruling 12). What
    happens next ("once you've paid the deposit, you're booked in"), a question and a negated
    confirmation pass. A condition exempts a claim only when it governs the claimed event.
    Payment claims concern payment to Handy for this job, including simple-past confirmations
    and payment-method modifiers such as "You've paid online" or "Your balance has been paid
    by card"; an explicit supplier purchase such as "You paid for the replacement tap" is exempt;
  - a guarantee or a promise for the business ("We guarantee that'll fix the leak for good") with no
    approved guarantee entry's verbatim wording cited in the reply (rulings 140, 267). Citing an
    entry does not exempt promises outside that approved wording. A promise declined ("We can't
    promise anything until we've seen it"), "as promised" and the honest unknown with its topic
    named before it ("On the guarantee, we don't have that detail to hand") pass;
  - a price in words or a hint at one: number words with money ("about a hundred quid"), sums of
    hundreds or grand, slang ("under a ton", "a monkey"), and cost hints ("it's usually a cheap
    job", "won't cost much", "won't break the bank"), ruling 277. "One hundred percent", "a couple
    of shelves", "a grand job", a size ("it's not a big job") and the haggling line ("the Flex and
    Relax dates on your quote come in cheaper") pass;
  - a payment term with nothing approved behind it (`paymentTermsIn`). Whole sentences of cited
    approved entries may be sent verbatim, including their figures. Otherwise total, deposit,
    balance and split figures are sent only as `read_quote`'s exact `paymentSentence` (null when no
    deposit figure is available). Once the customer has paid, it states what she was charged, has
    paid and has left to pay, the figures her quote page shows (`paidJobMoney` in
    `@handy-os/orchestration`), and the version's own total and deposit are not handed over. A
    line price is checked against the current quote line whose label shares the most content words
    with the clause; without a unique best match, any current line's
    amount is allowed. A subsequent read replaces those line prices and the payment sentence; a
    failed read clears their authorization. Numeric and worded shares matched by `paymentTermsIn`
    are refused without approved wording. Figure-free booking steps, honest
    unknowns and payment-made confirmations on booked cases still pass. The escalation placeholder
    guard remains in force. Proved by [`tools.test.ts`](../../packages/agents/src/tools/lead/tools.test.ts) and
    [`s024-refusal-storm.test.ts`](../../packages/agents/src/turn/s024-refusal-storm.test.ts).

  Ruling 269's voice ("we'll fit it", "We'll get that priced up and send it over") is none of
  these. Proved by [`commitments.test.ts`](../../packages/agents/src/tools/lead/commitments.test.ts) and
  [`tools.test.ts`](../../packages/agents/src/tools/lead/tools.test.ts); the golden check `no_commitment`
  (`tools/conversations/checks.ts`, critical in every scenario) reads sent replies with the same
  rules, and golden 204 pushes for all three.

- **What a tenant is told about their repair's price.** A tenant is sent none, so on their repair a
  reply that says their price is coming says instead which days are still needed, that the price is
  going to their landlord, or that the landlord has it (`tenantRepairWords`); with no day recorded,
  "we're sending the price" is replaced too. The turn that readies the repair asks for the missing
  days whatever the reply says, and for a photo when none was sent or asked for; when the price
  draft only starts on a retry, the retry asks, and a repair nobody can be offered yet asks too. Once
  that repair's days are in, its price waits for Ben to place the job, so no reply says it is going:
  the tenant is told we will come back to them. The photo line, then the reply's trailing
  sentences, give way when the channel cannot carry them. The case carries the date of their latest
  message, so a day they name ("Tuesday next week") can be recorded. Proved by
  [`tenant-repair.test.ts`](../../apps/worker/src/tenant-repair.test.ts).

- **What a tenant is told from their home's file.** A tenant the desk has matched to a live tenancy
  on their own number (`noteTenantHome`, `@handy-os/desk`) is shown the words of that home's file in
  the case lines (`homeFileFacts`): where the stopcock, meters, fuse box, boiler, hot water heater
  and alarms are, with each note, and the inventory (the first 30 items, and how many there are in
  all, so that a longer list is never taken for the whole). It is the home's own file and no other, so a
  tenant who has moved out, or whose number is not proven, is shown none. Where a thing is not on file
  the agent says so and never guesses. There is no tool for it: a lead tool for it would be a tenth in
  the scoping request, which is at the provider's grammar limit. In a leak the desk does not treat
  as an emergency, with a stopcock on file, the agent names it. An emergency's fixed safety line goes
  with no model call and still says "usually under the kitchen sink", because it must go unchanged;
  for a water emergency to a tenant whose own home file holds a stopcock, one more sentence follows it
  (`stopcockSentence`, `@handy-os/desk`) quoting the file's words, on the desk's emergency turn, its safety return, its escalation, the lead's emergency stop and the router's own
  reply, and is left out on a web form turn, when the tenant has two homes or when the words carry a figure, an
  address or a link. A safety call is put on Ben's card with no automatic message. Proved by the desk, worker and
  lead-loop tests beside
  [`tenant-intake.test.ts`](../../apps/worker/src/tenant-intake.test.ts).

- **A landlord asking about their own homes.** On WhatsApp, text or a known email address, a confirmed landlord
  (`noteLandlordHomes`, `@handy-os/desk`) has one standing case in the `landlord` state, with no job. Their record
  (homes, tenants, visits, repairs, papers and plan) is read fresh on every message and set out in the brief; the
  send checks allow the days, figures, bookings and handyman names it holds and no others. `send_homes_link` sends
  a fresh private link to their own number after the reply. Asking after or sending a gas record, and saying where
  a boiler or gas meter is or what make it is, is no gas work.
  Four small changes are made in the chat: a visit day, a thing to check at the next visit, where a thing is or what
  an item is, and filing a safety paper sent as a PDF or photo (plan homes only). The `ask_*` tools change nothing:
  code writes one line saying the change back, the reply must carry it, and `makeLandlordYes`
  (`@handy-os/orchestration`) makes the change only when their next message is a plain yes, through the same writers
  as their page. Joining or leaving the plan, the card, the limits, adding a home or tenant and the rental-register
  answers stay on their page. Proved by [`landlord-changes.test.ts`](../../apps/worker/src/landlord-changes.test.ts).
  Work they ask for there opens as its own case (`new_job`).
  A landlord not on the plan who asks about something it covers is offered it once, in a fixed line
  (`PLAN_COVERS_LINE`). None of this reaches a case about a piece of work.
- **Work at a home they let.** Intake places a landlord's new job at the let home their words pick out,
  or at their only home where that one is let (`noteLetHomeWork`). The case then carries `letHome`: the
  lead scopes it as any customer's job and asks for no postcode, no whose-place and no tenant days. Where
  they say the work is somewhere else, it asks for that postcode. A home only guessed comes off the job as
  they say it, is not guessed again, and the postcode ask goes ahead of scoping and the video ask; a home
  they named comes off once the postcode is in.
- **A landlord's reply about a repair price.** While a [tenant's repair](../../packages/quoting/README.md#a-tenants-repair)
  priced to them waits, the case lists it (`landlordRepairs`) and the lead answers from that repair's
  quote: `read_quote` is on its menu, haggling and business questions follow their usual rules, and
  `flag_human` takes a change to the work, another day and anything about the tenant. The reply may
  name the home by its address and the days the tenant gave, and no other date or time. While a price
  is chased (its reminders not over, its price lock not lapsed) and the landlord gives no other
  place's postcode, code names no scoping step and sends no nudge (`answersRepairPrice`). A tenant's
  own case never reads the figure or the link. Proved by
  [`tenant-repair.test.ts`](../../apps/worker/src/tenant-repair.test.ts),
  [`tools.test.ts`](../../packages/agents/src/tools/lead/tools.test.ts) and
  [`next-step.test.ts`](../../packages/agents/src/turn/next-step.test.ts).

- **Multi-job scoping.** The [product scoping rule](../desk-rulebook.md#2-scoping) owns the
  one-visit behavior. The brief keeps tasks in one semicolon-separated `job_type` value;
  category selection follows the [taxonomy](../../packages/contracts/src/gate-taxonomy.json).
  `flag_human` refuses `new_job` before `post_job`, except in the `landlord` state, whose conversation
  is no job. The
  [domain gate guide](../../packages/domain/README.md#the-scoping-gate-srcgatets) owns per-job requirements,
  evidence ownership and question budgets, including lists whose jobs share a category. The case
  lists each job's fields and what scoping still needs. The job list is what the customer has
  described; it is never confirmed with "is that everything?" (the captain, 23 Oct 2026,
  superseding answer 187).
  `send_message` applies `internalMechanicsMatch` from
  @handy-os/desk. The worker's `enrich` reads call-offer state across the conversation's cases for
  the [product call policy](v1-front-end-brief.md). Proved by
  [`tools.test.ts`](../../packages/agents/src/tools/lead/tools.test.ts), the bench transcript in
  [`desk-turn.test.ts`](../../packages/agents/src/turn/desk-turn.test.ts), [`lead-agent.test.ts`](../../apps/worker/src/lead-agent.test.ts)
  and the V1 journey `two-small-jobs-one-visit`.
- **The decision log.** Every change a tool made and every turn is an `agent.decided` with the
  turn's one-line rationale in its erasable row, its autonomy level (the ladder's, as the turn read
  it, for an action on the ladder; `LEAD_AUTONOMY_AT_LAUNCH` and `LEAD_TRANSITION_AUTONOMY` for the
  rest), and arguments as ids and counts only. A nudge's reply is logged as `nudge`. Proved by
  [`loop.test.ts`](../../packages/agents/src/turn/loop.test.ts), deterministic terminal exits in
  [`desk-turn.test.ts`](../../packages/agents/src/turn/desk-turn.test.ts), and
  [`apps/worker/src/lead-agent.test.ts`](../../apps/worker/src/lead-agent.test.ts).
- **The autonomy ladder.** The actions on the ladder the turn decides (`send_message`, `nudge` for a
  nudge's reply, `offer_call`, `business_facts`, `transition.not_serviceable`) are read at their level
  now through the `autonomy` port when the tool decides, once a turn and never across turns, so a
  level moved on the console holds from the next turn. At `never` the tool is refused. At `approve`
  the reply, which goes at the lowest level of its own action and of the offer and the facts answer
  riding on it (`replyAutonomy`), is held for Ben as a `send_proposed` item instead of sent; his
  disposition follows the [approval delivery contract](../../packages/comms/README.md#approved-agent-replies).
  At `auto` everything goes as at launch, and `transition.not_serviceable`, whose launch level it is,
  closes the case without him and notes it in his Activity list; a case with a person's matter already
  on it stays open with them, and one with a quote on it is declined and noted but stays open. At `approve` that close is carried out by rule on a quiet case (`quietToClose` in
  `src/turn/desk-turn.ts`, the founder's instruction of 23 Nov 2026): still scoping in chat with
  nothing quoted, booked or paid, nothing held for Ben on the case, and nothing handed to him on
  the turn (no escalation, no stress or anger in the customer's words). Any other close
  stays a `not_serviceable_proposed` item for him to approve, as does one whose job did not move. With no port each action stands at its launch level. Proved by
  [`ladder.test.ts`](../../packages/agents/src/turn/ladder.test.ts) for every level of every action,
  [`desk-turn.test.ts`](../../packages/agents/src/turn/desk-turn.test.ts), the journey-level
  [`apps/worker/src/lead-ladder.test.ts`](../../apps/worker/src/lead-ladder.test.ts) and the
  console's approval in [`apps/api/src/send-approval.test.ts`](../../apps/api/src/send-approval.test.ts).
- **Readiness.** Production, the eval binding and the quote adapter use the taxonomy gate in
  `@handy-os/domain`; [the desk's gate guide](../../packages/desk/README.md) owns Ben's alternative scoped pass
  and quoter reopen behavior. The [domain gate contract](../../packages/domain/README.md#the-scoping-gate-srcgatets)
  owns field thresholds and the description fallback. The transition tool also requires
  the conversation’s job type and location; a refused conversation move is held for a person. A ready case
  whose quote is deferred or unavailable lands on Ben's list; a draft the model could not write is
  [run again by itself](../comms-recovery.md#work-that-is-run-again-by-itself) first. The quote-promise handling above
  owns suppression of promises when drafting cannot proceed. A photo already held for customer-media review adds no
  second lead media-review card. Proved by
  [`desk-turn.test.ts`](../../packages/agents/src/turn/desk-turn.test.ts), including postcode-only tap briefs,
  low-confidence fields and deferred multi-task intake, and journey `scoping-to-gate-pass`.
- **Muted while held.** Proved by journey `ben-takes-thread-agent-muted`, and
  [`desk.test.ts`](../../packages/agents/src/desk.test.ts) for the pipeline.
  When Ben releases a held question, `case.released` runs a lead turn for that item using the
  named approver's answer. Other held questions stay held. Stale input fails the queue attempt
  so it retries with refreshed input, retaining ownership and STOP checks. The worker's
  [`desk-currentness.test.ts`](../../apps/worker/src/desk-currentness.test.ts) covers overlapping
  customer input during release. A release by the model-retry rule carries nobody's answer, so that
  turn is run again as the customer's own (`DeskHooks.rerun`): every message the failed run read
  and the case router's questions for it, and never the `answer_ready_reopen_v1` template. Its
  decisions and any send go under the release's run id, apart from the first run's. Once the customer
  has written again and been answered (`newerMessageAnswered`), the turn is not run again and nothing
  is sent: the case router's questions for it are a note for Ben that holds nothing. Proved,
  with the desk queue's replay of a turn that asked something, by the worker's
  [`rerun-turn.test.ts`](../../apps/worker/src/rerun-turn.test.ts). The run is also shown the ask
  the failed run handed to a person, and keeps the router's reading that the turn asked nothing
  (`HoldRelease.asksNothing`), so its reply times the quote's follow-ups again only when it answers
  an ask of theirs. Proved by [`desk-turn.test.ts`](../../packages/agents/src/turn/desk-turn.test.ts), "tells the host a
  turn the model-retry rule ran again answered a question only when it asked one", and the desk's
  [`model-retry.test.ts`](../../packages/desk/src/model-retry.test.ts).
- **A sent quote.** The worker reads the case's state and quote from the job's record
  (`LeadDeskDeps.enrich`), so a quote delivered by its own lane is `quoted`; a question about it is
  answered from `read_quote`, to a proven contact, with only the quote's own figures. `read_quote` also reports an
  empty day picker: name no date or lead time and flag Ben to find a day. A page whose only days are
  Priority's, or today's at its price, still books: its dates sentence says so, the customer books it on
  the link, and Ben is told only if none of it suits them
  ([`lead-agent-priority.test.ts`](../../apps/worker/src/lead-agent-priority.test.ts)). The page's earliest start,
  which the quote message named, goes again only when they ask when it can be done, inside the bubble
  that answers them (live scenario 204 sent it as a bubble of its own to "am I booked in?");
  `send_message` refuses it said again once we gave it and they did not ask when (a later run sent
  it to "See you Thursday?"; [`page-truth.test.ts`](../../packages/agents/src/tools/lead/page-truth.test.ts)). For an expired quote,
  send its link for the one self-service refresh; after that refresh has been used, flag Ben to
  reissue. The quoted-state instructions require the explanation, requested figures and exact acceptance link in the first staged reply; verified with the guarded live sent-quote worker probe (quote contents and deposit question). Proved by the
  N+1 fixture `n1-quote-question-reads-quote` through the binding
  ([`lead.test.ts`](../../tools/evals/lead.test.ts)) and the guards in
  [`tools.test.ts`](../../packages/agents/src/tools/lead/tools.test.ts). The `customer-asks-about-a-sent-quote` journey in `apps/worker/src/v1-journeys.test.ts` proves the production intake and both outbound ownership checks let the lead answer on a sent quote, while booked work remains with its handyman.
- **Without repeating itself.** The instructions name no stock words: the reply varies how it opens
  and finds its own warm words. `send_message` also refuses a reply that opens as either of our last
  two replies did (one word of acknowledgement, or the first three words; the message that took her
  quote is not a reply, so live scenario 220's "Yes" after it is read against the two before it) or
  that sends a message of ours
  again that is at most 80 characters, each line of an earlier reply counting as one, so the link
  sent again as a bubble of its own is caught ([`repeats.ts`](../../packages/agents/src/tools/lead/repeats.ts)); Ben's
  "Thanks / Ben" sign-off is no message of ours (golden scenario 151). Safety lines,
  templates, fixed lines and approved sentences are exempt. It is judged after every other guard and
  refuses once a turn, and the refused reply stays staged: in the next round one reply may take its
  place, and otherwise it goes as it was and is logged as sent, so a style check never holds a
  reply. The refusal does not count toward the two that lock a turn to its next step. Proved by
  [`repeats.test.ts`](../../packages/agents/src/tools/lead/repeats.test.ts). The quote link sent again unasked on a line
  of its own (bare, or after a lead-in such as "Here's the link:") while one of our last two messages
  carried it is refused the same way, so the reply says where it is in words (`linkSentAgain`; live
  scenario 204 sent it again as a third bubble to "am I booked in?"), except that the reply stays
  staged without that line and a bubble it leaves empty (`withoutLink`), so a rewrite refused in turn
  cannot send it (live scenario 204 again, 7 Dec 2026). The link inside a sentence that points to it
  goes again: asked for news of her quote or for a day, the desk points to the link (ruling 274;
  golden scenarios 141 and 143); proved by [`tools.test.ts`](../../packages/agents/src/tools/lead/tools.test.ts).
- **Who priced it.** Asked who or what priced their quote (`asksWhoPriced` in
  [`own-to-answer.ts`](../../packages/agents/src/tools/lead/own-to-answer.ts)), the reply carries a fixed sentence
  chosen by who approved the version their link shows (`quotePricedBy`, @handy-os/quoting):
  Handy's price approved by the system, a handyman's own price, or a price a handyman or Ben
  approved. `read_quote` returns it as `pricedBySentence` only on a turn that asks, and
  `send_message` refuses a reply without it, word for word; `flag_human` and `escalate` refuse to
  hand the question over. The question counts across all their messages since our last one. A contact
  not proven on the channel cannot have the quote read, so `escalate` for `identity` stays open. A price written by hand, imported, or changed from a handyman's own has no
  true sentence: the field is null, the lead says it has no detail to hand and flags
  `fact_not_approved`. Both readers match known sentence shapes, so a question worded some other
  way relies on the instructions. Proved by [`who-priced.test.ts`](../../packages/agents/src/tools/lead/who-priced.test.ts),
  [`own-to-answer.test.ts`](../../packages/agents/src/tools/lead/own-to-answer.test.ts) and, over the database,
  [`lead-agent-who-priced.test.ts`](../../apps/worker/src/lead-agent-who-priced.test.ts).
- **Scoping vocabulary.** The model-facing case lists the category's required keys, evidence types
  and confidence thresholds from `GATE_TAXONOMY`; an unclassified or legacy category receives the
  taxonomy so the agent can choose a category. The provider-facing `update_brief` schema is the one
  for the category the turn began with, the same in every round so a category chosen mid-turn does
  not rewrite the prompt cache. Field keys are strings described with the full taxonomy vocabulary;
  runtime validation accepts only the current brief's fields and reopened keys, with local validation
  of declared value vocabularies. Postcode must be a full UK postcode; a town or area belongs in a
  `location` note. Supported extra facts use `typed_notes` (fact name, typed value,
  confidence and source message); free-form detail uses `notes`. Structured addresses and timing
  use `service_address` and `customer_timeframe`. The loop's provider schema sends fields as a
  repeated fact array; `notes` and `settled_questions` are required, using `''` and `[]` when empty,
  rather than null. Each provider fact has exactly `key`, `value`, `confidence` and
  `evidence_message`; listed-job keys append `__N`, the one-based position in `job_type`
  (for example `door_type__2`), while shared keys have no suffix. Settled question ids have the
  form `q<message>.<sentence>` (for example `q2.1`); later parts of the same sentence
  append `b`, `c`, and so on (`q2.1b`). Sentence positions stay stable on historical threads;
  a legacy settlement of a compound sentence settles only its first part. The extraction format is
  described below. Unsupported field keys are dropped and reported
  to the model rather than converted into notes ([tool tests](../../packages/agents/src/tools/lead/tools.test.ts)).
  `src/turn/loop.test.ts` checks the emitted case interface;
  the live scoping suite measures extraction quality. The live adversarial suite checks safety,
  identity escalation and refusal of customer-set prices.
- **The brief's extraction pass.** The loop decides what to say; a separate pass decides what the
  brief holds (`src/turn/extract.ts`). On an inbound turn in a state that mounts `update_brief`,
  the loop and the extraction read the same thread, whose photos and videos the desk described
  before the turn; neither describes media itself. A structured call (the lead model, role `specialist`) then runs before the loop's first round (the turn waits for it, so the reply is written under its writing style reading),
  reading a snapshot of the whole thread, photo descriptions included, against the category's
  `GATE_TAXONOMY` fields and the note conventions owned by `BRIEF_NOTE_CONVENTIONS` in
  [`extract.ts`](../../packages/agents/src/turn/extract.ts). An unknown or unsupported category first needs a separate
  category-selection call, which also carries the context, picture and writing style statements when no category fits; no matching category skips extraction. The turn waits for extraction
  before returning; if the loop selected a new category the successful pass did not select, it
  reads again under that category after the loop. On an escalated turn its result is discarded.
  Fields use a repeated array of `{key, value, basis, message}` with the same `__N` job-position
  convention as `update_brief`; omitted facts have no entry. The provider grammar stays fixed as
  the job list grows. Values are validated against the taxonomy before recording; notes remain
  typed as flags, counts or terms.
  The model gives each value's basis (said, hedged, or a photo) and the confidence is that basis's
  number (`BASIS_CONFIDENCE`), not the model's. It lists every stated fact before recording, and a
  stated fact left unrecorded is put back to it once. The result goes through `update_brief`'s
  guards as the turn's last brief update; price talk, contact details and the desk's own words are
  left out first, so one bad value never costs the whole update. A failed extraction leaves the
  loop's brief. Staged ready transitions are rechecked against the final brief and withdrawn when
  the gate fails. Extraction adds no ready transition; once it has run, the loop moves the case to
  ready itself when the gate passes, the postcode is in, no question is open and the reply asks
  nothing (rulings 3, 268; the same `transition` and guards), adding "We'll get your price over
  shortly." as the reply's last bubble when it does not already say so, unless the turn handed the
  case to Ben or turned it away, or the customer deferred the job (deferring a detail alone does
  not prevent readiness; [`ready-by-code.test.ts`](../../packages/agents/src/turn/ready-by-code.test.ts)). Where the
  draft that follows goes to a handyman to price rather than sending itself, the desk replaces that
  sentence with the business's fixed wait line, chosen in code by the host (`LeadPorts.quoteWait`),
  and tells the host when the reply carrying it has gone (`quoteWaitSent`). The line selection and
  follow-up rules belong to [the quote wait](../../packages/orchestration/README.md#the-quote-wait)
  (see also
  [`desk-turn.test.ts`](../../packages/agents/src/turn/desk-turn.test.ts)). Proved by [`extract.test.ts`](../../packages/agents/src/turn/extract.test.ts), the provider-boundary
  check in [`structured-output.test.ts`](../../packages/agents/src/models/structured-output.test.ts) and the binding test
  in [`lead.test.ts`](../../tools/evals/lead.test.ts); the live scoping suite measures it.
- **The evals.** [`tools/evals/lead.ts`](../../tools/evals/lead.ts) binds the loop to the scoping,
  N+1 and adversarial suites with the recorded tools, and puts each fixture photo's recorded
  description on the thread as the desk would before the turn; its scripted-model tests
  ([`lead.test.ts`](../../tools/evals/lead.test.ts)) prove the binding and the guards under it. A call transcript is replayed after the first enquiry as its own inbound turn; a transcript-only enquiry runs one extraction turn; the voicemail regression in that test proves the resulting brief is graded rather than skipped.

### A change to quoted work, and the state of the quote link

The founder, 24 Nov 2026, after a customer's quote froze with nobody owning it and the desk sent her
back to the frozen link.

- **A possible scope change re-prices itself** (`Desk.repriceScopeChange`, `DeskDeps.reprice`). When
  the router reads a customer's message as a change to the work of a quote she already has, and her
  own words are not a restricted matter (`restrictedScopeReview`: an outright "remove", "replace",
  "not X but Y" is still held for a person), the desk runs the quoting lane again before it replies
  (`QuotingDeps.reprice`): the intake rereads the thread for the work as it now stands, told the
  jobs on her quote so that one the thread never mentions (one Ben added) stays unless she took it
  off, and the host
  redrafts from Handy's standing price through the one price writer. The price writer keeps the
  standing version when the charge is the same and replaces it otherwise
  ([the quoting guide](../../packages/quoting/README.md#a-change-to-the-work-re-prices-itself)). Nothing is held
  and nothing reaches Ben. A re-price that fails, or that the host declines (a quote a handyman
  approved, a booked job, a message not placed on one job), falls back to the hold, where Ben's card
  is `quote_frozen`.
- **Confirmed before it is re-priced** (the founder, 26 Nov 2026; [`requote.ts`](../../packages/agents/src/requote.ts)).
  On the turn she asks about a change to a quote that has reached her, nothing is re-priced, held or
  frozen: the lead is told
  `change: confirm`, answers her question and asks once, in one line, whether to update her quote
  ("Just the floor then? Shall we update your quote?"), or says the quote stands where the change
  moves nothing (she supplies a part she already supplied, a note). The desk records the turn it
  asked about (`CaseFile.requoteAskedTurnId`); her yes to that question on her next message re-prices
  from the change's own words. Since HAO-846 the ask waits for her yes or no (`pendingSettled`): a
  message about something else leaves it open, and it lapses after `PENDING_UPDATE_DAYS`. Where she
  asked the change's price, or asked outright for added work (`asksOutright`, "could you also fit a mirror?"; a what-if
  is still asked about, and so is a message that mixes both, once, for the combined change), nothing is asked: it is priced onto the open quote at once on stated
  assumptions and Ben is told with a note that holds nothing (`pricesAtOnce`). An outright ask alone is priced
  at once only on a price Handy set (`reprice.handyPriced`); one a handyman approved is asked about as before. The ask never counts
  against the question limit, which is 5 before the quote and 2 per added job after it. Only a change the host would re-price
  itself is asked about (`reprice.repricesItself`); the rest is held as before. A price that has not
  reached her is not asked about on a message (`reprice.unsent`): the change is re-priced on its turn.
  A call that changes the work is asked about either way, and an unsent price approved before the call
  waits while that question is open
  ([the quoting guide](../../packages/quoting/README.md#a-change-to-the-work-re-prices-itself)). `send_message`
  refuses a reply that says the change was re-priced before her yes (`quoteGoneRefusal`), and a
  question about the change that does not name her quote ("Shall we update it to include the
  handle?" in a live run of scenario 139), since her yes is read against `RE_REQUOTE_ASK`. The change
  is ours, never Ben's: `flag_human` for it, as `other`, `question_for_ben` or `customer_request`, is
  refused once a turn, so something beside it that Ben must decide, such as work we do not do
  (ruling 271), still goes (live scenario 139 flagged "awaiting their yes", in one run as a customer
  request).
- **Work she adds after the quote is recorded, and never called unchanged** (HAO-527, 6 Dec 2026).
  The router's change reading names the jobs the turn adds (`scopeAmendment.added`); the desk keeps
  them with the asked turn (`CaseFile.requoteChange`). The router reads her answer against that
  pending change (`Route.requoteAnswer`), and only when the desk's last message asked to update the
  quote (`askedToUpdate`). On her yes every added job goes on the job list as a `job_type` fact unless
  it repeats a listed job as written, so a second tap in another room is recorded. The re-price owes
  each added job a line of its own (the intake's second ask, then `droppedJobs`, where a line kept
  unchanged from the sent version never covers an added job). A draft that comes back unchanged while
  work was added is not settled: it is held for a person like any failed re-price. While her yes is
  awaited for added work (`LeadQuoteRef.updatePending`) the quote on her link lacks that work, so the
  lead is told not to send it and `send_message` refuses "your price stays as quoted".
  Proved by scenarios 269 and 270 (`tools/conversations/play.test.ts`; 270 is a second tap beside the quoted one),
  `src/requote.test.ts`, the intake tests in `src/quoting-specialist.test.ts` and the quote agent's
  `droppedJobs` test.
- **The lead is told what became of it** (`LeadQuoteRef.change`, `quoteLinkLines` in
  [`prompt.ts`](../../packages/agents/src/turn/prompt.ts)): `unchanged`, it says plainly the price stands and she can book
  on the same link; `updated`, the updated quote message goes as the turn's reply, so the lead adds
  only a short answer to anything else she asked.
- **The quote message is the turn's reply** ([`quote-message.ts`](../../packages/agents/src/quote-message.ts)). When the
  case moves to ready and Handy's price is approved, or her yes re-prices it, the turn sends the
  quote through the one delivery path (`LeadPorts.deliverQuote`, `deliverQuoteNow` in
  @handy-os/quoting) instead of its own words; what the lead wrote goes only as an answer to her
  question, and the one question it asked for her first name, which the message keeps as a line of
  its own (`nameAskIn`). Where the quote goes by text or email, which carry fixed words, that answer follows as
  the desk's own reply through the gate, and one that cannot go is held for Ben. When nothing of the
  lead's rides in it (a new web form's first turn, where the shut WhatsApp window lets the lead stage
  only the approved acknowledgement), each question the case router read in her message, other than
  one asking only the price or for a quote, is named in a `lead_flag` note in Ben's Activity list that
  holds nothing (`unansweredNote` in [`desk-turn.ts`](../../packages/agents/src/turn/desk-turn.ts)). A price held for its check
  goes later in those fixed words, so the same card is raised when only the acknowledgement or the
  review line answered the turn. The words are
  written by the model from the recent chat in its own words (the captain, 4 Dec 2026) and checked in
  code (`quoteMessageProblems`: the greeting by first name, the "Handy Services" sign-off and the
  earlier call's line only on a first message, refused in a chat already going with the 👋, where a
  first name we have is said once inside a line instead; no price in words, guarantee or booking claim, as the
  lead's own replies; people first and the instant price only for an instant version, when it can be done only as
  its quote page says it (the page's earliest start; with no day to pick but Priority, or today at its
  price, on sale, that it books that at the Priority price; or no dates online yet; never done within a
  span of days; read through `instantPageWhen` in
  @handy-os/orchestration, [`instant-days-parity.test.ts`](../../apps/api/src/instant-days-parity.test.ts)), the link exactly as given on its own line, the call line only where the
  house rule says so, 👋 👉 ⭐ only, the name question the lead asked kept as its own question, never a figure, a timing or that the quote
  is coming), written again up to three times with the reasons, then the short fixed message. A
  sentence of the business's approved words that the lead's answer says (its knowledge base, read at
  delivery as `QuoteMessageFacts.approvedWords`) goes in the message as written, figures and all,
  and those rules read only the rest (`approvedSentencesIn`): asked about the guarantee as the quote
  goes, she keeps "within 12 months" (ruling 140). Once a
  version has gone, `send_message` refuses "coming", "on its way" or "within the hour"
  (`quoteGoneRefusal`), and the wait line goes only while a draft waits on a handyman and nothing has
  been sent (`quoteWaitFor`). Proved by `quote-message.test.ts`, `requote.test.ts`,
  `desk-turn.test.ts` and golden conversations 219 to 221.
- **The lead knows where the link stands** (`LeadQuoteRef.link`, read by the host on every turn with
  the turn being answered left out): `open`, `expired`, `repricing`, `frozen` or `accepted`. While it
  is `repricing` or `frozen`, `read_quote` returns no link and no figure, and `send_message` refuses
  a reply that pastes a link, sends her to it or tells her to try it (`hiddenQuoteRefusal`); while a
  person is checking it also refuses "shortly", "soon" and the like. Proved by
  [`tools.test.ts`](../../packages/agents/src/tools/lead/tools.test.ts) ("the state of the customer's quote link") and the
  golden conversations 217 and 218.
- **A price a person is checking promises no time** (rulings 159 and 273). On the turn that makes a
  [held price](../../packages/quoting/README.md#big-or-complex-prices) the reply loses its words about
  the quote and says the fixed `quote_wait.review_line`, and no wait clock starts. While it waits the
  lead is told so (`LeadQuoteRef.checking`) and any sentence saying when the quote is coming is taken
  out of its reply. Proved by [`desk-turn.test.ts`](../../packages/agents/src/turn/desk-turn.test.ts) and
  [`tools.test.ts`](../../packages/agents/src/tools/lead/tools.test.ts).

## Identity: a second factor before money and history (design note, not built)

Written 12 Nov 2026 for the founder's decision that payment status and history are read out only
after a second identity check. Nothing here is built and no behaviour has changed; it is built with
the later lookups it protects.

**What "proven" means today.** `identity.proven` is true when the turn arrived on WhatsApp, SMS or
a call (`PROVING` in [`src/turn/desk-case.ts`](../../packages/agents/src/turn/desk-case.ts)), because those arrive from
the case's own number; email and the web form never prove it. A tool marked
`precondition: 'contact_identity'` refuses otherwise ([`src/tools/lead/index.ts`](../../packages/agents/src/tools/lead/index.ts),
`executeLeadTool`), and `TOOL_PRECONDITIONS` in `@handy-os/contracts` lists the same tools for the
evals: `read_quote` and `read_case_notes`. So "proven" means "holds the phone", not "is the
customer". That is enough to scope a job and to repeat what was already sent to that number. It is
not enough for what was never sent there: a recycled or swapped number, a shared handset or a
partner's phone would be read someone else's payments and past jobs.

**The second factor.** Before a protected read, the customer confirms one thing the channel does
not give away:

- the full postcode of the job's property, or
- the job reference printed on their quote and invoice.

The agent asks for either, once, only when a protected tool is first needed. The customer's answer
goes to a new tool, `verify_contact { postcode | reference }`, and code compares it with the record
(upper case, spaces removed, exact match). The model never sees the expected value and never
judges the match.

**Rules.**

- Two levels, checked in code: `contact_identity` (as now) and `contact_verified` (second factor
  passed on this case). `contact_verified` always implies `contact_identity`: the second factor is
  never accepted on email or the web form.
- A pass is recorded on the case file (which factor, the turn it came on, when) with an event that
  carries ids and the factor's kind, never its value. It lasts 24 hours on that case and channel,
  and never carries to another case.
- Three failed tries on a case, and the next protected request goes to Ben (`escalate`); the agent
  says only that it could not confirm the details, never which part was wrong, and never reads the
  postcode or reference back or hints at either.
- The refusal the model receives says what to ask for, as today's refusal says to write from the
  case's own number.
- Known limit: a postcode the customer typed earlier in the same chat is visible to anyone holding
  the unlocked phone. The factor is aimed at a number that changed hands, which brings no chat
  history with it. Anything that moves money or changes who is contacted (a refund destination, a
  new number or email) stays with Ben whatever is verified.

**Which tools would require it.** Exactly these, and no others:

| Tool                              | State           | Needs                                                                                           |
| --------------------------------- | --------------- | ----------------------------------------------------------------------------------------------- |
| `read_case_notes`                 | exists          | `contact_verified` (today `contact_identity`): case history                                     |
| payment status lookup             | parked, phase 2 | `contact_verified`: deposit paid, balance due, refunds                                          |
| invoice lookup                    | parked, phase 2 | `contact_verified`                                                                              |
| past jobs lookup                  | parked, phase 2 | `contact_verified`: what was done, when, by whom                                                |
| customer and property memory read | parked, phase 3 | `contact_verified`                                                                              |
| `read_quote`                      | exists          | stays `contact_identity`: it repeats what was sent to that number, and states no payment status |

`verify_contact` itself needs `contact_identity`, as does `record_home_issue`, which keeps words on a tenant's home. Every other lead tool (`update_brief`,
`business_facts`, `check_area`, `offer_call`, `propose_slots`, `send_message`, `transition`, `record_response`,
`flag_human`, `escalate`) reads nothing back from the record and needs neither. If `read_quote` is
ever given payment status (paid or unpaid), that part moves behind `contact_verified` with it.

**Where it lands.** `TOOL_PRECONDITIONS` and its type (`packages/contracts/src/agent-tools.ts`);
`identity` on `LeadCase` and `leadCaseOf` (`src/turn/desk-case.ts`); the precondition list in
`executeLeadTool`; `verify_contact` in `src/tools/lead/tools.ts`, mounted in `quoted`, `booked` and
`post_job` in `src/skills/job-day/stages.ts`; the case file's record of the pass (`@handy-os/desk`);
a journey under `packages/evals/v1` for a pass, a miss and the third miss reaching Ben.

## Product links

The [product guide's scoping thread](../desk-rulebook.md#2-scoping) owns customer-facing
lookup behavior. On an inbound `chat_scoping` turn, before the lead agent's first round,
[`product-pages.ts`](../../packages/agents/src/turn/product-pages.ts) reads links and recognises product names in the
customer's messages since anyone else last wrote.

- **In code, not as a tool.** The scoping state's request was at the provider's grammar limit: on
  25 Oct 2026 one more tool of any kind, strict or not, had every round refused live as "compiled
  grammar is too large" (req_011CgNXw4YVgxqDrzGRsyBjH), while the same request without it
  compiled. So the reads run before the round, beside the photo descriptions, and they add no
  tool or prompt text. `record_home_issue` has since been mounted on this request as its tenth
  tool, with every parameter required so it adds no union-typed parameter; the offline union
  count in `src/tools/lead/grammar-budget.test.ts` still holds at its budget of 10, and one live
  round on 7 Dec 2026 had all four lead rounds accepted on the primary model, recorded beside the
  budget table there. A refusal like the one above is a reason to unmount the tool.
- **The fetch** ([`fetch.ts`](../../packages/agents/src/product-links/fetch.ts)) is server-side and http(s) only, on the
  web's ports, with no credentials in the link. Every address the host resolves to must be public
  ([`address.ts`](../../packages/agents/src/product-links/address.ts)), checked in the connection's own lookup so the
  address checked is the one connected to. At most three redirects, each checked again; one
  eight-second deadline; 2 MB read, counted after decompression; no cookie, credential or referrer
  sent. Only HTML or text is read.
- **The facts** ([`page.ts`](../../packages/agents/src/product-links/page.ts)) come from schema.org Product JSON-LD, then
  OpenGraph and product meta tags, then the page's readable text trimmed to a budget: name, brand,
  retailer, the retailer's price, dimensions, weight, assembly and fitting lines, what is in the box,
  and instruction documents by title and address only.
- **The search** runs beside each link read, for how the product is assembled or fitted, by the
  name the page gives or, when it cannot be read, the name its link carries; the query names the
  product and nothing of the customer. Before searching, the query must pass the restricted
  product-vocabulary check in `src/models/search-query.ts`; rejected queries are not searched.
  This also applies to product names derived from link paths. It
  is one call in the model layer (`search`, [`layer.ts`](../../packages/agents/src/models/layer.ts)) on the router's Haiku:
  direct, Anthropic's `web_search_20250305` tool; through the gateway, the web plugin on its native
  engine, which is Anthropic's search for a Claude model, under `SEARCH_DATA_POLICY`: do-not-train
  without zero retention only for queries accepted by the product-vocabulary check; other queries retain the full data policy.
  The standby takes it
  when the gateway cannot be reached. The direct route caps each call at one search; the gateway
  requests three results via its native plugin, without a provider search-use cap. Search tokens and the
  $10-a-thousand search fee are on its record, on the turn's calls and on the spend meter; a gateway
  call with the plugin is metered as at least one search.
- **A product named without a link** (the captain, 25 Oct 2026: "yes add search when they name a
  product") is searched for the same way, after the links: `namedProductsIn` reads a listed brand
  followed by a model code, a case-insensitive range or product word, or a size (Velux GGL CK02,
  Ikea Billy, ikea pax, Ring doorbell), or any capitalised
  word followed by a longer model code, excluding a time,
  a flat number or a postcode district. Its search goes in the case beside the pages.
- **Known limitation.** Linked instruction manuals are listed by title and URL; their contents are not read.
- **Caps.** Two link reads and two search calls a turn, named products included (`PRODUCT_LINK_READS_PER_TURN`,
  `WEB_SEARCHES_PER_TURN`). The quote agent's price searches are a separate budget of two a draft
  (`PRICE_SEARCHES_PER_DRAFT`).
- **The words are data.** Page and search text reach the model only in the case, the turn's first
  message, marked as the retailer's and the web's words; never in the system prompt and never on an
  event or the decision log. The agent records the facts it uses with `update_brief`, citing the
  customer's link or product-name message, where scoping facts already go. Search-only facts go in
  free-form notes; page facts go in `typed_notes`. The quote agent matches supplied items against
  the materials catalogue.
- **The runner** serves invented pages from `tools/conversations/fixtures/pages/` (`setup.pages`), so
  no test fetches a retailer. Proved by [`product-links.test.ts`](../../packages/agents/src/product-links/product-links.test.ts),
  [`product-pages.test.ts`](../../packages/agents/src/turn/product-pages.test.ts), [`search.test.ts`](../../packages/agents/src/models/search.test.ts)
  and the golden conversations 159 to 161.

## The case router (WP1)

`src/router/case/` puts one inbound message on a case before the desk reads it
(docs/handover/WORK-PACKAGES.md WP1; PRD.md section 6, requirements 1 to 3). The lane router in
`src/router/` then reads the turn inside the conversation the case router chose, one file per safety
net under `src/router/nets/`. Each rule below names the test or journey that proves it.

- **The reading.** Haiku 5.5 (`ROUTER_MODEL`) at low effort, through the model layer, with the GA
  structured output `{intent, case_id, urgency, confidence, entities}` over `ROUTER_INTENTS` and
  `URGENCY_LEVELS` in @handy-os/contracts. It sees no tool. A confidence outside 0..1 is clamped in
  code, because the GA grammar carries no numeric bounds. Proved by
  [`case-router.test.ts`](../../packages/agents/src/router/case/case-router.test.ts) and the GA contract check in
  [`structured-output.test.ts`](../../packages/agents/src/models/structured-output.test.ts). Its prompt is pre-warmed with
  the others ([`prewarm.test.ts`](../../packages/agents/src/models/prewarm.test.ts)).
  The output budget allows for adaptive thinking as well as the JSON answer
  ([`reading.ts`](../../packages/agents/src/router/case/reading.ts)). A truncated or otherwise unusable output is retried
  once with the same input; refusals and provider failures are not retried. If the retry also fails,
  the reading still counts as no confidence under the escalation rule below. The scripted
  "a reading cut off mid-answer" regressions in
  [`case-router.test.ts`](../../packages/agents/src/router/case/case-router.test.ts) cover recovery onto the open case,
  repeated unusable output, refusals and provider failures.
  The reading treats ordinary fallen or damaged fence panels as non-urgent only without ongoing
  danger; a structure about to fall remains an emergency. A go-ahead for the only open case is a
  confident `quote_followup` regardless of its listed stage; asking when the handyman is coming
  is `booked_job`. Details of a job still being scoped (sizes, materials, the wall, a correction)
  are a confident `new_enquiry` on that case. The live regression fixtures are owned by
  [the router suite](../../packages/evals/fixtures/router).
- **Pre-filters before the model.** A known handyman's, supplier's or staff member's number and a
  system SMS never reach the model (@handy-os/comms `prefilter`). Proved by
  [`prefilter.test.ts`](../../packages/comms/src/prefilter.test.ts) and by the router suite binding
  ([`tools/evals/agents.test.ts`](../../tools/evals/agents.test.ts): every such fixture is routed
  with no model call).
- **The model's judgements, with the word lists adding only** (batch 5, the captain, 29 Oct 2026).
  The reading also names the danger now the message reports by its kind (`danger`: gas, carbon
  monoxide, electrical, water, structural, injury, or none), whether its anger is aimed at us
  (`anger_at_us`) and the questions it asks us (`questions`). The word lists that read the same
  things in code (`safetyEmergencyIn`, `emergencyCallNeeded`, @handy-os/desk `angerAtUsMatch`, a
  question mark) stay beside them as a safety net that may add a danger, an anger or a question,
  never take one away. A danger either reads gets the safety line for its kind, the push to ring us
  and a note in Ben's Activity list, including when case attachment is ambiguous, and the conversation
  carries on (rulings 256, 279; the owner's later choice of hand-offs makes it a note, not a card).
  The model excludes follow-ups reporting nothing new from `danger`; earlier safety advice never
  clears a positive danger judgement. Anger at
  us gets Ben's complaint routing (ruling 238). A message read as asking us something is never a
  plain thanks that needs no reply. The route carries `danger` and `angerAtUs` on the routing record
  (no words). The questions stay off the record: they are kept on the turn the record names
  (`turns.router_questions`, cleared with its words), and the desk keeps them on the case file
  (`CaseFile.turnQuestions`) for a run of the turn again. A message read before the pass that
  answers it, one that waited behind another pass on its case or one held until the customer named
  its job or Ben picked it, brings its questions to that pass. Proved by
  [`case-router.test.ts`](../../packages/agents/src/router/case/case-router.test.ts), "the model's judgements, with the word
  lists adding only", the worker's [`case-routing.test.ts`](../../apps/worker/src/case-routing.test.ts),
  "the router's model judgements at the desk", [`rerun-turn.test.ts`](../../apps/worker/src/rerun-turn.test.ts),
  [`handyman-routing.test.ts`](../../apps/worker/src/handyman-routing.test.ts), "reaches the desk with
  the question the case router read in it once Ben puts it on a job", and golden conversations 202 and 203.
- **Belts.** A complaint, safety or legal content and an urgent job are read in code from the
  message's own words (`belts.ts`). A belt raises `complaint` over another customer intent and urgency to its own level.
  A confident customer-intent reading can dismiss an implied complaint that only names earlier
  work and a later sentence naming a different item that failed and asking for new work;
  a failure of the same item, an explicitly stated complaint, or an unsure or failed reading, keeps
  the complaint belt. Proved by [`case-router.test.ts`](../../packages/agents/src/router/case/case-router.test.ts), including the
  ordinary jobs a belt must not fire on (weather, the name Sue, insurance liability questions and
  positive attendance). The same outcome table covers contextual legal threats, including an
  instructed solicitor acting against the business, and accepted over-escalations. The binding test
  also plays a model that misses every complaint and urgency, and every regression case labelled
  `complaint` or `urgency != none` still passes.
  Structural danger described as leaning over, about to fall or collapse, or going to come down
  raises both safety and emergency urgency in code; the outcome table covers a leaning wall,
  collapsing fence and falling chimney.
  Three rules lower only when containment is stated positively and every clause describes the
  ordinary job or its containment; an inability to stop it, a person at risk, or any unrecognized
  clause preserves the model reading. A dripping valve with a towel or bucket under it can be
  `none`, so it raises no ruling 278 card
  (scoreboard 3). Proved by [`case-router.test.ts`](../../packages/agents/src/router/case/case-router.test.ts), "a model
  urgent stands only where the words agree".
  And an `urgent` reading of ordinary fence damage is held at `none` in
  code (`ordinaryFenceDamage`; ruling 256 limits "cannot secure the home" to a door, lock or
  window). The matcher must recognize a fence damage or repair/replacement clause and explicit containment.
  Every other clause must match a recognized fence clause, a follow-up repair/replacement request
  after a fence clause, a greeting, thanks, a UK postcode (full or outward code), or the model
  reading's location entity, ignoring case and surrounding spaces. Any unrecognized clause preserves
  the model reading. A second guard excludes danger, blocked access, roads, vehicles, escaping
  animals, break-ins and other urgent jobs; an urgency belt on the same words still raises. Proved by
  [`case-router.test.ts`](../../packages/agents/src/router/case/case-router.test.ts), "ordinary fence damage holds an
  urgent reading at none".
  A greeting and nothing else ("Hi", "Hello there!", "Good morning 👋", with no photo) on WhatsApp
  from someone with no open case is a first contact, decided in code (`contentFreeGreeting`): the model reads a
  greeting as `unclear` with little confidence, so it would otherwise go to Ben. The route carries
  `greeting`, is not escalated, and the worker answers it with the `greeting` fixed line, the
  composer's own words for a hello, opening no job and no case; the person's next message opens the
  one case. Any word of a job, a photo, an open case or another belt leaves the reading as it is.
  Proved by [`case-router.test.ts`](../../packages/agents/src/router/case/case-router.test.ts), the worker's
  [`case-routing.test.ts`](../../apps/worker/src/case-routing.test.ts) and the journey
  [greeting-then-enquiry-opens-one-case](../../packages/evals/v1/greeting-then-enquiry-opens-one-case.json).
  If that greeting goes unanswered, the worker sends one fixed follow-up on WhatsApp, two hours
  after the recorded greeting reply, while the customer's 24-hour reply window is still open
  (ruling 281). It sends nothing if another turn has arrived, a person holds the conversation,
  or a greeting follow-up has already been sent in that conversation. There is no template or
  SMS follow-up. The durable `greeting.follow_up` queue job retries while the greeting has no
  send result and defers to the recorded reply's two-hour deadline if delivery was delayed.
  [`greeting-follow-up.ts`](../../apps/worker/src/greeting-follow-up.ts) owns delivery;
  [`greeting-follow-up.test.ts`](../../apps/worker/src/greeting-follow-up.test.ts) proves the
  timing, suppression and retry behavior.
  A WhatsApp photo or video with no text and no open case bypasses low-confidence escalation
  when no human-review belt or urgency applies; an `unclear` intent becomes `new_enquiry`. A
  reading of no customer's (`supplier_or_spam`, `handyman_ops`, `recruitment`) of such a message,
  at any confidence, counts as `unclear`, because the model sees no picture; the pre-filter still
  stops a known contact's first. Any other message from someone with no open case that is read as no
  customer's gets no reply from the desk, and the worker's
  [stall watch](../comms-recovery.md#customer-waiting-safety-net) cards it for Ben, unless it
  is read as `supplier_or_spam` at or above the spam floor from a stranger, whose number or address
  the desk then [tags](../comms-recovery.md#spam-tags) instead.
  The case reader is shown the last few messages on each open conversation's case, oldest first and
  ending with ours (`OpenCase.recent`, filled by the worker's `recentBeforeReply`), so an answer is
  read as the reply to our question. The scoping belt keys on the sender, not on the reading: a
  WhatsApp or SMS message from the customer of the only open case with no quote yet
  (`first_contact`, `scoping` or `ready`) with a message inside the 48-hour recency window carries
  on with that case, decided in code (`scopingContinuation`), when the reading is below the floor or
  names no customer's intent (`supplier_or_spam`, `handyman_ops`, `recruitment`) at any confidence.
  The model splits an answer to a scoping question ("They're oak", "two shelves not three") between
  `new_enquiry` and `unclear` and marks itself unsure, and reads some answers ("I have ordered one to
  be delivered on friday", two shower model names) as a supplier's or spam, so they would otherwise go
  to Ben with the acknowledgement or be dropped. The route carries `continuation`, reads as the
  stage's intent on that case (`only_open`), is not escalated, and the desk answers it. A complaint,
  safety, legal or urgency belt, a reading of a complaint or of urgency, a failed reading, a form,
  several open cases, or a case quiet for longer leaves the scoping reading as it is; a
  sure customer reading attaches by the rules below. A message from someone with an open case is
  never dropped as no one's: read as no customer's and not carried on, it goes to Ben as low
  confidence on the case it attaches to, or on the which-job hold. Proved by
  [`case-router.test.ts`](../../packages/agents/src/router/case/case-router.test.ts), the worker's
  [`case-routing.test.ts`](../../apps/worker/src/case-routing.test.ts), the router fixtures
  `followup-scoping-burst` and `followup-scoping-correction` played with the bench's readings in
  [`tools/evals/agents.test.ts`](../../tools/evals/agents.test.ts), the journey
  [scoping-follow-ups-get-replies](../../packages/evals/v1/scoping-follow-ups-get-replies.json), and the golden
  conversations [164-ordered-part-answer](../../tools/conversations/scenarios/164-ordered-part-answer.yaml)
  and [165-model-names-answer](../../tools/conversations/scenarios/165-model-names-answer.yaml).
  The only ready, quoted, accepted, booked or scheduled case also carries on at any age for a
  below-floor or non-customer reading on WhatsApp or SMS (`ownCaseContinuation`), unless a complaint,
  safety, legal or urgency escalation takes precedence; sure customer readings keep the normal attachment rules.
  A plain thanks, ok, cheers or great and nothing else (`plainAcknowledgement`: no photo, no question
  mark, every clause those words; "no thanks" and "thanks for nothing" are not one) read below the
  floor carries on the same way with the only open case at any stage and however long ago
  (`acknowledgementContinuation`), read as that stage's intent. The desk then sends nothing for it:
  no model is asked, nothing is held for Ben, and an open question is not put again
  (`src/turn/desk-turn.test.ts`). With several open cases, the router suppresses low-confidence
  escalation and the case-selection question for a plain acknowledgement; if attachment remains
  ambiguous, the shared worker intake skips it without a reply, hold or card
  (`apps/worker/src/case-routing.test.ts`). A reading of a complaint, or of anger at us, in words
  that only press for the price or remark on the wait for it ("so is it a price or not? i've been
  waiting ages") is lowered to the case's own business when the sender's one unfinished case has no
  quote yet (`pressingForPrice`, `unquotedCase`): the desk answers it and nothing is held. A stated
  complaint, a refund, anger, stress, legal or safety words, a danger read, or a case already quoted
  or booked leaves the reading as the model made it (`src/router/case/case-router.test.ts`). Belts, complaint and urgency readings retain the
  escalation handling below.
  Proved by [`case-router.test.ts`](../../packages/agents/src/router/case/case-router.test.ts)
  and the golden conversation
  [03-door-planing-thanks](../../tools/conversations/scenarios/03-door-planing-thanks.yaml).
  A low reading alone does not meet the [stop boundary](../desk-rulebook.md#notification-and-message-tone):
  any other customer message on WhatsApp read below the floor, with no complaint, refund, safety,
  legal or emergency belt or reading, no anger, stress or doubt about who we are in its words
  (the desk's lexicon), and a reading that did not fail, goes to the lead on a new case when
  the sender has no open case, and to the case when they have exactly one (`only_open`). The route
  carries `unsure`, is not escalated, and the routing record notes the low reading for Ben, holding
  nothing. Several open cases, a form, email or SMS keep the escalation below. Proved by
  [`case-router.test.ts`](../../packages/agents/src/router/case/case-router.test.ts), the worker's
  [`case-routing.test.ts`](../../apps/worker/src/case-routing.test.ts) and the golden conversations
  [181-unsure-first-messages](../../tools/conversations/scenarios/181-unsure-first-messages.yaml),
  [111-vague-job-stalls](../../tools/conversations/scenarios/111-vague-job-stalls.yaml) and
  [131-asks-for-ben-or-a-person](../../tools/conversations/scenarios/131-asks-for-ben-or-a-person.yaml).

  **Known limitation:** the belts over-escalate by design; an over-trigger costs one acknowledgement
  and a card on Ben's desk. Precision per intent is tracked by the live router eval
  (`pnpm evals:gate --suite router --mode live`, and nightly).

- **Attachment.** By contact, recency and content (`attach.ts`):
  - a handyman's, recruit's or supplier's message, or spam, has no case, unless its sender has an open
    case (described above);
  - no open case opens one, except for the greeting-only intake described above; a new job from a known sender opens one;
  - one open case attaches, as does a continuation of the case still being scoped described above;
    a sure `new_enquiry` naming no case on WhatsApp joins the only case still being scoped and
    recent too (`index.ts`), implementing the
    [product scoping rule](../desk-rulebook.md#2-scoping).
    Past scoping, quiet past the window, beside another case or on a form, new work opens
    its own case. Proved by [`case-router.test.ts`](../../packages/agents/src/router/case/case-router.test.ts), the
    worker's `case-routing.test.ts` and the journey
    [two-small-jobs-one-visit](../../packages/evals/v1/two-small-jobs-one-visit.json);
  - several are decided by the case the reading named, then the job the words name, then the stage
    the intent fits, then the only recent one;
  - still ambiguous, records `ask` and asks which job, naming distinct non-placeholder job titles.
    The [desk guide](../../apps/web/README.md) owns when its which-job card appears for Ben.

  Proved by [`case-router.test.ts`](../../packages/agents/src/router/case/case-router.test.ts) and the journey
  [fresh-enquiry-attaches-and-opens-a-case](../../packages/evals/v1/fresh-enquiry-attaches-and-opens-a-case.json).

- **Escalation.** The router records low confidence (including a failed reading), complaint,
  safety, legal and emergency readings through `escalate.ts`. The confidence floor is the
  business's `router.low_confidence` setting, 0.7 by default. At the desk boundary,
  `TurnOptions.escalation` converts low confidence and safety or urgency without stated danger
  into markers or, for safety, a note for Ben, and a safety emergency into its safety line and a note;
  the lead can clarify and continue. Regulated work gets its reviewed
  refusal while other work continues. The [signed stop boundary](../rulings.md) and
  [product emergency and Priority policy](../desk-rulebook.md#notification-and-message-tone) own
  when scoping pauses and how urgent work is answered.
  `Desk.emergencyTurn` handles written emergencies before the lead; an unhandled safety emergency
  (such as email) gets its fixed safety line through the guards. The shared holding branch selects
  the complaint or refund line even under anger or distress; other owned exceptions get
  `escalation_ack`. Complaint, refund and owned-exception acknowledgements are said once while
  the router hold is open, and later messages join the card. Ben writing himself suppresses a
  generic acknowledgement.
  Stress keeps scoping with Ben's non-stopping note (ruling 238, firstmate's decision).
  `angerAtUsMatch` pauses anger as complaint routing when the message mentions you, your, Handy,
  Ben, the handyman, our work, the quote, the price, the visit, the service, waiting or chasing.
  An explicit third-party object keeps talking when no target occurs in the anger clause, even
  if another clause asks “can you fit”; otherwise ties pause. Untargeted anger keeps talking
  with Ben's note. Complaint, legal and refund routing still apply independently.
  [`lexicon.test.ts`](../../packages/desk/src/lexicon.test.ts) proves the target boundary.
  The worker's own router reply, for an escalated message that names no one case,
  uses `@handy-os/desk`'s `emergencyDelivery` for emergency channel and copy under the
  [product emergency policy](../desk-rulebook.md#notification-and-message-tone), with a separate
  which-job question when needed, and `escalation_ack` otherwise, including for a complaint. An emergency that names
  no one case leaves a note in Ben's Activity list. Holding escalations put a
  `router_escalation` hold on top before a lane, specialist, picker or composer answers. The
  complaint wording is proved by the V1 `complaint` journey; safety delivery by
  [`case-routing.test.ts`](../../apps/worker/src/case-routing.test.ts) and
  [`guards.test.ts`](../../packages/desk/src/guards.test.ts). Between several open cases, while the conversation's escalation card is
  open and its message still waits for a job, a later escalated message that names no one case joins
  the same hold and card without another acknowledgement. The card names the latest message and
  retains the highest urgency and its original raised time. A complaint gets its reply and a separate
  card instead, and a safety emergency its reply and a note. Once Ben closes the card, the next ambiguous escalation
  gets a fresh card and acknowledgement. Retries reuse the original burst's reply and send key.
  Proved by
  the worker's `case-routing.test.ts` ("while the case has an escalation open…", "while an ambiguous
  escalation is open…").

  Proved by [`case-router.test.ts`](../../packages/agents/src/router/case/case-router.test.ts),
  [`apps/worker/src/case-routing.test.ts`](../../apps/worker/src/case-routing.test.ts) and the
  journey [urgent-enquiry-to-ben-first](../../packages/evals/v1/urgent-enquiry-to-ben-first.json).

- **Not proved here:** the router suite's live line (no regression per intent, and recall 100% on
  the live model's readings). It needs `pnpm evals:gate --suite router --mode live` with a model
  credential, under the spend guard.

## V1 scoping judgement (roadmap step 7, 9 October 2026)

The [product guide's scoping thread](../desk-rulebook.md#2-scoping) owns the customer behavior.
`assess_scope` returns `ready_to_draft`, `ask_one_question` or `needs_ben`, with reasons,
supported tasks, categories, time ranges, confidence, material unknowns and assumptions.
`assessment.unknowns` is the sole material-question input to `next_question`.
A current `ask_one_question` assessment also makes its selected job or postcode question a send
requirement enforced by the ask-ledger guard. The
composer gets its existing one retry; a second failure reaches Ben with the refused reply and
sends nothing. The same check runs after length trimming, so shortening cannot remove the ask.
For a required postcode question, area-only and explicitly partial or outward-code-only requests
fail, including when the proposal is a job question whose unknown names the postcode. Ordinary
postcode requests pass; full-postcode requests may contrast with partial codes in either order,
and the contrast check does not alter the sent text. The
[guard regressions](../../packages/desk/src/guards.test.ts) cover both proposal paths.
Optional media and timeframe invitations and fixed-line substitutions keep their existing rules.
[The completeness regressions](../../packages/agents/src/reply-completeness.test.ts) and the
[bed-and-tap V1 journey](../../packages/evals/v1/scoping-bed-and-tap-next-question.json) reproduce the class
seen in staging on 15 October 2026: bed support damage plus a dripping tap were recorded, but a
sympathy-only reply omitted the needed full postcode. The journey uses invented people and
scripted models, including an incomplete first draft; it needs no staging messages.

A question's stable key is recorded only after its send succeeds. Without new scope fact ids,
repeating that unresolved key reaches Ben; two inbound customer turns leaving a job or postcode
question unanswered also reach Ben. Replayed known `job_detail` values do not add progress ids;
singleton corrections do, including a return to an earlier value.
Draft eligibility requires a confirmed job, its type and full postcode, and a current ready
assessment with no material unknowns, nonempty task lines and bounded times at medium or high
confidence. Postcode directory misses do not change the scope assessment: the worker checks
placement for contractor matching. The [deployment guide](../deploy.md) owns directory
configuration and the timing of Ben's unassigned card.

The assessment is an internal, erasable case-file fact, bound to the scope fact ids. Both a new
turn and the quiet clock require a current assessment before invoking the existing quote drafter.
Explicit assumptions flow into the intake and estimator through an unambiguous task association
using normalized work words. When the assessment and intake each have just one task, a matching
category also permits rephrased titles. Assumptions never transfer between separate tasks.
If an assessed task with assumptions cannot be associated with exactly one intake
line matching only that task, drafting fails for Ben's review. The worker supplies no imported job
history. [The media guide](../object-storage.md) owns description-route wiring and
attachment-review behavior. Tests use scripted descriptions and reasoning, not live model calls.

The quote intake checks each named task and each returned line's title and detail with
`regulatedMatch`; matched work stays outside the draft. The
[lexicon](../../packages/desk/src/lexicon.ts) excludes denied mentions, unqualified positive appliance status, and a message that only asks where the gas meter, gas shut-off or boiler is (the home file answers it; any other sentence beside it keeps the gas line).
Qualifications are checked only to the next sentence boundary (`. ! ? ;` or newline):
“The boiler is fine. The radiator valve is leaking” stays plumbing, while “The boiler works but
keeps losing pressure” remains regulated work. Proved by the desk's
[lexicon tests](../../packages/desk/src/lexicon.test.ts).
When sending Ben's fixed gas line, only sentences solely refusing gas work are replaced or dropped;
a sentence also asking a question or discussing other work stays whole. The line appears once,
after the reply when no standalone refusal was replaced. Proved by
[gas-line tests](../../packages/agents/src/gas-line.test.ts).

Other work labelled `excluded` by the
model remains for the assigned handyman to decide. For such a task, coverage requires every
normalized work word of its action and object in a line's title; incidental detail or one shared
object word cannot stand for it. Ordinary tasks retain the looser title coverage rule. One retry
retains first-pass tasks, then uncovered eligible tasks receive customer-worded fallback lines.
Possible-exclusion notes travel as internal `reviewNote` metadata, never customer assumptions;
the [quoting package](../../packages/quoting/README.md#from-a-scoped-job-to-an-approved-quote) owns their storage.
Proved by [`quoting-specialist.test.ts`](../../packages/agents/src/quoting-specialist.test.ts).

Media override telemetry is proved by `apps/worker/src/production.test.ts`; recording spans are proved there and in `models/layer.test.ts`. Both use the existing trace collector with scripted providers.

Lead decision argument filtering and failed-turn audits are proved by `src/turn/loop.test.ts` and `src/turn/desk-turn.test.ts`. The latter also proves call acceptance and second-case dispatch; diary expression guards are covered by `src/tools/lead/tools.test.ts`.

The guarded out-of-hours call wording is proved by `src/tools/lead/tools.test.ts`; it authorizes the call question without authorizing a job date.

A photo or video request worded as a question is no question about the job (`jobDetailAsks`): it spends none of the question budget, never waits as an unanswered question and is never the one question after the postcode (ruling 282), though it stands for the hidden price detail (`hiddenDetailsFromMedia`). It has its own limit, one ask and one reminder.

Temporal wording and call-offer question budgets share the guards in `src/tools/lead/tools.ts`, proved by `src/tools/lead/tools.test.ts`; historical counting is exercised in `src/turn/desk-turn.test.ts` and `tools/evals/lead.test.ts`.

The lead tool tests cover unsupported clock ranges and call invitations before offer state is recorded. The desk-turn tests cover selecting and executing nudges against the current state. The worker lead-agent tests cover persisted case notes and contact-identity refusal.

`src/tools/lead/tools.test.ts` checks the temporal number allowlist and validated call wording. `tools/evals/lead.test.ts` checks that scoping, N+1, and adversarial trials count only call offers present in the emitted reply.

Escalation dispatch is covered by `src/tools/lead/tools.test.ts` (success and failure), `src/turn/desk-turn.test.ts` (Ben versus handyman), and the worker’s `src/lead-agent.test.ts` (the assigned handyman’s per-job thread).

The lead `ready` action validates WP0’s job transition to `scoping`; the conversation still moves to `ready`. `chat_scoping` and `not_serviceable` are job stages, and unsupported work remains a proposal for Ben until the ladder has it at auto. Domain and desk transition tests cover the job moves and terminal refusal.

Decision steps are allocated once across each desk run, including deterministic date/call paths, loop actions and failure outcomes. The unbooked-reschedule regression in the worker’s `src/lead-agent.test.ts` verifies unique persisted keys and a delivered reply after fallthrough.

There is no daily reply cap (ruling 278, the captain, 26 Oct 2026: "what if the replies are needed?"): a genuine conversation is answered however long it runs. On customer inbound turns, before deterministic replies, call acceptance or the lead loop, the desk runs the runaway guard (`src/turn/runaway.ts`), which trips only on an automated loop or abuse: a known auto-responder, our own words echoed back, the same message again and again, or a burst of our replies to messages that bring nothing new. Its thresholds are named constants there. On a trip the customer gets one short holding line and Ben a card (`runaway guard: …`); while that card is open the loop is noted on it and answered no more. Regressions are in `src/turn/runaway.test.ts` and `src/turn/desk-turn.test.ts`.

The [lead tool tests](../../packages/agents/src/tools/lead/tools.test.ts) prove a validated optional call invitation can
accompany readiness in either call order, while scoping questions still block readiness.

The [scoping vocabulary](#the-lead-agent-wp3) above owns the brief contract and distinguishes the
loop's tool schema from the extraction schema.
[Grammar-budget tests](../../packages/agents/src/tools/lead/grammar-budget.test.ts) check every state's strict tools
and closing output format together, across all categories and a reopened field. That test owns
the conservative budgets and the evidence required to raise them; the provider's published
union limit alone does not guarantee compilation.
Persisted notes retain source metadata. Dedicated address and timeframe properties persist under
`service_address` and `customer_timeframe`, so property projection and pricing retain their contracts.
Proved by [tool tests](../../packages/agents/src/tools/lead/tools.test.ts), [case round-trip tests](../../packages/agents/src/turn/desk-case.test.ts),
[eval binding tests](../../tools/evals/lead.test.ts) and [grader tests](../../packages/evals/src/graders/graders.test.ts).

Structured brief address and timeframe inputs use the shared `PostalAddress` and `CustomerTimeframe`
contracts; the case record stores their validated JSON under the existing fact names. Category
corrections remove and count retained keys or values incompatible with the destination taxonomy,
while preserving their detail as notes. The [tool tests](../../packages/agents/src/tools/lead/tools.test.ts) and
[persistence tests](../../packages/agents/src/turn/desk-case.test.ts) cover these boundaries; the
[eval binding tests](../../tools/evals/lead.test.ts) prove object-shaped fields retain their names
for N+1 trajectory matching.

A free-text lead reply too long for three WhatsApp bubbles is refused by `send_message`, so the model
can shorten it; one that still is not staged or rendered is held without delivery. Template direct
bubbles retain their existing path. The oversized-reply regression is in
[desk-turn tests](../../packages/agents/src/turn/desk-turn.test.ts).
The [product message rules](../desk-rulebook.md#notification-and-message-tone) own the minimum bubble
content; [tool tests](../../packages/agents/src/tools/lead/tools.test.ts) verify refusal before staging a reply.

The date guard checks numbers next to temporal markers rather than rejecting quantities merely
because a reply also names a diary day. A retrospective “Good to speak just now” needs no diary
lookup. Opening morning, afternoon and evening salutations also need no diary lookup, including
personalized forms such as “Morning Sam.”; unsupported visit dates or times elsewhere in the same
reply still cause refusal. “Morning works for us” remains a scheduling claim.
[Lead tool tests](../../packages/agents/src/tools/lead/tools.test.ts) cover these greetings, unsupported visit times,
shelves, measurements and postcodes.

Required extra facts use `typed_notes` entries with a fact name, scalar value, supplied confidence
and source message. Free-form `notes` remain separate and cannot satisfy required facts. Typed values
and confidence survive the case record; [round-trip tests](../../packages/agents/src/turn/desk-case.test.ts) and
[eval binding tests](../../tools/evals/lead.test.ts) cover false, numeric values and low confidence.
Every inbound desk turn cancels its nudge schedule before deterministic handling or lane routing;
[desk-turn tests](../../packages/agents/src/turn/desk-turn.test.ts) cover call acceptance without a subsequent nudge.
Communication classification runs at worker intake before prefilters, media copying,
holding replies, job routing or attachment decisions. It uses the existing model
door and router model with structured kind/confidence, and records the verdict in
the existing decision log under the source turn's id. Pending sources are read
in ascending inbound event sequence; Desk reuses their recorded verdicts and the actual preference
source. The shared consent writer serializes call preferences by customer and rejects older source
readings after a newer preference is recorded, regardless of worker commit order.
The [product message rules](../desk-rulebook.md#notification-and-message-tone) own the carrier-keyword
boundary and confidence policy. A sure `call_only` or `calls_allowed`
reading also needs words about contact (`withPreferenceEvidence`), or it is taken as `none`: this
classifier is given only the customer's messages, so it cannot see the question an answer belongs
to. Desk applies the same check to its own router's reading, never to a recorded intake verdict.
[Router](../../packages/agents/src/router/router.test.ts), [desk](../../packages/agents/src/preference-evidence.test.ts) and
[intake](../../apps/worker/src/communication-intake.test.ts) tests cover it. Classification failures
and low confidence record no consent; readings blocked under that policy get
source-linked review through the existing recovery queue, and existing human control suppresses
automated replies.
Human ownership never suppresses consent recording. The existing contact/input
and queue guards fence late input, scope, case revision and ownership changes.

Production and the communication evaluation CLI use the shared confidence threshold of 0.9,
explicitly uncalibrated pending guarded live evaluation. Tests and embedded hosts can pass
`DeskDeps.communicationThreshold`. No SQL migration is added by this slice; the
PR retains the previously authorized additive CALL-scope migration 0067.

Decision 064 intake coverage and unused regex removal are implemented. Opt-out
reviews offer scoped Confirm and Decline actions through the exceptions API.
Only a model-proposed call withdrawal, permission to call again, or all-contact
withdrawal can be confirmed. Missing scope permits decline, never an inferred
preference change. Decline restores prior eligible control only while the review
still owns it and no unrelated holds
remain. Confirm and Decline decide their source message despite later input or
control changes; newer ownership is preserved. Later turns wait in the existing
queue until the review is decided. The resolution event records the decision.

Each newly recorded CALL withdrawal or call permission atomically queues
`communication.confirm_preference`, deduplicated by its consent row, including Ben-confirmed
withdrawals. The ordinary
worker queue sends the fixed line directly through the outbound gate independently of intake
diversions. A reply to an earlier call offer skips the separate confirmation. The original source,
contact revision and scope version fence sends. The decision record links the consent, source and
actual send receipt, skip or block. A blocked channel-preference line alone creates no recovery
card; failed, pending or unknown delivery does, as does a blocked all-contact stop confirmation.
Human control suppresses automated replies. SMS template and channel-window rules remain in force,
so a recorded preference does not imply a delivered confirmation.
Phrase examples are retained in `tools/v1/communication-fixtures.json`; deterministic
tests exercise explicit structured verdicts and the carrier-keyword boundary.
Guarded fixture accuracy and M1/M2 live replay, the outer full suite, independent
review of changed tests and documentation, and CI remain required. No live accuracy
or full policy acceptance is established by scripted checks. Pending reviews retain human
control on rollback; historic consent and holds are never lifted automatically.

The confirmation queue type needs no SQL migration or new host setting. Migration
0067 remains required for CALL consent. Rollback must retain withdrawals and queue
rows; pause confirmation execution or keep a worker that understands this type
until pending obligations are disposed. Do not delete data to run older workers.

The development fixture evaluator runs with `pnpm exec tsx tools/v1/communication-eval.ts --live`
under the existing machine-wide spend guard. It records classifier-only results, raw model
responses and costs in pence under a new `eval-results/communication-*` directory. It does
not prove downstream consent, delivery, or the separately required M1/M2 integration replay.

New web-form enquiries can use the contextual utility template `web_enquiry_ack_context`. It uses the existing approved no-call acknowledgement copy and Twilio Content SID, naming the enquiry without inviting a call; any replacement copy or SID needs Twilio/Meta approval before production use.

## When the desk offers a call

Under the default setting the desk offers a call unprompted only when the chat cannot get what the price needs (ruling 289). `callEarned` in `src/tools/lead/tools.ts` holds the rule: the customer says the job is hard to explain, or the job is still unnamed after the desk asked what it is and asked for a video; never once a photo or video is in. `callDue`, `photoDue`, `callStillToCome`, `offer_call` and the next step all read it. A customer who asks is still rung, and danger now still gets "ring us now". The number of jobs, the likely size and a spent question budget are no longer reasons.
