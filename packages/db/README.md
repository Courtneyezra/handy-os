
Branch migrations preserve the event-subject and job-stage vocabularies already accepted by main.
The [upgrade regression](src/state-config-migration.test.ts) applies 0059–0063 over main's schema
with an existing contractor rate-card event and checks the rebuilt constraints after each migration.
