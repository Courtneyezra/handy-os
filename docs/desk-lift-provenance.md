# Where `packages/desk` and `packages/agents` came from

Most of both packages is code lifted from the comms desk of `handyservices-app` (its
`server/comms-v2/`), re-homed here. This file records what was copied, what was changed on the way,
what was left behind, and the classification pass every copied file went through.

|             |                                                                                    |
| ----------- | ---------------------------------------------------------------------------------- |
| Source      | `handyservices-app`, `server/comms-v2/` and the few files it leans on in `server/` |
| Source head | `7efed659009e6d181852a2ecc3658931e847d440` (6 Oct 2026)                            |
| Copied      | 6 Oct 2026                                                                         |

## What was lifted, and to where

`packages/desk` is everything that needs no model: the conversation record and what keeps a reply
safe. `packages/agents` is everything that calls one, and the turn loop. The line is the dependency
rule's: `agents` may import `desk`, never the other way, and `agents` reaches no table.

| From (`server/comms-v2/` unless said)                                                               | To                                                                        |
| --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `desk/case-file.ts`, `store.ts`, `desk-types.ts`, `planned-send.ts`, `turn-window.ts`               | `packages/desk/src/` (same names)                                         |
| `desk/lexicon.ts`, `guards.ts`, `internal-strings.ts`, `fixed-lines.ts`, `dashes.ts`, `sign-off.ts` | `packages/desk/src/` (same names)                                         |
| `desk/lane-registry.ts`, `repeat.ts`, `call-offer.ts`, `service/hold-reasons.ts`, `trace.ts`        | `packages/desk/src/` (same names)                                         |
| `desk/router.ts` (its vocabulary: exceptions, turn kinds, parties)                                  | `packages/desk/src/route-types.ts`                                        |
| `desk/sender.ts` (channel choice, window, render), `channels/email-adapter.ts` (the letter)         | `packages/desk/src/render.ts`                                             |
| `channels/sms-adapter.ts` (the outbound half)                                                       | `packages/desk/src/sms.ts`                                                |
| `desk/person-context.ts` (the readers of what a person carried in)                                  | `packages/desk/src/person-context.ts`                                     |
| `desk/identity.ts` (the vocabulary: channels, roles, the key)                                       | `packages/desk/src/identity.ts`                                           |
| `desk/trace-views.ts`                                                                               | `packages/desk/src/trace-notes.ts`, `packages/agents/src/trace-views.ts`  |
| `desk/human-reply.ts`                                                                               | `packages/desk/src/person-reply.ts`                                       |
| matchers from `scheduling/scheduling-tools.ts`, `service/service-tools.ts`, `customer-record.ts`    | `packages/desk/src/lane-matchers.ts`                                      |
| `server/working-hours.ts` (the UK clock and its two named windows)                                  | `packages/desk/src/uk-clock.ts`                                           |
| `models/shape.ts`, `layer.ts`, `gateway.ts`, `gateway-switch.ts`, `traced.ts`, `desk/models.ts`     | `packages/agents/src/models/` (`desk/models.ts` is `clients.ts`)          |
| `server/agent-cost.ts`, `server/model-spend-meter.ts`                                               | `packages/agents/src/models/cost.ts`, `spend-meter.ts`                    |
| `desk/router.ts`, `composer.ts`, `scoping-specialist.ts`, `scoping-tools.ts`                        | `packages/agents/src/` (same names)                                       |
| `channels/composer-lines.ts`, `channels/channel-lines.ts`                                           | `packages/agents/src/` (same names)                                       |
| `mcp/servers.ts`, `connection.ts`, `scoping-server.ts`, `shared-server.ts`, `shared-reads.ts`       | `packages/agents/src/tools/` (same names)                                 |
| `service/service-tools.ts` (`kb_lookup`)                                                            | `packages/agents/src/tools/knowledge.ts`                                  |
| `desk/model-health.ts` (the per-turn watch and its verdict)                                         | `packages/agents/src/turn-watch.ts`                                       |
| `desk/desk.ts` (the turn loop)                                                                      | `packages/agents/src/desk.ts`, rewritten around the lanes that exist here |
| the tests of each of the above                                                                      | beside the file they test                                                 |

