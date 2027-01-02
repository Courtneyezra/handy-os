# Handy OS

Handy OS is an AI-native trades and handyman operating system. An enquiry comes in on any channel, the desk scopes it, Handy's AI prices it, the customer accepts and pays, and the job is booked, done, invoiced and recorded on the property. People step in only on exceptions.

This map is what builders read first. It holds the rules that cut across packages. Product rules live with their owner: each package's README, and [`docs/desk-rulebook.md`](docs/desk-rulebook.md) for what the desk does.

- [`STRATEGY.md`](STRATEGY.md): the Vision (which changes to accept or resist) and the Roadmap (one architecture on main, in eight milestones). Read it before you build or fix anything.
- AGENTS.md, STRATEGY.md and the desk rulebook win over every file in `docs/handover` and `docs/handoff`. Those are history, each marked by a banner, except `docs/handover/EVALS.md`, which stays live because CI cites it.

## The six one-agent build rules

Handy OS runs one agent with a folder of skills, not one agent per stage. Its build rules, checked against main in [the build map](mock-ups/stages/01_build-map/output/handy-os-build-map.html):

1. **One record at the centre.** Every change is an event; the record is the agent's memory.
2. **One agent with skills.** Never a second agent; the job's stage picks the skill and its tools.
3. **The agent proposes; code commits.** Only the price card, diary, ledger and gate write.
4. **Code decides first; the agent words it.** Not: write freely, then get refused.
5. **A skill earns its level on a score.** Signed journeys plus a test bench; auto after 100 cases.
6. **Every app is a view of the record.** People sit at four seats; lines run both ways.

Rules 1 and 3 hold in code today. Rules 2, 4, 5 and 6 are what the one-agent build still has to land.

## Module map

A pnpm monorepo. `boundaries.config.mjs` holds the map as data, and the lint fails an import it does not allow. Each package's README owns its rules, state and tests.

- [`packages/contracts`](packages/contracts/README.md): shared schemas, roles, events, routes, settings.
- [`packages/db`](packages/db/README.md): schema, migrations, `withBusiness`, `appendEvent`, `enqueueJob`.
- [`packages/identity`](packages/identity/README.md): roles, `can`, logins, addresses, homes, tenancies.
- [`packages/evals`](packages/evals/README.md): journey catalogue, spend cap, run lock.
- [`packages/domain`](packages/domain/README.md): pure business rules, no IO.
- [`packages/ui`](packages/ui/README.md): design tokens and components for both surfaces.
- [`packages/quoting`](packages/quoting/README.md): pricing engine, quote versions, quote links, the price writer.
- [`packages/scheduling`](packages/scheduling/README.md): availability resolver, bookings, job notices.
- [`packages/money`](packages/money/README.md): double-entry ledger, invoices, payments, the one ledger.
- [`packages/comms`](packages/comms/README.md): channel adapters, templates, the one outbound gate.
- [`packages/desk`](packages/desk/README.md): conversation record, lexicon, guards, Ben's exceptions queue.
- [`packages/telemetry`](packages/telemetry/README.md): OpenTelemetry for both processes.
- [`packages/compliance`](packages/compliance/README.md): processors, retention, erasure, task types.
- [`packages/agents`](packages/agents/README.md): model layer, router, turn loop, the one agent's skills.
- [`packages/orchestration`](packages/orchestration/README.md): customer picks, the Feed, job progress, Ben's draft.
- [`apps/api`](apps/api/README.md): typed routes, auth middleware, webhooks.
- [`apps/worker`](apps/worker/README.md): the only process that consumes the queue and runs agents.
- [`apps/web`](apps/web/README.md): customer pages, the handyman app, the desk and the founder's dashboards.
- [`apps/website`](apps/website/README.md): the public website, built as static HTML.

## Dependency rule

- `domain` imports nothing: no workspace package and no node builtin.
- `contracts` imports no workspace package. `db` imports `contracts` only.
- `identity`, `quoting`, `scheduling`, `money`, `comms`, `desk` and `compliance` import `domain`, `db`, `contracts`, and each other.
- `agents` imports the other packages' services, never `db`: an agent can never reach a table.
- `telemetry` imports no workspace package; the services, `agents`, `orchestration` and the apps may import it.
- `apps/*` import packages, never each other. `apps/web` imports only `contracts`, `domain` and `ui`; `apps/website` imports only `contracts`.
- Every cross-package import is the package's name (`@handy-os/db`) or a subpath its `package.json` exports (`@handy-os/db/testing`). Never a path into another package's `src`.

## The one-path rules

Each of these happens in exactly one place. Do not add a second.

