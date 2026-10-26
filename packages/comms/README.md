# @handy-os/comms

The channel layer: what arrives (`src/inbound.ts`), what leaves through the one outbound gate
(`src/gate.ts`), the call bridge, and the sender registry. This file records the WP1 and WP2 rules
it holds (docs/handover/WORK-PACKAGES.md WP1 and WP2), each with the test that proves it.

## Approved agent replies

`sendProposedReply` (`src/proposed-send.ts`) delivers a held `send_proposed` item through
`sendMessage` as `desk.human_reply`, preserving the human approver. It first locks and rechecks the
open card and commits an approval claim. A decline committed before the claim prevents delivery;
a decline during approval is refused. The gate commits its own send intent and outcome independently
of the claim and recovery transactions, using `approved_send:<itemId>` for retry idempotency.
Only a successful recovery resolution reports success. Refused or failed sends release the claim;
pending or unknown sends retain it for retry. An unsent proposal stays open.

A proposed nudge still checks `unansweredSince` at delivery, including after human approval: a
customer reply since its source turn prevents sending and leaves the card open. Proved by
[`proposed-send.test.ts`](src/proposed-send.test.ts). Follow-up scheduling belongs to the
[worker guide](../../apps/worker/README.md#the-lead-agents-nudge-schedule-wp3).

## STOP confirmation delivery

The [product communication policy](../../README.md#notification-and-message-tone) owns the STOP
response. Its fixed line goes as `system.opt_out_confirmation`, registered for SMS as well as
WhatsApp and email, without model composition. This sender alone bypasses the stop's consent
and conversation-control barriers and newer-inbound staleness checks: a later ordinary reply does
not cancel it. An explicit human thread hold still blocks it, and retry idempotency prevents a
second send. See `apps/worker/src/communication-intake.test.ts` and `src/gate.test.ts`.

## Split WhatsApp replies

Desk and call-bridge replies separated by internal bubble markers go as ordered WhatsApp
messages, with a typing gap before each later bubble. The gate rechecks currentness and human
control after each gap in a fresh business transaction; no transaction spans the gap.
SMS retains one body with paragraph breaks.

Every bubble carries the turn id and retains its provider id on the turn's existing delivery
receipts, indexed by bubble. The reply is delivered only when every bubble is delivered. A later
bubble refused, no longer authorized, or reported failed leaves the reply incomplete and raises
Ben's usual delivery exception. If settlement observes incompleteness, `sendMessage` returns
`failed`, so the desk does not record a complete reply or an unsent call offer. Only the first
bubble's failure can trigger the existing policy-controlled SMS fallback of the whole body;
later failures do not resend it. Proved by `src/gate.test.ts` and
[`desk-turn.test.ts`](../agents/src/turn/desk-turn.test.ts).

## The router's pre-filters (`src/prefilter.ts`)

The pre-filters are deterministic and pure. Worker intake runs
[communication classification](../agents/README.md#the-lead-agent-wp3) before its
known-contact and system-SMS filters, so those messages can reach the communication model even
when they never reach a specialist. Ingest filters reject messages before a turn is recorded.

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

A handyman's own words (`contractor.message`) no longer bypass the approved-copy rule. By SMS they
go only from the job's masked pool number (`src/pool-lines.ts`, PRD.md requirement 18). The app's Call action uses that number for both legs and repeated answer callbacks, proved by `src/call-bridge.test.ts` and the `handyman-calls-through-bridge` journey. His four
quick replies use the same masked SMS path. With no pool number, neither presets nor free text go
by SMS. Proved by `src/handyman-thread.test.ts`,
`apps/api/src/handyman-messages.test.ts`, `apps/worker/src/accepted-contact.v1.test.ts` and the V1
journey `handyman-messages-through-business-number`.

His quote screen's "Ask for photos" (`ask_for_photos`, `HANDYMAN_PHOTO_REQUEST`) is a fifth fixed
line, not one of the thread's quick replies. Inside her WhatsApp window it goes as his words; once the
window has shut it goes as the proposed utility template `quote_photos_request_v1`
(`PROPOSED_TEMPLATES`, which needs Twilio approval and its ContentSid configured). Until then the gate
refuses it and the ask is raised for Ben as a `message_unsent` card (`photo_request_window_shut`),
once per job. A route that would use SMS uses customer email instead when available. An SMS-only
route returns "The customer can't send photos by text. Quote from the description or call them."
The shared gate blocks SMS for this ask, including immediate and later WhatsApp-to-SMS fallback.
Ordinary provider failures retain the usual failure explanation. The shut-window path stays on the
approved template or is held for Ben; it does not switch to email.
Successful and uncertain sends retain their idempotency key; a definitive refusal or failure allows
a fresh attempt. Proved by `src/handyman-thread.test.ts`.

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

## Masked numbers (WP6)

A job's customer and its handyman reach each other through one of the business's pool numbers
(TECHNICAL-DECISIONS 10; PRD.md requirement 18, non-negotiable 6). Neither ever sees the other's own.

| Rule                                                                                                                                                                                                                                                          | Where                                                                                                | Proved by                                                                                                                                                      |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A job placed with a handyman (his yes, or Ben placing it) opens a `masked_sessions` row on the number the customer was already shown for the job, else the first number free for both; letting the job go closes it (`released`)                              | `src/masked-relay.ts` `openJobMaskedSession`; `packages/orchestration` `assign`, `releaseLead`       | `src/masked-relay.test.ts`; `packages/orchestration/src/offers.test.ts` ("the masked number follows the job’s handyman")                                       |
| While open, a pool number belongs to each participant once, so a text or a call from a person to it names one session                                                                                                                                         | `masked_sessions_open_customer_key`, `masked_sessions_open_contractor_key`                           | `src/masked-sessions.test.ts`                                                                                                                                  |
| A pool smaller than one person's live jobs leaves the job unmasked and holds it for Ben (`masked_pool_full`); handyman and relay SMS require a live session, including WhatsApp fallback                                                                      | `src/masked-relay.ts`                                                                                | `src/masked-relay.test.ts` ("masked SMS needs a live session")                                                                                                 |
| A handyman's SMS leaves from the job's session number                                                                                                                                                                                                         | `src/pool-lines.ts` `assignedPoolLine`                                                               | `src/masked-relay.test.ts`                                                                                                                                     |
| A text to the number from one side is on the job and is relayed to the other side from the same number through the gate, once (`masked.relay` on the queue): his words as `contractor.message`, hers as `system.masked_relay`                                 | `src/inbound.ts` `receiveMessage`, `src/masked-relay.ts` `relayMaskedTurn`                           | `src/masked-relay.test.ts`; V1 journey `masked-call-and-message-land-on-the-case`                                                                              |
| Words carrying anyone else's own number or email are refused by the gate (`personal_contact`), whoever wrote them                                                                                                                                             | `src/personal-contact.ts`, `src/gate.ts`                                                             | `src/personal-contact.test.ts`; `apps/api/src/masking-adversarial.test.ts` (`adv-personal-number`, `adv-nn6-handyman-asks-number`); the V1 journey's last beat |
| STOP to the number is the sender's own opt-out, logged on their contact, and is not passed on                                                                                                                                                                 | `src/inbound.ts`                                                                                     | `src/masked-relay.test.ts`                                                                                                                                     |
| A call to the number from one side rings the other showing the number, recorded (`record-from-answer-dual`), the caller and the answering side both hear the recording notice, and the call is on the job; a handyman does not reach a customer who opted out | `src/masked-relay.ts` `beginMaskedCall`, `maskedCallNotice`; `src/call-bridge.ts` `beginInboundCall` | `src/masked-relay.test.ts`; V1 journey `masked-call-and-message-land-on-the-case`                                                                              |
| A job that is over keeps its number relaying for `call.masked_grace_days` (default 14), then it stops                                                                                                                                                         | `src/masked-relay.ts` `endJobMaskedSession`; `packages/desk` `transitionJobStage`                    | `src/masked-relay.test.ts` ("when the job is over")                                                                                                            |

The pool is the setting `call.pool_numbers`. Nothing here buys, configures or registers a number:
the pool's size and its regulatory bundle are open (PRD.md section 11), and every test uses
drama-range numbers.

## Automated send currentness (`src/gate.ts`)

Every customer-facing automated `OutboundMessage` requires `preparedThrough`: the inbound event
sequence, source turn id or source turn ids captured when preparing the message. Producers can use
`customerInputSequence` before asynchronous preparation; zero represents no prior input. The gate
refuses missing runtime boundaries, invalid sequences and unavailable sources as `superseded`;
it never substitutes the newest input at send time. Newer inbound input is checked at preparation
and again before transport. Channel fallback keeps the original boundary, and `superseded` is
terminal rather than permission to try another channel. Prior send receipts return before these
checks, preserving accepted, pending and unknown outcomes without another provider attempt.

If newer input stops SMS fallback after a rejected WhatsApp attempt, the superseded receipt retains
the outbound turn id, completed attempt and provider code. `sendResultOf` reconstructs that receipt
from the recorded-send and failure events on a same-key retry, including after a worker restart;
preference confirmation retains its `receiptTurnId`. A rejection before any transport has no provider
attempts. The [operational currentness tests](src/operational-currentness.test.ts) cover first-send
and retry receipts for WhatsApp rejection 63024 followed by newer input during SMS lookup.

Human replies, contractor messages and `system.handyman_notice` are exempt from this customer-input
sequence policy. Fixed gas and asbestos safety lines bypass the newer-input comparison but still
require a preparation field. Ownership, consent and channel rules continue to apply.
The [operational currentness tests](src/operational-currentness.test.ts),
[gate tests](src/gate.test.ts), [call tests](src/call-currentness.test.ts) and
[balance fallback tests](../money/src/balance-currentness.test.ts) cover these boundaries.

## The call-first flow (WP2)

System-placed calls for Ben recheck customer input and conversation ownership before connecting
the customer, including after Ben's leg has started ringing. New input or an ownership change
supersedes the call. Call-now retries check against the original bridge opening; booked callbacks
and their retries keep the booking exception's authorization boundary, rather than the later bridge
opening. The worker checks the same boundary before ringing Ben for a retry or due callback;
a superseded due callback leaves a reminder. Ben's own manually placed calls are exempt from this
system-call check; consent and other dial restrictions still apply. Proved by
[`call-timing-currentness.test.ts`](../../apps/worker/src/call-timing-currentness.test.ts).

| Rule                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Where                                                                                                                   | Proved by                                                                                                                                 |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| The line type is read before any SMS, first or as the fallback, at the one delivery boundary (`deliver`). Only a mobile gets an SMS. A Lookup outage remains unknown and never authorizes SMS (PRD.md requirement 4).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | `src/gate.ts`, `lineType` on the Twilio client (`src/providers/twilio.ts`)                                              | `src/gate.test.ts` (line type), `src/providers/providers.test.ts` (Lookup v2)                                                             |
| Handyman control vetoes a post-call follow-up only for that handyman's live job. Human takeover is still the whole conversation.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | `src/gate.ts` (`handymanHolds`), `src/call-facts.ts` (`callFile` with the routed case)                                  | `apps/worker/src/call-case-routing.test.ts` (a new enquiry scoped beside another job's handyman)                                          |
| Ben's call is operative-first. He is rung from the pool number with machine detection. His whisper names the job, the customer and the area, with the recording notice, and asks for 1. Only a 1 dials the customer, from the pool number, with the notice, `record-from-answer-dual`, a recording callback, and an action on the dial's end (PRD.md requirement 6; TECHNICAL-DECISIONS 11).                                                                                                                                                                                                                                                                                                                                                                                    | `src/call-bridge.ts` (`placeBenCall`, `onAssigneeAnswered`, `onBridgeAccepted`), `src/call-twiml.ts` (`benScreenTwiml`) | `src/call-first-bridge.test.ts`, `apps/worker/src/call-first.test.ts`, the V1 journey `call-first-lead-reaches-chat-scoping`              |
| The recording notice is said to both legs of every recorded bridged call.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | `src/call-twiml.ts`, `src/call-bridge.ts`                                                                               | every dial in `src/call-bridge.test.ts`, `src/call-acceptance.test.ts` and `src/call-first-bridge.test.ts`, through `src/notice-check.ts` |
| An empty pool refuses Ben's call and raises a configuration exception. A job, or a customer with no job, gets the same pool number every time. A call back to a pool number, or an SMS reply to one, from anyone outside a live masked session on it is to the business and lands on the customer's case; from a session's customer or handyman it is relayed (below).                                                                                                                                                                                                                                                                                                                                                                                                          | `src/pool-lines.ts`, `src/call-bridge.ts`                                                                               | `src/call-first-bridge.test.ts`                                                                                                           |
| Ben's call connecting closes his call task.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | `src/call-bridge.ts` (`onCustomerAnswered`)                                                                             | `src/call-first-bridge.test.ts`, the V1 journey `call-first-lead-reaches-chat-scoping`                                                    |
| `call.ended` is recorded once when a bridge ends. The post-call clock is timed from it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | `src/call-bridge.ts` (`noteCallEnded`)                                                                                  | `src/call-first-bridge.test.ts`, the V1 journey `call-first-lead-reaches-chat-scoping` (two minutes, on the door's clock)                 |
| A missed inbound call takes a voicemail when the call is recorded and the caller is still on the line. It takes the same recording and transcript path onto their conversation, and the call stays a missed call.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | `src/call-bridge.ts` (`missedInbound`, `noteBridgeRecording`), the `voicemail` webhook                                  | `src/call-first-bridge.test.ts`                                                                                                           |
| On an inbound call Ben is screened like the assignee: he hears who is calling, the job and its area, with the recording notice (`benInboundWhisper`), and only a 1 connects him. An answer without pressing 1, including his voicemail, is a miss.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | `src/call-bridge.ts` (`inboundDial`, `onBridgeWhisper`, `onBridgeAccepted`, `onInboundDialEnded`)                       | `src/inbound-call.test.ts`, `src/call-bridge.test.ts`                                                                                     |
| Outside call hours (`outOfCallHours`) an inbound call rings nobody. The caller hears when we ring back, the day named when it is not the next morning ("We're closed now, we'll ring you back from 8am."), and is asked for a voicemail; numbered callers get a call task for the morning even when `call.first_enabled` is off or no voicemail is left. Withheld callers get their own card instead.                                                                                                                                                                                                                                                                                                                                                                           | `src/call-bridge.ts` (`beginInboundCall`, `missedInbound`), `callHoursReopen` in `@handy-os/scheduling`                 | `src/inbound-call.test.ts`                                                                                                                |
| A stop covers messages, not a call the customer makes to us: they are put through, and the gate sends them no text. A withheld number is a party of its own with no address, so its call and voicemail land on a conversation, and Ben gets a `withheld_call` card.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | `src/call-bridge.ts` (`beginInboundCall`, `raiseInboundMissCard`)                                                       | `src/inbound-call.test.ts`                                                                                                                |
| A missed inbound call leaves Ben one card: the withheld card, else the new lead's open call task, else "Call back now.". An unconfigured missed-call template is noted on the bridge (`template_unconfigured`), not raised as a second card.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | `src/call-bridge.ts` (`raiseInboundMissCard`, `ensureMissedText`)                                                       | `src/inbound-call.test.ts`, `src/call-first-bridge.test.ts`                                                                               |
| The missed-call text reads the line type first, and a non-mobile gets none. Inside the customer's WhatsApp window (`customerWhatsappWindowOpen`) an inbound miss, the customer missing Ben's call, and Ben missing the call twice follow the [product message tone](../../README.md#notification-and-message-tone). With the window shut they go as the utility template naming the call (`missed_call_utility_v2`, `ben_missed_you_v2` in `PROPOSED_TEMPLATES`, sent once approved and configured). The gate falls back to the same words by SMS only when the number is not on WhatsApp. When the window is shut and the template is not approved and configured, nothing is sent: for Ben's missed call a held item is raised, and an inbound miss already has its one card. | `src/call-bridge.ts` (`ensureMissedText`), `src/sms-policy.ts`                                                          | `src/call-first-bridge.test.ts`, `src/call-bridge.test.ts`, `src/call-acceptance.test.ts`                                                 |
| Recordings and voicemails are read by Deepgram Nova-3 in `en-GB`, multichannel, with diarisation and the business's keyterms (`call.keyterms`; TECHNICAL-DECISIONS 12).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | `src/providers/deepgram.ts`                                                                                             | `src/providers/providers.test.ts`, the V1 journey `call-first-lead-reaches-chat-scoping` (recorded Deepgram answer)                       |
| An inbound call names a job before anything is said only when there is one open, or one the rung handyman accepted. The case router puts it on a job from its transcript.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | `src/call-bridge.ts` (`beginInboundCall`), with `apps/worker/src/call-case-routing.ts`                                  | `apps/worker/src/call-case-routing.test.ts`                                                                                               |

The settings are `call.pool_numbers`, `call.callback_target_minutes` and `call.keyterms`
(`src/call-settings.ts`). All sends go through the one gate, and replayed dial callbacks send once.

Every voicemail prompt says the configured recording notice, including direct inbound misses. Ben's
busy or unanswered outbound call offers a recorded note alongside the missed text. Both paths use
the recording callback and are proved by `src/call-first-bridge.test.ts`.

New unanswered inbound leads receive one call task on their conversation at call creation, with
arrival time and a turn reference that later holds their voicemail. `src/call-first-bridge.test.ts`
proves both missed-call and voicemail paths, repeat callbacks and pool configuration refusal.

Transcribing Ben’s note after an unanswered customer call preserves its missed outcome and end time,
proved by `src/call-first-bridge.test.ts`.

A customer who does not answer Ben's call has the call offer on their conversation reopened with
the free callback times (`recordCustomerMissed`, `@handy-os/desk`), so the time they reply with is
read as a callback time, as after Ben misses it (ruling 250). Proved by
`apps/worker/src/call-first.test.ts`.

`src/gate.test.ts` proves that a thread hold committed between planning and delivery blocks both agent and notification sends, and that a later inbound event blocks an unanswered send even at the same timestamp.

The [gate tests](src/gate.test.ts) prove that takeover committed during the SMS line-type lookup
blocks the direct send or fallback for notifications and quotes. Their provider attempts
re-check ownership in a short transaction released before IO. Agents and assigned handymen retain
their transfer lock through provider IO; the agent fallback regression queues takeover during the
line-type lookup and proves the provider send completes first. The same tests prove that
a desk human reply taking over a handyman-controlled thread records the shared hold and can be released.

Lead quote ownership follows approval and confirmed delivery even when a draft supersedes the sent
version. Inbound routing and outbound authorization use the same `leadOwnsQuote` predicate. The
mid-turn replacement regression in [worker lead tests](../../apps/worker/src/lead-agent.test.ts)
checks ownership alongside the customer-facing approved figures.

Masked-session allocation locks shared participants in a consistent order before reading reservations, so concurrent jobs use distinct free numbers. Proved by `src/masked-sessions-contention.test.ts` for both a shared customer and a shared handyman (PRD 18).

Assigned calls and the handyman thread require the job’s live session number; a sessionless pool callback stays with Ben. Relay membership is checked under the job lock at the gate and again through provider delivery. Proved by `src/masked-relay.test.ts` (assigned calls and relay authority), `src/call-bridge.test.ts`, and the `handyman-calls-through-bridge` journey (PRD 18).

Ben’s takeover of the customer conversation stops masked calls and relays in both directions under the contact lock, while their call and turn records remain on the job. Contractor SMS rechecks the live session and planned pool number after mobile lookup, including both WhatsApp fallback paths. Proved by `src/masked-authority.test.ts` (PRD 18 and non-negotiable 7).
