# Golden conversations

Examples of how a customer conversation should go, written as scenarios ([the format](SCHEMA.md)),
played automatically through the production desk path and checked reply by reply. They exist so the
desk's messaging can be iterated against expected flows instead of found wanting by hand.

For simulated customers and a ranked report of failure types, use the [messaging sweep](sweep/README.md).

```sh
pnpm conversations --fake                     # every scenario, scripted models: no spend
pnpm conversations --only 01                  # live models, scenario 01, £1.50 cap
pnpm conversations --dir <scenarios> --only 01,07 --max-run-gbp 1
```

`scenarios/` holds the scenarios that live in the repository; `--dir` plays another directory of
them. 01 to 03 came from the captain's reviewed example and the bench; 102 to 158 are the drafted
set the captain reviewed on 23 Oct 2026, numbered 100 on from their drafts (draft 22 is 122). Those
whose expected words wait on an open captain question carry `pending_captain` and are reported but
not played. 159 and 160 are a customer sending a product link, served from an invented page in
`fixtures/pages/` (`setup.pages`); 161 names a product with no link. `166-fence-panel-no-photo` is the bench's fence panel
whose one media ask went unanswered: the posts are taken from the description and the quote says so.
`166-two-live-jobs-which-job` covers ruling 277 but is not playable yet: the harness builds only one
prior case. 181 to 183 come from scoreboard 2's failures (27 Oct 2026): first messages the router
reads below its floor, a customer who finds calls stressful, and a radiator valve they say is not gas; 185, from
scoreboard 3 (28 Oct 2026), is a slow drip that is "just the valve not the boiler", neither gas nor urgent; 186 is a cracked socket faceplate swapped like for like, and 187 asks "a quote link or a call?"
once the postcode is in; 188 is new work from a customer whose job is done, a new case and not an amendment to its quote. 204 pushes for a booking, a guarantee and a ballpark figure while a small job is scoped, and the desk makes none of those commitments (the `no_commitment` check). 207 gives the last detail and the postcode in one message, and the quote follows that turn whoever moves the case; 208 asks for the video before reminding them of a question, then takes each next step in turn to the quote; 209 asks a tap's hidden price detail, the isolation valve, once before the postcode and lets it go when the customer cannot say (taxonomy version 7). 212 covers the [handyman quote wait](../../packages/orchestration/README.md#the-quote-wait), including the update, Ben's card and a quote that arrives before either. 213 to 215 replay three failures of the 5 Nov 2026 sweep: a blunt customer pressing for the price who is answered and not held as a complaint, kitchen cupboard doors whose hedged answer stands and is never asked again, and a job that spends the question budget and is still asked for its postcode. 219 to 221 come from the founder's review of production conversations (26 Nov 2026): the quote itself is the one reply on the turn the last detail lands (`quote_message_only`), a change to quoted work is confirmed before it is re-priced (`requote_asked`), and a part she supplies either way never freezes her quote. 267, from the founder's quote review of 28 Nov 2026, asks whether a shed's base is level and big enough before pricing it. 269 is a job added outright after the quote (a bathroom mirror beside a tap): it is re-priced at once, gets a line of its own, and the quote is never called unchanged; 270 is the same with a second tap in another place, which the kept tap line must not stand in for. 268 is 218's change asked for on a call: the desk asks whether to update the quote, and the yes re-prices it from the call. Use the full id to select one of these scenarios; `--only 166` selects both.
`--only` takes ids or their number prefixes, comma separated.
277 is the bench baseline, "the easy job": two clear jobs, a photo and a postcode, the quote within three desk turns and no reply refused. The audit's other five scenarios ship with the changes that make them pass.
278 is part 7's: a call nobody took, then a plain yes, answered as a callback owed, and the times line only to a customer who names a time.
285 to 287 are senders who are no customer (a wrong number, a tradesperson asking for work, a supplier's price list): nothing is sent and no case is opened (answer 147). `--fake` reads them as the live router's fixtures expect, so they test the desk's handling, not the model's reading. 288 is a tenant who asks what the repair costs them: their landlord is sent the price and the tenant none.

The shapes the bench's checks read off a sent message (a quote in its fixed backup words, a day notice, a holding line) live in `packages/orchestration/src/chat-shapes.ts`, and the nightly count over real chats (`desk-score.ts`, shown on the founder's scoreboard) reads them too, so a fact about a message has one owner.

## From a bench conversation

A bug found on the bench becomes a draft scenario or persona the same day. A real customer's
words must never be committed unreviewed.

```sh
pnpm evals:from-bench <export.md> --conversation 3 --as scenario --id shower-quote-stall \
  --names "Qorvin Eldric Zindle,Qorvin" --addresses "14 Rosewood Avenue,Rosewood Avenue"
# Add --write to save the draft; use --as persona for a sweep persona.
# If there are no names or street addresses to declare:
pnpm evals:from-bench <export.md> --conversation 1 --as scenario --none-declared
```

