# Revision 15: disposable incumbent comparison

This branch is not a selected implementation. No API entry point or normal worker installs the
qualification hook or calls the experimental reader. The hook receives an already qualified
signal; it is not an emergency classifier and does not change policy, spending, visit assignment,
contact or permission. The comparison uses invented data in a migrated in-memory Postgres store.

## What the incumbent can reconstruct

- **Callback:** Scheduling already stores the agreed time on the booked callback. Its missed callback
  points to the original booking through `call.remind:<booking-id>`. The reader uses that original
  record, not the age of the replacement card. After an inbound reply clears the missed card, these
  active records alone cannot prove that the agreed call was made or the promise waived. The probe
  does not change the existing reply behaviour.
- **Urgent report:** Durable intake records the turn and desk delivery intent before the worker runs.
  Neither the intake fact nor a missing visit distinguishes an already qualified report from ordinary
  intake. A visit belongs to its repair job, not to an independently identified report. The night
  visit timeout and office push are not custody, and the reader does not treat them as such. The
  only additional data in the experiment is a typed qualification fact linked to the turn, carrying
  the confirmed home and original due time. It shares the intake transaction. The office reader
  checks the existing current capability and does not need the intake consumer or a visit.

The reader reports accountable duty, not a named human who accepted. It does not record
acknowledgement, last confirmed progress, qualified closure, backup delivery or the outcome of an
external action. No legacy fact is backfilled from prose, call delivery or `off` visit status.

## Reproduction

Use the frozen public manifest and checker supplied with the comparison handoff. The probe checks the
manifest digest before reading any case. `R15_ARM=pin` runs the common probe with the original
application intake and ordinary owner reads; use the pinned application source for that arm. The
candidate uses the same probe with `R15_ARM=incumbent`. The optional `R15_OBSERVATIONS` location is
for raw checker input outside the checkout. Run under the capacity guard and a clean environment
with `R15_MANIFEST`, `R15_ARM`, `R15_OBSERVATIONS`, `HOME`, `PATH`, `LANG`, `TZ` and `CI` only.

```sh
pnpm test apps/worker/src/tenant-repair.test.ts '--testNamePattern=repeats the ask every two minutes'
pnpm test apps/worker/src/r15-incumbent.test.ts
python3 "$checker" "$manifest" --observations "$observations"
```

The public probes sample `U02-no-visit` and `F38-urgent-emitter-lost`. The adapter maps fictional
identities to local owner records, uses the frozen clock and available report input, and leaves
unsupported checkpoints and facts absent. For F38 it substitutes a committed real inbound turn and
withholds its consumer; it does not simulate a separate observer process, kill an active emitter,
re-dispatch a recovery key or deliver a stale typed transition. The callback and office access probes
are supplementary and do not stand in for the public callback and relationship journeys.

No network provider, model, customer contact or external operation is exercised. No held-out
variation was reserved. The office query is not an operator UI or a staffing plan. There is no
cutover, migration of outstanding work, reversal rehearsal, or comparable performance result. The
fact uses the existing append-only event table; that removes the need for a table migration in
this spike, not the need to prove compatibility of older consumers against current records.
