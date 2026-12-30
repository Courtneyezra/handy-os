# Local messaging bench and journey inspector

This local test chat drives synthetic customers through the real channel API, worker, guards and
outbound gate. All delivery, card payment and voice providers are fakes. The full inspector is
available only for `+447700900xxx` customers. Never enter real customer details or upload their media.

Run the free deterministic journeys:

```sh
pnpm bench:api --scripted
pnpm bench:web
```

Open <http://127.0.0.1:4396/chat/> and select **Journey inspector**. Choose a golden journey and
**Run scripted journey**. The curated cases cover a multi-job enquiry through quote approval and
link delivery, electrical danger, an exact STOP with later contact control, and a yes to a call now
with each way Ben's office leg can go on the fake voice provider (`216-call-now-ben-leg`: he presses
1; he answers without pressing; his voicemail answers; the customer writes before he presses). Main paths and
branches have separate inspectors. This proves instrumentation and scripted behavior, not model quality.

Every retained step is expandable, with complete input/output text. The timeline includes messages,
model calls, tools and their execution receipts, guards, stored decision reasons, case revisions,
context signals/readings/evidence, quote versions and their pricing inputs and factors. Cost on a
model row is fractional pence; scripted costs are simulated, with provider `scripted`, and no provider
is billed. JSON and Markdown exports contain the complete evidence, including trace/span/parent IDs.
Channel timestamps use the scenario clock; span timestamps use wall-clock execution time. Checkpoint
order preserves the journey order across those clocks. Requested `send_message` tools are distinct
from the recorded outbound messages and gate results.

For free-form live model chat, omit `--scripted` and supply a private credential file:

```sh
pnpm bench:api --credentials /path/to/openrouter.env --max-day-gbp 100
```

Every live provider call goes through `beginGuard` and the existing provider spend meter. The default
run cap is £5; set `--max-run-gbp` (or `BENCH_CAP_GBP`) to change it. The day cap is explicit via
`--max-day-gbp` (or `BENCH_MAX_DAY_GBP`). Credential files must be mode 0600.
On SIGINT or SIGTERM, the bench refuses new provider attempts and drains active work before finishing
the guard and releasing its spend lock; let that shutdown finish before starting another live run.
The bench is local tooling, excluded from production builds; do not expose its stub sign-ins publicly.
`BENCH_API_PORT`, `BENCH_WEB_PORT` and `BENCH_ORIGIN` allow a second isolated bench without touching
another running instance. `BENCH_ALLOWED_HOST` optionally allows a specific development hostname.

The bench places a postcode by its outward district ([`postcodes.ts`](postcodes.ts)): any full
postcode in NG1 to NG25, DE7 or DE72 lands within the demo handyman's 30 miles, so its quote is
offered to him to approve. A postcode outside those districts is unplaced, as a postcode missing
from production's `HANDY_POSTCODE_LOCATIONS` is: no handyman fits the job, the price stands unsent,
and the customer is told "We'll come back to you".

`BENCH_PERSIST=1` keeps the synthetic database, objects, chat, complete trace history and inspection
checkpoints under ignored `eval-results/bench-data`. Give each bench its own `BENCH_DATA_DIR`.
See [collector retention](../../packages/telemetry/README.md#collector-retention) for coverage limits.
Older persisted sessions that predate trace persistence cannot recover old spans.
Keep exports before discarding the local data directory.

`pnpm test` runs `journeys.test.ts`: each curated case plays the production path with scripted models,
then checks messages, execution lineage, decision reasons, context, quotes, call costs and exports.
The existing CI harness also retains golden `report.json`, both call ledgers and sweep persona JSON,
including their inspection evidence, as artifacts. CI makes no live call for these journeys.

For real conversations, use Ben's compact
[conversation explanation view](../../apps/web/README.md#conversation-explanations).

## The playground

`pnpm bench:playground --ref <branch|commit> [--port 4396]` runs the bench as a private playground on the
first mate's computer, reached over Tailscale (`tailscale ip -4`; `BENCH_TAILSCALE_ADDR` must be one of its
addresses) at `http://<tailscale address>:<port>/chat/`. The page names the branch and commit it runs. The
ref must already contain the playground (its own `server.ts` is what runs).
It is one process the launcher owns: the page is built once from the checkout (`vite build`), and the bench
API serves it on the same port, so there is no separate page server. The checkout, built page, data and run
output live under `eval-results/playground`. One playground runs at a time on the machine: a lock file in the
user's home refuses a second launch from any worktree while the first runs.

- Only loopback and the Tailscale address may be bound ([`playground.ts`](playground.ts) `checkBind`); the
  process listens on the Tailscale address. Anything else is refused at start.
- Live models use staging's OpenRouter key, read from the Railway sign-in (project handy-os-staging, environment
  staging, service worker; the CLI must be signed in) into that process's environment only: never printed or
  written. Every call goes through `beginGuard`. The cap is `--month-gbp` (default 100) per 30 days over the
  machine's spend ledger, and a day cap of a fifth of it. Provider calls run one at a time. Each request's
  worst-case cost is read off the request itself where the gateway client builds it (its exact body at the
  model's input price, its own output limit, its searches), held against the run, day and monthly caps before
  the request is sent and released once the real cost is booked, or the call fails. A request that does not fit
  is never sent, and a model with no price is refused. At a cap the page refuses new turns and says why, both
  for a send the page is refused and for a turn whose model call was refused later; the refused text and
  attachment stay in the box.
- Only invented contacts are stored: the channel parsers get an allowlist of the `+447700900xxx` range and no emails.
  Browser changes need the playground's own origin (`BENCH_ALLOWED_HOST` adds a MagicDNS name).
  Staff, landlord and channel writers read the same list, and direct and forwarded intake pass the same parsers.
- **New customer** writes a fresh invented customer and conversation through the intake path into the
  database already running; customers are `+447700900xxx` numbers only, nothing is wiped, and the page says so
  when the range is used up.
- With no request that does something for 2 hours (the page's own polling does not count) the bench stops
  itself and drains spend as on SIGTERM. The launcher signals only that process; it drains, closes PostgreSQL
  and exits, and the launcher waits for the whole group to be gone.

## Source classification

The initial bench source was imported read-only from the existing untracked test chat on 4 November
2026, with firstmate's explicit instruction. The source files were reviewed before copying.
They contain invented parties, Ofcom drama-range phones, local fake provider credentials and no
captured conversations, customer photos or live credentials. No database, object-store contents,
chat records or other runtime data were copied. Machine-specific credential paths and a private
hostname were replaced with configurable paths/hosts. Existing synthetic fixture provenance remains
in `tools/conversations` and `packages/evals/journeys/media/README.md`.
