Branch migrations preserve the event-subject and job-stage vocabularies already accepted by main.
The [upgrade regression](src/state-config-migration.test.ts) applies 0059–0063 over main's schema
with an existing contractor rate-card event and checks the rebuilt constraints after each migration.

## The one settings writer

A business setting changes only through `writeSetting` (`src/settings.ts`): the key must be in
`SETTINGS_REGISTRY` (`packages/contracts/src/settings.ts`), the owning package checks the value first,
and the change writes the current value in `settings`, the value appended to `setting_versions` (who,
when, why), and an event for each, in the caller's transaction. Writing the value already set records
nothing. The lint refuses a write to either table anywhere else, and the database refuses an update of
`setting_versions`, so a setting's history cannot be rewritten (`src/settings.test.ts`).
