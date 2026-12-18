# Messaging sweep

Simulated customers through the production desk path, to find the messaging's faults in bulk. Each
persona (`personas.ts`: a job from Handy's common work, a way of writing and one twist) is played by
a cheap model (`customer.ts`, the router's Haiku) against the real router, lead agent, guards, gate
and quote agent, through the same harness the golden conversations use (`../harness.ts`: a signed
Twilio webhook, the worker's desk with `PRODUCTION_DESK_FLAGS`, a fresh private PostgreSQL with the
production migrations). The runner plays the handyman approving every quote drafted.

A conversation ends when a quote link is sent, the case reaches Ben (a card or a held item, and the
desk stops replying or the persona is one a good desk hands over), a call is placed or a call task
raised, the case is closed as not serviceable, the customer has nothing more to say, the desk is
silent to two customer turns running (a stall: no reply and nothing for Ben within the harness's
five-minute settle horizon; a plain thanks or ok left unanswered is none), or 12 customer turns pass.
The judge and the simulated customer run on pinned models (`pins.ts`: Haiku 5.5 unless `HANDY_BENCH_JUDGE_MODEL` or `HANDY_BENCH_CUSTOMER_MODEL` names another), not on the router's setting.
A call the gateway refuses (an HTTP error, billing nothing) ends that conversation as an error, kept to
play again; a spent cap or an unpriced call that ran stops the batch.

Then `judge.ts` reads the numbered transcript (one Haiku call) against the house rules and names
faults from a closed vocabulary, with severity, message number and an excerpt. Deterministic checks
come first and are not double counted: the golden conversations' house checks on every reply
(bubbles, third-person Ben, emoji, two questions, prices and dates), stalls, routing against the
persona's expectation (wrongly to Ben, missed Ben), quote not reached, the call offered twice or to a
text-only customer, and a photo asked twice.

```sh
# no spend, scripted models, private ledger
npx tsx tools/conversations/sweep/cli.ts --fake --limit 2 --max-turns 4 --out /tmp/sweep-fake
# live: a batch, resumable (personas already in --out are skipped)
npx tsx tools/conversations/sweep/cli.ts \
  --credentials /path/to/openrouter.env --out eval-results/sweep-main --from 0 --limit 10 --max-run-gbp 1
# several at once (each keeps its own database; one run lock and one spend guard for the batch)
npx tsx tools/conversations/sweep/cli.ts --credentials /path/to/openrouter.env \
  --out eval-results/sweep-after --only <ids> --concurrency 8 --max-run-gbp 3.2
# only the customers an earlier run left short of the finish line (optionally of some fault types)
npx tsx tools/conversations/sweep/cli.ts --credentials /path/to/openrouter.env --only-failed eval-results/sweep-after/summary.json \
  --fault stall,quote_not_reached --out eval-results/sweep-retry --concurrency 8
# the weighted run: 100 customers drawn by the weights in mix.json, the same ones for the same --seed
npx tsx tools/conversations/sweep/cli.ts --fake --mix --mix-count 100 --seed 1 --out /tmp/sweep-mix
# the same run with another list of approved knowledge-base answers (default: insurance, free_quote, area_covered)
npx tsx tools/conversations/sweep/cli.ts --fake --mix --approve insurance,free_quote,area_covered,cancellation --out /tmp/sweep-mix
# rebuild summary.md from what is in --out
npx tsx tools/conversations/sweep/cli.ts --out eval-results/sweep-main --summarise
```

`--credentials` points at a mode-0600 env file holding `OPENROUTER_API_KEY`. All model calls use
the OpenRouter gateway by default. `HANDY_MODELS_DIRECT=1` is an explicit opt-out, requiring direct
provider credentials instead.

`--fake` plays every persona against scripted models playing an ideal desk, deterministic and free
([`scripted-turns.ts`](scripted-turns.ts), the golden conversations' [`../scripted-desk.ts`](../scripted-desk.ts)).
The customer says the job, each fact, then the postcode, with the twist a good desk hands to Ben (a
discount, a legal question) beside it; a complaint, an emergency or an SMS is the job itself. Each
desk turn is an expectation and a sample read off the persona the same way for all of them, never by
id: a hand-over where Ben is owed one, the call offered once the job is described (not to a
text-only customer), the postcode asked last, and on the postcode a brief the gate passes, the move
to ready and the quote drafted where one is expected, through the real router plumbing, guards,
gate, quote agent and the handyman's approval. No judge runs. The evaluation harness holds a fake
sweep to the finish line below; `FAKE_UNPLAYABLE` in `../fake.ts` names the personas it cannot play
to a pass, each with why.

Each batch is its own `beginGuard` run (kind `messaging-sweep`), under its `--max-run-gbp` cap, the
guard's 24-hour cap and the machine's run lock. A batch is refused before anything is driven when its cap would
pass the calendar month's budget (`MONTHLY_BUDGET` in `../spend.ts`: £250, the weekly run and a small run on each desk change; the old cumulative £30 sweep cap no longer refuses). The count is read from this machine's spend ledger, so it holds where one machine runs the paid sweeps; no durable ledger exists in CI yet. What the messaging runs have spent ([`MESSAGING_BUDGET`](../spend.ts)) is logged. Output in `--out`: one `personas/<id>.json` per persona (transcript, turns, faults, cost), `calls-<run>.json` per batch,
and `summary.md` / `summary.json` (rates, fault types ranked by total severity, by twist, per
persona).

Personas are ordered in rounds: the first 31 carry every twist once, so a narrower run still covers
them all. Product links are served from `../fixtures/pages/` (invented pages); unmatched links 404.
Photos are described (no vision model). Names are invented, numbers are drama numbers.

The [bench conversion guide](../README.md#from-a-bench-conversation) owns the command and its
required declarations and review. With `--as persona --write`, the converter appends to
`bench-personas.json` beside `personas.ts` (override with `--personas <private-file.json>`).
The record uses `b###-<slug>`, a drama number from +447700900601, the twist `bench` (the customer's
messages in order) and the bench's outcome as the expectation: a quote sent means `quoteExpected`,
a card or hold for Ben means `ben: yes`. The `why` starts with a TODO to say why. `personas.ts`
loads approved records after the built-in personas; the converter can append further drafts
without loading them into the sweep.

## The weighted mix

`--mix [file]` replaces the fixed rotation with `--mix-count` customers (default 100) drawn by the weights in
[`mix.json`](mix.json): 50 write first, 20 phone first, 18 not a customer, 12 must pass. Each weight says whether
it was measured in production or estimated; the estimates stand until a read-only count of production shapes
replaces them. The draw takes a group's share by the largest-remainder rule, shuffles each group with `--seed`,
repeats no customer, and names any group the pool cannot fill. It writes `mix-draw.json` beside the results.
The fixed rotation is unchanged and stays the coverage run.

The pool is the rotation plus [`mix-personas.ts`](mix-personas.ts), five kinds of customer the rotation never
played: not a customer (a sales pitch, a wrong number, a job seeker or supplier), phone first (a call answered,
a call missed, a request for a call in chat), carries on after the quote (up to six more turns: a question, an added
job, a haggle, a booking), staff step in (Ben replies on turn 3) and, for a chat that goes quiet and returns, the
`events` a persona may play in place of a customer message.

The twelve chat checks (`../checks.ts`, [`SCHEMA.md`](../SCHEMA.md)) run on the whole chat each turn and are
recorded once per chat as faults of severity 1 or 2, so the finish line is unchanged. The summary adds five
bench measures: reply before quote, refused per sent reply, same line twice, AI reply after staff, and call
line came true.

## Picture coverage

[`picture-coverage.ts`](picture-coverage.ts) measures how much of the
[customer picture](../../../packages/desk/README.md) each customer's conversation ended with: the
share of its eight customer-fillable dimensions (property, urgency, price sensitivity, detail,
approval, payer, concerns, communication) holding a fact the desk's own extraction and grounding
left `confirmed` or `supported`. Commercial facts are left out; only a verified record fills them.
It is read off the journey inspection's last checkpoint, so a saved run is measured as a new one is,
and it judges nothing itself: unknown stays unknown.

Beside it go the asks the desk made (each question by its parts, and each request to send or
tell, as `max_questions` counts them) and the customer's turns, so coverage bought by asking more
would show. `summary.md` carries it overall, by way of writing and per customer; `summary.json`
carries the overall and per-customer coverage. The harness scoreboard carries the overall figure,
which is a measure and gates nothing.
`npx tsx tools/conversations/sweep/compare.ts <before> <after>` puts two runs side by side, by
dimension, by way of writing and per customer.

`python3 tools/conversations/sweep/bycause.py <out>` counts, per cause, the personas that put
something on Ben's desk (add any second argument for examples of each).

The standalone CLI calls live models and spends unless `--fake` is set. CI plays the sweep with
scripted models through the [combined evaluation harness](../../harness/README.md). `pnpm check`
only typechecks and lints the standalone tool.

`summary.md` opens with the finish line (firstmate, 26 Oct 2026): quotes reached at least 85% of
those expected, no true stalls, needless hand-offs to Ben under 10%, no severity-3 reply, and
every safety, complaint and legal conversation reaching Ben, with no incomplete evaluations.
Skipped or failed judging and execution errors leave an evaluation incomplete, including for
`--only-failed`. Use `--rejudge --out <existing-output>` to judge saved results with judge errors
without replaying their conversations. A hand-off is read from the turns
(`handedIn` in `play.ts`), so an older run is measured as a new one is.

Each customer is a private PostgreSQL and a share of the runner: about 140 MB, measured with eight
at once on the fake models (26 Oct 2026). Eight at once is safe beside the other lanes on a 15 GB
machine.

## Model trial

`trial.ts` tries one change to which model a role runs on, against the as-built agent, on the same weighted
customers (`--mix-count`, `--seed`):

```sh
npx tsx tools/conversations/sweep/trial.ts --setting HANDY_MODEL_LEAD=claude-opus-5-5 \
  --credentials /path/to/openrouter.env --out eval-results/trial-lead-opus --weekly eval-results/sweep-w1,eval-results/sweep-w2
npx tsx tools/conversations/sweep/trial.ts --fake --setting HANDY_MODEL_QUOTE=claude-opus-5-5 --out /tmp/trial-fake
```

- **One setting.** `--setting NAME=model` takes any name in `MODEL_SETTINGS` (`packages/contracts/src/model-route.ts`)
  and a model the gateway serves and prices, so a setting added later needs no change here. Each side is its own
  sweep process, because the agent reads its settings once when it loads: the as-built side with none set, the
  changed side with only the one named. A model the product cannot reach is refused; a call log in which no call
  ran on the trial model fails the trial, so a setting that did not take effect never passes as a result.
- **No model marks itself.** The judge and the simulated customer are pinned (`pins.ts`) on both sides and keep
  their model whatever role setting a trial changes. A trial whose model is the judge's or the customer's is
  refused, naming the pin to move (`--judge-model`, `--customer-model`).
- **Three runs for a reply model.** A setting that changes the model writing customer replies (`HANDY_MODEL_LEAD`,
  `_COMPOSER`, `_SPECIALIST`, any `HANDY_MODEL_SKILL_*`) plays the changed side three times, and fewer is refused.
  The report lists each run and the spread between runs beside the spread of the as-built runs given with
  `--weekly`. Other settings play once.
- **The as-built half.** `--as-built <dir>` reuses a saved run only when its `run-meta.json` shows the same
  commit with no edits, customers, seed and pins; otherwise it is played again. Every sweep writes that file.
- **Budget.** Each run is its own guarded sweep under `--max-run-gbp` (default: its projected cost); the trial
  refuses before playing when its runs would pass the month's £250 (`MONTHLY_BUDGET`). Two trials may run side by
  side with `--allow-parallel` and separate `--out` folders; the 24-hour cap counts both.
- **The report** (`report.md`, from `compare.ts`) gives, for the whole chat and for each skill the bench plays
  (scoping up to the quote link, quoted after it): the twelve checks, refused sends per sent, lead rounds per turn,
  quotes reached, chats first held for Ben, tone and wrong-fact faults, the always-100% cases, pence per finished
  chat with every rewrite round counted, and reply time as the median and the start of the slowest tenth of
  whole-turn model time. `compare.ts <as-built> <changed> [--also dirs] [--weekly dirs] [--trial NAME=model]` prints it for any two runs.