- **One event path**: `appendEvent` in `packages/db`. A row change and its typed event in one `withBusiness` transaction. Enforced by the database.
- **One business scope**: `withBusiness` in `packages/db`. One transaction, one business. Enforced by the database.
- **One permission check**: `can` in `packages/identity`, over the role table in `packages/contracts`, and over scoped grants (`access_grants`) for one operation on one subject. Built; issuing a grant is switched off (`identity.scoped_grants`).
- **One gate**: `sendMessage` in `packages/comms`. A message leaves only through it. Enforced by the lint.
- **One price writer**: `packages/quoting`'s `price-writer.ts`. Enforced by the lint.
- **One resolver**: `dayCapacity` and `capacityOverDays` in `packages/scheduling`. Built.
- **One placer**: `placesFor` in `packages/orchestration` (`places.ts`) chooses every handyman and day at booking, over the resolver and the day timeline (`insertOrdered` in `packages/domain`); callers commit through today's writers. Built, switched off: it answers null while `allocation.strategy` is `as_built`.
- **One booking-event door**: `appendBookingEvent` in `packages/scheduling` writes `booking.confirmed`, `booking.moved`, `booking.handyman_changed` and `booking.released` and, with `routing.lone_visit_charge` on, queues the job's `lone_pay.recheck` in the same transaction. Enforced by the lint, which also refuses a held or spread event in a file that names one of the four.
- **One agreed pay**: `agreePay` in `packages/money` writes a handyman's pay, and `liveAgreedPay` reads it. Built.
- **One ledger**: `postEntry` in `packages/money`. Money moves only as postings. Enforced by the database.
- **One effect key**: `recordEffect` and the functions beside it in `packages/db/src/effect-intents.ts`. An outside effect is recorded under one durable key in `effect_intents` before the provider is asked, and only the caller that claims the key asks for a charge or a refund. Saved-card charges and refunds send under a key (`chargeOnce`, `refundOnce` and `cardRefundOnce` in `packages/money`). Every hosted payment is keyed before it is put up (`payableOnce`); putting one up moves no money, so it is asked again under the provider's same idempotency key, and its webhook settles it by that key. The gate's messages stay on the turn reservation and join in a later change. An unknown outcome is held, never sent as a new effect: recovery only reads what the provider holds under the key. Enforced by the lint and the database.
- **One settings writer**: `writeSetting` in `packages/db`, for a key in `SETTINGS_REGISTRY`, with its history in `setting_versions`. Enforced by the lint and the database.

### How the event path is enforced

- The event vocabulary is closed (`EVENT_REGISTRY`, `packages/contracts`). `appendEvent` refuses a type outside it, a payload of the wrong shape, and an actor that is not `party:<uuid>`, `agent:<name>` or `system:<name>`.
- `events` is append-only: the database refuses an UPDATE, a DELETE or a TRUNCATE. The database also refuses a commit that changed a domain row without an event in the same transaction, whose subject is that row.
- The lint refuses an insert into `events` or `event_outbox` outside `appendEvent`'s own file.
- Integrations are fed from `event_outbox`. The worker consumes the desk's topic; nothing consumes any other yet.
- `appendEvent` sends a `pg_notify` (ids only, held until commit) that the API fans out to `GET /v1/desk/live`; polling stays as the fallback.
- An event payload carries ids and state, never contact details or words a person wrote. The event record cannot be erased, so personal data stays in the row it points at.

### How the effect key is enforced

- `effect_intents` has one row per `(business, effect_key)`. The database holds `submissions` to 0 or 1, and to 0 exactly while the state is `intent`, so a second submission of one key cannot be written.
- `claimEffect` locks the row and moves `intent` to `submitting` in its own transaction, committed before the provider is called. A second worker, or a retry after a restart, reads that state and sends nothing.
- A claim whose answer was lost is `submitted_unknown`. A claim older than five minutes is held as unknown by the next caller that reaches its key (`holdStaleEffect`); no worker pass sweeps them yet, and `holdStaleEffects` is there for one.
- The lint refuses an insert or update of `effect_intents` outside `effect-intents.ts`.

### How business separation is enforced

Two businesses sit in every test database, so a missing filter returns someone else's rows and a test sees it.

- Every table but `businesses` has `business_id NOT NULL` and primary key `(business_id, id)`. A foreign key is `(business_id, x_id)`, so a row cannot point across businesses.
- Row-level security is enabled and forced on every table, keyed on a per-transaction setting only `withBusiness` sets. With no business named, a query sees and writes nothing.
- `handy_app` can read, insert and update. It cannot delete, and cannot update the event record or the ledger.
- The one exception is the job queue (`queue.jobs`, its own schema), read by the worker across businesses; each job runs inside `withBusiness`.

## Recipes

