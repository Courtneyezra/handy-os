Branch migrations preserve the event-subject and job-stage vocabularies already accepted by main.
The [upgrade regression](src/state-config-migration.test.ts) applies 0059–0063 over main's schema
with an existing contractor rate-card event and checks the rebuilt constraints after each migration.

## The one effect key

Every outside effect is recorded once under a durable key before the provider is asked. Saved-card charges,
hosted payments and refunds send under it (`chargeOnce`, `payableOnce`, `refundOnce` and `cardRefundOnce` in
`@handy-os/money`); messages join it in a later change
(`src/effect-intents.ts`, table `effect_intents`). The states are `intent`, `submitting`,
`submitted_unknown`, `confirmed` and `failed`:

- `recordEffect` writes the intent; the same key for the same effect answers the row there, and for a
  different effect is refused.
- `claimEffect` moves `intent` to `submitting` under a row lock, committed before the provider is called.
  Only the caller that wins asks; every other caller, now or after a restart, reads the state and sends nothing.
  The database holds `submissions` to 1 at most, and to 0 only while the state is `intent`.
- `settleEffect` records the provider's answer. A thrown or `pending` answer is held as `submitted_unknown`. A
  confirmed or failed answer keeps the provider's own time in `provider_settled_at`.
- `dispatchEffect` is those steps for one send: record and claim in one transaction, call the provider with no
  transaction open, then settle. A caller that does not win the claim gets the row and calls nothing.
- `holdStaleEffect` holds one claim older than `EFFECT_STALE_MS` (five minutes) with no answer as unknown, never
  sent again; a caller reaching that key calls it. `holdStaleEffects` does the same for every such claim, for a
  worker pass, which nothing runs yet.
- `unsettledEffects` lists an operation's effects not yet confirmed or failed, for a sweep that drives each on,
  or those of some subjects only.
- `settleChargesByReceipt` settles the charges a provider's signed payment receipt answers: those under its
  reference, and those still without one under the keys or subjects the receipt names.
- Desk refunds (`refund:refund:<card>:<n>`) pause for an update (migration `0209_refund_key_fence`,
  `docs/deploy.md`): while `handy_pause_refunds()` holds, a claim that commits still `submitting` is refused at
  commit, whichever build makes it, and one settled in the same transaction goes through. `refundsPaused`
  reads it. `handy_resume_refunds()`, run by the role that migrates, refuses while a refund may still be
  asked. A claim under a key moved past one with an effect row is refused at commit unless the caller passes
  `earlierKeysRead`. Proved by `src/refund-pause.test.ts`.

The lint refuses a write to the table outside `effect-intents.ts`. Proved by `src/effect-intents.test.ts` and,
with two workers on one key against a real PostgreSQL, `src/effect-intents-contention.test.ts`.

## The one settings writer

A business setting changes only through `writeSetting` (`src/settings.ts`): the key must be in
`SETTINGS_REGISTRY` (`packages/contracts/src/settings.ts`), the owning package checks the value first,
and the change writes the current value in `settings`, the value appended to `setting_versions` (who,
when, why), and an event for each, in the caller's transaction. Writing the value already set records
nothing. The lint refuses a write to either table anywhere else, and the database refuses an update of
`setting_versions`, so a setting's history cannot be rewritten (`src/settings.test.ts`).