New here, not lifted: `packages/agents/src/gate.ts` (the desk's side of the outbound gate),
`packages/agents/src/testing.ts` (the stub door), `packages/desk/src/testing.ts`, and the handyman's
half of `person-reply.ts` (ruling 262).

## What changed on the way

- **Imports and strictness.** Every file compiles under this repository's stricter settings
  (`noUncheckedIndexedAccess`, no `any`), with no change to what it does.
- **Identity.** A person is a party (`parties.id`); the old desk's own person directory, CRM binding
  and phone parser did not come. A key is `phone:<E.164>` or `email:<address>`, the one stored form
  here, where the old desk keyed a UK number by its national digits.
- **The exit.** The old desk's sender delivered, read the opt-out ledger and picked the template
  for a shut window. Here a message leaves only through the outbound gate (`@handy-os/comms`), which
  owns all three, so the desk hands the gate the words (`gate.ts`) and holds the turn with the
  reason when a window is shut.
- **Lanes that are not built.** Quoting, Scheduling and Service did not come. The router still
  names them; the desk holds a subject routed to one as its own item for a person, named for the
  lane, and answers the rest. The router's money hook is a port the Quoting lane hands in.
- **The model layer.** One call shape and one provider layer, as before, with the do-not-store and
  do-not-train policy on every gateway call and costs kept in fractional pence. The routes that read
  stored media (describing a photo, transcribing audio) are handed to the layer rather than built
  into it, and the balance alarm's store and paging became a sink the layer reports to, because
  this package opens no table.
- **The call offer.** When anybody is free for a call is the availability resolver's and ringing is
  the call bridge's, so both reach `call-offer.ts` through an interface; the slot arithmetic and the
  bridge did not come. The moment the offer is made was changed for ruling 258, and a customer with
  a call on the conversation is never offered one (ruling 259).
- **The conversation record.** Six fields that belong to lanes not built here were taken off
  `CaseFile` (the approver chase, the bridge, a booked call, a change of details read back, system
  turns, the keep-an-eye flag), with their rows of the internal-strings census.
- **The ranked fixes** of the journey catalogue (handyservices-app `docs/comms-v2/evals.md`,
  "Recommended fixes", 4 Oct 2026) that fall in this code:
  - 2: a reading that names stress on words that carry none holds nothing, and the router is told
    that damage to be fixed is the job, not a complaint (`router.ts`).
  - 6: no day-of-job question before acceptance (ruling 257) was already in the lifted code, and
    the guard on the composer's words now reads parking, access, keys and who will be in
    (`lexicon.ts` `asksDayOfJob`). The lifted readiness and question-limit behavior was superseded
    by [V1 scoping judgement](../packages/agents/README.md#v1-scoping-judgement-roadmap-step-7-9-october-2026).
  - 7: the call offer no longer waits for Scoping to run out of questions (ruling 258), and "I'm
    free this evening" is read as a time for the call (`call-offer.ts`).
  - 9: "that covers both jobs" stands on the live quote's own lines, and a reply refused twice for
    its length alone is cut back to its budget and sent (`guards.ts`, `desk.ts`).
  - 10 was left as the catalogue asks: "worth a look at what the model returned before anything is
    changed". A failed reading's schema error is on the turn's route.
  - 1, 3, 4, 5 and 8 belong to the Service, Scheduling and Quoting lanes and the call bridge.

## What was left behind

Not copied, and why: the old gateway and doors (rewritten thin when the channel layer lands); the
database stores (the durable store over this repository's conversation tables follows the channel
layer, which changes those tables); the Quoting, Scheduling and Service specialists and their
tools; the call bridge; the ask agent and the board; the Gemini describe path and the Deepgram
adapters (they read stored media, which is the channel layer's); the knowledge base's own store;
the WhatsApp template registry.

## Reading the lifted comments

The comments came with the code and were not rewritten. In them: "answer N" is ruling N of
`docs/rulings.md`; "the page" and its `§` sections are the comms desk's agent map, a design
document of `handyservices-app`; "checklist", "Contract" and "`§drift` row" numbers are that
repository's own documents; and a file path such as `desk/sender.ts` is the path the code had there.

## Classification pass

Every copied file, test files included, was read for names, phone numbers, email addresses,
postcodes, thread and quote references and credentials before it landed. Nothing that identifies a
customer was copied.

| Where                                        | What was there                                                        | Class               | Now                                          |
| -------------------------------------------- | --------------------------------------------------------------------- | ------------------- | -------------------------------------------- |
| `packages/desk/src/repeat.ts` (comment)      | a customer's first name, twice                                        | customer identifier | "a live thread", an invented name            |
| `packages/desk/src/dashes.ts` (comment)      | a postcode quoted from a live reply                                   | address             | a fixture postcode                           |
| `packages/desk/src/dashes.test.ts`           | the same postcode                                                     | address             | a fixture postcode                           |
| `packages/desk/src/render.test.ts`           | a customer's first name (a variable and two greetings)                | customer identifier | an invented name                             |
| `packages/desk/src/render.test.ts`           | a sentence quoted from that customer's thread                         | customer's words    | an invented sentence                         |
| `packages/desk/src/guards.test.ts`           | a quote reference that could not be shown to be invented              | customer identifier | an invented reference                        |
| `packages/desk/src/case-file.test.ts`        | a postcode that could not be shown to be invented                     | address             | a fixture postcode                           |
| `packages/agents/src/router/prompt.ts`       | a company name in an example, which could not be shown to be invented | organisation name   | "Example Joinery Ltd"                        |
| `packages/agents/src/intent-routing.test.ts` | the same company name                                                 | organisation name   | "Example Joinery"                            |
| six test files                               | email addresses under real top-level domains (`.co`, `.org`, `.com`)  | email address       | addresses under `.invalid`                   |
| every test file                              | drama-range numbers keyed by their national digits                    | none (already test) | the same numbers, in the E.164 key form here |
| `packages/agents/src/models/gateway.test.ts` | a one-letter placeholder API key                                      | none (already fake) | `test-key`                                   |

Not copied at all: a test file that replays one named customer's thread as a case study.

Left in, on purpose: the first name of the person who runs the business, which the fixed lines and
the sign-off are written in and the rulings quote; and the names of products and suppliers.

`tools/no-real-contact-details.test.ts` holds the pass: it fails either package when a file carries
a phone number outside Ofcom's drama ranges or an email address outside `.invalid`.
