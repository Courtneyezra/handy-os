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

Approving again after a refusal is a fresh try: the gate replays every outcome under a key, so
`nextTryKey` (`src/gate.ts`) moves a refused try to the next numbered key
(`approved_send:<itemId>:try:2`, and so on), and the reply goes once whatever refused it is gone. A
try that went, may have gone, failed at the provider or is still going keeps its key and is answered
from the record, so approving again never sends twice. Proved by
[`proposed-send.test.ts`](src/proposed-send.test.ts) and
[`send-approval.test.ts`](../../apps/api/src/send-approval.test.ts).

The approver may change the words (`editedBody`): his wording goes instead of the agent's, under the
approval's key, and is what the conversation records. A held template is approved copy, so an edit of one
is refused and its claim released. Approving needs no note; the API records "Approved as written" or
"Approved with changes". Proved by
[`send-approval.test.ts`](../../apps/api/src/send-approval.test.ts) and the journey
[`soft-launch-approval.test.ts`](../../apps/worker/src/soft-launch-approval.test.ts).

A proposed nudge still checks `unansweredSince` at delivery, including after human approval: a
customer reply since its source turn prevents sending and leaves the card open. Proved by
[`proposed-send.test.ts`](src/proposed-send.test.ts). Follow-up scheduling belongs to the
[worker guide](../../apps/worker/README.md#the-lead-agents-nudge-schedule-wp3).

## A person's own words from the desk

`readDeskWriting` and `sendDeskMessage` (`src/desk-writing.ts`) are Ben's box under a customer's
chat, and under the tenant's on a repair a tenant reported. His words go through `sendMessage` as `desk.human_reply` and are held to
`checkPersonMessage` (`packages/desk`): no content checks, the channel's own rules (rulings 43, 145
and 185). A text cannot carry them, so they go inside the WhatsApp window, read from every message
recorded from the customer, or by email, which also stands in for a shut window; otherwise, or
where the customer asked not to be contacted, nothing goes and the reason is said. One press is one
`requestId`: sending it again after a lost answer sends once. The words land on the conversation and
the job's case file under Ben's name. Proved by
[`desk-writing.test.ts`](../../apps/api/src/desk-writing.test.ts).

Where neither can carry them and a paid customer still has a day to pick, `readPickDayMessage` and
`sendPickDayMessage` offer one fixed message instead: the `pick_day_ask_v1` utility template, with a
**Pick your day** button to the customer's own quote link. It is offered only once the template is
configured as approved, to a UK mobile WhatsApp has not refused, and never where the customer asked
not to be contacted. On a tenant's repair it is offered in the paying landlord's chat, never the
tenant's. Ben presses to send it; nothing sends it by itself. It goes through the same
sender, in Ben's name, once for one `requestId`. Proved by the same file.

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
bubble's failure can trigger the existing policy-controlled SMS or email fallback of the whole body;
later failures do not resend it. Proved by `src/gate.test.ts` and
[`desk-turn.test.ts`](../agents/src/turn/desk-turn.test.ts).

### Typing indicator

While the desk writes a reply to a customer's WhatsApp message, the customer sees "typing" through
Twilio's v3 typing indicator, which also marks their message read. `showTyping` (`src/typing.ts`)
asks for it only where the desk could reply: it is skipped for an opt-out, a switched-off desk
sender and a conversation a person holds, so a message the desk will not answer shows no read ticks.
Staging's provider wrapper refuses numbers off the allowlist. The desk repeats it every 20 seconds
until its send begins; the gate then asks again before each later bubble of a desk reply that names
the customer's message (`typingFor`). A person's reply never does. The call has its own 2-second
limit, is never awaited by a send, and a failure is logged and ignored; a refusal's line names
Twilio's HTTP status and, when Twilio gives them, its error code and message. Setting the worker's
`HANDY_TYPING_INDICATOR=off` turns it off without a code change. Proved by `src/typing.test.ts`,
`src/gate.test.ts` and the worker's `lead-agent.test.ts`.

## A message intake could not take in (`src/inbound-receipts.ts`)

Twilio does not by itself deliver a message again, so a WhatsApp or SMS message whose intake throws
is kept on an `inbound_receipts` row, queued as `inbound.message.retry` and answered with success.
Only a message that cannot be kept either is answered 500. The staging allowlist is checked first,
so nothing from an unlisted sender is stored. Email, forms and calls have no such row.

