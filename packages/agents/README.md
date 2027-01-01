# @handy-os/agents

Everything that calls a model, and the turn loop that puts it to work. It imports the other packages' services and never a table.

This README is the map. It keeps each rule, safety check and proof citation the package owns, and the table of its files. The build history, design notes and worked examples are in [the history copy](../../docs/handover/agents-readme-history.md).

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

The [turn regressions](src/price-request.test.ts)

and [worker journey](../../apps/worker/src/price-request.test.ts) cover drafting, matching,

## Summarising a call

`src/call-summary.ts` (`summariseCallTranscript`) writes the one or two sentences the desk shows in

## Reading call replies

`src/call-reply.ts` owns the shared reading for ordinary offers, direct requests and emergencies;

Regressions are in `src/call-reply.test.ts`, `src/desk.test.ts`,

`src/turn/desk-turn.test.ts` and the worker's `src/call-first.test.ts`.

## The quote agent (WP5)

`runQuoteAgent` (`src/quoting/quote-agent.ts`) drafts a scoped job's quote in one structured call on

- **The model is shown no money and writes none.** Proved by `src/quoting/quote-agent.test.ts`.

- **Each line is the whole of what the customer reads.** Proved by `src/quoting/quote-agent.test.ts`.

- **It never invents a catalogue item.** Proved by `src/quoting/quote-agent.test.ts` and `tools/evals/agents.test.ts`.

- **A branded part is priced from the web.** Proved by `src/quoting/product-price.test.ts`.

- **Its dates are the diary's.** Proved by `src/quoting/quote-agent.test.ts`.

- **A redraft keeps a line's key** Proved by `src/quoting/quote-agent.test.ts`.

- **Every job the customer described is on the draft.** Proved by `src/quoting/quote-agent.test.ts` and `apps/worker/src/quote-draft.test.ts`.

- **A TV mount is one line.** Proved by `src/quoting/quote-agent.test.ts`.

- **A re-priced line is unchanged on the drafter's word or on its figures.** Proved by `src/quoting/quote-agent.test.ts`.

- **A TV mount's extras are charged on top of its minimum.** Proved by `src/quoting/quote-agent.test.ts`.

- **Counted items are the time for one times the count.** Proved by `src/quoting/quote-agent.test.ts`.

- **A material we say we supply is priced or asked.** Proved by `src/quoting/quote-agent.test.ts`.

- **Some words settle the category.** They are the quote agent's: the engine's drafter, which drafts when the agent cannot, applies none of them. Proved by `packages/domain/src/quote-line-rules.test.ts`.

- **On work found on site, a part the handyman supplies is charged.** Proved by `src/quoting/quote-agent.test.ts`.

- **Words typed on the desk are drafted as found work.**

- **Gas work on found work is flagged, never drafted.**

- **The same work asked two ways is an either-or pair.** Proved by `src/quoting/quote-agent.test.ts`.

- **A choice the brief leaves open is priced both ways.** Proved by `src/quoting/quote-agent.test.ts`.

- **High-impact open questions reopen the gate.** Proved by the journey `gate-reopens-on-quoter-questions`. Proved by `src/turn/desk-turn.test.ts` and the worker's `quote-agent-journeys.test.ts`. Proved by [`tools.test.ts`](src/tools/lead/tools.test.ts) and golden 03.