**Add a table.** Add it to `packages/db/src/schema.ts` with `business_id`, the `(business_id, id)` primary key and business-scoped foreign keys. Add its name to `DOMAIN_TABLES` and at least one event type to `EVENT_REGISTRY`. Run `pnpm db:generate`, then `pnpm --filter @handy-os/db exec drizzle-kit generate --custom --name guard_<table>` and put `SELECT handy_apply_guards();` in the file it creates. Add a row of it to the seed (`packages/db/src/seed.ts`). `pnpm test` fails until all of that is done.

**Change state.** Inside `withBusiness`, change the row and call `appendEvent` with the row's id as `subjectId`. Give the event an idempotency key that is the same when the same change is retried. A `withBusiness` transaction is one database connection: await its queries one at a time, never through `Promise.all`. `pg` 9 refuses a query sent while another is running, and so does the test database.

**Add a setting.** Add its key to `SETTINGS_REGISTRY` in `packages/contracts/src/settings.ts`, give it a typed reader with a default in the owning package, and write it only through that package's setter, which checks the value and calls `writeSetting`. Never insert or update a `settings` row.

**Add a role or a capability.** Edit `ROLES`, `CAPABILITIES` and `ROLE_CAPABILITIES` in `packages/contracts/src/roles.ts`. Never compare a role's name to decide access; ask `can`.

**Add a package.** Add its directory and its entry in `boundaries.config.mjs`, and a row in the module map above.

## Review finish line

1. **Finish line first.** Every plan part lists its outcomes as a numbered acceptance list, each with the scenario or test that proves it, and names what it depends on that must already be on main. A part whose dependency is missing is split or sequenced before it starts. The reviewer judges the change against that list; a rule the list does not name becomes a follow-up, never a fix round.
2. **Only errors block.** A finding blocks only when it breaks an item on the acceptance list, leaks data, loses money or a message, or blocks a rollback. Warnings and info go into one follow-up task per change and appear on the merge card; they never start a fix round.
3. **Three rounds.** After three review rounds with findings, or when a finding returns after one fix, the change stops. The first mate makes the engineering call (ship what meets the list with the rest filed, cut scope, or redesign) and brings the captain only a product question.
4. **One behavior per change.** A roadmap slice ships as several changes, each adding one behavior and staying under about 1,500 hand-written lines. New test or eval machinery merges on its own before the feature that uses it.
5. **Scores and CI decide.** A feature that reads customer wording is judged by a fixed labelled set of messages and a pass rate agreed in its plan, with unclear messages routed to Ben. GitHub's checks are the test proof; no change repeats its tests ten times on the shared computer.

## Running the checks

Node 24 and pnpm (the version in `package.json`). No service, credential or network is needed: most tests use an embedded Postgres (PGlite), one per test file. Tests that need a real PostgreSQL share one private server per run, started from packaged binaries when a file first asks; each file gets its own database cloned from a migrated template, and the server and its data go when the run ends, however it ends (`tools/test-postgres.ts`). A run uses at most two workers, however it is started (`vitest.config.ts`).

```
pnpm install
pnpm check          # everything CI's check and test jobs run, in order
pnpm lint           # ESLint, including the dependency-boundary rule
pnpm format:check   # Prettier (pnpm format to fix)
pnpm typecheck      # tsc, strict, the whole workspace
pnpm test           # vitest
pnpm db:check       # the migrations are what the schema generates
pnpm web:build      # the web app builds
```

CI (`.github/workflows/ci.yml`) runs the same on every pull request and every push to an `inf/` branch. Every gate is at zero: no baseline of known failures, no counted errors. Once lint, format, the type check and the migrations pass, it runs `pnpm test` in five parts at once (`pnpm test --shard=N/5` runs one part here). On pull requests and `main`, a further job runs the iPhone browser journeys (`pnpm e2e:iphone`, see `tools/e2e/README.md`). A pushed `inf/` branch that changes `apps/web`, `packages/ui`, `tools/e2e` or the photo command also runs the Screen photos workflow (`tools/photos/README.md`). A pushed branch has checks of its own: wait for them, and never record a branch as having no checks.

### One full check at a time

Run lint, the type check and tests through `pnpm lint`, `pnpm typecheck` and `pnpm test`, never `tsc`, `eslint` or `vitest` directly. On Linux, `tools/check-turn.mjs` makes a full run wait until no other full check is running and 4 GB of memory is free. It gives up after 30 minutes of waiting, running nothing. It stops a lint or type check after 20 minutes, and a test run after 75, with everything it started. `pnpm lint <files>` and `pnpm test <test files>` that name only files are quick checks and take no turn. Waiting counts against your shell's time limit, so give a full run a long one or run it in the background. Do not simply rerun a check that was stopped or gave up: find out why, or push and let GitHub's checks prove the change.

## Running the evals

```
pnpm evals:list     # check every journey and the rulings record, and list them
```

