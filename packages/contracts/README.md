# @handy-os/contracts

Zod schemas and closed vocabularies shared by every package. Nothing here imports another workspace package.

What it owns:

- Actors, roles and capabilities (`ROLES`, `CAPABILITIES`, `ROLE_CAPABILITIES` in `src/roles.ts`).
- The event vocabulary (`EVENT_REGISTRY`) and the queue vocabulary.
- The API's routes.
- The screen-view contract: the block catalogue, the ViewSpec check and the fixture adapter, whose founder facts the founder screens read through `apps/web/src/r15/founder/wire.ts`.
- The settings registry (`SETTINGS_REGISTRY` in `src/settings.ts`) and the skill register (`skills.ts`).

State: built. The rules that use these vocabularies are in the owning package's README; the cross-package rules are in [AGENTS.md](../../AGENTS.md).
