# Revision 15: incumbent intake-to-duty continuation

This records the original supplied-signal replay. The later [night owner supplement](r15-incumbent-night-owner.md) keeps those results separate.

This opt-in experiment compares one seam. It does not choose an architecture, activate a service,
change permissions, or implement an emergency journey. The test substitutes the qualification
signal at the existing hook, the hosted identity provider, and all outbound dependencies. Actual
Comms, tenancy and role reads, login linkage, database transactions, the desk poller, and the
candidate’s duty read and acceptance commands run locally. No provider is contacted.

## Versions and cases

- Comparator: `198fce45de3b66ec45892c1dea2d74479b32dfa9`. The shared intake test came from
  `ac564da94`; it adds no behavior. The two incumbent changes were selectively replayed through
  `e3fbd84db3b2b825251d02920e037ff2c0884739`. Prior commits and raw observations are not replaced.
- Frozen public manifest v1: `a52157a90c0512bfddc0e83c409b784eeca0862f37b4725f7fbe70560c311200`.
  `U02-no-visit` (J24, J50) supplies the inbound text, duplicate identity and timing, no-visit setup,
  and the original 1,800-second deadline. Only recorded facts enter the unchanged checker. The
  actual no-eligible-worker transition at second 60 and its last-confirmed-progress oracle are not
  run. The separate worker-stop and backup acceptance schedules are continuation checks, not new
  expectations or substituted observations for any frozen case.
- The prior `F38-urgent-emitter-lost` and `F38-urgent-worker-and-primary-loss` (J24, J50, J38, G44)
  remain partial. Their earlier adapter recovered the wake and could propose/send to an inert sink,
  not accept human custody. New checks use an independently signed-in local operator and do not
  claim F38's inert alert or stale-source-transition checkpoints. `F42-*` (J42, G72) stops after
  durable intent before submission or after a fake external application before the local receipt;
  its effect, grant revocation and receipt histories are not run here.

## Trace

| Requirement                                     | Command boundary and observed evidence                                                                                                                                                                                                                                                                                                                                                                                                        |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Distinguish the old visit check from duty       | Unchanged J50 checks visit `off`, no open unassigned visit exception and one office push; shared U02 intake persists one turn and one outbox row with zero attempts. Neither demonstrates acceptance. The earlier parent recorded ten shared-intake repetitions and the intentionally broken duplicate guard; this is one fresh run.                                                                                                          |
| The candidate, not the adapter, owns the report | Real Comms intake calls the installed candidate hook within the original transaction. It checks the current tenant/issue role and the home's live tenancy before committing the role and deadline on the report's immutable event. The no-hook variant leaves the same pending outbox and no visit, but no duty on a fresh authorized read.                                                                                                   |
| Worker stops before a notification              | The normal application desk loop polls a disposable Postgres while the fault harness holds the report's outbox row. The real claim query skips the locked row. The subprocess exits before the lock is released; the outbox is still pending with zero attempts and the inert outbound/model counters are zero. This does not suppress Postgres’s transactional internal event notices, which are not a customer or office notification.      |
| Fresh independent read                          | A new subprocess uses existing login attribution, current role checks, a new SQL connection and the saved report. The output shows incident and evidence IDs, role `duty`, original due time, no human holder, and a next action that changes from `accept_primary` to `accept_backup` at the original deadline. Same-delivery replay makes no second duty.                                                                                   |
| Backup accepts independently                    | An operator with a separate linked login accepts against the qualification event from the fresh view. The append-only acceptance event names their party and mode, and a unique key on that report admits one acceptance under simultaneous retries. An expired session, a revoked operator, a subject from the other business and a stale primary action cannot accept it. Human ownership changes without implying a qualified disposition. |
| Nobody accepts and ordinary work still works    | A replacement desk process claims and returns the pending item during a controlled drain, without clearing the duty. Its fresh read still shows no holder and offers backup acceptance on the unchanged original deadline. A separate business using the same synthetic sender can record and accept a duty normally with its own primary operator.                                                                                           |

## Reproduction

Use the frozen manifest and checker from the comparison. Use a clean environment and unique
`R15_RUN` for each application run; keep `R15_EVIDENCE` and `R15_SCRATCH` outside the checkout. The
following test commands run under `infinitary-load-axi run --processors 2 --memory-mib 4096 --`.

```sh
# Unchanged pin with only the shared test replayed:
pnpm test apps/worker/src/tenant-repair.test.ts '--testNamePattern=repeats the ask every two minutes'
pnpm test apps/worker/src/r15-shared-intake.test.ts
# On the replayed predecessor, before this integration:
R15_RUN=prior-candidate pnpm test apps/worker/src/r15-incumbent-cutpoints.test.ts
# New continuation checks, and matched failure control:
R15_RUN=without-hook R15_INTEGRATION_ARM=without-hook pnpm test apps/worker/src/r15-incumbent-custody.test.ts '--testNamePattern=recovers backup'
R15_RUN=repair pnpm test apps/worker/src/r15-incumbent-custody.test.ts
python3 "$checker" "$R15_MANIFEST" --observations "$R15_EVIDENCE/repair-public-observations.json"
```

This pull-based backup command uses a current staff capability; there is no production roster,
backup assignment or system-to-human delivery guarantee. The read and intake still share a database.
The hook consumes a qualified input; neither real classification nor active night-plan eligibility
was proved. The acceptance does not verify physical safety, resolve the duty, handle a visit's
refusal or cancellation, or reconcile payment. An acceptance does not open or close ordinary repair
or financial work. There is no browser, live staffing or provider check, blind case, authority
matrix, comparative workload, five-obligation cutover or reversal proof. Node 24 and locked-install
parity are unproved; the local installed lock differs. The comparison remains open.
