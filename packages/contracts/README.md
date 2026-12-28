# @handy-os/contracts

Zod schemas and closed vocabularies shared by every package. Nothing here imports another workspace package.

What it owns:

- Actors, roles and capabilities (`ROLES`, `CAPABILITIES`, `ROLE_CAPABILITIES` in `src/roles.ts`).
- The event vocabulary (`EVENT_REGISTRY`) and the queue vocabulary.
- The API's routes.
- The screen-view contract: the block catalogue and the ViewSpec check.
- The settings registry (`SETTINGS_REGISTRY` in `src/settings.ts`) and the skill register (`skills.ts`).

State: built. The rules that use these vocabularies are in the owning package's README; the cross-package rules are in [AGENTS.md](../../AGENTS.md).