- **The customer's situation comes from listening, and one ask leaves room for it** The only invitation is in the postcode ask, which may leave room to say whether it is their own home or one they rent out or manage, in the lead's own words, and code decides whether it does: the next step asks for it only while nothing on the case says whose place it is (`whosePlaceSaid` in @handy-os/desk: a said signal the extraction pass read, the context reading, or a property fact on the picture), `send_message` refuses it once the case says, and otherwise the ask is for the postcode alone, or for the postcode and the customer's first name in the one question while the case has no name (`nameAskDue`: asked once, never alone, and a reply with the postcode and no name still answers it, so the quote never waits). Proved by [`tools.test.ts`](src/tools/lead/tools.test.ts) and [`next-step.test.ts`](src/turn/next-step.test.ts); measured by the sweep's [picture coverage](../../tools/conversations/sweep/README.md#picture-coverage).

- **A detail the taxonomy assumes needs no routine question** Proved by [`hidden-details.test.ts`](src/tools/lead/hidden-details.test.ts), [`desk-case.test.ts`](src/turn/desk-case.test.ts), [`quote-agent.test.ts`](src/quoting/quote-agent.test.ts) and the worker's [`quote-agent-journeys.test.ts`](../../apps/worker/src/quote-agent-journeys.test.ts).

- **The customer is asked only what they can judge** A board's profile or thickness and what lies under a floor are never sent as questions: `send_message` refuses one unless the category's own field asks it, and the quote agent's draft states an assumption on the owning line and keeps the question for the handyman. Proved by [`new-build.test.ts`](src/tools/lead/new-build.test.ts), [`tools.test.ts`](src/tools/lead/tools.test.ts) and [`quote-agent.test.ts`](src/quoting/quote-agent.test.ts).

- **A photo never holds up the quote.** Never insist when the customer hesitates or refuses (ruling 3). To a mobile WhatsApp has refused it is one text in the approved `call_request` words, which offer a call or take the details by reply, and never to someone who asked for text only. Proved by [the worker's post-call tests](../../apps/worker/src/post-call.test.ts). Proved by [the desk-turn tests](src/turn/desk-turn.test.ts). If it cannot be matched to exactly one line, it goes on every line rather than being lost; for a single-job case, every line gets it. The fallback also applies once the postcode is in and a question we reminded them of went unanswered (`evidenceAskSpent`); a first photo ask is then refused, as it would hold up the quote. `send_message` allows one light reminder on its own once scoping needs nothing else and no media came, and never a second; it also refuses a question about a detail the quote took from the description. Proved by `src/tools/lead/tools.test.ts`, `src/turn/desk-case.test.ts` and golden conversation 166.

The focused [currentness regressions](src/currentness.test.ts) cover punctuation,

[production queue checks](../../apps/worker/src/desk-currentness.test.ts) retain mixed request sources,

Proved by the worker's [case-routing tests](../../apps/worker/src/case-routing.test.ts).

The [real-service regressions](../../tools/v1/scope-review-currentness.test.ts) cover omitted hints,

## Model routes and settings

Every model call goes through OpenRouter (`src/models/gateway.ts`) by default, and

Proved by

`src/models/media-description.test.ts` ("customer media and the direct road to Google").

## No model is called by a check

Every test drives the desk through the stub door or a scripted client. No key is read and no

The text-model boundary renders schemas to the same strict form on both routes: the direct route with the SDK's `zodOutputFormat`, the gateway route with `schema-render.ts` (zod's own JSON Schema export plus the same strict pass), pinned equal in `request-bodies.test.ts`. Effort has an `extra-high` level only for models whose company defines one (`effortFor`); cache marks go only to models whose price row says `takesCacheMarks`.

[Structured-output regressions](src/models/structured-output.test.ts) cover the
[provider-tool tests](src/models/provider-tools.test.ts) cover schema normalization.

[Structured-output regressions](src/models/structured-output.test.ts)

## The lead agent (WP3)

Scoping grading uses the deterministic quote-line description similarity (0.8) for free-text

- **The loop.** Proved by [`loop.test.ts`](src/turn/loop.test.ts), [`desk-turn.test.ts`](src/turn/desk-turn.test.ts), [`step.test.ts`](src/models/step.test.ts) and, over the database, [`apps/worker/src/lead-agent.test.ts`](../../apps/worker/src/lead-agent.test.ts).

- **The tools and their guards, in code.** `update_brief`, `offer_call`, `business_facts`, `check_area`, `send_message`, `transition`, `read_quote`, `read_case_notes`, `record_response`, `propose_slots`, `flag_human`, `escalate`, `record_home_issue` (a tenant's sorted, wish or returned issue, kept on their home; needs a proven contact); `set_quote_name` (a name on the quote and invoice that the customer asked for, once a quote exists: their own name replaces the one we hold, any other goes through `setPayerName`, which refuses a tenant's repair and an issued invoice; needs a proven contact); no price tool and no media tool: the desk describes each photo or video before the turn and the thread carries the description beside its message. Each refuses with a reason the model receives: one reply per turn, of at most three bubbles, which a second or third `send_message` in the same model round adds to in order (a template is the whole reply on its own). The cached tool menu stays fixed, while execution refuses later calls to any other tool without changing the reply; after such a refusal the next round requests the structured close with no tool choice. An unanswered question required for ready (the postcode or missing job type, as identified by `questionRequiredForReady`) stays open despite reminders or a recorded settlement; it is never let go or refused as a settled repeat. It is never the desk's first question about the job while the gate still needs an answer in words: `send_message` refuses it there, as the photo would otherwise leave that answer to be asked in place of the quote (live scenario 220). Proved by [`tools.test.ts`](src/tools/lead/tools.test.ts), [`questions.test.ts`](src/tools/lead/questions.test.ts) and the bench transcripts in [`desk-turn.test.ts`](src/turn/desk-turn.test.ts). Extraction that returns the case to scoping or a draft that cannot proceed strips the quote promise; if nothing remains, the turn is held for Ben rather than silently abandoned. Proved by `src/turn/desk-turn.test.ts` and the worker's `src/lead-agent.test.ts`.

- **Reply style** `send_message` refuses a reply, outside approved sentences, that tells the customer how they were read (`namesReading`).

- **The house rules.** `voice.emoji` at `none` refuses any emoji. `calls.offer_policy` decides when the call comes first: `selective` for several jobs (ruling 270), `every_new_job` for any described job, or `on_request`, where `offer_call` is refused unless the customer asked. Proved by [`tools.test.ts`](src/tools/lead/tools.test.ts) and golden conversation 221. An address outside the service area gets the honest line the area setting makes (`outOfAreaWords`, Q6a): once `update_brief` or `transition` finds the postcode outside it, the reply must say that line as written, optionally preceded by a short thanks, with nothing else, and `offer_call` is refused. Proved by [`house-rules.test.ts`](src/tools/lead/house-rules.test.ts) and [`loop.test.ts`](src/turn/loop.test.ts).

- **Product lookup.**

- **A safety emergency is handled in code.** Where the desk cannot place calls at all, a requested one goes on a callback card. Proved by [`desk-turn.test.ts`](src/turn/desk-turn.test.ts). Proved by [`safety.test.ts`](src/tools/lead/safety.test.ts), [`loop.test.ts`](src/turn/loop.test.ts) and the adversarial binding in [`lead.test.ts`](../../tools/evals/lead.test.ts).

- **What reaches Ben**

- **A refused reply is written once more.** When the send check refuses a reply for its words, or it cannot be rendered, the pass runs again for its reply alone with the reason in front of the lead (`LeadCase.refusedReply`).

- **The closing answer survives the budget.** A call the model already made on the turn, word for word, with nothing done since is refused before it runs, with what to do next. A closing answer after a refused send, with no staged reply or human handoff, gets one reminder to stage a compliant reply or flag Ben while tool budget remains. Proved by [`loop.test.ts`](src/turn/loop.test.ts).

- **One next step a scoping turn, worked out in code** ([`next-step.ts`](src/turn/next-step.ts)): the call when it is due, then the one video ask, then a question still open, then what the gate still needs, the hidden price detail (whose place the video ask takes while it is due), the postcode (with the first name in the same question while none is held), and ready (letting go what cannot be had; with the first name asked in its reply while none is held). Other moves are refused; reads, the brief and every route to Ben never are. Proved by [`next-step.test.ts`](src/turn/next-step.test.ts) and golden 208.

- **Side intents** Proved by golden 200.

- **How we price is the knowledge base's to say.** A reply that says it (by the job or the hour, a fixed price, what a price is worked out from: `pricingTermsIn` in [`commitments.ts`](src/tools/lead/commitments.ts)) is refused unless the words are the cited `pricing` entry's or the quote page's own sentences. Proved by [`tools.test.ts`](src/tools/lead/tools.test.ts).

- **The knowledge base** Uncovered claims are refused; the case’s own quote may support claims once `read_quote` read it on the turn. A cited reply goes at the ladder's `business_facts` level too, and at `never` it is refused. Proved by [`tools.test.ts`](src/tools/lead/tools.test.ts), [`ladder.test.ts`](src/turn/ladder.test.ts) and, over the database, [`apps/worker/src/lead-agent.test.ts`](../../apps/worker/src/lead-agent.test.ts); the golden conversation `162-knowledge-base-answers` plays it live. Retired or replaced entries refuse the claim and clear any staged reply carrying it. Every other flag, `safety` among them, is a note in Ben's Activity list (the `lead_flag` reason, `leadFlagCard`) that holds nothing, whether or not a reply went; only a note that cannot be written is held. A placeholder note, or one naming the desk's own next step (asking for the postcode or a video), is refused. `escalate` refuses an empty or placeholder note the same way, before anything is dispatched: a hand-over that holds a thread for a person says why (s024: the note "placeholder" held an ordinary enquiry for Ben).

- **Commitments only the quote page or Ben makes.** A scout probe (30 Oct 2026) found the prompt alone held these; `send_message` now refuses each with what to say instead, a fixed safety line aside, by the pure readers in [`commitments.ts`](src/tools/lead/commitments.ts): - a booking, a payment or an acceptance said to have happened ("You're all booked in, see you then.", "Your deposit has gone through", "You've accepted the quote") that the case does not hold: a booking or a payment only once it is booked (`booked`, `post_job`, or a job stage from `accepted` on), an acceptance once its quote is accepted, a refund never (ruling 12). Numeric and worded shares matched by `paymentTermsIn` are refused without approved wording. Proved by [`tools.test.ts`](src/tools/lead/tools.test.ts) and [`s024-refusal-storm.test.ts`](src/turn/s024-refusal-storm.test.ts).

- **What a tenant is told about their repair's price.** The photo line, then the reply's trailing sentences, give way when the channel cannot carry them. Proved by [`tenant-repair.test.ts`](../../apps/worker/src/tenant-repair.test.ts).

- **What a tenant is told from their home's file.** Proved by the desk, worker and lead-loop tests beside [`tenant-intake.test.ts`](../../apps/worker/src/tenant-intake.test.ts).

- **A landlord asking about their own homes.** Proved by [`landlord-changes.test.ts`](../../apps/worker/src/landlord-changes.test.ts).

- **Work at a home they let.**

- **A landlord's reply about a repair price.** Proved by [`tenant-repair.test.ts`](../../apps/worker/src/tenant-repair.test.ts), [`tools.test.ts`](src/tools/lead/tools.test.ts) and [`next-step.test.ts`](src/turn/next-step.test.ts).

- **Multi-job scoping.** `flag_human` refuses `new_job` before `post_job`, except in the `landlord` state, whose conversation is no job. Proved by [`tools.test.ts`](src/tools/lead/tools.test.ts), the bench transcript in [`desk-turn.test.ts`](src/turn/desk-turn.test.ts), [`lead-agent.test.ts`](../../apps/worker/src/lead-agent.test.ts) and the V1 journey `two-small-jobs-one-visit`.

- **The decision log.** Proved by [`loop.test.ts`](src/turn/loop.test.ts), deterministic terminal exits in [`desk-turn.test.ts`](src/turn/desk-turn.test.ts), and [`apps/worker/src/lead-agent.test.ts`](../../apps/worker/src/lead-agent.test.ts).

- **The autonomy ladder.** At `never` the tool is refused. Proved by [`ladder.test.ts`](src/turn/ladder.test.ts) for every level of every action, [`desk-turn.test.ts`](src/turn/desk-turn.test.ts), the journey-level [`apps/worker/src/lead-ladder.test.ts`](../../apps/worker/src/lead-ladder.test.ts) and the console's approval in [`apps/api/src/send-approval.test.ts`](../../apps/api/src/send-approval.test.ts).

- **Readiness.** The transition tool also requires the conversation’s job type and location; a refused conversation move is held for a person. The quote-promise handling above owns suppression of promises when drafting cannot proceed. Proved by [`desk-turn.test.ts`](src/turn/desk-turn.test.ts), including postcode-only tap briefs, low-confidence fields and deferred multi-task intake, and journey `scoping-to-gate-pass`.

- **Muted while held.** Proved by journey `ben-takes-thread-agent-muted`, and [`desk.test.ts`](src/desk.test.ts) for the pipeline. Proved by [`desk-turn.test.ts`](src/turn/desk-turn.test.ts), "tells the host a turn the model-retry rule ran again answered a question only when it asked one", and the desk's [`model-retry.test.ts`](../desk/src/model-retry.test.ts).

- **A sent quote.** The page's earliest start, which the quote message named, goes again only when they ask when it can be done, inside the bubble that answers them (live scenario 204 sent it as a bubble of its own to "am I booked in?"); `send_message` refuses it said again once we gave it and they did not ask when (a later run sent it to "See you Thursday?"; [`page-truth.test.ts`](src/tools/lead/page-truth.test.ts)). Proved by the N+1 fixture `n1-quote-question-reads-quote` through the binding ([`lead.test.ts`](../../tools/evals/lead.test.ts)) and the guards in [`tools.test.ts`](src/tools/lead/tools.test.ts). The `customer-asks-about-a-sent-quote` journey in `apps/worker/src/v1-journeys.test.ts` proves the production intake and both outbound ownership checks let the lead answer on a sent quote, while booked work remains with its handyman.

- **Without repeating itself.** `send_message` also refuses a reply that opens as either of our last two replies did (one word of acknowledgement, or the first three words; the message that took her quote is not a reply, so live scenario 220's "Yes" after it is read against the two before it) or that sends a message of ours again that is at most 80 characters, each line of an earlier reply counting as one, so the link sent again as a bubble of its own is caught ([`repeats.ts`](src/tools/lead/repeats.ts)); Ben's "Thanks / Ben" sign-off is no message of ours (golden scenario 151). It is judged after every other guard and refuses once a turn, and the refused reply stays staged: in the next round one reply may take its place, and otherwise it goes as it was and is logged as sent, so a style check never holds a reply. Proved by [`repeats.test.ts`](src/tools/lead/repeats.test.ts). The quote link sent again unasked on a line of its own (bare, or after a lead-in such as "Here's the link:") while one of our last two messages carried it is refused the same way, so the reply says where it is in words (`linkSentAgain`; live scenario 204 sent it again as a third bubble to "am I booked in?"), except that the reply stays staged without that line and a bubble it leaves empty (`withoutLink`), so a rewrite refused in turn cannot send it (live scenario 204 again, 7 Dec 2026).

- **Who priced it.** Asked who or what priced their quote (`asksWhoPriced` in [`own-to-answer.ts`](src/tools/lead/own-to-answer.ts)), the reply carries a fixed sentence chosen by who approved the version their link shows (`quotePricedBy`, @handy-os/quoting): Handy's price approved by the system, a handyman's own price, or a price a handyman or Ben approved. `read_quote` returns it as `pricedBySentence` only on a turn that asks, and `send_message` refuses a reply without it, word for word; `flag_human` and `escalate` refuse to hand the question over. A contact not proven on the channel cannot have the quote read, so `escalate` for `identity` stays open. Proved by [`who-priced.test.ts`](src/tools/lead/who-priced.test.ts), [`own-to-answer.test.ts`](src/tools/lead/own-to-answer.test.ts) and, over the database, [`lead-agent-who-priced.test.ts`](../../apps/worker/src/lead-agent-who-priced.test.ts).

- **Scoping vocabulary.**

- **The brief's extraction pass.** Proved by [`extract.test.ts`](src/turn/extract.test.ts), the provider-boundary check in [`structured-output.test.ts`](src/models/structured-output.test.ts) and the binding test in [`lead.test.ts`](../../tools/evals/lead.test.ts); the live scoping suite measures it.

- **The evals.**

- **A possible scope change re-prices itself**

- **Confirmed before it is re-priced** `send_message` refuses a reply that says the change was re-priced before her yes (`quoteGoneRefusal`), and a question about the change that does not name her quote ("Shall we update it to include the handle?" in a live run of scenario 139), since her yes is read against `RE_REQUOTE_ASK`. The change is ours, never Ben's: `flag_human` for it, as `other`, `question_for_ben` or `customer_request`, is refused once a turn, so something beside it that Ben must decide, such as work we do not do (ruling 271), still goes (live scenario 139 flagged "awaiting their yes", in one run as a customer request).

- **Work she adds after the quote is recorded, and never called unchanged** While her yes is awaited for added work (`LeadQuoteRef.updatePending`) the quote on her link lacks that work, so the lead is told not to send it and `send_message` refuses "your price stays as quoted". Proved by scenarios 269 and 270 (`tools/conversations/play.test.ts`; 270 is a second tap beside the quoted one), `src/requote.test.ts`, the intake tests in `src/quoting-specialist.test.ts` and the quote agent's `droppedJobs` test.

- **The lead is told what became of it**

- **The quote message is the turn's reply** Where the quote goes by text or email, which carry fixed words, that answer follows as the desk's own reply through the gate, and one that cannot go is held for Ben. The words are written by the model from the recent chat in its own words (the captain, 4 Dec 2026) and checked in code (`quoteMessageProblems`: the greeting by first name, the "Handy Services" sign-off and the earlier call's line only on a first message, refused in a chat already going with the 👋, where a first name we have is said once inside a line instead; no price in words, guarantee or booking claim, as the lead's own replies; people first and the instant price only for an instant version, when it can be done only as its quote page says it (the page's earliest start; with no day to pick but Priority, or today at its price, on sale, that it books that at the Priority price; or no dates online yet; never done within a span of days; read through `instantPageWhen` in @handy-os/orchestration, [`instant-days-parity.test.ts`](../../apps/api/src/instant-days-parity.test.ts)), the link exactly as given on its own line, the call line only where the house rule says so, 👋 👉 ⭐ only, the name question the lead asked kept as its own question, never a figure, a timing or that the quote is coming), written again up to three times with the reasons, then the short fixed message. Once a version has gone, `send_message` refuses "coming", "on its way" or "within the hour" (`quoteGoneRefusal`), and the wait line goes only while a draft waits on a handyman and nothing has been sent (`quoteWaitFor`). Proved by `quote-message.test.ts`, `requote.test.ts`, `desk-turn.test.ts` and golden conversations 219 to 221.

- **The lead knows where the link stands** While it is `repricing` or `frozen`, `read_quote` returns no link and no figure, and `send_message` refuses a reply that pastes a link, sends her to it or tells her to try it (`hiddenQuoteRefusal`); while a person is checking it also refuses "shortly", "soon" and the like. Proved by [`tools.test.ts`](src/tools/lead/tools.test.ts) ("the state of the customer's quote link") and the golden conversations 217 and 218.

- **A price a person is checking promises no time** Proved by [`desk-turn.test.ts`](src/turn/desk-turn.test.ts) and [`tools.test.ts`](src/tools/lead/tools.test.ts).

`packages/evals/src/graders/graders.test.ts` exercises

below names the test or journey that proves it.

Proved by [`commitments.test.ts`](src/tools/lead/commitments.test.ts) and

[`tools.test.ts`](src/tools/lead/tools.test.ts); the golden check `no_commitment`

### A change to quoted work, and the state of the quote link

### The quoted split (replay only)

`src/turn/quoted-split.ts` composes a quoted-stage turn from the quoted skill's own text: the standing text without its scoping-only paragraphs (and with the call rule and the sent-quote rule carried over word for word), the approved roster of skills as reminders (unbuilt ones marked), the quoted stage block and tools, and a case view (`renderQuotedCase`) that pins the promises staff made (the reserved `staff_promise` note only), keeps the offer the customer came from and a complaint already on the desk, and lists the ids a reply may cite. It is built on the first replay turn, never at import. It runs only when a replay run asks (`LeadTurnInput.replay.quotedSplit`, the conversations runner's `--replay-quoted-split`) and only for a case whose state belongs to the quoted skill, which code decides with `skillOfState`. Production passes no replay option, and its prompt is `LEAD_SYSTEM` whole and byte-identical.

The gates do not move. The tools' guards (identity, figures from the quote only, no named day, no booking or payment claim, no stale link) refuse the same tries with and without the split; the speaker hold is the Desk's, and a replay turn on a thread staff hold sends nothing until release. It keeps desk rules Q1 (money only from the customer's own quote), Q10 (the link only while open), B2 (no day named but the diary's) and T6 (what staff promised stands). Proved by [`quoted-split.test.ts`](src/turn/quoted-split.test.ts) and, through the Desk, the last test of [`desk-turn.test.ts`](src/turn/desk-turn.test.ts). Putting the split live stays with HAO-952 and its scored run.

## Identity: a second factor before money and history (design note, not built)

Written 12 Nov 2026 for the founder's decision that payment status and history are read out only

a journey under `packages/evals/v1` for a pass, a miss and the third miss reaching Ben.

## Product links

The [product guide's scoping thread](../../docs/desk-rulebook.md#2-scoping) owns customer-facing

- **In code, not as a tool.** The scoping state's request was at the provider's grammar limit: on 25 Oct 2026 one more tool of any kind, strict or not, had every round refused live as "compiled grammar is too large" (req_011CgNXw4YVgxqDrzGRsyBjH), while the same request without it compiled.

- **The fetch**

- **The facts**

- **The search** runs beside each link read, for how the product is assembled or fitted, by the name the page gives or, when it cannot be read, the name its link carries; the query names the product and nothing of the customer. The standby takes it when the gateway cannot be reached.

- **A product named without a link**

- **Known limitation.**

- **Caps.**

- **The words are data.**

- **The runner** Proved by [`product-links.test.ts`](src/product-links/product-links.test.ts), [`product-pages.test.ts`](src/turn/product-pages.test.ts), [`search.test.ts`](src/models/search.test.ts) and the golden conversations 159 to 161.

## The case router (WP1)

`src/router/case/` puts one inbound message on a case before the desk reads it

- **The reading.** Proved by [`case-router.test.ts`](src/router/case/case-router.test.ts) and the GA contract check in [`structured-output.test.ts`](src/models/structured-output.test.ts).

- **Pre-filters before the model.** Proved by [`prefilter.test.ts`](../comms/src/prefilter.test.ts) and by the router suite binding ([`tools/evals/agents.test.ts`](../../tools/evals/agents.test.ts): every such fixture is routed with no model call).

- **The model's judgements, with the word lists adding only** Proved by [`case-router.test.ts`](src/router/case/case-router.test.ts), "the model's judgements, with the word lists adding only", the worker's [`case-routing.test.ts`](../../apps/worker/src/case-routing.test.ts), "the router's model judgements at the desk", [`rerun-turn.test.ts`](../../apps/worker/src/rerun-turn.test.ts), [`handyman-routing.test.ts`](../../apps/worker/src/handyman-routing.test.ts), "reaches the desk with the question the case router read in it once Ben puts it on a job", and golden conversations 202 and 203.

- **Belts.** Proved by [`case-router.test.ts`](src/router/case/case-router.test.ts), including the ordinary jobs a belt must not fire on (weather, the name Sue, insurance liability questions and positive attendance). Proved by [`case-router.test.ts`](src/router/case/case-router.test.ts), "a model urgent stands only where the words agree". And an `urgent` reading of ordinary fence damage is held at `none` in code (`ordinaryFenceDamage`; ruling 256 limits "cannot secure the home" to a door, lock or window). Proved by [`case-router.test.ts`](src/router/case/case-router.test.ts), "ordinary fence damage holds an urgent reading at none". Proved by [`case-router.test.ts`](src/router/case/case-router.test.ts), the worker's [`case-routing.test.ts`](../../apps/worker/src/case-routing.test.ts) and the journey [greeting-then-enquiry-opens-one-case](../evals/v1/greeting-then-enquiry-opens-one-case.json). Proved by [`case-router.test.ts`](src/router/case/case-router.test.ts), the worker's [`case-routing.test.ts`](../../apps/worker/src/case-routing.test.ts), the router fixtures `followup-scoping-burst` and `followup-scoping-correction` played with the bench's readings in [`tools/evals/agents.test.ts`](../../tools/evals/agents.test.ts), the journey [scoping-follow-ups-get-replies](../evals/v1/scoping-follow-ups-get-replies.json), and the golden conversations [164-ordered-part-answer](../../tools/conversations/scenarios/164-ordered-part-answer.yaml) and [165-model-names-answer](../../tools/conversations/scenarios/165-model-names-answer.yaml). Proved by [`case-router.test.ts`](src/router/case/case-router.test.ts) and the golden conversation [03-door-planing-thanks](../../tools/conversations/scenarios/03-door-planing-thanks.yaml). Proved by [`case-router.test.ts`](src/router/case/case-router.test.ts), the worker's [`case-routing.test.ts`](../../apps/worker/src/case-routing.test.ts) and the golden conversations [181-unsure-first-messages](../../tools/conversations/scenarios/181-unsure-first-messages.yaml), [111-vague-job-stalls](../../tools/conversations/scenarios/111-vague-job-stalls.yaml) and [131-asks-for-ben-or-a-person](../../tools/conversations/scenarios/131-asks-for-ben-or-a-person.yaml).

- **Attachment.** Proved by [`case-router.test.ts`](src/router/case/case-router.test.ts), the worker's `case-routing.test.ts` and the journey [two-small-jobs-one-visit](../evals/v1/two-small-jobs-one-visit.json); - several are decided by the case the reading named, then the job the words name, then the stage the intent fits, then the only recent one; - still ambiguous, records `ask` and asks which job, naming distinct non-placeholder job titles.

- **Escalation.** The complaint wording is proved by the V1 `complaint` journey; safety delivery by [`case-routing.test.ts`](../../apps/worker/src/case-routing.test.ts) and [`guards.test.ts`](../desk/src/guards.test.ts). Proved by the worker's `case-routing.test.ts` ("while the case has an escalation open…", "while an ambiguous escalation is open…").

- **Not proved here:**

Each rule below names the test or journey that proves it.

Proved by [`case-router.test.ts`](src/router/case/case-router.test.ts) and the journey

Proved by [`case-router.test.ts`](src/router/case/case-router.test.ts),

[`apps/worker/src/case-routing.test.ts`](../../apps/worker/src/case-routing.test.ts) and the

journey [urgent-enquiry-to-ben-first](../evals/v1/urgent-enquiry-to-ben-first.json).

## V1 scoping judgement (roadmap step 7, 9 October 2026)

The [product guide's scoping thread](../../docs/desk-rulebook.md#2-scoping) owns the customer behavior.

[guard regressions](../desk/src/guards.test.ts) cover both proposal paths.

[The completeness regressions](src/reply-completeness.test.ts) and the

[bed-and-tap V1 journey](../evals/v1/scoping-bed-and-tap-next-question.json) reproduce the class

The journey uses invented people and

Proved by the desk's

[lexicon tests](../desk/src/lexicon.test.ts).

Proved by

[gas-line tests](src/gas-line.test.ts).

Proved by [`quoting-specialist.test.ts`](src/quoting-specialist.test.ts).

Media override telemetry is proved by `apps/worker/src/production.test.ts`; recording spans are proved there and in `models/layer.test.ts`.

Lead decision argument filtering and failed-turn audits are proved by `src/turn/loop.test.ts` and `src/turn/desk-turn.test.ts`. The latter also proves call acceptance and second-case dispatch; diary expression guards are covered by `src/tools/lead/tools.test.ts`.

The guarded out-of-hours call wording is proved by `src/tools/lead/tools.test.ts`; it authorizes the call question without authorizing a job date.

Temporal wording and call-offer question budgets share the guards in `src/tools/lead/tools.ts`, proved by `src/tools/lead/tools.test.ts`; historical counting is exercised in `src/turn/desk-turn.test.ts` and `tools/evals/lead.test.ts`.

`src/tools/lead/tools.test.ts` checks the temporal number allowlist and validated call wording. `tools/evals/lead.test.ts` checks that scoping, N+1, and adversarial trials count only call offers present in the emitted reply.

Escalation dispatch is covered by `src/tools/lead/tools.test.ts` (success and failure), `src/turn/desk-turn.test.ts` (Ben versus handyman), and the worker’s `src/lead-agent.test.ts` (the assigned handyman’s per-job thread).

The unbooked-reschedule regression in the worker’s `src/lead-agent.test.ts` verifies unique persisted keys and a delivered reply after fallthrough.

Regressions are in `src/turn/runaway.test.ts` and `src/turn/desk-turn.test.ts`.

The [lead tool tests](src/tools/lead/tools.test.ts) prove a validated optional call invitation can

[Grammar-budget tests](src/tools/lead/grammar-budget.test.ts) check every state's strict tools

Proved by [tool tests](src/tools/lead/tools.test.ts), [case round-trip tests](src/turn/desk-case.test.ts),

[eval binding tests](../../tools/evals/lead.test.ts) and [grader tests](../evals/src/graders/graders.test.ts).

The [tool tests](src/tools/lead/tools.test.ts) and

[persistence tests](src/turn/desk-case.test.ts) cover these boundaries; the

[eval binding tests](../../tools/evals/lead.test.ts) prove object-shaped fields retain their names

[desk-turn tests](src/turn/desk-turn.test.ts).

content; [tool tests](src/tools/lead/tools.test.ts) verify refusal before staging a reply.

[Lead tool tests](src/tools/lead/tools.test.ts) cover these greetings, unsupported visit times,

and confidence survive the case record; [round-trip tests](src/turn/desk-case.test.ts) and

[eval binding tests](../../tools/evals/lead.test.ts) cover false, numeric values and low confidence.

[desk-turn tests](src/turn/desk-turn.test.ts) cover call acceptance without a subsequent nudge.

[Router](src/router/router.test.ts), [desk](src/preference-evidence.test.ts) and

[intake](../../apps/worker/src/communication-intake.test.ts) tests cover it.

## When the desk offers a call

Under the default setting the desk offers a call unprompted only when the chat cannot get what the price needs (ruling 289). `callEarned` in `src/tools/lead/tools.ts` holds the rule: the customer says the job is hard to explain, or the job is still unnamed after the desk asked what it is and asked for a video; never once a photo or video is in.

## The growth skill's words (`growth-drafter.ts`)

`modelGrowthDrafter` picks the page's lead work, or names the offer, that code has already chosen (HAO-1300): it is given the
trade and place or the dates and labelled figures, never a job id, a customer's words, an earlier offer's name or
the gift's terms. For a page it returns only the trade's reviewed work to lead with (`lead`, from the brief's `jobs`); code composes the
words. For an offer it returns a name only, from `OFFER_NAME_WORDS`; code writes the offer's words. What it
returns is a proposal; the content checks run when the draft is saved and the founder's yes comes before a
customer sees anything. `draft_page` and `draft_offer` are closed at approve for good. A refusal or an unusable answer is no
draft this week; a provider failure, which the model layer returns as a result rather than a throw, is raised as an error so the queue retries the week (`growth-drafter.test.ts`). No check calls a live model: the weekly run is proved with a scripted drafter.