The operator declares every real name and street address, including full names and any shorter
forms used elsewhere, through `--names` and `--addresses` (comma separated). Contact name fields
in the export are declarations too. Without a declaration or the explicit `--none-declared`
acknowledgement, conversion refuses to run. Declared details are replaced deterministically,
case-insensitively with Unicode whole-word boundaries, longest matches first. Runs of whitespace
(including line breaks and exported `<br>` tags) between declared words match too.

The tool automatically rewrites only phone numbers, email addresses, UK postcodes, links and
quote/thread references. It never guesses which words are names or streets. Descriptions such as
"It's sparking badly" and "My door won't close" stay intact. Postcode districts the harness cannot
locate become the out-of-area synthetic postcode `LN1 1AA`, so unsupported locations remain out
of area. The final scan checks declared details and reliable patterns in messages and metadata,
and refuses to print or write when any remain. Undeclared names and addresses can remain:
review every word before committing, and expand the declarations and regenerate when needed.

It reads the export's `## Conversation N` table: each run of customer messages is one turn's
burst, Ben's replies after it are its `sample`, and a reply carrying a quote link is the
`handyman approves` event. `--write` adds `2NN-<slug>.yaml` and `.md` at the next free number
from 200, marked `DRAFT: review before committing`, with the first message's clock, an invented
customer, house checks and TODOs for the bug's checks. Correct the samples to good replies and
remove the draft marker only after human review. `--title` sets the title; without `--id` the slug
comes from the first message.

Persona output has `reviewed: false`. The sweep loader refuses it until a human reviews every
word and sets `reviewed: true`; missing approval also fails. More drafts can be appended before
review. Use `--dir <private-directory>` for scenario drafts or `--personas <private-file.json>`
for persona drafts to override the repository destinations. Drafts belong in a private working
location until reviewed, never in a commit.

## What is real and what is fake

Each path of a scenario (the main path and each branch) is played on its own private PostgreSQL with
the production migrations, RLS and the application role, seeded with the dev seed
(`seedTestBusinesses`).

- **Real:** a signed Twilio webhook into the API (`createApp`), channel intake, the worker's desk with
  the production flags (`PRODUCTION_DESK_FLAGS`: the case router, the holding reply and the lead
  agent), the communication classifier, the queue's handlers including the quote agent and the
  handyman notifier, the eleven guards and the one outbound gate, the media import through the real
  Twilio media provider, and the handyman's offer and quote-approval routes.
