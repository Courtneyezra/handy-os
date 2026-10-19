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

Outbound SMS uses the approved-copy registry in `src/sms-policy.ts`; its first entry is the holding
reply. Fixed booking, progress, extra-work, invoice and missed-call notices retain their existing
SMS delivery path, with copy checked against their registered sender. The holding reply answers an
inbound SMS once without a WhatsApp precondition. Other direct desk SMS requires approved copy and
a recorded WhatsApp recipient rejection with no later WhatsApp inbound or delivery. Agent and
holding-message fallback also require a prior inbound SMS from the exact recipient in the same
business. Without that evidence, an undelivered message reaches Ben. System senders retain their
registered fallback rules, including invoice senders that allow SMS after any WhatsApp failure.
Proved by `src/sms-policy.test.ts` and the notice tests in
`packages/orchestration/src/progress.test.ts` and `packages/money/src/balance.test.ts`.
A form lead without a proven WhatsApp address is held when its reply cannot pass this gate;
the desk's free text never goes by SMS.

WP2 known gap: `contractor.message` retains its existing free-text SMS behavior in WP1 by the
firstmate's decision. WP2 owns handyman-to-customer contact through masked pool numbers.

Job-specific thread writes and call facts select the recorded job or bridge's case, even when a newer
case is open for the same person. Proved by `src/multiple-case-records.test.ts`. Unsuccessful holding
replies reach Ben as `inbound_holding_failed` (`src/sms-policy.test.ts`).

System-SMS filtering requires recognizable automated notice wording: a verification code includes
4 to 8 digits, carrier notices use carrier-specific wording, voicemail notices identify new voicemail,
and delivery notices describe the recipient’s parcel or order status. Questions, requests and
first-person messages always pass this filter. Proved by `src/prefilter.test.ts` and the router
fixtures `spam-verification-code` and `spam-parcel` (`tools/evals/agents.test.ts`).

Call facts and Ben’s call list judge handyman control on the bridge’s selected job. A separate live
job does not hide or block an enquiry call; calls without a selected job retain the customer-wide
restriction. Proved by `apps/worker/src/call-first.test.ts` (tap callback beside an assigned fence job).

Inbound missed calls without a selected job use the approved `missed_call_ack` WhatsApp template,
including callers without an open WhatsApp window. Calls with a selected job and unanswered
outbound calls retain their approved missed-call SMS copy. All go through the one gate; replayed
dial callbacks send once. Proved by `apps/worker/src/call-first.test.ts`,
`src/call-bridge.test.ts` and `src/call-acceptance.test.ts`.
