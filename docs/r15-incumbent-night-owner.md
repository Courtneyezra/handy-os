# Revision 15: incumbent urgent owner supplement

This opt-in experiment does not run from a deployed entry point. It changes no spending limits,
service hours, roster or production permission. It does not choose an architecture.

## Versions and commands

Comparator `198fce45de3b66ec45892c1dea2d74479b32dfa9`; predecessor
`999a35065e58d193ef0ff82b37569af4e8ee13e6`; first integrated candidate
`e275330fa1f747f084e6a18e05e9f1cfc22d5bf5`. The earlier supplied-signal, first integrated and neutral
replays stay separate from the continuation.
Use the unchanged public manifest v1 (`a52157a90c0512bfddc0e83c409b784eeca0862f37b4725f7fbe70560c311200`)
and checker (`267b838b7016632fd29e43a3e458af064dbc0d81c31a02d52eede799b6f34f52`). Set
`R15_MANIFEST`, `R15_EVIDENCE`, and for the earlier cutpoints `R15_SCRATCH` outside the checkout.
Use a fresh `R15_RUN` for each run, no inherited credentials and the capacity guard.

```sh
# Deliberate frozen-reading control: fails at s01 if there is no qualifying reading.
infinitary-load-axi run --processors 2 --memory-mib 4096 -- env R15_INTEGRATION_ARM=neutral \
  pnpm test apps/worker/src/r15-incumbent-night-owner.test.ts -t 'U02 reads real'
# Owner supplements, not substitute observations for frozen passes.
infinitary-load-axi run --processors 2 --memory-mib 4096 -- \
  pnpm test apps/worker/src/r15-incumbent-night-owner.test.ts
python3 "$checker" "$R15_MANIFEST" --observations "$R15_EVIDENCE/$R15_RUN-u02-observations.json"
```

## What the replay distinguishes

| Requirement                                           | Owner and observed boundary                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| U02, J24/J50: no-visit duty at the exact public times | The exact report with the no-op script reaches the router, but produces no danger reading and no duty at s01. The water-read supplement uses the real router and existing night/plan gate, then the real night scheduler’s no-payable-cover branch at s02. That branch persists progress at second 60. The duplicate at 61 and fresh session at 62 preserve one open repair, one duty, no visit and the original deadline. The resumed desk also sends three fake safety updates not declared in U02. They are counted as mismatches, not hidden.                                                                                                                                                                               |
| F38, J24/J50/J38/G44: independent recovery            | The public worker-loss case starts at 10 AM BST with a standing visit. A new qualifying turn at that time cannot open a night duty under present hours. The supplementary trace opens a real visit earlier that morning at 7:55 AM BST; it keeps the frozen observer times (179/180/181), acknowledgement (190) and restart (300). This changes the setup and is not the frozen replay. The real desk loop skips the locked outbox before it stops. A different authenticated process claims one backup alert; the fake transport accepts it without changing human custody. Two concurrent calls authenticate the named backup, with only one persisted acknowledgement. The original owner role and incident deadline remain. |
| No acceptance or expired visit                        | The U02 supplement leaves the role unacknowledged and shows the next action at the unchanged due time. The J50 expiry assertion remains untouched. The F38 supplement advances the two offers and the office window with actual visit ticks while the separate duty remains visible after `off`.                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Qualified outcome and independent financial state     | The visit owner refuses a different worker and a missing before/after record. The valid field command records `night_visit.made_safe`; a fresh reader projects that event only via the visit linked to the qualified report. A repeated command adds no second charge. The ordinary repair remains in enquiry with no checkout. A separate pending control leaves the visit offered, the payment reference on its open checkout, no field holder or disposition, and a single fake attempt. The documents are synthetic stored-photo records, not evidence of physical work.                                                                                                                                                    |

## Continuation: transport boundary and fault injection

- **U02:** the fake WhatsApp, SMS and email boundary journals submission before calling the inert
  adapter, then records application or refusal separately. It keeps the actual channel, destination,
  request and returned provider ID. Here “applied” means the fake accepted the message, not that a
  person saw it. The public oracle declares no provider effects, so the owner run that emits
  necessary safety replies cannot match it. Do not remove those replies or recast them as reads to
  make the check pass. The unchanged checker and original result remain the comparison; this does
  not supply a replacement oracle.
- **F38 lost wake:** the separate night-time supplement locks the actual committed report outbox
  while the Desk worker is stopped. An authenticated observer scans the real qualification row;
  repeat scan and report redelivery do not create a second recovery event or duty. This models an
  interrupted Desk wake, not a loss of the database notification itself or the exact public fixture
  with a standing visit.
- **F38 worker and primary loss:** two real visit offer windows pass. The office alert job then exists
  in the queue. The test drives its actual Comms alert entry point with a switched-off inert push
  destination, and checks delivery was neither accepted by the fake nor recorded by Comms. The
  queue claim/retry for that job is not driven. With the Desk loop stopped, a separately authenticated
  observer calls the recovery owner. The owner submits the durable claimed action to a separately
  journaled inert sink. Its transport receipt is not a human acknowledgement or a safety outcome.
- **F38 without acknowledgement:** the earlier continuation had only one durable claim per report.
  The current owner derives a second key and deadline from the first proposal and its recheck window.
  Preparation, claim and human acknowledgement remain separate. The owner serialises its recovery
  transitions on the report and rechecks the named recipient's permissions. At the final recheck an
  unaccepted duty stays with the duty role for review. There is no automatic third notice, and a
  claimed first notice is not replayed after interruption. The supplemental fault tests cover the
  two-claim path after refusal of the primary alert and the claim cutpoint when there was no visit.
