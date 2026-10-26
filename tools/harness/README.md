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
pnpm evals --only-failed eval-results/harness/<run>/scoreboard.json    # what that run left failing
pnpm evals --shard 2/6 --out parts/2 && pnpm evals --merge parts         # the gate split, as CI runs it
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

A sweep customer is read as the sweep reads it (`finishLineMisses`). A golden path is read off its own
checks ([`scoreboard.ts`](scoreboard.ts) says how). The scoping fixtures measure the brief, so they
count in their own row and not in the finish line. A run passes when the finish line is met and every
set it played passed: every golden scenario's checks, every scoping fixture's graders, and the sweep,
which live is held to the finish line's rates and at the gate to every customer reaching it.

## Two tiers

- **The gate** (`--tier gate`, the default): the scripted models of `../conversations/fake.ts` and
  `../evals/scripted-lead.ts` play an ideal desk through the real production path, the router's
  plumbing, the lead's turn loop and tools, the guards, the gate, the quote agent's plumbing and the
  one outbound gate. What fails is the code, never the wording. It books nothing on the machine's
  ledger and takes no lock. CI runs it on every pull request, split across six jobs
  (`harness-gate-part`, each `--shard K/6`, balanced by how long each item takes) and merged into one
  scoreboard by `harness-gate` (`--merge`), the check that decides (`.github/workflows/ci.yml`). What the scripted desk cannot play is named, with why, in
  `FAKE_UNPLAYABLE` (`../conversations/fake.ts`): reported on the scoreboard as outside the gate, and
  held to the bar live.
- **Live** (`--tier live`): the model layer as the environment configures it. Use the product's
  gateway route, `OPENROUTER_API_KEY`, so photo and video description works; `--credentials` reads
  only the model keys from a 0600 env file. One `beginGuard` run (kind `eval-harness`) covers the
  three sets, under its `--max-run-gbp` cap (£5 unless raised), the machine's 24-hour cap and run
  lock, and it draws on the captain's messaging budget (`MESSAGING_BUDGET` in
  `../conversations/spend.ts`); a run whose cap would pass what is left of it is refused before
  anything is driven. Live, the sweep plays its first round (31 customers, every twist once) unless
  `--sweep-limit` says otherwise. A full live run (the golden set, the first round and the fixtures)
  costs about £16.

The three sets play at once, and the conversations share `--concurrency` (default 8) between them,
each on its own private PostgreSQL: about 140 MB a conversation, so eight at once fits beside other
work on a 15 GB machine.

`.github/workflows/evals-harness-live.yml` runs the live tier on main on demand (Actions,
or `gh workflow run evals-harness-live.yml -f max_gbp=3`), for when a batch of messaging work lands.
It needs the repository secrets `OPENROUTER_API_KEY`, `LANGFUSE_PUBLIC_KEY` and `LANGFUSE_SECRET_KEY`,
and the variable `LANGFUSE_BASE_URL` when Langfuse is not the EU cloud. Each dispatch is capped by
`max_gbp`, default £3. Nightly live runs return once the captain sets an ongoing monthly eval budget
and there is a shared durable spend ledger. Without a model key it says so and spends nothing.

## Output

`eval-results/harness/<run id>/` (or `--out`):

- `scoreboard.json`: the run (`EvalScoreboard` in `@handy-os/contracts`): the finish line, each set's
  row and the twenty worst failures; `scoreboard.md`, the same to read;
- `failures.json`: every failure, ranked, which `--only-failed` reads;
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
its output the scoreboard, with a child span per scenario, customer and fixture; and score events on
the ingestion API (which keeps them): the run, the finish line, each measure and each set on the
trace, each item's pass on its span. No full transcript is sent; only a failure’s short synthetic detail (at most 240 characters) for the
scoreboard accompanies ids, outcomes and numbers. `pnpm evals --merge <run dir>` sends a finished
run again.

The founder's scoreboard page (`/founder/scoreboard`, beside Settings, for the founder and Ben) reads
the latest run of each tier back from Langfuse's v2 observations API (the root spans of the last
fortnight), or from a results directory (`HANDY_EVAL_RESULTS_DIR`)
where Langfuse is not configured (`packages/evals/src/scoreboard-source.ts`).

## A bug becomes a test

Every bug found on the bench or later becomes a golden scenario or a sweep customer the same day,
with the real details rewritten: `pnpm evals:from-bench` ([how](../conversations/README.md#from-a-bench-conversation)).

Use `--names "Qorvin Zindle,Another Name"` to supply names that the export did not introduce.
They are rewritten case-insensitively wherever they occur. The final scan checks learned names,
a built-in list of common UK first names and surnames, supplied names, and numbered street addresses
case-insensitively in both scenario and persona output, including metadata. Unresolved matches block
printing and writing; supply any additional identifying names before converting an export.
