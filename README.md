# Handy OS

Handy OS is an AI-native operating system for a trades and handyman business. An enquiry comes in on
any channel (WhatsApp, SMS, the web form, email or a call). The desk scopes it, Handy's AI prices it,
the customer accepts and pays, and the job is booked, done, invoiced and recorded on the property. People
step in only where the work needs them: a phone call, a complaint, an exception on Ben's queue.

It is a pnpm monorepo. Each package in `packages/` owns one part of the business (quoting, scheduling,
money, comms, the desk) and its own README. The apps in `apps/` are views of the same record.

## Run it

You need Node 24 and the pnpm version in `package.json`. No service, credential or network is needed for
the checks: most tests run against an embedded Postgres.

```
pnpm install
pnpm check
```

`pnpm check` runs everything CI runs on a pull request: lint, format, the type check, the tests, the
migration check, the evals list and the web build. Single steps are listed in `package.json`.

## Read next

- [AGENTS.md](AGENTS.md): the map of the repository. The module map, the one-path rules, how to run the
  checks and the evals, and the data-protection rules. Start here before you change code.
- [STRATEGY.md](STRATEGY.md): the vision (what to accept or resist) and the roadmap, in eight milestones that
  each ship a working business journey.
- [docs/desk-rulebook.md](docs/desk-rulebook.md): what the desk does in a chat, rule by rule, with each
  rule's source. A rule the desk does not follow here is a defect in the code.
- [DESIGN.md](DESIGN.md): the design system: tokens, the staff look and the customer look.

The first-release front-end brief is kept as history in
[docs/handover/v1-front-end-brief.md](docs/handover/v1-front-end-brief.md). Its rules still in force were
copied to their owners.
