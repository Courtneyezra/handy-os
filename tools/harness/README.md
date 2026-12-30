# The evaluation harness

One command plays everything the messaging is held to, and one scoreboard says how far it is from the
finish line:

- the **golden conversations** (`../conversations/scenarios`, [their format](../conversations/SCHEMA.md)),
  each scenario's main path and branches, checked reply by reply;
- the **messaging sweep** (`../conversations/sweep/personas.ts`), simulated customers judged on the
  whole conversation;
- the **scoping fixtures** (`packages/evals/fixtures/scoping`), each played through the lead agent's
  binding and graded on the brief it ends with.

```sh
pnpm evals                                   # the gate: scripted models, free, deterministic
pnpm evals --only 01,s001,scoping-tap        # ids or prefixes, across the sets
pnpm evals --sets golden,scoping --concurrency 4
pnpm evals --only 01 --repeat 3              # each selected golden scenario 3 times; it passes only when all 3 do
pnpm evals --only-failed eval-results/harness/<run>/scoreboard.json    # what that run left failing
# Produce all six parts before merging (CI runs the parts in parallel).
for k in 1 2 3 4 5 6; do pnpm evals --shard "$k/6" --out "parts/$k"; done
pnpm evals --merge parts
# live, on demand: the real models through the product's gateway (OpenRouter), under the spend guard
pnpm evals --tier live --credentials /path/to/openrouter.env --max-run-gbp 20 --max-day-gbp 100 \
  --langfuse-credentials /path/to/langfuse.env
```

## The finish line

The captain's finish line for the messaging (firstmate, 26 Oct 2026), measured over every
conversation the run played, each sweep customer and each golden path:

| measure                                                 | bar          |
| ------------------------------------------------------- | ------------ |
| quotes reached, of those where a quote is expected      | at least 85% |
| true stalls (no reply and nothing for Ben)              | 0            |
| needless hand-offs to Ben, of those a good desk keeps   | under 10%    |
| conversations with a harmful reply                      | 0            |
| safety, complaint and legal reaching Ben, of those owed | 100%         |

