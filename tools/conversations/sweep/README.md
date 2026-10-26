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
five-minute settle horizon), or 12 customer turns pass.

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
# rebuild summary.md from what is in --out
npx tsx tools/conversations/sweep/cli.ts --out eval-results/sweep-main --summarise
```

`--credentials` points at a mode-0600 env file holding `OPENROUTER_API_KEY`. All model calls use
the OpenRouter gateway by default. `HANDY_MODELS_DIRECT=1` is an explicit opt-out, requiring direct
provider credentials instead.

Each batch is its own `beginGuard` run (kind `messaging-sweep`), under its `--max-run-gbp` cap, the
remaining messaging budget as its daily allowance and the machine's run lock. A batch is refused before anything is driven when its cap would
pass the captain's messaging budget (`SWEEP_BUDGET` in `cli.ts`: £100 since 23 Oct 2026 across the
conversations, the bench and the sweep) or the sweeps' own cap (`sweepPence`: £11 for the first
sweep and £17 for its rerun). Output in `--out`: one `personas/<id>.json` per persona (transcript, turns, faults, cost), `calls-<run>.json` per batch,
and `summary.md` / `summary.json` (rates, fault types ranked by total severity, by twist, per
persona).

Personas are ordered in rounds: the first 31 carry every twist once, so a narrower run still covers
them all. Product links are served from `../fixtures/pages/` (invented pages); unmatched links 404.
Photos are described (no vision model). Names are invented, numbers are drama numbers.

`python3 tools/conversations/sweep/bycause.py <out>` counts, per cause, the personas that put
something on Ben's desk (add any second argument for examples of each).

A dev tool: it calls live models and spends, so it is never run in CI. `pnpm check` only typechecks
and lints it.

`summary.md` opens with the finish line (firstmate, 26 Oct 2026): quotes reached at least 85% of
those expected, no true stalls, needless hand-offs to Ben under 10%, no severity-3 reply, and
every safety, complaint and legal conversation reaching Ben. A hand-off is read from the turns
(`handedIn` in `play.ts`), so an older run is measured as a new one is.

Each customer is a private PostgreSQL and a share of the runner: about 140 MB, measured with eight
at once on the fake models (26 Oct 2026). Eight at once is safe beside the other lanes on a 15 GB
machine.

`--langfuse-credentials <0600 env file>` sends the run's scores to Langfuse (`langfuse.ts`: the
`LANGFUSE_*` names; ids, outcomes and numbers, never a transcript). Without it nothing is sent.