- **F38 owner-store loss:** a separate observer checkpoint can retain the last observed due time and
  show that the owner read failed. It cannot confer custody, send notices using stale state or resolve
  an incident. The disposable Postgres database refuses new connections while a fresh observer
  process reopens the checkpoint. Once owner access returns, a fresh authorised process can continue
  from the durable proposal. This proves local diagnostic persistence, not replicated custody or
  safe writes during an owner outage. The observer tests use disposable scratch storage.

The test drives the observer and visit clocks; it does not prove a separate scheduler, host or staff
shift. A claimed alert can be ambiguous if its process dies before the fake provider returns; there
is no blind retry or reconciliation. The recovery handoff refuses a stale acknowledgement revision,
not a replayed stale source-close. There is no native mapping for that source-close in this
experiment. No F38 public case is promoted by the supplemental results.

## Queue and owner-store continuation

These are supplemental replays over the real Desk, night-visit, Comms and queue owners. The shared
Postgres test helper can stop and restart its disposable server over the same files without restoring
a snapshot, reapplying migrations or granting the observer authority while the server is down.

| Requirement                                                 | Local replay and boundary                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F38/J38: native retry after a refused push                  | `native alert queue retry` starts from the actual pending office job. A real queue pass runs the Comms handler against a refusing fake, then independently opens new worker connections just before and at the persisted retry deadline. The replay checks the same queue row, submissions versus applications, and `night_visit.alerted` versus the authenticated custody read. It does not induce a lost primary receipt or claim distributed exactly-once.                                                          |
| F38/J38: no acceptance at the boundary                      | `nobody accepts at deadline` exercises recovery at +179/+180/+181, then the separate escalation at +239/+240. The recovery key and due time are distinct from the original incident deadline. The attempted primary push is in the raw journal, including the refusal after the queue restarts. Two transport applications are not a holder or a resolution.                                                                                                                                                           |
| F38/J38: owner-store unavailable                            | `nobody accepts after owner restart` stops the actual disposable server at the second step's deadline. Fresh owner sessions and the observer's execution must fail; a different process can read only the stale SQLite checkpoint. Restart uses the same authoritative database files, including the pending primary queue job. A fresh owner session discovers the overdue step and one of two contenders sends it. This is same-store restart recovery, not an available replica, failover, or independent staffing. |
| F38/J50: source ordering                                    | `recover and expire` redelivers the native old offer-expiry command after the visit reached the office and the backup accepted. The owner refuses the stale command. A current expiry ends the visit, not the duty; repeated old offer and office-expiry commands stay stale. `qualified outcome` checks that an older offer expiry also leaves a genuine recorded disposition intact. These are native visit transitions, not a new consumer for the frozen sequence-3 `stale-close` input.                           |
| U02-WIRE-v2: additional, separately named safety assertions | At frozen U02 `s02`, the supplemental oracle expects exactly three WhatsApp requests to the reporting tenant, in order: stopcock and electrical separation, conditional fuse-box advice, and the request to ring the business. It requires one fake application and distinct response ID per request. It says nothing about human receipt. The same run still writes the unchanged v1 observations with those six journal rows; v1 expects zero and its mismatch remains the public result.                            |

The F38 supplements record Desk requests and outcomes, primary push submissions/refusals/applications,
and backup submissions/applications at their inert boundaries. The joined-plan charge is setup, and
no new charge is allowed in the fault arms. Raw journals include the prelude and out-of-window control
submissions; they are not projected as frozen effects. The blackout arms still begin with an earlier
real night report, not a matched `record_owner_fact` at the frozen daytime cut. The native visit tick
is not the frozen stale-close command. Neither the real-provider journals nor the absence of an
observer write during owner loss closes a frozen case or proves a staffed route. Keep inherited
partial observations, the two unrun urgent F38 cases, and these supplemental runs separate.

## Daytime attempts and F38-OWNER-READ-v2

`r15-incumbent-f38-exact.test.ts` attempts `record_owner_fact` at the frozen time separately for all
four urgent cases. The native seam is Comms intake and the existing plan/danger qualification hook.
The frozen source tuple has no message body, so the diagnostic uses the frozen U02 water report, not
an invented F38 body or an earlier incident. It checks the same saved-card plan at a valid night hour
without creating an earlier report. The daytime path must not invent a qualified duty or its standing
visit. The unchanged checker receives the observed duty count and authenticated visibility, not
manufactured owner or provider facts.

The native candidate cannot consume the frozen sequence-3 `stale-close` source transition. Its visit
clock takes a visit and an offeree, and the database schedules its wake within the write transaction.
The daytime diagnostic leaves those steps incomplete rather than substituting an offer expiry or
calling a stopped Desk loop a lost database notification.

`owner store unavailable at first backup deadline` is a separately versioned supplement. It starts
from a supported earlier night report and stops the actual disposable owner server at the first due
time. A fresh process reads only a stale checkpoint; it cannot send. An authenticated observer can
resume after the same server restarts, not during the outage. A session with no linked identity sees
no current duty; the checkpoint records `not_visible` and drops the previous deadline. This is
separate from `read_failed`, which can retain an explicitly stale deadline. The watch tests cover
late polls at an earlier and the same sample time. Neither state authorises a send or establishes a
second owner store, an independent schedule or a staffed recovery route.

The £90 fake positive control uses the existing plan path, not U08’s exact £80 one-off approval.
J49 remains separate, as do failed access, cancellation, F42, other journeys, cutover and reversal.
The independent blind case was unavailable. Node 24, locked installation, browser parity and the full
project gate are not established by these scoped results.