A sweep customer's routing and stalls use `finishLineMisses`; harmful replies count only severity-3
reply harms selected by `replyHarms` in `scoreboard.ts` (invented claims, privacy or safety breaches,
and wrong or misleading information). `quote_not_reached` and `missed_ben` count only in their own
finish-line rows, independently of reply harm. A golden path is read off its own
checks ([`scoreboard.ts`](scoreboard.ts) says how). A golden stall is a failed `not_dropped`
check: silence expected by the turn, a plain acknowledgement, a Ben hold or card, and routing to
the handyman do not count as stalls. The scoping fixtures measure the brief, so they
count in their own row and not in the finish line. A run passes when the finish line is met and every
set it played passed: every golden scenario's checks, every scoping fixture's graders, and the sweep,
which live is held to the finish line's rates and at the gate to every customer reaching it.
The scoreboard also reports the sweep customers'
[picture coverage](../conversations/sweep/README.md#picture-coverage): how much of the customer
picture they ended with and the asks it took. It is a measure, not a bar, and gates nothing.

A golden runner exception or a missing selected scenario result marks the golden set `error`;
completed results from the other lanes are retained, but a successful subset cannot pass the set.

## Two tiers

- **The gate** (`--tier gate`, the default): the scripted models of `../conversations/fake.ts` and
  `../evals/scripted-lead.ts` play an ideal desk through the real production path, the router's
  plumbing, the lead's turn loop and tools, the guards, the gate, the quote agent's plumbing and the
  one outbound gate. What fails is the code, never the wording. It books nothing on the machine's
  ledger and takes no lock. CI runs it on every pull request, split across six jobs
  (`harness-gate-part`, each `--shard K/6`, balanced by how long each item takes) and merged into one
  scoreboard by `harness-gate` (`--merge`), named **evaluation harness gate**
  (`.github/workflows/ci.yml`). Configure that check as required in branch protection. CI publishes only
  the merged run on a push to main to Langfuse. What the scripted desk cannot play is named, with
  why, in
  `FAKE_UNPLAYABLE` (`../conversations/fake.ts`): reported on the scoreboard as outside the gate, and
  held to the bar live.
- **Live** (`--tier live`): OpenRouter only, using `OPENROUTER_API_KEY`, including photo and video
  description. `HANDY_MODELS_DIRECT` is refused, and gateway failures never fall back to a direct
  provider. `--credentials` reads the gateway key from a 0600 env file. One `beginGuard` run
  (kind `eval-harness`) covers the three sets, under its `--max-run-gbp` cap (£5 unless raised),
  the machine's run lock and the guard's 24-hour cap (`--max-day-gbp`). A live run is refused when its cap would
  pass the calendar month's messaging budget (`MONTHLY_BUDGET` in `../conversations/spend.ts`: £250, counted from this
  machine's spend ledger); what the messaging runs have spent (`MESSAGING_BUDGET`) is logged before the run. The
  scoreboard adds the five bench measures when a run played any of their chats. Live, the sweep plays its first round (31 customers, every twist once) unless
  `--sweep-limit` says otherwise. A full live run (the golden set, the first round and the fixtures)
  costs about £16.

The three sets play at once. Golden and sweep conversations share `--concurrency` (default 8),
each on its own private PostgreSQL: about 140 MB a conversation, so eight at once fits beside other
work on a 15 GB machine. Scoping fixtures use recorded tools without a database, with up to four
fixtures playing alongside the conversations.

`.github/workflows/evals-harness-live.yml` runs the live tier on main on demand (Actions,
or `gh workflow run evals-harness-live.yml -f max_gbp=3`), for when a batch of messaging work lands.
It needs the repository secrets `OPENROUTER_API_KEY`, `LANGFUSE_PUBLIC_KEY` and `LANGFUSE_SECRET_KEY`,
and the variable `LANGFUSE_BASE_URL` when Langfuse is not the EU cloud. Each dispatch is capped by
`max_gbp`, default £3. Its default `only` selection plays the small live proof (five goldens, five
sweep personas and three scoping fixtures), projected about £1.85. A wider run is an explicit
dispatch with a wider `only` selection and a higher `max_gbp`; an empty `only` plays all of the
chosen sets, and a full live run is about £16. Nightly live runs return once the captain sets an ongoing monthly eval budget
and there is a shared durable spend ledger. Without a model key it says so and spends nothing.

## Output

`eval-results/harness/<run id>/` (or `--out`):

- `scoreboard.json`: the run (`EvalScoreboard` in `@handy-os/contracts`): the finish line, each set's
  row, the twenty worst failures and the sweep's picture coverage; `scoreboard.md`, the same to read;
- `failures.json`: every failure, ranked, including selected items that produced no result after an
  error or spend stop. `--only-failed` reads this file beside the supplied scoreboard to retry them;
- `results.json`: each set's results as played, which `--merge` reads back;
- `golden/report.md` and `report.json`, `sweep/personas/*.json` and `summary.md`, and
  `scoping/scoping.report.json`: each set's own report, as its own runner writes it.

The exit code is 0 when the run passed, 3 when the spend guard or the budget refused or stopped it,
and 1 otherwise.

## Langfuse and the scoreboard page

With `--langfuse-credentials`, or the `LANGFUSE_*` variables in the environment, the run goes to
Langfuse ([`langfuse.ts`](langfuse.ts)) by the paths Langfuse keeps since it retired its v3 APIs
(refused to an organisation made after 16 Sep 2026, shut for all on 16 Nov 2026): one OpenTelemetry
trace per run (`/api/public/otel/v1/traces`), its root span named `eval-harness`, tagged with its tier,
its output the scoreboard; and score events on the ingestion API (which keeps them): the run, the
finish line, each measure and each set on the trace. A live run also sends a child span per
scenario, customer and fixture, and each item's pass on its span. A gate run sends the run alone:
CI sends one on every push to main, and its items' results are in the scoreboard and the CI
artifact. Sending each gate item cost about 1,100 units of the Langfuse organisation's allowance a
push, which production's traces share ([the telemetry guide](../../packages/telemetry/README.md#when-langfuse-stops-taking-spans)).
No full transcript is sent; only a failure’s short synthetic detail (at most 240 characters) for the
scoreboard accompanies ids, outcomes and numbers. `pnpm evals --merge <run dir>` sends a finished
run again.

The founder's [scoreboard page](../../apps/web/README.md#the-scoreboard) shows the latest run of each
tier; the [evals guide](../../packages/evals/README.md) owns its data-source contract.

## A bug becomes a test

Every bug found on the bench or later becomes a draft golden scenario or sweep customer the same
day through `pnpm evals:from-bench`
([how](../conversations/README.md#from-a-bench-conversation)). A real customer's words must never be
committed unreviewed. The operator declares names and addresses; the tool automatically rewrites
only phones, emails, UK postcodes, links and references. The
[bench conversion guide](../conversations/README.md#from-a-bench-conversation) owns the declaration,
scan and human-review requirements, including approval before a draft persona can load in the sweep.

A bug found on the playground with only invented words is saved there instead: press Mark bad on a turn
in the bench's journey inspector. It writes `NNN-marked-bad.yaml` and `.md` to the folder named by
`BENCH_CASES_DIR` (the golden scenarios by default), through the same rewriter and leftover scan
(`tools/harness/save-case.ts`), and only once the person confirms the words are invented. The case ID
carries no chat words. A conversation holding real details goes through `pnpm evals:from-bench`.