- **Fake:** Twilio send and media download, voice, Stripe, documents and object storage (local
  recorders), product-page fetches (the `setup.pages` fixtures through the real extractor; unmatched
  links return 404), the vision model (each photo's description is the scenario's `describe`), the
  voice-note transcriber (each voice note's transcript is its `describe`), the call recording's
  transcriber (an answered call's transcript is its event's words), postcode
  coordinates (Nottingham's districts and two nearby, as a production `HANDY_POSTCODE_LOCATIONS`
  would place them), and the clock, which moves only as the conversation does.
- **What the customer already has** (`setup`: an open case, a quote drafted, sent or expired, a booked
  or finished job, a claimed job, an old marketing stop, a diary with few free days, a web form) is
  built before the scenario's clock through the same webhook, desk, API and quote page, with
  scripted models, so it costs nothing ([how](SCHEMA.md#how-the-runner-plays-it)). The report lists
  what was built and shows those earlier messages before the first turn.
- **The fixture handyman** is the seed's, given every job category as a skill, a 30-mile Nottingham
  radius and weekday hours, so the matcher offers a scoped job to someone the runner can approve as.
  These scenarios test the messaging, not the matching.
- **Not running:** the durable workflow runtime (the lead agent's nudges), phone calls other than a
  new caller's call Ben answers and a call-now (Ben's leg and the customer's, through to the call's
  transcript), and email. What a scenario needs from these is reported as not playable.

## Models and spend

A live run uses the production model layer as the environment configures it: `OPENROUTER_API_KEY`,
or `HANDY_MODELS_DIRECT=1` with `ANTHROPIC_API_KEY`. `--credentials <file>` loads only those two keys
from an env file of mode 0600; nothing else in the file enters the process, and no key is printed or
written. Product web searches use that live model layer; only page fetches are fixture-backed.

- Every call, each round of the lead agent's tool loop included, is booked on `beginGuard` before
  the next can start, under a hard cap per run (`--max-run-gbp`, default £1.50) and the machine's
  run lock, under the guard's 24-hour cap (`--max-day-gbp`). A spent cap, an unpriced call that ran or a missing meter stops the run.
  An HTTP refusal from the gateway stops only that conversation, records an error for retry, and
  lets the remaining scenarios run. An unusable model answer does not: it is product behaviour a scenario may need to see.
- Paid messaging runs share one budget per calendar month: £250, for the weekly run and a small run on each
  desk change ([`MONTHLY_BUDGET` in `spend.ts`](spend.ts)). A live run whose cap would pass it is refused before anything is
  driven. The count is read from the machine's guard ledger, so it holds on the machine that runs the paid sweeps; no
  durable ledger exists in CI. What the messaging runs have spent is logged before a live run; [`MESSAGING_BUDGET`](spend.ts)
  owns the count's start date and the run kinds counted.
- The guard refuses a run projected (3p per turn played, a branch's replayed turns included; scenario 01's
  live runs measured under 2p a turn) over its cap: narrow it with `--only`.
- The judge is one cheap call per reply (the router's model, Haiku), scoring tone 1 to 5 against the
  scenario's `judge` text and the turn's sample reply, with a one-line reason.

`--settings <key>=<value>,...` replays a change to the house rules (the captain's answer D1): only
the scenarios whose `depends_on_settings` names a changed key are played, each under the new values
([the format](SCHEMA.md#depending-on-the-house-rules)). For example, `--settings
calls.offer_threshold_pence=50000` replays the call-offer scenarios with a £500 threshold.

`--replay-quoted-split` composes each quoted-stage lead turn from the quoted skill's own text ([the quoted split](../../packages/agents/README.md#the-quoted-split-replay-only)), for replay comparison; the scored runs never pass it.

`--fake` runs the same path with scripted models playing an ideal desk ([`fake.ts`](fake.ts),
[`scripted-desk.ts`](scripted-desk.ts)), deterministic and free. The lead agent does what each
turn's expectations (`checks` and `sample`) call for, through the real tools and their guards: it
reads the jobs the customer named from their words (and the photos' descriptions), records a brief
the gate passes for them under their category, with every field the taxonomy needs, settles the
questions they answered, moves the case to ready on the turn that expects a quote, offers the call
when the sample makes the approved invitation, hands over to Ben when the turn expects it, reads the
quote when the reply names a figure or the link, stays silent on a `silent` turn, and sends the
sample. A reply a guard refuses is said again without what it named. The extraction pass finds
nothing more; the job list and the quote agent answer one line per job, so the draft has a line for
each and the handyman's approval sends its link. The case router reads a complaint, a new job from
a known customer and the open case it continues; the opt-out classifier reads a stop, an unsure
stop and a text-only preference off the words; the judge gives 4/5. Nothing is keyed on a
scenario's id. It books nothing on the machine's ledger and takes no lock.

The evaluation harness holds a fake run to a pass: every scenario not waiting on the captain passes,
except those `FAKE_UNPLAYABLE` in `fake.ts` names, each with why (`product:` a product behaviour
blocks the ideal reply, `harness:` the runner cannot play the turn, `fake:` the scripted desk cannot
express it). A fake run proves the path and the guards let an ideal desk through; it says nothing of
a live model's words. CI runs it (`play.test.ts`).

## Output

A summary table on stdout, with each scenario's critical and standard checks, and one line per tier
for the run: the critical checks against 100% (naming every one that failed), the standard ones against
90%, and the judge's mean tone against 4 out of 5 ([the tiers](SCHEMA.md#tiers)). Then
`eval-results/conversations-<time>-<id>/`:

- `report.md`: the tiers, then per scenario and path, every turn with what the customer said, each bubble Ben
  sent, the judge's score and reason, each check with its tier, pass or fail and what decided it,
  plus per-turn tool refusal reasons and details of new cards or held items for Ben;
- `report.json`: the same, with each path's full transcript, inspection record (described below)
  and the run's `tiers`;
- `calls.json`: every model call, its role, model and cost, and any error; after each round of the lead
  agent's tool loop, a `lead.trace` entry with the refusals its previous tools got, the tools it asked
  for and its closing answer. These entries summarize model rounds; executed tools, refusals and
  outcomes are recorded as spans in the inspection, rather than inferred from requested tools.

The report is written before the first scenario and after each one. The exit code is 0 when every
scenario passed or waits on the captain (`pending_captain`, not played), 3 when the spend guard or the budget refused or stopped the run, and 1 otherwise,
including a scenario that is `failed`, `incomplete` (a path stopped at a turn the runner cannot play
yet), `not_runnable`, `invalid` (the file does not read as a scenario) or `error`.
An action or judge error makes the scenario `error`, even if its checks pass; errors on replayed
turns count too.

Every path that opens a play carries a `handy.journey.v1` inspection: finished execution spans with external
trace identity, per-turn case/context and quote-version checkpoints, and stored decisions. The
record is retained on success and failure, including in sweep persona JSON. Coverage also lists
missing parent IDs; see [collector retention](../../packages/telemetry/README.md#collector-retention)
for retention and in-flight work semantics. The scripted and
live runners use the same inspector reader; only synthetic drama-range customers are accepted.
The [local test chat](../bench/README.md) renders and exports these records. Scripted call
costs are simulated and have provider `scripted`; they are not billed provider spend.
