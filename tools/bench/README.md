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
checkpoints. The playground never sets it.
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

`pnpm bench:playground [--port 4396]` runs the bench as a private playground in the
foreground, on `http://127.0.0.1:<port>/chat/` and nowhere else. The page names the branch and commit it
runs, and says when the checkout has local changes. It runs the checkout it is started from, as it stands: nothing is checked out, reset or cleaned, so a
saved case is never touched. Reaching it from another device is not built.

It plays scripted and stub providers only. No model key reaches it, and the server refuses to start while any live
provider is configured, naming it ([`playground.ts`](playground.ts) `liveProviderIn`). Live paid turns are a
separate, later change.

It is one process: the launcher builds the page once from the checkout (`vite build`) into its own folder,
then becomes the bench server, which serves the page on the same port. The folder, `eval-results/playground`
by default, holds the built page and run output. It keeps no database: the server runs on an in-memory one in its own process, so no database process or
connection is opened and nothing is kept between runs. The scripted journeys run from the page with their
inspection. Mark bad saves a case as a plain file in `<folder>/cases`, which a restart on the same folder lists.

- **One playground per computer** comes from an operating-system file lock (`flock`, so Linux) on one fixed
  per-user file, `~/.handy-playground.lock`. `playground.sh` takes it before anything else exists, so a
  refused launch (exit 75, silent) creates no folder, and then runs the launcher in the same
  process, so the server itself holds the lock until it exits, whatever port or folder a second launch
  names. No marker from a parent is trusted. The server also binds its port exclusively (`claimPort`)
  before it touches any data.
- **Owned output**: the playground creates its folder and marks it (`claimFolder`). It refuses, and never
  clears, an existing folder without the mark, one that is or holds the checkout, or one holding a link,
  so the build's emptying of its own `web` folder can reach nothing else.
- **Loopback only**: the server refuses a `BENCH_HOST` other than `127.0.0.1`, and answers only its own Host
  and, for changes, its own Origin (`reachRefusal`).
- **Only invented contacts** are stored: webhooks, forms and staff writers check the same `+447700900xxx` list with
  no emails, and **New customer** hands out numbers from that range only.
