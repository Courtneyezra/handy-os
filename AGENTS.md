# Handy OS

The operating system for home services: AI coordinates the work, skilled people do it.

A customer's enquiry comes in on any channel, the desk scopes it, Handy's AI or Ben prices it, the
customer accepts and pays a deposit,
the job is booked from his diary, tracked to completion, invoiced, and recorded on the property. The
people who run the business see all of it and step in only on exceptions.

This repository replaces `handyservices-app`. It is being built in phases; **this is phase 0, the
foundations**. What exists is the scaffold, the core data model, the event record, roles, the
specification, the channel layer, the ledger with the money rules, the pricing engine with quote
versions, the customer's quote page with book-and-pay through the payment provider, Ben's desk,
one screen that holds all its work, with the 8am brief, and the founder's week and settings. No handyman prices or approves a quote: only Handy's AI or Ben does, and Ben gets a draft still unsent after two days only where the system has no next step for it.
Ben resolves and reassigns from his exceptions queue, and decides what becomes of a held
message. Ben cancels a job we cannot do from its page before the work starts: one press frees the handyman's day, tells him and the customer, and refunds everything the customer paid at once, at any amount, as the Handy Guarantee promises; a refund the provider does not confirm stays on his queue. A job posts itself to the handymen's Feed, the first tab of the handyman app, as soon as it has a quote (one moved from the old app waits for its next quote version): and a
handyman sees one there only when it is booked for him or up for grabs, with nothing to price or time; the time it really took is recorded once it is finished, and the founder takes posts
down from the desk's Feed page (posting tips and staged jobs is parked). Under customer picks Handy's price goes out with no handyman approving it: the system approves the draft (`agent:picks`), a complex one included, though a price a tenant would be sent, on a job that could not become the landlord's, waits for Ben; while no handyman fits a job its price stands unsent, the customer is told once and no card goes up; the customer books it at once, and paying for it books the day to the handyman whose diary holds it, who has an hour to hand it back before the claim reopens on the Feed; with Let us pick she pays less on labour and names no day: a day is held, suitable handymen pick one on the Feed, and if none has, the held day is booked to its holder three days before it, and a handyman with a free time inside 48 hours may ask her to take it earlier, which moves nothing without her yes within two hours; one with only a guide range is Ben's. No handyman names a price of their own. A price can follow the customer's cell (whose property, price leaning, returning or new) by a factor on labour that the measuring agent sets from bookings, widening one step at a time as they prove it, with no fixed cap; it is off until the founder switches it on, which needs the founder's word that the privacy notice's price paragraph, printed while it is on, is signed off (`quoting.customer_price`). The one-at-a-time offer chain is retired, except a night make-safe visit's, which asks two on-call handymen and then Ben for ten minutes each. Work a landlord asks for in chat at a home they let is placed there as theirs to pay for. Tenant liaison is the tenant's day picker (below), sold as an extra on a landlord's own job at a home on their record and nowhere else: free on a home of their running plan and on their first paid job, £25 after, recorded in the price factors, and where nobody is on record at the home the landlord names the tenant at checkout and a tenancy is recorded. A landlord paying a tenant's repair, or their own job at a let home, with the card on their plan may leave the day to the tenant: the first weekday three days ahead is booked, the tenant is sent a link with no price (`/pick-a-day/:token`), and may move it to any open weekday free for three days, after which the named day stands. Stripe card payments and refunds are built; contractor payouts have no live provider.

Read [`STRATEGY.md`](STRATEGY.md) before you build or fix anything: its Vision section says which changes to accept or resist, and its Roadmap what comes first.

## Module map

A pnpm monorepo. The map is data in `boundaries.config.mjs`, and the lint fails an import it does not
allow.

