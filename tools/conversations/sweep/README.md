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
HANDY_MODELS_DIRECT=1 npx tsx tools/conversations/sweep/cli.ts \
  --credentials /path/to/anthropic.env --out eval-results/sweep-main --from 0 --limit 10 --max-run-gbp 1
# rebuild summary.md from what is in --out
npx tsx tools/conversations/sweep/cli.ts --out eval-results/sweep-main --summarise
```

Each batch is its own `beginGuard` run (kind `messaging-sweep`), under its `--max-run-gbp` cap, the
machine's 24-hour cap and run lock. A batch is refused before anything is driven when its cap would
pass the captain's messaging budget (`SWEEP_BUDGET` in `cli.ts`: £55 since 23 Oct 2026 across the
conversations, the bench and the sweep) or the sweeps' own cap (`sweepPence`: £11 for the first
sweep and £11 for its rerun). Output in `--out`: one `personas/<id>.json` per persona (transcript, turns, faults, cost), `calls-<run>.json` per batch,
and `summary.md` / `summary.json` (rates, fault types ranked by total severity, by twist, per
persona).

Personas are ordered in rounds: the first 31 carry every twist once, so a narrower run still covers
them all. Product links are served from `../fixtures/pages/` (invented pages); unmatched links 404.
Photos are described (no vision model). Names are invented, numbers are drama numbers.

`python3 tools/conversations/sweep/bycause.py <out>` counts, per cause, the personas that put
something on Ben's desk (add any second argument for examples of each).

A dev tool: it calls live models and spends, so it is never run in CI. `pnpm check` only typechecks
and lints it.