That plays nothing and spends nothing. The on-demand `pnpm evals:quality` runner calls models under the existing spend guard; checks remain scripted. Live runners start through `beginGuard` (`packages/evals`); the defaults and per-runner limits are in `packages/evals/README.md`. The separate CI eval gate's modes are documented there too. A phase is done when the journeys named for it are green. A rule a module claims to implement cites the journey that proves it.

## Spec assets

These are copies of the signed specification. They are not edited to fit the code.

- `docs/rulings.md`: the captain's 290 numbered answers on what the desk should do. Where it came from, how to tell whether it is behind, and its classification pass: `docs/rulings-provenance.md`.
- `docs/desk-rulebook.md`: the desk's rules by stage of a chat, each with its sources. Signed in part: on 12 Dec 2026 the captain signed the rules from F1 to C12 with no open disagreement and no design-audit source (Q5, a design-audit proposal, was held). Every other rule keeps its status: `signed` on a record answer or standing direction, otherwise `new` or `conflict`. A new decision changes the rule, which stays `new` until the captain signs it; code that departs from a rule is a code defect.
- New desk decisions enter `docs/desk-rulebook.md` in the same pull request that changes the code, a test or a journey for them: a rule added or changed, with its source, or an answer marked overtaken. A decision that is not in the rulebook is not a rule the desk follows. `pnpm evals:list` and `pnpm test` fail when code, a test or a journey cites an answer the rulebook marks overtaken (`packages/evals/src/overtaken.ts`); cite the rule that replaced it. The citations already there are frozen in `packages/evals/overtaken-baseline.json`, and the file shrinks as they are fixed.
- `packages/evals/journeys/`: the signed journey catalogue. The fifteen desk journeys are re-signed against `docs/desk-rulebook.md`: each checkpoint cites its rule in `rules` (but two Feed checkpoints of quote-to-booking, which are no desk rule), and `apps/worker/src/desk-journeys-signed.test.ts` plays the seven that are not pending from the signed file; `apps/worker/src/watch-journeys.test.ts` plays the two of the watch skill, `apps/worker/src/aftercare-journeys.test.ts` the seven of the aftercare skill, `apps/worker/src/booking-dispatch.test.ts` plays B16 through the worker and outbound gate, `apps/api/src/desk-home.test.ts` plays the Ask the desk bar's, `apps/worker/src/email-journeys.test.ts` plays the email conversation through the real email intake, `apps/worker/src/found-work-journeys.test.ts` plays work found on a booked job, and `tools/v1/growth-draft-to-paid.test.ts` plays the growth skill's weekly draft to a paid job through the real worker. `apps/worker/src/team-journeys.test.ts` plays the two of the team skill. Six pending scenarios come from the desk design audit. Each file's sha256 is in `packages/evals/journeys.signed.json`.

## Data protection

- **No real customer data in this repository, ever.** Not in a fixture, a test, a seed, a document, a screenshot or a commit message. Test people are invented; test phone numbers are in Ofcom's drama ranges (`+447700900xxx`, `+441632960xxx`); test email addresses are under `.invalid`.
- **Nothing is copied from the old repository without a classification pass.** Before a file from `handyservices-app`, its database or its documents lands here, read it for names, phone numbers, email addresses, postcodes, thread and quote references, photos and credentials. Remove what identifies a person and record what was removed and why next to the copy (`docs/rulings-provenance.md` is the pattern). A file that cannot be classified is not copied.
- Test photos are free-licence images with their source on record (`packages/evals/journeys/media/README.md`). Never a customer's photo.
- **Production's keys are read only with a person's yes.** The project's Railway hook (`.claude/hooks/railway-production-guard.mjs`) holds a call that would read or change an environment's variables until a person says yes. A staging call names its environment (`-e staging`) and goes ahead; `railway logs` never waits (`docs/deploy.md`, "Production's keys need a person's yes"). It also holds a call that would create, change or remove a public domain, staging named or not: staging's API and worker keep none, and `pnpm staging:ready` finds the web address by listing (`docs/staging.md`, "Find the web address and check readiness").
- No non-production database ever holds a real person, except staging may hold phone, email and WhatsApp name identifiers of allowlisted consenting testers (the founder, Ben and named test handymen in STAGING_ALLOWED_PHONES / STAGING_ALLOWED_EMAILS). Refuse every non-allowlisted inbound identifier before storage. Staging data is never copied anywhere and the staging database is wiped when sign-off ends.

## Open questions

- **Merchant of record.** The working assumption, set 6 Oct 2026 and pending a UK tax adviser's confirmation: Handy sells the job itself as principal, with the VAT Flat Rate Scheme as a bridge, and each handyman is its self-employed subcontractor. `packages/money` is built on that. The agent/marketplace model is a documented fallback, not a build target (`packages/money/README.md`); do not build towards it.