The retry takes the message in at the time it arrived, 30 seconds after the failure and then at
doubling pauses, five tries in all. A message taken in is one turn, and the row's content is
removed. After the last try the worker opens the sender's conversation, records an opt-out the
words carry, and raises one held card for Ben (failure kind `inbound_not_recorded`). The card shows
the words from the row; no turn is written, since writing it is what kept failing.
[Erasure and retention](../compliance/README.md) remove the row's content. The worker's sweep raises
the same card for a message whose tries ended without it ([deploy order](../../docs/deploy.md#a-release)).

A kept message is not among the turns, so a reader asking whether the customer has written since
also asks `unrecordedInboundSince`: a row from one of their numbers still waiting or given up on. The
quote follow-ups and Ben's quiet-quote watch both ask it through @handy-os/quoting's
`customerWroteAfter` (`packages/quoting/src/follow-up-record.ts`).

Proved by `src/inbound.test.ts` ("a message intake could not take in") and
`apps/api/src/webhooks.test.ts`.

## The desk's own email address (`src/conversations.ts`, `src/inbound.ts`)

Each conversation can be given its own form of the business's mailbox, `local+key@domain`, with an
eight-character reply key kept in its channel state (`deskEmailFor`). The desk gives it to a customer
who asks how to email us, and to a texting customer for their video, since a text reaches the business
number with no photo or video on it. Mail sent to it, in To, Cc or delivered blind, joins that
customer when nobody holds the sender's address; an address another party holds stays theirs. A tag
that is no key reaches the plain mailbox. Mail for any other mailbox, such as the other environment's
on a shared receiving domain, is refused without a turn and the webhook answers it 200, because
Resend sends every received email to every webhook of the account.

Proved by `src/inbound.test.ts` ("files mail sent to a texting customer's own desk address"),
`apps/api/src/webhooks.test.ts` and `apps/worker/src/lead-agent.test.ts`.

## The email log (`src/email-log.ts`)

Mail the provider receives for a staff address (the `comms.email_log_addresses` setting, `maintenance@handyservices.app` by default) is kept for the desk to read, once by the provider's email id, in `email_log`. `keepStaffEmail` matches To, Cc and `received_for`, copies each attachment up to 10 MiB (ten files) into the object store as an `email_attachment` document before the row is written, and marks the email unverified when its `Authentication-Results` names neither SPF nor DKIM as passing. `importStoredEmails` keeps what the provider already stores, once, on the first production start. It is production only, read only, and forwards nothing. Proved by `email-log.test.ts`.

## The router's pre-filters (`src/prefilter.ts`)

The pre-filters are deterministic and pure. Worker intake runs
[communication classification](../agents/README.md#the-lead-agent-wp3) before its
known-contact and system-SMS filters, so those messages can reach the communication model even
when they never reach a specialist. Ingest filters reject messages before a turn is recorded.

| Pre-filter     | Where it runs                                                                                                                                                    | Proved by                                                       |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| Known contacts | the case router; a known supplier is the `router.known_suppliers` setting and a spam sender a live `spam_tags` row (`src/spam-tags.ts`), both read at the intake | `src/prefilter.test.ts`, `apps/worker/src/case-routing.test.ts` |
| System SMS     | the case router and the intake; SMS only, so a code forwarded on WhatsApp still reaches a model                                                                  | `src/prefilter.test.ts`, `apps/worker/src/case-routing.test.ts` |
| Bounce headers | email ingest: bounces, auto-replies, bulk mail and no-reply senders never become a turn                                                                          | `src/prefilter.test.ts`, `src/inbound.test.ts`                  |
| Web form bot   | form ingest: a filled hidden field, a form sent in under three seconds, or link stuffing                                                                         | `src/prefilter.test.ts`, `src/inbound.test.ts`                  |

A bot's form is answered by the form route exactly as a person's is, so the check tells a bot
nothing. The web page sends the hidden field (`apps/web/src/enquire/EnquirePage.tsx`). It does not
send the fill time, because the browser journeys in CI fill the form faster than a person types.

A [spam tag](../../docs/comms-recovery.md#spam-tags) also decides calls: a tagged number rings nobody
and goes to voicemail, with no missed-call text and no call card (`src/call-bridge.ts`).

## SMS and email are answered on their own channel (`src/sms-policy.ts`)

A customer's SMS or email is answered by the desk on the channel it came on, or, on a live job, is
her handyman's, as her WhatsApp is (the founder's decision of 18 Nov 2026; it replaced PRD.md
requirement 4's holding reply and Ben's `inbound_sms_email` card). The gate lets `agent.desk` and
`system.case_router` send any words by SMS to a number that has written to us by SMS on that
conversation; the desk's renderer keeps an SMS to two segments. Email has no window and goes from the
business mailbox on the customer's thread. Proved by `apps/worker/src/case-routing.test.ts`,
`src/sms-policy.test.ts` and the V1 journey `web-form-lead`.

A reply the desk held for approval goes to such a number by SMS when a person approves it as written
(`sendProposedReply`, `src/proposed-send.ts`): the words are still the desk's. Changed words are the
person's own, which an SMS carries only as approved copy; the card shows the words with no box to change them
and, when a send does not go, says why (`HELD_REPLY_REFUSALS` in `@handy-os/contracts`). Proved by
`apps/api/src/send-approval.test.ts` and `apps/web/src/screens/DeskExceptions.test.tsx`.

The quote watch's lines to a customer waiting for a handyman or a day (`system.quote_wait`) are
approved copy too: three fixed lines, one each for no handyman yet, no day free, and a day opened.
So is the question for a tenant's days, which the watch has asked where a landlord's price waits on them.

Every other outbound SMS uses the approved-copy registry in `src/sms-policy.ts`. Fixed booking, progress, extra-work, invoice and missed-call notices retain their existing
SMS delivery path, with copy checked against their registered sender. Outside the emergency exception below and the desk's
reply to an SMS, direct desk SMS requires approved copy and a recorded WhatsApp recipient rejection
with no later WhatsApp inbound or delivery. The one sender-independent approved line is the pointer to
the business's WhatsApp number (`INBOUND_HOLDING_COPY`), which nothing sends automatically now. Agent
fallback also requires a prior inbound SMS from the exact recipient in the same business. Without that evidence, an undelivered message reaches Ben. System senders retain their
registered fallback rules, including invoice senders that allow SMS after any WhatsApp failure.
The reminder after a call (`call_request`) is approved copy for `agent.desk`, and for
`desk.human_reply` when a person approves a held one. It is not a registry entry, so it keeps the
rejection requirement; `refusedMobile` tells the desk which customers to text it to.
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
touch shortly." A claim or a payment that books the customer's day sends no such notice: the booking's
[confirmation](../scheduling/README.md#the-customers-dated-messages-srcnoticests-srcremindersts)
names him. Otherwise `assign` queues `customer.handyman_assigned`, and the worker sends it through
the gate as `system.notification` on WhatsApp only, while his texts and calls reach her from the
job's masked number (`src/handyman-assigned-notice.ts`). Inside her window it goes as free
text; once the window has shut it goes as the proposed utility template `handyman_assigned_v1`
(`PROPOSED_TEMPLATES`, which needs Twilio approval and its ContentSid configured). Until then the
shut window is a quiet recorded skip, with the unapproved template shown on the ops console;
no card is raised. A send with no channel provider or another refusal raises a `message_unsent` card,
as does one to a [number WhatsApp has refused](#a-number-whatsapp-has-refused-srcsms-policyts).
Nothing is sent, and nothing raised, when the assignment was released or the job has ended, while
Ben has taken her over, after her stop, or when she has no phone number. A handyman with no first
name on record, or whose personal data was erased, is never stood in for: the skip is recorded as
`assignment.customer_notice_skipped`. Proved by `apps/worker/src/handyman-assigned-notice.test.ts`
and the picks journeys `instant-booking-claimed` and `dropped-claim` (`apps/api/src/picks-journeys.test.ts`).
A flexible booking's customer is told it is booked and paid, the last day it will be done by and that
the day follows at least 48 hours before (`booked_flexible`); the booking's dated confirmation is
the one message naming the day. Each handyman's alert for it asks them to pick the day and carries
no price. Journey `flexible-job-picked`. The ask about an earlier time (`gapAskWords` in
`@handy-os/orchestration`) goes on WhatsApp inside the customer's window and otherwise as the same
words by SMS (`earlier_time_ask` in `src/sms-policy.ts`).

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

## A number WhatsApp has refused (`src/sms-policy.ts`)

Once WhatsApp reports that a number is not one it can reach, the gate stops asking it.
`notOnWhatsApp` reads the refusal from the event record, whether the send that met it failed, went
by SMS at once, or was reported failed later. It stands until a WhatsApp arrives from that number or
one is delivered to it, a late delivery receipt included. Until then a send asked of WhatsApp goes
another way:

- approved copy goes by SMS to a mobile, and a handyman's words only from the job's masked number;
- the words of `agent.desk` and `system.case_router`, which never go by SMS to a number that has
  never texted (ruling 34), go by email where the customer gave an address, approved copy that no
  text can carry among them;
- anything else is recorded as a failed send, which raises Ben's `message_unsent` card (for a notice
  to a handyman, [his one card](#a-handyman-whose-number-is-not-on-whatsapp-srchandyman-whatsapp-cardts)), and no
  provider is asked. A person's own words that would meet a shut window are refused as
  `window_shut` instead, so they are told at once.

The send that first meets the refusal, in the provider's answer or in a later delivery report, takes
the same route on the same turn. An unknown outcome never moves to another channel. The quote link,
and the first two follow-ups to it in their approved words (`quoteFollowUpSms`), are sent as SMS
only to a refused number or one that has texted; where a delivery report refuses a link that could
not move on its own turn, it is
[queued again](../quoting/README.md). A form lead's reply is planned by email where their
number is refused and they left an address (`formReachOf` in `@handy-os/desk`). Proved by
`src/sms-policy.test.ts`, the quote delivery tests in
[`price-writer.test.ts`](../quoting/src/price-writer.test.ts) and
[`webhooks.test.ts`](../../apps/api/src/webhooks.test.ts).

## A handyman whose number is not on WhatsApp (`src/handyman-whatsapp-card.ts`)

An undelivered job notice raises no card of its own where WhatsApp has refused the handyman's
number: he has one `message_unsent` card, named for him and holding no job, however many notices
fail. It closes when any notice to him is reported delivered. Any other fault keeps a card for that
notice. A card raised for a single notice to such a number is closed by `closeRetiredCards`
(`@handy-os/orchestration`, on the worker's clock), which raises the one card unless a notice has
reached him since. Proved by `src/handyman-whatsapp-card.test.ts` and
[`retired-cards.test.ts`](../orchestration/src/retired-cards.test.ts).

## Masked numbers (WP6)

Each handyman has one masked number, and every customer of his sees that number for him on every job
(TECHNICAL-DECISIONS 10; PRD.md requirement 18, non-negotiable 6; the captain's choice of 26 Oct
2026). Contact is app-only: he calls and texts customers from the web app, which knows the job, and
her texts reach him in the app, never as plain texts he answers from his own phone. Nobody ever sees
anyone's own number, and every call and text is on the job.

| Rule                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Where                                                                                                                        | Proved by                                                                                                                                                                       |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The business's numbers are the setting `call.pool_numbers`. Ben gives a handyman one of them as his masked number (`contractor_profiles.masked_number`), one handyman per number, only to a handyman with a profile; the event names no number. The numbers no handyman holds are the business's own lines, which Ben's calls go from                                                                                                                                                                                                          | `src/masked-numbers.ts` `setMaskedNumber`, `businessLines`; `apps/api` `deskHandymanMaskedNumber`; `apps/web` `DeskHandymen` | `src/masked-relay.test.ts` ("Ben gives a handyman one of the business’s numbers"); `apps/web/src/screens/DeskHandymen.test.tsx`                                                 |
| A job a handyman comes to hold, by any route, opens a `masked_sessions` row on his number, so one number carries all his live jobs; letting the job go closes it (`released`). A handyman with no number leaves the job unmasked and holds it for Ben (`masked_number_missing`)                                                                                                                                                                                                                                                                | `src/masked-relay.ts` `openJobMaskedSession`; `packages/orchestration` `assign`, `releaseLead`                               | `src/masked-relay.test.ts`; `src/masked-sessions.test.ts`; `packages/orchestration/src/offers.test.ts` ("the masked number follows the job’s handyman")                         |
| His app's Call rings his own phone first, then the customer, both showing his number; his app's texts leave by SMS only from his number, and with no live session not by SMS at all, including WhatsApp fallback                                                                                                                                                                                                                                                                                                                               | `src/masked-numbers.ts` `assignedMaskedLine`; `src/call-bridge.ts`; `src/gate.ts`                                            | `src/masked-relay.test.ts` ("assigned calls need their live session", "masked SMS needs a live session"); `src/call-bridge.test.ts`; V1 journey `handyman-calls-through-bridge` |
| A customer's text to his number is placed by who sent it. From a customer of his live job it is on that job, and he is told it waits in his app, with a link to the job's messages, never her words or her number (`customer_message`, through the gate, once: `masked.relay` on the queue). With two live jobs between them it is on the newest and he is told so (`message_filed`); Ben is shown (`masked_job_unclear`) only if nothing has gone to her two working hours later (`handyman.backstop`, the founder's decision of 18 Nov 2026) | `src/inbound.ts` `receiveMessage`; `src/masked-relay.ts` `placeOnMaskedLine`, `relayMaskedTurn`; `src/handyman-notice.ts`    | `src/masked-relay.test.ts` ("a text to his number"); V1 journey `customer-reaches-handyman-on-his-number`                                                                       |
| His own text to his number, from his phone, reaches nobody and is kept (on his one live job, if he has one). He is told once, from his number, to message customers from the app, with a link to the job, or to his work with several (`system.masked_relay`)                                                                                                                                                                                                                                                                                  | `src/masked-relay.ts` `relayMaskedTurn`; `src/gate.ts`                                                                       | `src/masked-relay.test.ts`; `src/masked-authority.test.ts`; V1 journey `customer-reaches-handyman-on-his-number`                                                                |
| A customer's call to his number is about her job with him: it rings him with a screen naming the job and its area, and when he does not take it, or is already on another call, she gets the missed-call text, he is told she rang and the office gets a push alert, with no bounce to the office; while Ben holds her, it rings Ben. His own call to his number rings nobody: he is told to ring from the app                                                                                                                                 | `src/call-bridge.ts` `beginInboundCall`; `src/call-twiml.ts` `bridgeScreen`                                                  | `src/masked-relay.test.ts` ("a call to his number"); `src/masked-authority.test.ts`; V1 journey `customer-reaches-handyman-on-his-number`                                       |
| STOP to the number is the sender's own opt-out, logged on their contact, and is not passed on                                                                                                                                                                                                                                                                                                                                                                                                                                                  | `src/inbound.ts`                                                                                                             | `src/masked-relay.test.ts`                                                                                                                                                      |
| A finished job keeps customer texts and calls on that job and reaching him for `call.masked_grace_days` (default 14): texts notify his app; calls ring him with the job's screen, and nobody after him. After grace, calls ring Ben and retain the customer’s most recent job with that handyman                                                                                                                                                                                                                                               | `src/masked-relay.ts` `endJobMaskedSession`; `packages/desk` `transitionJobStage`                                            | `src/masked-relay.test.ts` ("when the job is over")                                                                                                                             |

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

Human replies, contractor messages, `system.handyman_notice`, `system.handyman_invitation`,
`system.staff_notice` (Ben's and the owner's [waiting notice](src/waiting-notice.ts)) and
`system.credit_alarm` (the WhatsApp to both that [OpenRouter credit is low](src/credit-alarm.ts)),
`system.service_balance_alarm` (the same for [Twilio and Deepgram](src/service-balance.ts)) are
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

## A landlord's tenants

A new tenant's welcome (`src/landlord-messages.ts`, sender `system.tenant_welcome`) says who Handy is
and that their landlord sees their repair messages. It goes once for each tenancy, through the gate: on
WhatsApp, as the proposed `tenant_welcome_v1` utility template once their window is shut, and by text if
WhatsApp refuses the number. While `comms.approved_templates` does not name that copy, nothing is tried,
and the waiting welcomes go once it does. The worker looks every minute. A landlord's
private link (`system.landlord_link`) is texted when Ben asks, or when they ask the offer form for a text.
A landlord who sends the form's `Join Handy` code on WhatsApp is answered there with the link
(`answerLandlordJoin`, job `landlord.join`); the message starts no desk work. One they ask
for themselves goes on WhatsApp while their window is open, in the same words, and by text otherwise. Proved
by `src/landlord-messages.test.ts`, `apps/api/src/landlords.test.ts` and
`apps/api/src/landlord-session.test.ts`.

A landlord's sign-in invitation (`src/landlord-invitation.ts`, sender `system.landlord_invitation`) is
sent when Ben invites them: fixed words with their first name and the link, by text, or by email where
they have no number, so it needs no approved template. With no app address nothing is sent. Proved by
`apps/api/src/landlord-page.test.ts`.

When a tenant writes or rings, the desk records on the conversation that they rent, the home and what has
been repaired there (`noteTenantHome` in `@handy-os/desk`), only once they have used their own number:
a number typed into the web form proves nothing. Proved by `apps/worker/src/tenant-intake.test.ts`.

The finished-work notice (`landlord.finished:` keys) is also held to `repairAuthority` at the last read before every provider attempt: the first send, an immediate SMS or email fallback, and a fallback a delivery report starts. That read share-locks the recipient's role rows and the home's row (`repairAuthorityForSend`), so a revocation committing meanwhile is seen or waits. A recipient who may no longer see the evidence gets no try, and the sign-off goes to the desk (`blockFinishedNotice`). The key's last part names the transfer (`handOffGeneration`); an attempt is dropped unless the repair's sign-off is still held, in that same transfer, by the person it is for (`transferHeldBy`), read with the repair record locked exclusively so a hand-off or a block waits for the attempt. A fallback that a delivery report starts takes that lock before the job's row, and the notice's own sender takes it first too, so every path locks the repair, then the job. The notice's sender also checks the recipient and link under that lock before each provider attempt.

On a tenant's repair the landlord is the job's customer and the tenant its contact: the visit's notices,
calls and messages go to the tenant, and money messages to the landlord. The handyman's job thread and
inbox show the tenant's conversation alone. The gate refuses a system
message carrying a price or a quote link to that tenant, or to anyone once the tenant no longer rents the
home from the landlord who would pay. Once it is booked the tenant is told, and the landlord once for the
job (`booking.confirmed.landlord`, `@handy-os/scheduling`), whether or not the tenant's message went. When
the handyman finishes, the tenant is asked whether everything works and the landlord is sent their
link once, to confirm and pay (`landlord.finished_notice`, `@handy-os/orchestration`). When
a tenant reports an emergency their landlord is told at once, once a conversation a day, and a notice
that fails is tried again (`apps/worker/src/landlord-reminder.ts`). Each has fixed words registered in `src/sms-policy.ts`.
Proved by `apps/api/src/tenant-repair-booking.test.ts` and `apps/worker/src/tenant-repair.test.ts`.

## The call-first flow (WP2)

System-placed calls for Ben recheck customer input and conversation ownership before connecting
the customer, including after Ben's leg has started ringing. New input or an ownership change
supersedes the call; a superseded call-now is told to the customer like any other call that did not
connect. While a call-now waits for Ready or rings the office, only a takeover supersedes it at Ready and at the answer; a customer’s message does not, and one the desk is still reading does not stop the ring. The desk turn reads each message that arrives meanwhile with `readCallReply`, and when it takes the call back (not now, later, a time, a decline, or a direct ask to be rung elsewhere) it ends the call through `withdrawCallNow` (`refused`, `withdrawn`, no unconnected line; a ringing office leg is hung up) and carries the turn on in the chat; a thanks, an ok or job detail keeps the call. Call-now is not retried, and no new callback is booked. Callbacks booked earlier and their retries keep the booking exception's authorization boundary, rather than the later bridge
opening. The worker checks the same boundary before ringing Ben for a retry or due callback;
a superseded due callback leaves a reminder. Ben's own manually placed calls are exempt from this
system-call check; consent and other dial restrictions still apply. Proved by
[`call-timing-currentness.test.ts`](../../apps/worker/src/call-timing-currentness.test.ts).

Ben's Call on a desk card is his own call (`placeBenCall`), by the card's conversation or, on a card
about a job, by the job (`placeBenJobCall`): it calls the job's contact and keeps the call on the job.
The job's own call (`placeAssignedCall`) is the handyman's button: it rings him from his Handy number
and is refused while he holds none. Proved by
[`routes.test.ts`](../../apps/api/src/routes.test.ts) ("lets only the desk ring a job’s customer
through Ben").

| Rule                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Where                                                                                                                                    | Proved by                                                                                                                                                                                     |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The line type is read before any SMS, first or as the fallback, at the one delivery boundary (`deliver`). Only a mobile gets an SMS. A Lookup outage remains unknown and never authorizes SMS (PRD.md requirement 4).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | `src/gate.ts`, `lineType` on the Twilio client (`src/providers/twilio.ts`)                                                               | `src/gate.test.ts` (line type), `src/providers/providers.test.ts` (Lookup v2)                                                                                                                 |
| Handyman control vetoes a post-call follow-up only for that handyman's live job. Human takeover is still the whole conversation.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | `src/gate.ts` (`handymanHolds`), `src/call-facts.ts` (`callFile` with the routed case)                                                   | `apps/worker/src/call-case-routing.test.ts` (a new enquiry scoped beside another job's handyman)                                                                                              |
| The office's call is operative-first, and its answering is the acceptance (the founder, 23 Nov 2026). It is rung from a business line (a pool number no handyman holds) and hears no whisper and presses no key: the moment it answers, the customer is dialled from that line, with nothing said to either. The softphone (`call.office_sip`) has no voicemail, so its leg is placed without answering-machine detection and whatever answers it is the office. A handset may have one, so its leg is placed with detection and only an answer read as a person dials the customer; a machine is the office's miss. The customer's leg carries Twilio's background detection (`amdStatusCallback`, always asynchronous on a dialled noun): a voicemail reading makes the bridge `customer_missed` (`onCustomerMachine`), so the customer is texted as missed and no greeting is read as a conversation. `record-from-answer-dual`, a recording callback, and an action on the dial's end (TECHNICAL-DECISIONS 11). A departure from PRD requirement 6, which asked for a whisper and a key.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | `src/call-bridge.ts` (`placeBenCall`, `onAssigneeAnswered`, `connectCustomer`)                                                           | `src/call-first-bridge.test.ts`, `apps/worker/src/call-first.test.ts`, the V1 journey `call-first-lead-reaches-chat-scoping`                                                                  |
| No recording notice is said (the founder, 23 Nov 2026). Calls are recorded (`call.recording`), and nothing is played to anyone before a phone rings or a call is joined. `call.recording_notice` is empty by default; a business that sets wording has it said to both legs before they are joined, and before a voicemail's tone, as before.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | `src/call-settings.ts`, `src/call-bridge.ts` (`customerDial`, `inboundDial`, `joinedTwiml`), `src/call-twiml.ts`                         | every dial in `src/call-bridge.test.ts`, `src/call-acceptance.test.ts` and `src/call-first-bridge.test.ts`, through `src/notice-check.ts`; `src/inbound-call.test.ts`, `src/settings.test.ts` |
| With no business line (every pool number held by a handyman, or none) Ben's call is refused and a configuration exception raised. A job, or a customer with no job, gets the same business line every time. A call back to a business line, or an SMS reply to one, is to the business and lands on the customer's case; a handyman's number follows the masked rules (below).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | `src/masked-numbers.ts`, `src/call-bridge.ts`                                                                                            | `src/call-first-bridge.test.ts`, `src/masked-relay.test.ts`                                                                                                                                   |
| A call is a conversation only once it has lasted. The call cards on its conversation close when the call completes having lasted `call.min_talk_seconds` (20), never at the moment of pick-up: with Ben or the office, the call task, "Call back now.", a booked callback and a failed dial's `call_to_reconcile`; with the customer's handyman, "Call back now." and the failed dial's card only. The length is the shorter of the bridge's own clock from connected to completed and the provider's reported duration, since a leg's own duration counts its wait for the other phone. The card for a recording nobody could transcribe is left for its own `reconciled` path.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | `src/call-bridge.ts` (`finishConnected`, `talkSeconds`, `closeTalkedCallCards`, with `clearCallCardsOnConnect` in `@handy-os/desk`)      | `src/inbound-call.test.ts`, `src/call-first-bridge.test.ts`, `src/call-bridge.test.ts`, `apps/api/src/sip-outbound.test.ts`                                                                   |
| `call.ended` is recorded once when a bridge ends. The post-call clock is timed from it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | `src/call-bridge.ts` (`noteCallEnded`)                                                                                                   | `src/call-first-bridge.test.ts`, the V1 journey `call-first-lead-reaches-chat-scoping` (two minutes, on the door's clock)                                                                     |
| A missed inbound call takes a voicemail when the call is recorded and the caller is still on the line. It takes the same recording and transcript path onto their conversation, and the call stays a missed call.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | `src/call-bridge.ts` (`missedInbound`, `noteBridgeRecording`), the `voicemail` webhook                                                   | `src/call-first-bridge.test.ts`                                                                                                                                                               |
| On an inbound call the office is never screened: its leg is dialled with no whisper and no key, and its answer connects the bridge (`onOfficeAnswered`), for a new caller and a known one alike. An office that does not answer is a miss. A handset's leg carries Twilio's background detection: a voicemail (or fax) reading makes the bridge `missed` with the error `office_machine` (`onOfficeMachine`), with its call-back card, and hangs the greeting's leg up, so the caller gets the missed-call text and leaves their own message. The greeting's recording is kept for retention and erasure but never read as the call's (`recordCallRecording`). The reading follows the answer, so the caller may hear the greeting's start; one that lands after the call has ended changes nothing, and a hang-up the provider refuses leaves the greeting playing while the text goes. A softphone's leg carries no detection. A handyman's inbound leg keeps its screen (confirmed by the founder, 24 Nov 2026): he hears which job and where and presses 1 (`bridgeScreen`). He keeps the key because his mobile has a voicemail, and answering-machine detection on a dialled leg only reports after the two are joined, so without the press his voicemail would take the customer's call as answered. An answer without a 1, his voicemail included, is a miss.                                                                                                                                                                                                                                        | `src/call-bridge.ts` (`inboundDial`, `onOfficeAnswered`, `onOfficeMachine`, `onBridgeWhisper`, `onBridgeAccepted`, `onInboundDialEnded`) | `src/inbound-call.test.ts`, `src/call-bridge.test.ts`, `apps/api/src/webhooks.test.ts`                                                                                                        |
| A push alert replaces the whisper (`call.alert`, `src/call-alert.ts`). It is queued in the transaction that changes the call and sent by the worker through Pushover: when the office leg starts ringing (inbound, or a call the system places for it), when a handyman misses his customer's call, and when a caller rings while the office is on another call. It carries the caller's name or "New caller", the job in one line, where the job has got to, their last message and a link on `app.public_origin` (the job's page, else their newest open card, else the desk). Recipients are `call.alert_pushover_keys`; the token is the host's `PUSHOVER_APP_TOKEN`; with either missing nothing is sent. `sendCallAlert` and `sendBalanceAlert` (the push backup when a prepaid balance is low or Twilio is out, recorded by `service.balance_alert_sent`, once per service, level and day) are the one door a push leaves through (the lint refuses `sendPush` elsewhere); it is not the outbound gate, which sends a party a message on their channel. The `call.alert_sent` event holds the kind and the counts only.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | `src/call-alert.ts`, `src/providers/pushover.ts`, `eslint.config.mjs` (`ONE_PUSH_DOOR`)                                                  | `src/call-alert.test.ts`, `src/providers/pushover.test.ts`, `src/settings.test.ts`                                                                                                            |
| The office can be rung on a softphone instead of a handset: `call.office_sip`, a SIP address on the business's own Twilio SIP domain (`sip:<user>@<domain>.sip.twilio.com`, nothing looser is stored or read). Set, it is the office leg everywhere, ahead of `call.ben_e164` and `call.business_fallback_e164`: an inbound call dials it as `<Sip>` with the same business caller ID, ring time and recording, and the office's own call rings it first, without detection. The address is a setting, never spoken and on no event. Staging holds it to its allowlist like a number.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | `src/call-settings.ts` (`officeLeg`), `src/settings.ts` (`setCallSetting`), `src/call-twiml.ts` (`dialTwiml`)                            | `src/settings.test.ts`, `src/call-twiml.test.ts`, `src/call-first-bridge.test.ts`                                                                                                             |
| A call Ben dials himself from that softphone (the founder, 20 Nov 2026) is the same kind of call as one he places from a card. The SIP domain's Voice Request URL posts to `/webhooks/twilio/:businessId/sip-outbound`; only `From` the business's own `call.office_sip` is served, and the dialled number is read from `To` by the one phone parser (a short code or a name is told so and hung up). The customer is rung from the business's main number, with the dual-channel recording and nothing said, and the softphone's leg is the bridge's parent, so the answer, the end, the recording, the transcript and the after-call path are the bridge's own. Once the call has lasted `call.min_talk_seconds`, every open card on their conversation asking Ben to ring them closes (`call_task`, `call_back_now`, `callback_booked`); unanswered or cut short, none does, and an unanswered customer gets the one missed-you message. The call opens the call-back window (`call.ringback_minutes`). A number nobody on record holds is connected and recorded on a party of its own, closes nothing and is never texted. A colleague's number (staff, a handyman) is connected and logged, with no recording and no conversation. One of the business's own numbers, a barred customer, and on staging a number off the list are refused.                                                                                                                                                                                                                                                              | `src/call-bridge.ts` (`beginOfficeDial`, `clearCallCards`), `src/sip-address.ts`                                                         | `src/sip-address.test.ts`, `apps/api/src/sip-outbound.test.ts`                                                                                                                                |
| Outside call hours (`outOfCallHours`) an inbound call rings nobody, unless `call.inbound_hours` is `always` (default `office`), when there is no outside and the office is rung at any hour. The caller hears when we ring back, the day named when it is not the next morning ("We're closed now, we'll ring you back from 8am."), and is asked for a voicemail. A numbered caller who is sent the missed-call message hears that the ring back is for if we do not hear from them; they get a call task only where new-lead call tasks are on. A withheld caller gets a line in Activity.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | `src/call-bridge.ts` (`beginInboundCall`, `missedInbound`), `callHoursReopen` in `@handy-os/scheduling`                                  | `src/inbound-call.test.ts`                                                                                                                                                                    |
| A stop covers messages, not a call the customer makes to us: they are put through, and the gate sends them no text. A withheld number is a party of its own with no address, so its call and voicemail land on a conversation, and Activity gets a `withheld_call` line; a complaint or legal question in the voicemail still reaches Ben through the case router.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | `src/call-bridge.ts` (`beginInboundCall`, `raiseInboundMissCard`)                                                                        | `src/inbound-call.test.ts`                                                                                                                                                                    |
| A missed inbound call is texted first. Ben gets "Call back now." only when two working hours (`call.missed_check` on the queue) pass with no written message and no connected call from the caller, or at once when no message can reach them (no mobile, an unconfigured template, noted on the bridge as `template_unconfigured`, or a refused or failed send) and no text follows that kind of miss. An open call task already asks him to ring, and a withheld number is a line in Activity. The customer's reply or a connected call closes the card. A call the customer's handyman missed, or could not be rung for because he was on another call, leaves none (the founder, 24 Nov 2026: alert only): it is his customer's call, he is told she rang (`customer_rang` on `handyman.notify`), and the office is told by the push alert.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | `src/call-bridge.ts` (`raiseInboundMissCard`, `ensureMissedText`)                                                                        | `src/inbound-call.test.ts`, `src/call-first-bridge.test.ts`, `src/call-bridge.test.ts`                                                                                                        |
| Open call cards the rules above would not raise are closed by the system on a clock, and Activity lists each one: a missed-call card once the caller is heard from, a passed booked callback likewise, an unclear-call card once anything has reached the customer, a card for a recording with no words, and a call task nobody asked for with new-lead call tasks off.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | `src/call-card-sweep.ts`                                                                                                                 | `src/call-card-sweep.test.ts`                                                                                                                                                                 |
| An inbound call rings one phone. A customer whose job a handyman holds rings that handyman and nobody after him: when he does not take it the caller gets the missed-call text and the voicemail, he is told she rang (`customer_rang`), and the office a push alert, with no bounce to the office (the founder, 23 Nov 2026). A handyman already on another call through the system (his one open bridge) is the same miss without his phone being rung (the founder, 24 Nov 2026): the bridge is `missed` with the error `handyman_busy`, she hears "Sorry, <his first name> is on another call just now. They've been told you rang and will ring you back." and is offered the voicemail, and the text, his notice and the `handyman_missed` alert follow as for any miss, with no office leg and no card. A missed handyman's caller hears the same with "couldn't take your call just now". A call back is the exception: within `call.ringback_minutes` (10) of the office ringing that customer (a call the system placed for it or one dialled by hand from the softphone, on which their phone rang) their call rings the office first, whoever holds the job. A call to a handyman's own masked number is still his.                                                                                                                                                                                                                                                                                                                                                                               | `src/call-bridge.ts` (`beginInboundCall`, `officeRangLately`, `onInboundDialEnded`)                                                      | `src/inbound-call.test.ts`, `src/call-first-bridge.test.ts`, `src/call-bridge.test.ts`, `src/call-acceptance.test.ts`                                                                         |
| No barging. While the office is on a bridged call or being rung for one (`benBusy`: a call the system placed, one dialled by hand, or an inbound call it is taking) a second inbound call does not ring it. The caller hears "Sorry, we're on another call just now. We'll ring you back as soon as we're free.", the bridge is `missed` with the error `office_busy`, Ben has the one call-back card, the office a push alert, and no text follows. A ring whose end was never reported stops holding the line after three minutes (`OFFICE_RINGING_BUSY_MS`), and a connected call after one hour (`OFFICE_CONNECTED_BUSY_MS`; the founder, 24 Nov 2026, down from four) or as soon as the provider reports its call ended. A call we placed that waits for Ready or its turn holds nothing: a live caller is rung ahead of it. The lost bridge itself is still closed on its own clock (an hour ringing, four hours connected), so a real call that runs past the hour keeps its record.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | `src/call-bridge.ts` (`beginInboundCall`, `benBusy`), `src/call-twiml.ts` (`OFFICE_BUSY_LINE`)                                           | `src/inbound-call.test.ts`                                                                                                                                                                    |
| The missed-call text reads the line type first, and a non-mobile gets none. Inside the customer's WhatsApp window (`customerWhatsappWindowOpen`) an inbound miss, the customer missing Ben's call, and Ben missing the call twice follow the [product message tone](../../README.md#notification-and-message-tone). With the window shut they go as the utility template naming the call (`missed_call_utility_v2`, `ben_missed_you_v3` in `PROPOSED_TEMPLATES`, sent once approved and configured); the customer who missed Ben's call is asked to reply or send photos, never to name a time for a call (`ben_missed_you_v2`, which did, is retired). The gate falls back to the same words by SMS only when the number is not on WhatsApp. When the window is shut and the template is not approved and configured, nothing is sent: for Ben's missed call a held item is raised, and an inbound miss raises its one card then. A call that was her handyman's (he missed it, or was on another call) has words of its own, which promise only what is owned (the founder, 24 Nov 2026): "Sorry, <his first name> couldn't take your call just now. They've been told you rang and will ring you back.", with "your handyman" when he has no name on record. Inside the window it goes as free text; with the window shut it is the proposed template `handyman_missed_call_v1`, and until that is approved and configured nothing is sent and the bridge notes `template_unconfigured` (a busy miss keeps `handyman_busy`). It never asks when suits for a call back and never says the office will ring. | `src/call-bridge.ts` (`ensureMissedText`), `src/sms-policy.ts`                                                                           | `src/call-first-bridge.test.ts`, `src/call-bridge.test.ts`, `src/call-acceptance.test.ts`                                                                                                     |
| Recordings and voicemails are read by Deepgram Nova-3 in `en-GB`, multichannel, with diarisation and the business's keyterms (`call.keyterms`; TECHNICAL-DECISIONS 12).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | `src/providers/deepgram.ts`                                                                                                              | `src/providers/providers.test.ts`, the V1 journey `call-first-lead-reaches-chat-scoping` (recorded Deepgram answer)                                                                           |
| A transcript is one line per turn, labelled with who spoke, in the order the turns began: each leg’s words are cut into phrases at a full stop or a second’s silence and interleaved by their times. With a spoken leg missing word times, each leg is one block, as calls stored before this are.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | `src/providers/deepgram.ts` (`transcriptFromDeepgram`), read back by `callLines` in `@handy-os/domain`                                   | `src/providers/providers.test.ts`                                                                                                                                                             |
| Storing a call’s words queues its short summary (`call.summarise`), once. The [worker](../../apps/worker/README.md#call-summaries) writes it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | `src/call-bridge.ts` (`rememberTranscript`, `enqueueCallSummary`)                                                                        | `src/call-bridge.test.ts`                                                                                                                                                                     |
| An inbound call names a job before anything is said only when there is one open, one the rung handyman accepted, or, on a handyman's number, her newest live job with him. The case router puts it on a job from its transcript.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | `src/call-bridge.ts` (`beginInboundCall`), with `apps/worker/src/call-case-routing.ts`                                                   | `apps/worker/src/call-case-routing.test.ts`                                                                                                                                                   |

The settings are `call.pool_numbers`, `call.office_sip`, `call.inbound_hours`, `call.recording_notice`,
`call.ringback_minutes`, `call.min_talk_seconds`, `call.alert_pushover_keys`, `call.office_ring_seconds`,
`call.heads_up_seconds`, `call.line_wait_minutes`, `call.callback_target_minutes` and
`call.keyterms` (`src/call-settings.ts`). `call.new_caller_screen` is retired: the office is never screened, and a
stored value is ignored. All sends go through the one gate, and replayed dial callbacks send once.

A call the system places for the office (a call-now, a booked callback, its retry) waits its turn in
one line, oldest first (`waitingAhead`), and never ahead of a live call (`benBusy` counts live calls only).
Its bridge opens `ringing_assignee` with no provider leg. At the front of a free line `startHeadsUp`
sends the handler (the first key of `call.alert_pushover_keys`, alone) an emergency-priority heads-up
(`office_heads_up`; any other key gets a normal copy) and `call.ready_check` reads that receipt every
five seconds. The first of an acknowledged receipt, the desk's Ring me now (`readyCall`) or an unsendable
heads-up claims the one `call.ring` of that heads-up (its dedupe key is the bridge and the heads-up's
attempt) and the leg is placed. The end of `call.heads_up_seconds` claims it as a miss instead
(`assignee_missed`, error `no_ready`), which tells the customer at once. A live call that takes the line
meanwhile, before or after Ready, steps the call back into the line (`call.line_check`, a new attempt),
and its heads-up is sent again when its turn comes. `call.line_check` polls every five seconds; two
minutes in, the customer is told once that the office is finishing a call (`call.line_notice`); after
`call.line_wait_minutes` the call is a miss. A ring that cannot be placed is a miss too. An emergency and
Ben's own Call click are `immediate`: no heads-up and no line, refused only by a live call. Proved by
`src/call-ready.test.ts`.

A voicemail prompt says the recording notice only when the business has set one. Ben's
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
