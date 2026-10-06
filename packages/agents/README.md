# @handy-os/agents

Everything that calls a model, and the turn loop that puts it to work. It imports the other
packages' services and never a table.

| Here                                                | What it is                                                                                                                                          |
| --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/models/shape.ts`                               | The one shape every model call is made in. Nothing in it names a provider                                                                           |
| `src/models/layer.ts`                               | The one layer that speaks a provider's format and chooses the road: the gateway when its switch is on, the direct key behind it as a silent standby |
| `src/models/gateway.ts`                             | The gateway's wire. Every call carries `DATA_POLICY`: no provider that stores or trains on a customer's words                                       |
| `src/models/cost.ts`, `src/models/spend-meter.ts`   | The one price table, in fractional pence, and the meter a spend cap reads                                                                           |
| `src/models/clients.ts`                             | Which model each role runs on, and the scripted clients the tests use                                                                               |
| `src/router.ts`                                     | Reads a turn into an intent, at most two lanes and its exceptions, with the deterministic belts under the reading                                   |
| `src/scoping-specialist.ts`, `src/scoping-tools.ts` | The Scoping lane: facts and a proposal, never prose                                                                                                 |
| `src/tools/`                                        | The tool servers a lane reads through: one per lane and one shared, read-only, in process                                                           |
| `src/composer.ts`                                   | Writes the one reply from what the lanes handed it                                                                                                  |
| `src/desk.ts`                                       | The turn loop: route, hold, gather, compose, guard, send, record                                                                                    |
| `src/gate.ts`                                       | The desk's side of the outbound gate: the only way a word leaves                                                                                    |
| `src/testing.ts`                                    | The stub door: the desk in process with scripted models, conversations in memory and a gate that records what it was asked to send                  |

## What runs, and what does not yet

A customer turn handed to `Desk.handleTurn` is routed, scoped, answered and recorded. Nothing in
this repository starts a desk yet: the worker that takes an inbound turn from the channel layer and
hands it over is not built, nor is the adapter from `OutboundGate` to `sendMessage`. That adapter is
more than a pass-through: `sendMessage` answers a retried send from its record with no words and
keeps no fixed lines, so until the gate stores and returns them the desk records a duplicate with
what the result carries; and `sendMessage` takes the database and the business, which this package
never opens, so the adapter lives with whoever runs the desk (apps/worker). `gate.ts` says the same.

Not built here: the Quoting, Scheduling and Service lanes (a subject for one is held for a person,
named for the lane), the providers behind a photo description and a transcription (handed to the
layer as routes), and the call bridge.

## No model is called by a check

Every test drives the desk through the stub door or a scripted client. No key is read and no
provider is named until a call is made, so the suite runs with no credentials. A live run, when one
exists, starts through the spend guard (`packages/evals/README.md`).

Most of this package was lifted from `handyservices-app`: see
[`docs/desk-lift-provenance.md`](../../docs/desk-lift-provenance.md).