| Package                  | What it is for                                                                                                                                                                                          | State                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/contracts`     | zod schemas and closed vocabularies shared by every package: actors, roles and capabilities, the event and queue vocabularies, the API's routes                                                         | built                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `packages/db`            | Drizzle schema, migrations with a journal, the business scope (`withBusiness`), the one event path (`appendEvent`), `enqueueJob`                                                                        | built                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `packages/identity`      | Role assignments, the one permission check (`can`), logins by invitation, the auth seam and its Clerk adapter, the one phone identity                                                                   | roles, logins, Clerk adapter, addresses, homes and tenancies, the office's notes on a customer or home                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `packages/evals`         | The journey catalogue (the signed spec), the journey format, the rulings reader, the spend cap and run lock                                                                                             | spec, guard and the V1 player; the worker and API play the doors                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `packages/domain`        | Pure business rules, no IO: pricing engine, slot composition, price lock, fees, pay tiers                                                                                                               | pricing rules, the envelope and the completion gate                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `packages/ui`            | Design tokens and the React components for both surfaces: customer pages in navy and amber, the desk in slate and amber, Ben's Today screen and the handyman app in the staff look                      | built                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `packages/quoting`       | Engine orchestration, estimator, quote versions, quote links. Owns the one price writer                                                                                                                 | built, with quote links; sends the approved quote link                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `packages/scheduling`    | Owns the one availability resolver: standing week, typed days, bank holidays, working hours. Holds a slot while the customer pays, then books it                                                        | resolver, bookings and job notices built; Ben keeps a handyman's standing week and days off through one route                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `packages/money`         | Double-entry ledger, invoices, payments, payouts, the landlord plan’s fee. Owns the one ledger                                                                                                          | built, with Stripe card payments, saved cards and refunds; no live contractor payouts                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `packages/comms`         | Channel adapters, templates, window state. Owns the one outbound gate                                                                                                                                   | gate, inbound, the call bridge, and the email log (read-only mail kept from `maintenance@` and other listed staff addresses; production only)                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `packages/desk`          | The conversation record, the lexicon, the eleven guards, fixed lines, the renderer, human and handyman replies, and Ben's exceptions queue                                                              | record, guards, the exceptions queue and the durable store                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `packages/telemetry`     | OpenTelemetry for both processes: the span API the desk and the agents record through, the `gen_ai.*` attributes of a model call, the collector the eval runners read, the Node SDK the processes start | built; exports when an OTLP endpoint or the Langfuse keys are configured, otherwise a no-op                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `packages/compliance`    | Processors registry, retention, erasure, task-type registry                                                                                                                                             | retention, erasure, the fixture pipeline and its gate, the processor register                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `packages/agents`        | Model layer, router, specialists, tool servers, the composer and the turn loop                                                                                                                          | Lead turn loop in production; legacy lanes remain available; see `packages/agents/README.md`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `packages/orchestration` | Customer picks (who is eligible, the Feed's claims, their clocks and alerts), the one writer of a job's lead, the handymen's Feed, Ben's draft by Handy. Task graph and re-planning are phase 4         | customer picks, job progress and the Feed built; the landlord plan's rental-database pack (answers, papers filed by the landlord, expiry and 28-day reminders)                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `apps/api`               | Typed routes, auth middleware, webhooks                                                                                                                                                                 | read routes, job commands, the quote page, quote approval, the handyman's thread write, the call command, Ben's resolve and reassign, Clerk, channel, payment and voice webhooks; production server with health and readiness                                                                                                                                                                                                                                                                                                                                                                             |
| `apps/worker`            | The only process that consumes the queue and runs clocks and agents                                                                                                                                     | queue consumer, handyman notices, checkout clocks, the desk's queue with its gate adapter, and a production entry point                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `apps/web`               | Customer pages, the contractor app, the dashboards                                                                                                                                                      | quote approval, the customer's quote page, Ben's desk with the 8am brief, the founder's who-books screen (bookings by customer group, area, channel, way and page test, with the switch for each page test and the measuring agent's weekly report, lock and undo, and the tailored-against-standard comparison with its own switch and share), and the founder view with its settings, changed through a preview (the deposit, pay share, service area and cancellation terms after a co-sign); Ben resolves and reassigns from his queue, closes a held message, and keeps each handyman's working days |
| `apps/website`           | The public website at `handyservices.app`: home, city landings, service and suburb pages, recruiting pages, written as static HTML at build time from the deployment's variables                        | built; PostHog visit counting with an opt-out; the web service serves it by address and passes old customer links to the old app                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |

The dependency rule:

- `domain` imports nothing: no workspace package and no node builtin.
- `contracts` imports no workspace package. `db` imports `contracts` only.
- `identity`, `quoting`, `scheduling`, `money`, `comms`, `desk` and `compliance` import `domain`, `db`,
  `contracts`, and each other.
- `agents` imports the other packages' services, never `db`: an agent can never reach a table.
- `telemetry` imports no workspace package; the services, `agents`, `orchestration` and the apps may import it.
- `apps/*` import packages, never each other. `apps/web` imports only `contracts`, `domain` and `ui`; `apps/website` imports only `contracts`.
- Every cross-package import is the package's name (`@handy-os/db`) or a subpath its `package.json`
  exports (`@handy-os/db/testing`). Never a path into another package's `src`.

## The one-path rules

Each of these things happens in exactly one place. Do not add a second.

| Rule                     | The one place                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | State                                            |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| **One event path**       | `appendEvent` in `packages/db`. Every state change is a row change and its typed event in the same `withBusiness` transaction                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | built, and enforced by the database              |
| **One business scope**   | `withBusiness` in `packages/db`. The only way to query: one transaction, one business                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | built, and enforced by the database              |
| **One permission check** | `can` in `packages/identity`, over the role table in `packages/contracts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | built                                            |
| **One repair record**    | `repairs` in `packages/db`, one row for each business and job, written only by `packages/desk` (`openRepair`, `blockFinishedNotice`, `handOffSignOff`); it holds only who owes the sign-off, the person the desk handed it to, and whether the finished-work notice was held back, and each role's view of a repair is cut from the live job by `repairView` in `packages/contracts`. Who may approve, change, cancel, see the evidence or sign off is read at each action by `repairAuthority` in `packages/identity` through `can` and the home's current manager, never from the job's customer. The gate (`assertCurrent` and the fallback check), the quote link's routes and the sign-off service apply it again at send, open and sign; the desk's sign-off card closes only by a hand-off to someone `repairAuthority` allows | built                                            |
| **One gate**             | `sendMessage` in `packages/comms`. A message leaves the system only through it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | built, and enforced by the lint                  |
| **One price writer**     | A price is written only by `packages/quoting`'s price writer (`price-writer.ts`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | built, and enforced by the lint                  |
| **One resolver**         | A date or a contractor's capacity is read only through `dayCapacity` and `capacityOverDays` in `packages/scheduling`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | built                                            |
| **One ledger**           | Money moves only as postings written by `postEntry` in `packages/money`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | built, and enforced by the database              |
| **One settings writer**  | A business setting changes only through `writeSetting` in `packages/db`, for a key in `SETTINGS_REGISTRY` (`packages/contracts`), with its history in `setting_versions`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | built, and enforced by the lint and the database |

### How the event path is enforced

- The event vocabulary is closed (`EVENT_REGISTRY` in `packages/contracts`). `appendEvent` refuses a
  type that is not in it, a payload that is not that type's shape, and an actor that is not
  `party:<uuid>`, `agent:<name>` or `system:<name>`.
- `events` is append-only: the database refuses an UPDATE, a DELETE or a TRUNCATE.
- The database refuses to commit a transaction that inserted, updated or deleted a row of any domain
  table without an event, in the same transaction, whose subject is that row. A write that skips
  `appendEvent` fails.
- The lint refuses an insert into `events` or `event_outbox` anywhere but `appendEvent`'s own file.
- Integrations are fed from `event_outbox`, written with the event. The worker consumes the desk's
  topic (every inbound turn but a landlord's join message, which its own job answers and the desk never reads);
  nothing consumes any other yet.
- `appendEvent` also sends a `pg_notify` (ids only, held until commit). The API's one listener fans it out to the desk's live stream, `GET /v1/desk/live`, which marks the browser's reads stale; polling stays as the fallback.
- An event payload carries ids and state, never contact details or words a person wrote. The event
  record cannot be erased, so personal data stays in the row the event points at.

### How business separation is enforced

There are two businesses in every test database, so a missing filter returns someone else's rows and
a test sees it.

- Every table but `businesses` has `business_id NOT NULL` and the primary key `(business_id, id)`.
- A foreign key to another table is `(business_id, x_id)`, so a row cannot point across businesses.
- Row-level security is enabled and forced on every table, keyed on a per-transaction setting that
  only `withBusiness` sets. With no business named, a query sees nothing and writes nothing.
- The application role (`handy_app`) can read, insert and update. It cannot delete anything, and it
  cannot update the event record or the ledger.
- The one table outside this is the job queue (`queue.jobs`, in its own schema): it is plumbing, so
  no event is recorded for a row of it, and the worker reads it across businesses. The application
  role can only add and read queue work, for its own business; each job is run inside `withBusiness`.

## Doing common things

**Add a table.** Add it to `packages/db/src/schema.ts` with `business_id`, the `(business_id, id)`
primary key and business-scoped foreign keys. Add its name to `DOMAIN_TABLES` and at least one event
type to `EVENT_REGISTRY` in `packages/contracts`. Run `pnpm db:generate`, then
`pnpm --filter @handy-os/db exec drizzle-kit generate --custom --name guard_<table>` and put
`SELECT handy_apply_guards();` in the file it creates. Add a row of it to the seed
(`packages/db/src/seed.ts`). `pnpm test` fails until all of that is done.

**Change state.** Inside `withBusiness`, change the row and call `appendEvent` with the row's id as
`subjectId`. Give the event an idempotency key that is the same when the same change is retried.
A `withBusiness` transaction is one database connection: await its queries one at a time, never
through `Promise.all`. `pg` 9 refuses a query sent while another is running, and so does the test
database.

**Add a setting.** Add its key to `SETTINGS_REGISTRY` in `packages/contracts/src/settings.ts`, give it
a typed reader with a default in the package that owns it, and write it only through that package's
setter, which checks the value and calls `writeSetting`. Never insert or update a `settings` row.

**Add a role or a capability.** Edit `ROLES`, `CAPABILITIES` and `ROLE_CAPABILITIES` in
`packages/contracts/src/roles.ts`. Never compare a role's name to decide access; ask `can`.

**Add a package.** Add its directory and its entry in `boundaries.config.mjs`, and a row in the module
map above.

## Running the checks

Node 24 and pnpm (the version in `package.json`). No service, credential or network is needed: the
database in most tests is an embedded Postgres (PGlite), one per test file, in memory. The contact
overlap tests start a private real PostgreSQL process from packaged binaries.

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

CI (`.github/workflows/ci.yml`) runs the same on every pull request and every push to an `inf/` branch,
and every one is a gate at zero: no baseline of known failures, no counted errors. Once lint, format, the
type check and the migrations pass, it runs `pnpm test` in five parts at once, the jobs named
`test, part N of 5`; `pnpm test --shard=N/5` runs one part here. On pull requests and `main`, a further
CI job runs the iPhone browser journeys (`pnpm e2e:iphone`, see `tools/e2e/README.md`).

A pushed `inf/` branch that changes `apps/web`, `packages/ui`, `tools/e2e` or the photo command also
runs the Screen photos workflow (`.github/workflows/photos.yml`, `tools/photos/README.md`).

A pushed `inf/` branch has checks of its own. Wait for them to pass, and never record the branch as
having no checks: changes recorded that way can merge before their checks finish.

### One full check at a time

Run lint, the type check and tests through `pnpm lint`, `pnpm typecheck` and `pnpm test`, never `tsc`,
`eslint` or `vitest` directly. Several working copies can share one computer, so on Linux
`tools/check-turn.mjs` makes a full run wait until no other full check is running and 4 GB of memory
is available. It gives up after 30 minutes of waiting, running nothing. It stops a lint or type check
after 20 minutes, and a test run after 75, with everything it started, and the system ends it first
if memory runs out. `pnpm lint <files>` and `pnpm test <test files>` that name only files are quick
checks and take no turn. On GitHub's checks and on a Mac the commands run as they are.

Waiting counts against your shell's time limit, so give a full run a long one or run it in the
background. Do not simply rerun a check that was stopped, ended or gave up: find out why, or push and
let GitHub's checks prove the change.

## Running the evals

```
pnpm evals:list     # check every journey and the rulings record, and list them
```

That plays nothing and spends nothing. The on-demand `pnpm evals:quality` runner calls models under
the existing spend guard; checks remain scripted. The model layer is built
(`packages/agents`), the production worker process hosts the queue and starts it, and `pnpm check`
calls no model. The separate CI eval gate’s modes are documented in `packages/evals/README.md`.
Live runners start
through `beginGuard` (`packages/evals`); its defaults and runner-specific limits are documented in
`packages/evals/README.md`.

A phase is done when the journeys named for it are green. A rule a module claims to implement cites
the journey that proves it.

## Spec assets

These are copies of the signed specification. They are not edited to fit the code.

- `docs/rulings.md`: the captain's 290 numbered answers on what the desk should do. Where it came from,
  how to tell whether it is behind, and its classification pass: `docs/rulings-provenance.md`.
- `docs/desk-rulebook.md`: the desk's rules by stage of a chat, each with its sources. Signed in part: on 12 Dec 2026 the captain signed the rules from F1 to C12 with no open disagreement (Q5, a design-audit proposal, was held); every other rule keeps its status, `signed` on a record answer or standing direction, otherwise `new` or `conflict`. A new decision changes the rule, which stays `new` until the captain signs it; code that departs from a rule is a code defect.
- New desk decisions enter `docs/desk-rulebook.md` in the same pull request that changes the code, a test or a journey for them: a rule added or changed, with its source, or an answer marked overtaken. A decision that is not in the rulebook is not a rule the desk follows. `pnpm evals:list` and `pnpm test` fail when code, a test or a journey cites an answer the rulebook marks overtaken (`packages/evals/src/overtaken.ts`); cite the rule that replaced it. The citations already there are frozen in `packages/evals/overtaken-baseline.json`, and the file shrinks as they are fixed.
- `packages/evals/journeys/`: the thirty-one journeys. The fifteen desk journeys are re-signed against `docs/desk-rulebook.md`: each checkpoint cites its rule in `rules` (but two Feed checkpoints of quote-to-booking, which are no desk rule), and `apps/worker/src/desk-journeys-signed.test.ts` plays the seven that are not pending from the signed file. Six pending scenarios come from the desk design audit. Each file's sha256 is in
  `packages/evals/journeys.signed.json`; a changed journey fails the tests until the manifest changes
  with it, so a change to the spec is always visible in review.

## Data protection

- **No real customer data in this repository, ever.** Not in a fixture, a test, a seed, a document, a
  screenshot or a commit message. Test people are invented; test phone numbers are in Ofcom's drama
  ranges (`+447700900xxx`, `+441632960xxx`); test email addresses are under `.invalid`.
- **Nothing is copied from the old repository without a classification pass.** Before a file from
  `handyservices-app`, its database or its documents lands here, read it for names, phone numbers,
  email addresses, postcodes, thread and quote references, photos and credentials. Remove what
  identifies a person and record what was removed and why next to the copy
  (`docs/rulings-provenance.md` is the pattern). A file that cannot be classified is not copied.
- Test photos are free-licence images with their source on record
  (`packages/evals/journeys/media/README.md`). Never a customer's photo.
- No non-production database ever holds a real person, except staging may hold phone, email and WhatsApp name identifiers of allowlisted consenting testers (the founder, Ben and named test handymen in STAGING_ALLOWED_PHONES / STAGING_ALLOWED_EMAILS). Refuse every non-allowlisted inbound identifier before storage. Staging data is never copied anywhere and the staging database is wiped when sign-off ends.

## Open questions

- **Merchant of record.** The working assumption, set 6 Oct 2026 and pending a UK tax adviser's
  confirmation: Handy sells the job itself as principal, with the VAT Flat Rate Scheme as a bridge, and
  each handyman is its self-employed subcontractor. `packages/money` is built on that. The
  agent/marketplace model is a documented fallback, not a build target
  (`packages/money/README.md`); do not build towards it.
