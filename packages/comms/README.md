# @handy-os/comms

The channel layer: what arrives (`src/inbound.ts`), what leaves through the one outbound gate
(`src/gate.ts`), the call bridge, and the sender registry. This file records the WP1 rules it holds
(docs/handover/WORK-PACKAGES.md WP1), each with the test that proves it.

## The router's pre-filters (`src/prefilter.ts`)

Deterministic and pure; nothing a pre-filter stops reaches a model (PRD.md requirement 3).

| Pre-filter     | Where it runs                                                                                   | Proved by                                                       |
| -------------- | ----------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| Known contacts | the case router; a known supplier is the `router.known_suppliers` setting, read at the intake   | `src/prefilter.test.ts`, `apps/worker/src/case-routing.test.ts` |
| System SMS     | the case router and the intake; SMS only, so a code forwarded on WhatsApp still reaches a model | `src/prefilter.test.ts`, `apps/worker/src/case-routing.test.ts` |
| Bounce headers | email ingest: bounces, auto-replies, bulk mail and no-reply senders never become a turn         | `src/prefilter.test.ts`, `src/inbound.test.ts`                  |
| Web form bot   | form ingest: a filled hidden field, a form sent in under three seconds, or link stuffing        | `src/prefilter.test.ts`, `src/inbound.test.ts`                  |

A bot's form is answered by the form route exactly as a person's is, so the check tells a bot
nothing. The web page sends the hidden field (`apps/web/src/enquire/EnquirePage.tsx`). It does not
send the fill time, because the browser journeys in CI fill the form faster than a person types.

## SMS and email are not conversational (`src/inbound-holding.ts`)

A customer's SMS or email gets one holding reply from the fixed copy in @handy-os/contracts
(`INBOUND_HOLDING_COPY`), sent as `system.inbound_holding` through the gate with one idempotency key
per conversation and channel. The worker's intake raises Ben's card first. Proved by
`apps/worker/src/case-routing.test.ts` and the V1 journey `web-form-lead`.

Not built here: "Outbound SMS is allowed only for approved templates when the number is not on
WhatsApp" (WP1). Today a web-form lead with no WhatsApp history is answered by SMS free text,
because the approved template that opens WhatsApp to a number that has never written is not built
(`apps/worker/src/desk-intake.ts`, `reachOf`). Refusing the desk's SMS free text before that exists
would leave such a lead with no reply. The WP1 pull request records this.
