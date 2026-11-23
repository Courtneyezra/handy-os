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

The approver may change the words (`editedBody`): his wording goes instead of the agent's, under the
same key, and is what the conversation records. A held template is approved copy, so an edit of one
is refused and its claim released. Approving needs no note; the API records "Approved as written" or
"Approved with changes". Proved by
[`send-approval.test.ts`](../../apps/api/src/send-approval.test.ts) and the journey
[`soft-launch-approval.test.ts`](../../apps/worker/src/soft-launch-approval.test.ts).

A proposed nudge still checks `unansweredSince` at delivery, including after human approval: a
customer reply since its source turn prevents sending and leaves the card open. Proved by
[`proposed-send.test.ts`](src/proposed-send.test.ts). Follow-up scheduling belongs to the
[worker guide](../../apps/worker/README.md#the-lead-agents-nudge-schedule-wp3).

## STOP confirmation delivery

The [product communication policy](../../README.md#notification-and-message-tone) owns the STOP
response. Its fixed line goes as `system.opt_out_confirmation`, registered for SMS as well as
WhatsApp and email, without model composition. The same sender carries the stop's one question when
the customer writes again (ruling 277), and the gate refuses it any words but those two fixed lines.
This sender alone bypasses the stop's consent and conversation-control barriers and newer-inbound
staleness checks: a later ordinary reply does not cancel it. An explicit human thread hold still
blocks it, and retry idempotency prevents a second send. See
`apps/worker/src/communication-intake.test.ts` and `src/gate.test.ts`.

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

## SMS and email are answered on their own channel (`src/sms-policy.ts`)

A customer's SMS or email is answered by the desk on the channel it came on, or, on a live job, is
her handyman's, as her WhatsApp is (the founder's decision of 18 Nov 2026; it replaced PRD.md
requirement 4's holding reply and Ben's `inbound_sms_email` card). The gate lets `agent.desk` and
`system.case_router` send any words by SMS to a number that has written to us by SMS on that
conversation; the desk's renderer keeps an SMS to two segments. Email has no window and goes from the
business mailbox on the customer's thread. Proved by `apps/worker/src/case-routing.test.ts`,
`src/sms-policy.test.ts` and the V1 journey `web-form-lead`.

Every other outbound SMS uses the approved-copy registry in `src/sms-policy.ts`. Fixed booking, progress, extra-work, invoice and missed-call notices retain their existing
SMS delivery path, with copy checked against their registered sender. Outside the emergency exception below and the desk's
reply to an SMS, direct desk SMS requires approved copy and a recorded WhatsApp recipient rejection
with no later WhatsApp inbound or delivery. The one sender-independent approved line is the pointer to
the business's WhatsApp number (`INBOUND_HOLDING_COPY`), which nothing sends automatically now. Agent
fallback also requires a prior inbound SMS from the exact recipient in the same business. Without that evidence, an undelivered message reaches Ben. System senders retain their
registered fallback rules, including invoice senders that allow SMS after any WhatsApp failure.
Proved by `src/sms-policy.test.ts` and the notice tests in
`packages/orchestration/src/progress.test.ts` and `packages/money/src/balance.test.ts`.
A form lead without a proven WhatsApp address is held when its reply cannot pass this gate;
the desk's free text never goes by SMS.

The [product emergency policy](../../README.md#notification-and-message-tone) has a fixed-copy
SMS exception, checked by `emergencySms` in `src/sms-policy.ts` for `agent.desk` and
`system.case_router`. It needs no prior inbound SMS or WhatsApp
rejection and bypasses the two-segment limit. `@handy-os/desk`'s `emergencyDelivery` selects the
channel and body; the exception accepts only its emergency copy. Booking confirmations and which-job questions use separate gate sends.

A handyman's own words (`contractor.message`) no longer bypass the approved-copy rule. By SMS they
go only from his masked number on the job's live session (`src/masked-numbers.ts`, PRD.md requirement
18). The app's Call action uses that number for both legs and repeated answer callbacks, proved by `src/call-bridge.test.ts` and the `handyman-calls-through-bridge` journey. His four
quick replies use the same masked SMS path. With no masked number, neither presets nor free text go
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

When a handyman takes a job, by accepting it or by Ben placing it with him, the customer is told his
first name once for that assignment (ruling 276): "Good news, Dave's taking your job and will be in
touch shortly." `assign` queues `customer.handyman_assigned`, and the worker sends it through
the gate as `system.notification` on WhatsApp only, while his texts and calls reach her from the
job's masked number (`src/handyman-assigned-notice.ts`). Inside her window it goes as free
text; once the window has shut it goes as the proposed utility template `handyman_assigned_v1`
(`PROPOSED_TEMPLATES`, which needs Twilio approval and its ContentSid configured). Until then the
shut window is a quiet recorded skip, with the unapproved template shown on the ops console;
no card is raised. A send with no channel provider or another refusal raises a `message_unsent` card.
Nothing is sent, and nothing raised, when the assignment was released or the job has ended, while
Ben has taken her over, after her stop, or when she has no phone number. A handyman with no first
name on record, or whose personal data was erased, is never stood in for: the skip is recorded as
`assignment.customer_notice_skipped`. Proved by `apps/worker/src/handyman-assigned-notice.test.ts`
and the picks journeys `instant-booking-claimed` and `dropped-claim` (`apps/api/src/picks-journeys.test.ts`).

When the desk moved a booked job to him (the handyman before him was released as `moved`), the same
notice says instead "Your handyman is now Dave." The day and the price are unchanged, so nothing else
is said. That sentence has no approved template, and none is proposed: once her window has shut it is
not sent as anything else, and a `message_unsent` card (`handyman_changed_window_shut`) tells Ben to
ring her. When the desk asks her to choose another day, `sendDayMoveLink` (`src/day-move-notice.ts`)
sends one WhatsApp message through the gate with the link to her quote page's date picker, saying her
price and deposit stay the same and there is no fee. It too has no approved template: with her window
shut, or on any refusal other than her own stop, nothing is sent and the card
(`day_move_link_<refusal>`) is Ben's. Proved by `apps/api/src/job-move.test.ts`.

Job-specific thread writes and call facts select the recorded job or bridge's case, even when a newer
case is open for the same person. Proved by `src/multiple-case-records.test.ts`.

System-SMS filtering requires recognizable automated notice wording: a verification code includes
4 to 8 digits, carrier notices use carrier-specific wording, voicemail notices identify new voicemail,
and delivery notices describe the recipient’s parcel or order status. Questions, requests and
first-person messages always pass this filter. Proved by `src/prefilter.test.ts` and the router
fixtures `spam-verification-code` and `spam-parcel` (`tools/evals/agents.test.ts`).

Call facts and Ben’s call list judge handyman control on the bridge’s selected job. A separate live
job does not hide or block an enquiry call; calls without a selected job retain the customer-wide
restriction. Proved by `apps/worker/src/call-first.test.ts` (tap callback beside an assigned fence job).

## Masked numbers (WP6)

Each handyman has one masked number, and every customer of his sees that number for him on every job
(TECHNICAL-DECISIONS 10; PRD.md requirement 18, non-negotiable 6; the captain's choice of 26 Oct
2026). Contact is app-only: he calls and texts customers from the web app, which knows the job, and
her texts reach him in the app, never as plain texts he answers from his own phone. Nobody ever sees
anyone's own number, and every call and text is on the job.

| Rule                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Where                                                                                                                        | Proved by                                                                                                                                                                       |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The business's numbers are the setting `call.pool_numbers`. Ben gives a handyman one of them as his masked number (`contractor_profiles.masked_number`), one handyman per number, only to a handyman with a profile; the event names no number. The numbers no handyman holds are the business's own lines, which Ben's calls go from                                                                                                                                                                                                          | `src/masked-numbers.ts` `setMaskedNumber`, `businessLines`; `apps/api` `deskHandymanMaskedNumber`; `apps/web` `DeskHandymen` | `src/masked-relay.test.ts` ("Ben gives a handyman one of the business’s numbers"); `apps/web/src/screens/DeskHandymen.test.tsx`                                                 |
| A job placed with a handyman (his yes, or Ben placing it) opens a `masked_sessions` row on his number, so one number carries all his live jobs; letting the job go closes it (`released`). A handyman with no number leaves the job unmasked and holds it for Ben (`masked_number_missing`)                                                                                                                                                                                                                                                    | `src/masked-relay.ts` `openJobMaskedSession`; `packages/orchestration` `assign`, `releaseLead`                               | `src/masked-relay.test.ts`; `src/masked-sessions.test.ts`; `packages/orchestration/src/offers.test.ts` ("the masked number follows the job’s handyman")                         |
| His app's Call rings his own phone first, then the customer, both showing his number; his app's texts leave by SMS only from his number, and with no live session not by SMS at all, including WhatsApp fallback                                                                                                                                                                                                                                                                                                                               | `src/masked-numbers.ts` `assignedMaskedLine`; `src/call-bridge.ts`; `src/gate.ts`                                            | `src/masked-relay.test.ts` ("assigned calls need their live session", "masked SMS needs a live session"); `src/call-bridge.test.ts`; V1 journey `handyman-calls-through-bridge` |
| A customer's text to his number is placed by who sent it. From a customer of his live job it is on that job, and he is told it waits in his app, with a link to the job's messages, never her words or her number (`customer_message`, through the gate, once: `masked.relay` on the queue). With two live jobs between them it is on the newest and he is told so (`message_filed`); Ben is shown (`masked_job_unclear`) only if nothing has gone to her two working hours later (`handyman.backstop`, the founder's decision of 18 Nov 2026) | `src/inbound.ts` `receiveMessage`; `src/masked-relay.ts` `placeOnMaskedLine`, `relayMaskedTurn`; `src/handyman-notice.ts`    | `src/masked-relay.test.ts` ("a text to his number"); V1 journey `customer-reaches-handyman-on-his-number`                                                                       |
| His own text to his number, from his phone, reaches nobody and is kept (on his one live job, if he has one). He is told once, from his number, to message customers from the app, with a link to the job, or to his work with several (`system.masked_relay`)                                                                                                                                                                                                                                                                                  | `src/masked-relay.ts` `relayMaskedTurn`; `src/gate.ts`                                                                       | `src/masked-relay.test.ts`; `src/masked-authority.test.ts`; V1 journey `customer-reaches-handyman-on-his-number`                                                                |
| A customer's call to his number takes the inbound ladder for her job: it rings him first with a whisper naming the job and its area, then Ben, then the missed-call text; while Ben holds her, it rings Ben. His own call to his number rings nobody: he is told to ring from the app                                                                                                                                                                                                                                                          | `src/call-bridge.ts` `beginInboundCall`; `src/call-twiml.ts` `bridgeScreen`                                                  | `src/masked-relay.test.ts` ("a call to his number"); `src/masked-authority.test.ts`; V1 journey `customer-reaches-handyman-on-his-number`                                       |
| STOP to the number is the sender's own opt-out, logged on their contact, and is not passed on                                                                                                                                                                                                                                                                                                                                                                                                                                                  | `src/inbound.ts`                                                                                                             | `src/masked-relay.test.ts`                                                                                                                                                      |
| A finished job keeps customer texts and calls on that job and reaching him for `call.masked_grace_days` (default 14): texts notify his app; calls ring him with the job whisper, then Ben. After grace, calls ring Ben and retain the customer’s most recent job with that handyman                                                                                                                                                                                                                                                            | `src/masked-relay.ts` `endJobMaskedSession`; `packages/desk` `transitionJobStage`                                            | `src/masked-relay.test.ts` ("when the job is over")                                                                                                                             |

Four safeguards hold for every handyman's number:

1. **The number is the business's.** It reaches him only while he holds the handyman's role and
   keeps the number. Once he has left (his role revoked), everything on it is the business's; when
   Ben takes it back, his open sessions close (`number_withdrawn`) and it is a business line again,
   to be given to someone else. When Ben changes it, his live sessions move to the new one, retaining their original opening
   times and grace expiry. Giving him a number also opens missing sessions for his current live lead
   jobs, ordered by their assignment times, and queues the same reassignment notice where applicable.
   (`handymanOnLine`, `setMaskedNumber`, `renumberMaskedSessions`; `src/masked-relay.test.ts`
   "after he has left, or Ben took the number back"; `src/masked-sessions.test.ts`.)
2. **No live job with him, no him.** A text or a call from anyone with neither a live job nor a retained
   grace session with that handyman reaches Ben. A call from a previous customer stays
   recorded against her most recent job with him; a caller with no such job has no job attached. (`placeOnMaskedLine`; `src/masked-relay.test.ts` "from someone with no
   live job with him".)
3. **A reassigned job follows its new handyman.** When a job another handyman had is placed with a
   new one, the customer is sent one SMS, from the new handyman's number, naming him and saying he
   will be in touch (`masked.reassigned` on the queue, `system.masked_handover`). From then her texts
   and calls about it reach him on his number; the old number no longer reaches anyone about it.
   (`tellCustomerOfNewHandyman`; `src/masked-relay.test.ts` "a job reassigned to another handyman".)
4. **WhatsApp stays on the business number.** A handyman's number carries calls and SMS only: a
   WhatsApp message to it is refused as not the business's address, and his app messages by WhatsApp
   leave from the business's WhatsApp number. (`src/sender-identities.ts` `isOwnAddress`;
   `src/masked-relay.test.ts` "by WhatsApp is refused", "masked SMS needs a live session".)

There is no in-app presence yet, so every customer text sends him the notice; the notice carries no
words, so a burst of texts is a burst of links to the same thread.

Nothing here buys, configures or registers a number: the numbers, their Twilio webhooks and their
regulatory bundle are the captain's to set up (PRD.md section 11), and every test uses drama-range
numbers. A number the captain buys is added to `call.pool_numbers` before Ben can give it to a
handyman; its voice and SMS webhooks are the business's own (`docs/deploy.md`).

## Settings with no screen (`src/settings.ts`)

The operator-supported call settings listed in [the deployment guide](../../docs/deploy.md#settings-with-no-screen),
`app.public_origin`, `comms.approved_templates` and each sender's switch have checked setters here.
Each holds the value to what its reader accepts and writes
it through the one settings writer: `setCallSetting`, `setPublicOrigin`, `setApprovedTemplates` and
`setSenderSwitch`. The pool takes UK mobiles only and will not drop a number a handyman holds; a
proposed template is taken only as `{ "id", "approved": true }`; only a sender the gate lets be
switched has a switch. On a deployed business they are run by the
[operator program](../../docs/deploy.md#the-operator-program). Proved by `src/settings.test.ts`.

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

Human replies, contractor messages, `system.handyman_notice`, `system.handyman_invitation` and
`system.staff_notice` (Ben's and the owner's [waiting notice](src/waiting-notice.ts)) are
exempt from this customer-input sequence policy. Fixed gas and asbestos safety lines bypass the newer-input comparison but still
require a preparation field. Ownership, consent and channel rules continue to apply.
The [operational currentness tests](src/operational-currentness.test.ts),
[gate tests](src/gate.test.ts), [call tests](src/call-currentness.test.ts) and
[balance fallback tests](../money/src/balance-currentness.test.ts) cover these boundaries.

## A handyman's sign-in invitation

When Ben adds a handyman, or sends him a new invitation, the link that signs him in to the app goes
to his mobile through the gate as `system.handyman_invitation`: his first name and the link, in the
fixed copy of `handyman_invitation_v1` (`src/handyman-invitation.ts`). By text it is that registered
sender's approved SMS copy. On WhatsApp it is free text while his session is open and the approved
template once it has shut, so until Meta approves the template and `comms.approved_templates` names
it, a WhatsApp invitation to someone who has never written is refused (`window_shut`) and Ben sends
it by text. The link is `app.public_origin` (else the host's web origin) and `/join/<token>`; with
neither nothing is sent. A refused or failed send leaves the invitation standing for Ben to send
again. Proved by `apps/api/src/handymen.test.ts`.

## The call-first flow (WP2)

System-placed calls for Ben recheck customer input and conversation ownership before connecting
the customer, including after Ben's leg has started ringing. New input or an ownership change
supersedes the call; a superseded call-now falls back to a booked callback like any other miss.
Call-now is not retried. Booked callbacks and their retries keep the booking exception's authorization boundary, rather than the later bridge
opening. The worker checks the same boundary before ringing Ben for a retry or due callback;
a superseded due callback leaves a reminder. Ben's own manually placed calls are exempt from this
system-call check; consent and other dial restrictions still apply. Proved by
[`call-timing-currentness.test.ts`](../../apps/worker/src/call-timing-currentness.test.ts).

| Rule                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Where                                                                                                                       | Proved by                                                                                                                                 |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| The line type is read before any SMS, first or as the fallback, at the one delivery boundary (`deliver`). Only a mobile gets an SMS. A Lookup outage remains unknown and never authorizes SMS (PRD.md requirement 4).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | `src/gate.ts`, `lineType` on the Twilio client (`src/providers/twilio.ts`)                                                  | `src/gate.test.ts` (line type), `src/providers/providers.test.ts` (Lookup v2)                                                             |
| Handyman control vetoes a post-call follow-up only for that handyman's live job. Human takeover is still the whole conversation.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | `src/gate.ts` (`handymanHolds`), `src/call-facts.ts` (`callFile` with the routed case)                                      | `apps/worker/src/call-case-routing.test.ts` (a new enquiry scoped beside another job's handyman)                                          |
| Ben's call is operative-first. He is rung from a business line (a pool number no handyman holds) without answering-machine detection: his press of 1 proves a person, and detection added seconds of silence after he answered (the founder, 19 Nov 2026). His whisper is one short line ending in the key ("Handy call: Georgina, bed assembly, Clifton. Press 1."), which a key interrupts, with 8 seconds after it. Only a 1 dials the customer, from that line, with the notice said to him first, and with Twilio's background answering-machine detection on the customer's leg (`amdStatusCallback`, always asynchronous on a dialled noun): a voicemail reading makes the bridge `customer_missed` (`onCustomerMachine`), so the customer is texted as missed and no greeting is read as a conversation, `record-from-answer-dual`, a recording callback, and an action on the dial's end (PRD.md requirement 6; TECHNICAL-DECISIONS 11).                                                                                                                                                                                                                                                                       | `src/call-bridge.ts` (`placeBenCall`, `onAssigneeAnswered`, `onBridgeAccepted`), `src/call-twiml.ts` (`benCallScreenTwiml`) | `src/call-first-bridge.test.ts`, `apps/worker/src/call-first.test.ts`, the V1 journey `call-first-lead-reaches-chat-scoping`              |
| The recording notice is said to both legs of every recorded bridged call.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | `src/call-twiml.ts`, `src/call-bridge.ts`                                                                                   | every dial in `src/call-bridge.test.ts`, `src/call-acceptance.test.ts` and `src/call-first-bridge.test.ts`, through `src/notice-check.ts` |
| With no business line (every pool number held by a handyman, or none) Ben's call is refused and a configuration exception raised. A job, or a customer with no job, gets the same business line every time. A call back to a business line, or an SMS reply to one, is to the business and lands on the customer's case; a handyman's number follows the masked rules (below).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | `src/masked-numbers.ts`, `src/call-bridge.ts`                                                                               | `src/call-first-bridge.test.ts`, `src/masked-relay.test.ts`                                                                               |
| Ben's call connecting closes his call task.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | `src/call-bridge.ts` (`onCustomerAnswered`)                                                                                 | `src/call-first-bridge.test.ts`, the V1 journey `call-first-lead-reaches-chat-scoping`                                                    |
| `call.ended` is recorded once when a bridge ends. The post-call clock is timed from it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | `src/call-bridge.ts` (`noteCallEnded`)                                                                                      | `src/call-first-bridge.test.ts`, the V1 journey `call-first-lead-reaches-chat-scoping` (two minutes, on the door's clock)                 |
| A missed inbound call takes a voicemail when the call is recorded and the caller is still on the line. It takes the same recording and transcript path onto their conversation, and the call stays a missed call.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | `src/call-bridge.ts` (`missedInbound`, `noteBridgeRecording`), the `voicemail` webhook                                      | `src/call-first-bridge.test.ts`                                                                                                           |
| On an inbound call Ben is screened like the assignee: he hears who is calling, the job and its area, with the recording notice (`benInboundWhisper`), and only a 1 connects him. An answer without pressing 1, including his voicemail, is a miss.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | `src/call-bridge.ts` (`inboundDial`, `onBridgeWhisper`, `onBridgeAccepted`, `onInboundDialEnded`)                           | `src/inbound-call.test.ts`, `src/call-bridge.test.ts`                                                                                     |
| With `call.new_caller_screen` at `direct` (default `screen`) the office is joined to a new caller as soon as its leg answers: an inbound call from a caller with no job on record, put through to the office leg, dials it with no whisper and no key, and the answer connects the bridge by the same path a press of 1 takes (`officeAccepted`), clearing the new lead's call task. The caller hears the notice as before; the office hears only the notice. A caller with a job, a leg rung to an assignee, and every outbound and call-first bridge are screened as before, and an office that does not answer or is busy is a miss. A departure from PRD requirement 6, for an office softphone with no voicemail: with no key press an answering voicemail would be joined to the caller.                                                                                                                                                                                                                                                                                                                                                                                                                          | `src/call-bridge.ts` (`officeTakesDirect`, `inboundDial`, `onOfficeAnswered`), `src/call-settings.ts`                       | `src/inbound-call.test.ts`, `src/settings.test.ts`, `apps/api/src/webhooks.test.ts`                                                       |
| The office can be rung on a softphone instead of a handset: `call.office_sip`, a SIP address on the business's own Twilio SIP domain (`sip:<user>@<domain>.sip.twilio.com`, nothing looser is stored or read). Set, it is the office leg everywhere, ahead of `call.ben_e164` and `call.business_fallback_e164`: the inbound fallback dials it as `<Sip>` with the same business caller ID, ring time, screen and recording, and Ben's own call rings it first, so only a press of 1 reaches the customer. The address is a setting, never spoken and on no event. Staging holds it to its allowlist like a number.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | `src/call-settings.ts` (`officeLeg`), `src/settings.ts` (`setCallSetting`), `src/call-twiml.ts` (`dialTwiml`)               | `src/settings.test.ts`, `src/call-twiml.test.ts`, `src/call-first-bridge.test.ts`                                                         |
| A call Ben dials himself from that softphone (the founder, 20 Nov 2026) is the same kind of call as one he places from a card. The SIP domain's Voice Request URL posts to `/webhooks/twilio/:businessId/sip-outbound`; only `From` the business's own `call.office_sip` is served, and the dialled number is read from `To` by the one phone parser (a short code or a name is told so and hung up). The customer is rung from the business's main number, with the notice and the dual-channel recording, and the softphone's leg is the bridge's parent, so the answer, the end, the recording, the transcript and the after-call path are the bridge's own. When the customer answers, every open card on their conversation asking Ben to ring them closes (`call_task`, `call_back_now`, `callback_booked`); unanswered, none does and they get the one missed-you message. A number nobody on record holds is connected and recorded on a party of its own, closes nothing and is never texted. A colleague's number (staff, a handyman) is connected and logged, with no recording and no conversation. One of the business's own numbers, a barred customer, and on staging a number off the list are refused. | `src/call-bridge.ts` (`beginOfficeDial`, `clearCallCards`), `src/sip-address.ts`                                            | `src/sip-address.test.ts`, `apps/api/src/sip-outbound.test.ts`                                                                            |
| Outside call hours (`outOfCallHours`) an inbound call rings nobody, unless `call.inbound_hours` is `always` (default `office`), when there is no outside and the office is rung at any hour. The caller hears when we ring back, the day named when it is not the next morning ("We're closed now, we'll ring you back from 8am."), and is asked for a voicemail; numbered callers get a call task for the morning even when `call.first_enabled` is off or no voicemail is left. Withheld callers get their own card instead.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | `src/call-bridge.ts` (`beginInboundCall`, `missedInbound`), `callHoursReopen` in `@handy-os/scheduling`                     | `src/inbound-call.test.ts`                                                                                                                |
| A stop covers messages, not a call the customer makes to us: they are put through, and the gate sends them no text. A withheld number is a party of its own with no address, so its call and voicemail land on a conversation, and Ben gets a `withheld_call` card.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | `src/call-bridge.ts` (`beginInboundCall`, `raiseInboundMissCard`)                                                           | `src/inbound-call.test.ts`                                                                                                                |
| A missed inbound call leaves Ben one card: the withheld card, else the new lead's open call task, else "Call back now.". An unconfigured missed-call template is noted on the bridge (`template_unconfigured`), not raised as a second card. A connected call closes the call cards on its conversation (`closeAnsweredCallCards`, with `clearCallCardsOnConnect` in `@handy-os/desk`): with Ben or the office, the call task, "Call back now.", a booked callback and a failed dial's `call_to_reconcile`; with the customer's handyman, "Call back now." and the failed dial's card only. The card for a recording nobody could transcribe is left for its own `reconciled` path.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | `src/call-bridge.ts` (`raiseInboundMissCard`, `ensureMissedText`)                                                           | `src/inbound-call.test.ts`, `src/call-first-bridge.test.ts`                                                                               |
| The missed-call text reads the line type first, and a non-mobile gets none. Inside the customer's WhatsApp window (`customerWhatsappWindowOpen`) an inbound miss, the customer missing Ben's call, and Ben missing the call twice follow the [product message tone](../../README.md#notification-and-message-tone). With the window shut they go as the utility template naming the call (`missed_call_utility_v2`, `ben_missed_you_v2` in `PROPOSED_TEMPLATES`, sent once approved and configured). The gate falls back to the same words by SMS only when the number is not on WhatsApp. When the window is shut and the template is not approved and configured, nothing is sent: for Ben's missed call a held item is raised, and an inbound miss already has its one card.                                                                                                                                                                                                                                                                                                                                                                                                                                         | `src/call-bridge.ts` (`ensureMissedText`), `src/sms-policy.ts`                                                              | `src/call-first-bridge.test.ts`, `src/call-bridge.test.ts`, `src/call-acceptance.test.ts`                                                 |
| Recordings and voicemails are read by Deepgram Nova-3 in `en-GB`, multichannel, with diarisation and the business's keyterms (`call.keyterms`; TECHNICAL-DECISIONS 12).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | `src/providers/deepgram.ts`                                                                                                 | `src/providers/providers.test.ts`, the V1 journey `call-first-lead-reaches-chat-scoping` (recorded Deepgram answer)                       |
| An inbound call names a job before anything is said only when there is one open, one the rung handyman accepted, or, on a handyman's number, her newest live job with him. The case router puts it on a job from its transcript.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | `src/call-bridge.ts` (`beginInboundCall`), with `apps/worker/src/call-case-routing.ts`                                      | `apps/worker/src/call-case-routing.test.ts`                                                                                               |

The settings are `call.pool_numbers`, `call.office_sip`, `call.inbound_hours`, `call.new_caller_screen`, `call.callback_target_minutes` and
`call.keyterms` (`src/call-settings.ts`). All sends go through the one gate, and replayed dial callbacks send once.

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

Number changes and session mutations take the same business masking lock before reading the number or session. This serializes opening, ending, closing and renumbering sessions, preserving opening times and grace expiry during a number change. The database's `contractor_profiles_masked_number_key` also prevents two handymen holding the same number (PRD 18). Proved by `src/masked-sessions.test.ts` and `src/masked-relay.test.ts`.

Assigned calls and the handyman thread require the job’s live session number; a callback to a business line stays with Ben. Who a masked line may go to is checked at the gate and again through provider delivery. Proved by `src/masked-relay.test.ts` (assigned calls and relay authority), `src/call-bridge.test.ts`, and the `handyman-calls-through-bridge` journey (PRD 18).

Ben’s takeover of the customer conversation sends her calls to his number to Ben and stops the handyman's notices of her texts, while their call and turn records remain on the job. Contractor SMS rechecks the live session and planned masked number after mobile lookup, including both WhatsApp fallback paths. Proved by `src/masked-authority.test.ts` (PRD 18 and non-negotiable 7).

At delivery, a reassignment notice rechecks the exact assignment it names and the handyman's live
session on the prepared number. A customer-message notice rechecks the current lead, session,
number holder's handyman role and customer contact hold. A stale notice is skipped as `not_current`.
Both use the gate's `assertCurrent` hook; `src/masked-relay.test.ts` covers changes between preparation
and delivery.
