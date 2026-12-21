# Revision 15: incumbent urgent owner supplement

This opt-in experiment does not run from a deployed entry point. It changes no spending limits,
service hours, roster or production permission. It does not choose an architecture.

## Versions and commands

Comparator `198fce45de3b66ec45892c1dea2d74479b32dfa9`; predecessor
`999a35065e58d193ef0ff82b37569af4e8ee13e6`. The earlier supplied-signal replay stays separate.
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

The F38 observer and reader still share the owner database. A claimed alert can be ambiguous if the
process dies before the fake provider returns; the code does not send it again without reconciliation.
The recovery handoff refuses a stale acknowledgement revision, not a replayed stale source-close
message. There is no native outcome or source identity mapping for that delivery in this experiment.
The original emitter-loss evidence remains partial; the supplement does not supply a staffed backup,
independent database, provider reconciliation or operating proof.

The £90 fake positive control uses the existing plan path, not U08’s exact £80 one-off approval.
J49 remains separate, as do failed access, cancellation, F42, other journeys, cutover and reversal.
The independent blind case was unavailable. Node 24, locked installation, browser parity and the full
project gate are not established by these scoped results.