- **Shutdown** drops the process's own database. There is no wrapper: SIGTERM or SIGINT
  reaches the server, which stops taking requests, answers the ones it admitted (a connection with
  an unfinished answer is kept, and one still open after 5 minutes is ended), runs the drain, closes the
  database and exits 0. It is a foreground process: Ctrl-C is the one way to stop it, through that drain. It also stops itself after 2 hours with
  no request that does something (the page's own polling does not count).
- **No credential** reaches it: the launcher starts every process (page build, server) with a few
  shell variables and the bench settings only (`playgroundEnv`), and the scripted server loads no key file.

## Write as a tenant or a landlord

**New household** puts an invented Handy Property household on the bench's database, through the code a
golden conversation's `setup.property` uses (`tools/conversations/household.ts`): a landlord with three
homes (let and on the plan with a saved card; let and off the plan; the landlord's own, no tenant), a tenant
in each let home and a vetted handyman. The playground's database is its own and in memory, so the household is
added to it as it stands, and each one takes new numbers from the `+447700900xxx` range and new addresses.

The **Write as** switch above the chat picks a new customer, a tenant (named by home) or the landlord. Each
keeps its own thread, which holds what that number wrote and what Handy sent it, so the price link a repair
sends the landlord is in the landlord's thread and not the tenant's. The switch counts what Handy sent the
other numbers since their thread was last open. Writing needs a live model: the scripted playground builds
households but answers no free chat. The turn view names the party on each turn and its skill (a tenant's
scoping reads as scoping with tenant context), and shows the landlord skill's tools with their effects.

## Play a property repair

The **Household** tab beside the chat plays a Handy Property repair from the tenant's report to the finished visit
(HAO-1855, part playground-property-flow). Write as a tenant, then:

- **Open as** lists every page link Handy sent the open party (the landlord's price link, the tenant's day-pick link)
  and, for a landlord, their own pages: homes, a home and visits. Each opens as the real page in the
  phone frame beside the chat. A landlord is signed in through the bench's stub (`?as=landlord-<number>`, known to the
  API for that household only); the price and day-pick pages are opened by the link alone, as for a person holding it.
  The tenant has no signed-in page.
- Approving with the plan's saved card books the tenant's day as the price is sent when it is within the landlord's
  limit; above it, or off the plan, the landlord pays on the fake card provider (`/__bench/pay/…`) on the price page.
- **Handyman** presses on the way, arrived and done on the booked job through the services his app calls. The tenant is
  told on the way and arrived and asked how it went; the landlord is asked to confirm the work.
- **Play whole repair** runs ten steps in order (`REPAIR_STEPS` in [`repair.ts`](repair.ts): report, days, price sent, price
  page, approve, booked, told, on the way, arrived, done) and stops at the first that fails, naming it. Scripted, the
  desk is handed the golden repair 284's two tenant turns; live, the same words reach the model. The household's
  timeline under it lists the payment, the booking, the handyman's steps and each party's messages.

Mark bad on a tenant or landlord turn saves the whole household as `setup.property` and each turn's writer as `as:`
(`householdReplay` in [`household.ts`](household.ts)); the case plays at the gate tier to the marked turn. The journey
`landlord-several-properties` stays pending (its door has no scoping steps for three flats' jobs), so three flats in
one chat can be typed live but not replayed.

## Mark bad

Each turn card in the journey inspector has Mark bad: it asks what went wrong (required) and what a good
reply says, offers one tick for each check it writes, and saves the turn and the customer turns before it
as a failing golden case. Cases are written to `BENCH_CASES_DIR` (default
`tools/conversations/scenarios`) as `NNN-marked-bad.yaml`; the Saved cases list shows each one. The
route accepts only a POST of JSON whose Origin is exactly the bench's own (`BENCH_ORIGIN`). A scripted journey is saved only at a turn that always runs: a turn that runs only when the desk asked, and the STOP journey, are refused. A chat with a photo, video or voice note
cannot be saved from a live customer; a scripted journey replays its own photos and events.

## Filing a fix for each saved case

Saving a case runs one command, `BENCH_ON_SAVE_COMMAND`, once, with two arguments: the case id and the
path of the saved file ([`case-fix.ts`](case-fix.ts) `runOnSave`). It is started without a shell and is
never given the case's words; the fix task reads them from the file. The command is configuration, not
code: Infinitary's inbox command is set there on the computer that runs the playground. A command that
fails is logged and the case stays saved.

The Saved cases list reads each case's state from git (`fixStateOf`), by the commit that adds
`tools/conversations/scenarios/<id>.yaml`:

- **Saved**: no commit carries the file yet.
- **Fix open**: a branch other than main carries it.
- **Fixed**: the file is on main.

### The fix brief

One crew task per saved case. Its job is to fix the desk, never to quiet the case.

1. **Reproduce.** Through the load queue, run
   `pnpm evals --tier live --only <id> --repeat 3` (the case file goes in
   `tools/conversations/scenarios` first). Record the passes out of 3.
2. **Did not reproduce.** A case that passes all 3 plays on main never fails there. Close the task as
   did not reproduce, with those counts; change no code and keep no case file.
3. **Fix at the root.** Change the code, prompt or skill that caused the bad reply. Never loosen the
   case's checks or its note without the captain.
4. **Rulebook.** A note that disagrees with [`docs/desk-rulebook.md`](../../docs/desk-rulebook.md) is
   not a bug to fix: ask the captain the rulebook question on a card and make no change until they answer.
5. **Join an open fix.** A case that matches a fix already open (same cause, same skill or tool) joins that
   task's branch and adds its file there; it opens no second fix.
6. **The case merges with its fix.** The fix's pull request adds the case file, so the case is `fixed`
   when that merges and not before.

### The merge bar

A fix's merge card shows only when all of these hold:

1. The case passes the captain's chosen live count (answer bar: 3 plays out of 3 by default) with
   `pnpm evals --tier live --only <id> --repeat 3`.
2. Every GitHub check passes.
3. The small live proof (the default selection of
   [`evals-harness-live.yml`](../../.github/workflows/evals-harness-live.yml), described in the
   [harness README](../harness/README.md#two-tiers)) keeps every item that passed on main.
4. The merge card shows the live counts, for the case and for the proof, and what the live runs cost.

## Source classification

The initial bench source was imported read-only from the existing untracked test chat on 4 November
2026, with firstmate's explicit instruction. The source files were reviewed before copying.
They contain invented parties, Ofcom drama-range phones, local fake provider credentials and no
captured conversations, customer photos or live credentials. No database, object-store contents,
chat records or other runtime data were copied. Machine-specific credential paths and a private
hostname were replaced with configurable paths/hosts. Existing synthetic fixture provenance remains
in `tools/conversations` and `packages/evals/journeys/media/README.md`.
