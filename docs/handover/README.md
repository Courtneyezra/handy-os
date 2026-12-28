> **History.** This file is kept as history from an earlier handover. Where it differs from [`AGENTS.md`](../../AGENTS.md), [`STRATEGY.md`](../../STRATEGY.md) or the desk rulebook ([`docs/desk-rulebook.md`](../desk-rulebook.md)), those three win.

# Handover: Handy OS first release

This folder is the brief for the agents building the first release of Handy OS in the `handy-os`
repository. Read it in this order, then start on the work packages.

| File | What it is | Who it binds |
| --- | --- | --- |
| `PRD.md` | The product requirements for the first release: decisions, scope, users, requirements by surface, non-negotiables, metrics, open questions | Every agent; see its Summary for document precedence |
| `EVALS.md` | The agent requirements as executable tests: suites, fixture and assertion schemas, graders, thresholds, CI gates, the autonomy ladder at launch, data rules | Agents working on `packages/agents`, `packages/evals`, `packages/desk` and anything that calls a model |
| `TECHNICAL-DECISIONS.md` | The stack decisions and why, each with its research source | Every agent; a decision here is changed by editing the file in a reviewed pull request, not by building around it |
| `WORK-PACKAGES.md` | Twelve work packages (WP0 to WP11) mapped onto the existing packages, with dependencies and a definition of done that cites evals or journeys | The orchestrator assigning work; each agent reads its own package in full before starting |

## Rules of engagement

1. Read the repository's `AGENTS.md` for the dependency rule, the one-path rules, the data-protection rules and the checks (`pnpm check`), subject to the document precedence in `PRD.md`.
2. Every rule an agent implements cites the eval or journey that proves it, in the module's README. A work package is done when its named evals and journeys are green, not when the code is merged.
3. Agents do not decide the open questions in `PRD.md`. Where an open question blocks a task, the agent builds the configurable version and records the assumption it took in the pull request.
4. The three confirmed tensions in `PRD.md` (Ben's after-the-fact review, Flex as first cut, the 15-minute callback target) are decisions, not debates.
5. Follow the repository data-protection rules in `AGENTS.md` and the [eval data rules](EVALS.md#9-data-rules) for fixtures.
6. Follow [EVALS.md section 6](EVALS.md#6-harness) for the PR and nightly gate requirements, including credentials and label mode, and the [evals guide](../../packages/evals/README.md#the-spend-cap-and-the-run-lock) for the shared spend guard.
7. Prompts, taxonomies, the facts file, discount tiers and state config are data in the repository, reviewed like code, and every change runs the eval suites. The exception is a founder setting changed in the app (`FOUNDER_SETTINGS` in `packages/contracts`; the captain's answer D1, 25 Oct 2026): the repository holds its default, and the founder's change goes live only after its automatic preview has run on that value, a deterministic re-price for a price and a before-and-after rule preview for the house-rule editors. A golden-conversation replay gate for agent wording remains a follow-up; the available manual replay is documented in the [conversation runner guide](../../tools/conversations/README.md).

## Order of work

Work packages 0 and 10 first (foundations and the eval harness), in parallel. Then 1 to 4 in order. WP5, WP6, WP8 and WP9 run in parallel after their dependencies; WP7 follows WP5 and WP6. WP11 starts after WP0 and must finish before the live trial. The dependency graph is in `WORK-PACKAGES.md`.

## Source documents

The full reasoning behind the decisions is in three documents; the agents need only the files in this folder, but the links are here for anyone who wants the evidence.

- Design proposal: https://claude.ai/code/artifact/e1c62aae-3951-4125-9d8b-baa67da12414
- Eval-driven development research: https://claude.ai/code/artifact/8d2ac842-779e-47f4-8110-d7930638e865
- Backend technical research, including the repository audit of 18 October 2026: https://claude.ai/code/artifact/76f588b8-5064-4892-af1b-ec90cc7ce05a
- PRD as a living document: https://claude.ai/code/artifact/057f71fa-e7c2-4552-9dab-16ea3b11e12c
