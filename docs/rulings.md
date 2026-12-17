# What the comms desk should do — the captain's own answers

The test oracle: how each answer was reached. For the rules in force read [`desk-rulebook.md`](desk-rulebook.md); answers later overtaken stay here, marked SUPERSEDED.
Written 8 Sep 2026. Most lines are the captain's answers to questions firstmate put to him; 199, 204 and 212 are firstmate's own, 217 to 225 are his choice of another's wording, and "Revised" lines are later decisions.

AS AT 11 Dec 2026, this record holds 290 answers, the highest being 290. A copy that does not
match those three facts is STALE and must not be used to judge a build. Check them before
citing any answer from it; a citation you cannot read in the live record is not a citation.

## Batch 1, answered 8 Sep

**1. Replying when the right reply is not a question.**
"Reply, even when it isn't a question." The assistant answers naturally: acknowledging,
summarising, confirming. He accepted that the repeat-acknowledgement safety must land first.
Evidence that prompted it: thread [thread id removed] ([customer name removed]), where a correct summary of the job was
composed and never delivered because only ask_gap may send.

**2. How many messages per customer turn.**
"One reply, up to three bubbles." One reply per customer turn, which may arrive as two or three
short WhatsApp bubbles, like a person typing. Not one reply per inbound message.

**3. When the clerk should build a quote.**
"The job and the location, photos optional." As soon as the desk knows what the job is and where,
it builds a quote. Anything missing is Ben's to request from the price screen.
Consistent with his earlier rule: ask for a photo, but if there is hesitation do not insist.

**4. When the assistant may deliberately stay silent.**
"Almost never, always acknowledge." If someone writes, they hear something back.
This is the opposite of today's behaviour and directly contradicts the current design, which is
silent on a pause, on a promised-more, and whenever the model chooses not to propose.

## Consequences firstmate must not lose sight of

- Answer 1 conflicts with the `neverSend` list shipped in B7a (PR #6): `clarify_scope` and
  `faq_from_kb` can never reach SEND there, and `answer_from_quote` cannot on post-quote threads.
  That list was a deliberate safety decision on 7 Sep. Answer 1 cannot be delivered without
  revisiting it, and that is a captain decision, not a build.
- Answer 4 requires the promised-more wait and the "no proposal" silence to change.
- Answer 3 requires the clerk's readiness test to stop treating media as required.
- Answer 2 is roughly today's behaviour; the risk is repeats across turns, not bubbles within one.

## Batch 2, answered 8 Sep

**5. The neverSend lock.**
"Unlock everything that replies." Restating scope, answering from the knowledge base and answering
from the quote should all be able to reach the customer. He was shown, before choosing, that these
are the reply types that assert facts about the business, that the answering review (s10) found
NOTHING in the codebase can check whether such a claim is true, and that no knowledge base exists.
He chose it anyway. **This reverses the neverSend safety decision of 7 Sep (B7a, PR #6).**

**6. Out of hours and outside the messaging window.**
"Reply normally, hours do not matter." A customer who writes at any hour hears back.
He was shown that a 2am reply may read oddly from a handyman business.
Note: outside the 24-hour WhatsApp window only approved Meta templates can send at all, which is
a platform limit, not a policy choice, and no amount of unlocking changes it.

**7. Questions after the quote is sent.**
"Answer from the quote itself." What is included and excluded, the prices already on the quote,
what happens on the day. Read back to the customer rather than invented. Currently locked.

**8. A customer who is not ready ("I'll get back to you next month").**
"Acknowledge and stop, no chasing." One reply so they are not left in silence, then leave them
alone until they write again. No follow-up work, no re-engagement sequence. "No follow-up work" is SUPERSEDED in part by answer 281 and the quote follow-ups (founder, 30 Nov 2026).

## The standing tension, stated once so it is not lost

Answers 1, 5 and 7 together mean the desk should say things about the business, and about a
quote's contents, without a person reading them first. The s10 review established that no rail in
this repository can check whether such a statement is TRUE, because nothing records what is true.
Guards catch figures, dates, durations, commitments and credentials. They cannot catch a wrong fact.

The captain has chosen this knowingly, twice. Firstmate's obligation is therefore not to re-argue
it but to make the gap as small as possible: prefer answers whose source is checkable (a figure on
the quote the customer already holds, a line the owner wrote) over answers the model composes from
its own understanding of the business, and say plainly which is which whenever work is briefed.

## Batch 3, answered 8 Sep (build-plan questions, asked before writing the plan)

**9. Sending default once inverted.** "Send everything; hold on exceptions."
Every reply type sends on its own; money, complaints, regulated work, trust doubts and guard hits
still hold for Ben.

**10. First contact.** "The Scoper, from the first message." No fixed acknowledgement; the
assistant replies naturally, offers a call, asks the first scoping question. Offering a call in the first reply is SUPERSEDED by answer 289.

**11. Sources for answers.** "The quotes, thread, knowledge base, CRM." All four.
The knowledge base: "Ben writes it in the admin, seeded by us." We seed a draft from the website
and past threads; Ben corrects it; the Scoper reads it as a tool and cites the entry.
CRM reads: "Their records plus business availability" — that customer's own lead, quotes, jobs,
dates, past visits, invoices, plus the diary.

**12. Dates.** "Diary for facts, picker for booking." The assistant may state typical lead time
and confirm a booked date from the diary; it never offers or books a slot. Booking stays on the
quote's picker. This narrows the old "dates come with your quote" rule to booking only.

**13. Window shut (24 h WhatsApp window closed).** "Approved templates for the common cases."
Three or four Meta templates; the desk picks one; freeform resumes on the customer's reply.

**14. While a thread sits with Ben.** "Answer what it can, hand the rest to Ben." The assistant
keeps replying to anything outside the exception and says Ben will come back on the rest. Saying Ben will come back is SUPERSEDED by answer 273, and what waits by answer 247.

**15. Ben's handset replies.** "No, Ben replies through the admin only." Nothing to build;
a handset reply still leaves the thread with Ben. Training, not code.

**16. Rollout.** "Sandbox checklist first, then all live threads." Flip on the captain's word.

**17. Second-model pre-send check.** "Not now; sampler and digest only."

**18. Done means.** "Every checklist line passes in the sandbox" AND "You review ten real threads
yourself."

## Batch 4, answered 8 Sep (after the four-scout review of plan v1: reports s28, s29, s30, s31)

**19. A promise of more.** "One acknowledgement, then quiet." The desk says it will wait for the
photos, once, then nothing until the customer writes. Checklist 2.5 is reworded to match.

**20. The follow-up after Ben's own outbound call.** "Sends unattended." Reverses the one-tap draft
T21 left in place. Needs an approved template because a call does not open the WhatsApp window.

**21. Which exceptions the desk talks around while a thread is with Ben.** "Money, callbacks and
date changes only." On complaints, refunds, trust doubts and gas: one fixed line in Ben's words,
then Ben only. The Scoper does not scope those threads. SUPERSEDED by answers 247, 254 and 283: only the held item waits and the desk handles the rest.

**22. Diary facts.** "Build a proper diary read first", and "Before the flip". One canonical
booked-date read and a computed lead time land before the desk goes reply-by-default. Pushes the
flip from week 4 to week 5. No slot offers; booking stays on the picker.

**23. Prices read back from the quote.** "Figures, copied exactly from the quote line." A figure may
appear in chat only when it equals one line of the live quote to the penny, cited as that line. No
totals the model adds up, no superseded quote.

**24. Bot disclosure.** "No disclosure line." Stands with the 7 Sep decision. The privacy notice
still names every processor and says an assistant may draft and send replies.

## Batch 5, answered 10 Sep (fresh-design questions, from the agent map page)

**25. One case file per customer across every channel.** "Agreed." Not one per channel thread. A job that
starts on the web form, continues on WhatsApp and ends with a call is one conversation; the ask ledger
spans all of it. Consequence: identity must join phone and email to one person before the desk replies.
Channels in scope for the fresh design: WhatsApp, SMS, calls, web form, email.

**26. The landlord/tenant service.** The vision in his words: "we onboard landlords, they onboard their
properties and tenants. Any issues tenants contact us directly, we triage, try and solve the issues if
possible, scope, quote, present to landlords, accept, book." Case file for a tenant issue: "one per
issue, two parties." Decision: the service ATTACHES to the redesigned desk, it is not standalone; the
fresh build carries the seams (identity returns a role; case file has parties; the hold routes to an
approver slot, Ben or a landlord's rules; open lanes for a DIY-first specialist; reply channel per
party; a desk-initiated send entry; a reserved portal adapter) and builds nothing landlord-specific now.
Parked until that build: emergency auto-dispatch authority, how hard to chase a landlord, and whether
letting agents and proactive maintenance are in the first version.
Revised 4 Dec 2026 (captain): the service is now being built, landlords first, one change at a time. First, Ben keeps
landlords, their homes and tenants, and the desk knows a tenant and their home. Each tenant is welcomed and told
their landlord sees their repair messages, and tenants never pay. "One per issue, two parties" stands for the repairs
that follow. Until those are built, a price for a tenant's home waits for Ben to check it.
Revised 4 Dec 2026 (captain): next come home visits, twice a year, the first offered at joining. A handyman checks the
home room by room, with the alarms and any damp, and does up to an hour of small fixes. The tenant has at least 24
hours' written notice. The landlord gets a report with photos, as a link until their signed-in page exists, and
anything bigger becomes a price for them.
Revised 4 Dec 2026 (captain): the repairs are built. A tenant's repair becomes their landlord's job before it is
priced: the landlord gets the price, approves it and pays the deposit, and paying books a day the tenant said they are
in. The tenant never sees a price and the handyman deals with them about the visit. Handy's price goes with no check
unless it is big or complex. A landlord who has not answered is reminded after two hours and the next morning, then
listed for Ben to ring. In an emergency the tenant gets the safety steps and the landlord is told at once. A landlord's
spending limit and saved card are still parked.
Revised 5 Dec 2026 (captain): the landlord's own page is built. Ben invites a landlord to sign in, and they see their
repairs with those needing a yes first, their homes and visits, approve a price, read the tenant's repair messages once
the tenant has been welcomed, and download costs and certificates. Ben adds certificates, which Handy keeps and dates;
Handy does no gas work. A message that may be about the landlord is kept from them, and a former tenant's number is
not shown.
Revised 6 Dec 2026 (captain): the monthly fee is built. A landlord pays £30 a month for each home by saved card, for at
least 12 months with 14 days to cancel, and Handy prices their repairs first in that time. Visits go with the paid fee.
A repair priced within the landlord's limit, £150 to start and £250 in an emergency, is booked and its deposit taken
without asking; an emergency takes the first free handyman, whatever days the tenant gave. Nobody is charged until the captain has approved the agreement's wording.
Revised 12 Dec 2026 (captain, asked to re-think pricing per home or per tenant): the plan stays priced per home, never per tenant, and a house let room by room pays £5 a month more for each let room after the first. A home keeps the price it joined at, and homes already on the plan keep £30 with no room fee. A property manager may take the plan without visits at £10 less a home. Any change to the price is a new agreement version with 30 days' notice.

## Batch 6, answered 10 Sep (closing the fresh-design decisions before the /goal build)

**27. Bubbles.** REPLACES answer 2's hard "up to three". His words: replies must be "as human like as
possible as in not long paragraphs and broken into bubbles that read as a human would separate
messages." The composer writes ONE reply; the sender splits it per channel (WhatsApp: natural breaks
with short typing gaps and a soft ceiling; SMS: one message; email: a letter). No fixed count.

**28. The coordinator composes.** "The desk coordinator should use the text model to give a
conversational answer." Two jobs: route (subject, stage, exception) and compose (write the one human
reply from what the specialists return). Specialists return facts with their source, never prose.
This is how a two-subject turn ("how much, and when can you come?") gets one natural reply.

**29. Send path.** Follows from 28: only the composer writes to a customer; every draft goes
coordinator -> guards -> the one sender. Specialists hold no send tool.

**30. Runtime models at launch.** "Fable 5.1 composer, Sonnet 5 specialists, Haiku 4.5 router."
Guards run no model. Cost per thread measured from day one; step a role down only when quality holds.
Accepts Fable 5.1's 30-day data retention; the privacy notice must reflect it.

**31. First /goal.** "Skeleton plus Scoping, WhatsApp only": gateway, identity, case file, router and
composer, guards, sender with bubble rendering, the Scoping specialist and its tool server. Done when
every Stage 1 and Stage 2 checklist line passes in the sandbox.

**32. Remove and rebuild.** "Completely remove existing comms and build new." Boundary firstmate
stated and he did not contest: the desk (spine, legacy agents, handover, post-call, comms worker) is
replaced from a blank file; the channel plumbing (Twilio webhooks, WhatsApp send, template sync, the
sender registry that gates every customer send) stays because quotes and invoices send through it.
Order: build beside in the sandbox, cut over on the switch, keep the old desk as rollback, then delete.
Crew models for the build: Fable 5.1 for backend/complex, cheaper models for frontend/easier tasks.

## Batch 7, answered 10 Sep (the three calls from the code inventory, report hsa-comms-v2-tools-s)

**33. Goal 0, the judge.** "Yes, build the judge first." A structured planned-send object from a dry
run, a scripted multi-turn runner over the sandbox doors, and a window that can be shut. Stop: the
runner drives the eleven Goal 1 lines against the current desk and reports pass or fail per line.

**34. Shut window.** "Approved template, as decided before." Reaffirms answer 13. The current
sender's silent fallback to SMS with freeform text goes.

**35. Price catalog.** "No, the four sources stand." Figures in chat come only from a line of the
live quote, to the penny. The catalog supports Ben's price screen and the quote builder only.

**36. Nothing existing is fixed.** "We are not fixing anything that is here and existing. We are
deleting the complete old comms and building new to the new framework." Sharpens answer 32: every
customer-facing piece is new, including the gateway, adapters and sender. Defects found in the old
comms are not fixed; their real requirements move into the v2 contracts. Only non-comms code survives
(quote engine, price book, Ben's price screen, invoicing) and its send path is re-pointed at cutover.

**37. Cutover wiring.** "Completely build comms again, make the old one obsolete, and connect the old
input to the new plumbing." The inbound entry points already registered with Twilio, Meta and the
web form stay as addresses; their handlers become thin forwards into the new gateway. The desk
switch decides which desk a turn reaches: sandbox first, flip on the word, old desk obsolete, then
deleted. Nothing is re-registered with a provider.

**38. Ben's desk UI.** "Front end kanban style UI is fine for now." Ben's desk is a kanban board over
case files: one column per stage, held items surfaced at the top, one tap to release or answer. Not
polished, just visible and operable.

## Batch 8, answered 11 Sep (after two days of build: the process, not the product)

**39. Remove the judge.** "Remove the judge, push parallelism, we will use lavish when needed."
The custom evaluation harness built as Goal 0 is withdrawn: it duplicated the no-mistakes test
step, collided with it (the pipeline could not drive it live, so its test step was being skipped),
and forced a forty-five-minute evidence regeneration after every review fix round. Kun's principle,
and AGENTS.md section 7: do not build custom verifiers when the pipeline is the validator. From
here: no-mistakes' own end-to-end test step with recorded evidence is the validator for every goal,
and the captain's own review of sandbox threads is the bar. The checklist stays as the written
oracle. Goals run in parallel where their files are independent; Lavish is used for visual review
when a decision benefits from it.

**40. Keys in one more place.** "I agree with keys living in one more place on this machine." The
branch database string and model keys now also live in a machine-local file,
~/.config/handyservices/comms-v2.env (mode 600), which the desk's test setup loads when present, so
the no-mistakes pipeline's test step can drive the new desk live from its own working copies and
record evidence. No new tool installed; direnv and mise are absent on this machine.

**41. Revert to Kun Chen's exact framework for validation.** "We need to revert back to his exact
framework to proceed with this build", then "goooo" to both consents: install direnv, and build a
non-production environment for the pipeline (Railway variables with the database on the Neon branch,
live sending off, providers on test credentials), held in one directory the pipeline's run copies
inherit. From here: no-mistakes' own test step drives the running product as a user and records
evidence; no custom validation; the test step is never skipped; the pipeline fixes its own findings
and only genuine product questions reach the captain; Lavish for planning.

**42. No payment or real-send validation in the rebuild.** "We dont need the judge and we can skip
these payment and real message sending." The pipeline's test step validates the desk through sandbox
dry runs on inert provider values; Stripe test keys and Twilio test credentials are not required.
Revisit only when a goal must exercise payments or a real send, which is cutover work.

## Batch 9, answered 11 Sep

**43. Which checks apply to Ben's own typed replies from the board.** "a", Option A: Ben's words
carry no content checks. He is the business and he is the source, so the eight guards that exist to
stop the composer inventing a figure, date, promise or business claim do not run over a reply he
typed himself. Only the channel rules still apply, so a shut WhatsApp window still needs an approved
template. Every human reply records Ben as its author and approver so it is auditable; that approver, which no automated path can produce, IS the record, and the send record was deliberately not widened to carry guard results because no send stores them at all and that shape is shared with every goal. Asked because
the guards applied unchanged made the board unusable for the threads it exists for: on a gas thread
he could not answer at all, and "I'll come round and sort it" or "we're fully insured" were refused
with no way through, which contradicts answer 21's "then Ben only".

**44. Scrub the pipeline's test database.** "scrub". The Neon branch is a copy of production, so the
pipeline's live drives and PR evidence exposed real names, numbers, addresses and message bodies.
Every identifying value becomes synthetic, shapes preserved so the product still parses them, and it
runs once the goals in flight have landed. The alternative, accepting the exposure and naming GitHub
as a recipient in the processing record, was declined.

**45. The dispatch pool goes.** "these three need to be deleted, we only slect 'Quote skin (contractor)' on building a contextual quote", then "Delete the dispatch pool entirely". The contractor is chosen once, as the quote skin, when a contextual quote is built, so there is no later assignment step for a pool to feed. Three paths create an unassigned pool job today and all three are wrong: a cash-on-the-day booking, a visit booked during a live call, and a return visit raised from a dispute. Only the card path through the picker creates a real assigned job. Removing the pool takes the assignment flow and the dispatch board with it. Open at the point of asking: what a live-call visit does, since it has no quote and so no skin.

**46. The Service specialist's masked record.** Option A. In his words, as carried in the Goal 6 Service continuation's instructions: "keep the customer's email address and postal address out of the model entirely. The specialist may know that we hold an email or an address on file, so it can say we have one, but it must never receive or repeat the value. Name and phone stay as they are. A customer asking what address or email we hold holds for Ben with a clear reason on his card. Do not amend docs/COMMS_RECORD_OF_PROCESSING.md or the privacy notice page." Asked because the Service specialist reads the customer's own record and the record of processing and privacy notice name only name and phone. Applied on 13 Sep 2026 to a customer typing a new email or address: plain code recognises and handles it before the model sees the message.

**47. How far the masked record reaches.** "1", 13 Sep 2026. Answer 46 covers the customer's stored record: the Service specialist never receives or repeats the email or postal address we hold. A customer's own typed message, including a new email or address they type, is message content and is treated like every other message; the record of processing already names the thread's messages as going to Anthropic, so no document changes. No masking in the router, composer, Scoping, Scheduling or Quoting. Service's address-recognition check stays as best effort, a documented known limit, and whole messages are not withheld. Asked because Goal 6's review raised the same theme three times and a strict version would need plain code before every model call, which breaks Scoping's reading of the postcode. Declined: strict desk-wide interception, and withholding whole change-of-details messages from Service alone, since the router would still see them.

**48. Desk-started sends proven live at the switch-over.** "1A", 14 Sep 2026. PR 48 (a desk-started chase or escalation carries its own purpose to the deliverer, marketing class at the opt-out ledger, context comms_v2:<purpose>) stays merged and dormant; it is not reverted. The switch-over caller's own live test must drive live-mode approver chases and owner escalations and prove each is labelled, gated and recorded under its own purpose, never as a customer service reply. Asked because PR 48 merged overnight while its live test could not reach live mode, since no caller sends it live before the switch-over.

**49. Which WhatsApp templates go to Meta now.** "templates 1 to 3, draft accepted", 14 Sep 2026. Submit answer_ready_reopen_v1, post_call_followup_v1 and web_enquiry_ack_no_call_v1 with the wording already in server/window-templates.ts, unchanged. Do not submit enquiry_followup_optin_v1, the marketing chase, for now: no customer-facing chase rung sends it yet. Draft the missing template for a customer who accepts a quote after the 24-hour window has shut, for his review; submitting that one needs his separate word once he has read the wording. Submission goes through the live Handy Services Twilio account only.

**50. Web form photos land now; the server check is proven at the switch-over.** "a", 14 Sep 2026. PR 57 merges as it is: the desktop enquiry form takes up to four photos, 6MB each, checked again on the server by their real content, and the public POST /api/leads body limit rises to 40mb to fit them. A small per-sender rate limit on that route follows as its own job (hsa-leads-rate-limit). The server-side photo check could not be driven live before the internal-number directory exists, so the switch-over's live test must drive it: too many photos, too large, a non-image labelled as an image, and a valid photo. Declined: cutting the per-photo limit to 3MB, and adding the rate limit inside PR 57 before merging.

**51. The dispatch pool job is obsolete.** "dispatch pool is obsolete", 14 Sep 2026. The work answer 45 set up (delete the dispatch pool and the assignment step, and decide what a live-call visit does with no quote) is closed without building. Do not reopen it from answer 45's wording.

**52. Old automatic customer follow-ups stop with the old desk.** "1A", 14 Sep 2026. At the switch-over every old automatic customer message is refused while the new desk is live, including the ones with no new-desk replacement yet: system.lead_automation (quote reminders, the photo or video request, lost-lead recovery) and agent.sla_chase. One voice per customer; answer 8's one acknowledgement then silence holds. The new desk gains its own customer follow-ups later. Declined: keeping those old automations running beside the new desk.

**53. Ben's chase and the owner escalation go by WhatsApp template.** "2A", 14 Sep 2026. The desk's chase to Ben and escalation to the owner stay WhatsApp templates (desk_approver_chase_v1, desk_owner_escalation_v1), submitted to Meta by the captain alongside the others, with Ben's and the owner's numbers placed on Railway as COMMS_V2_CHASE_BEN_E164 and COMMS_V2_CHASE_OWNER_E164, never committed. Declined: chasing Ben by phone notification instead.

**54. The WhatsApp templates are in, and the two unplanned ones stay unused.** "1 -leave them unused, 2- start thte fix", 15 Sep 2026. The captain submitted the templates from the Mac on 15 Sep and Meta approved all seven: the five from answers 49 and 53, plus quote_accepted_ack_v1 and the marketing enquiry_followup_optin_v1, which answer 49 had kept back. Those two stay approved but unused: nothing wires, triggers or deletes them without a new answer. missed_call_ack is approved by Meta as marketing, so the app must treat it as marketing and a customer's STOP must block it; that fix is built now as a go-live necessity.

**55. Go-live: a real chat for Ben, email in test mode, ten live threads after a limited switch.** "1- b,2- a,3-a", 15 Sep 2026, answering the plan coverage check (hsa-comms-v2-plan-coverage-s32). 1(b): before the switch, each card on Ben's board becomes a live conversation: thread first, live refresh while open, chat styling, photos, one-tap send of a held reply, and a template send when the WhatsApp window has shut. This builds on answer 38's kanban rather than replacing it. The captain chose b alone, so retiring or rewiring the old /admin/comms page was not decided. 2(a): email goes live in dry run only, and the go-live says so. 3(a): answer 18's ten real threads are read after a limited switch with the roll-back ready. Declined: switching on with the sheet as it is, choosing an email provider before go-live, building a dry-run shadow mode over real traffic, and counting sandbox threads.

**56. The old comms page goes at the switch.** "the old comms to be removewd", 15 Sep 2026, answering whether the old /admin/comms page stays in Ben's menu once the new desk is live. While the new desk is live the old page is gone from the menu, its route sends staff to the new board, and every staff link or notification that pointed at it (such as the payment ping) points at the new board. It comes back unchanged on roll-back, because the old desk is the roll-back; its code is not deleted before cutover. Declined: keeping the old page beside the new board after the switch. Scope, settled by firstmate on 15 Sep 2026 and told to the captain: the question was about customer conversations, and the old page also carries the only contractor messaging lane, so its contractor lane stays reachable while live (contractors only, no path to a customer thread or send) until the new desk takes contractor messaging over (the after-go-live extra hsa-extra-desk-contractor-messaging).

**57. Ben's board keeps the kanban with the chat docked beside it.** "option 1", 15 Sep 2026, choosing from the four layouts in hsa-comms-v2-ben-board-layouts-s33. On a wide screen, tapping a card opens its conversation in a panel beside the board; on a phone it opens full screen, chat first, with a way back. The seven columns and held-on-top cards stay as answer 38 settled, and the chat view is answer 55's. Built with answer 55's chat work, not as a separate job. Not chosen: the inbox split view, the focus queue and the compact table; the focus queue stays a candidate once Ben uses the live desk.

**58. On a shut WhatsApp window, Ben's board offers only a template that is true for the thread.** "b", 15 Sep 2026. When Ben's typed reply is refused because the 24-hour window has shut, the board offers quote_ready_link with the real link when a quote has gone out, answer_ready_reopen_v1 only when the customer's latest message is an unanswered question, and otherwise no template: the customer must write first. A template whose variables cannot be filled truthfully is not offered. Never offered from that button: quote_accepted_ack_v1, enquiry_followup_optin_v1 (answer 54) or any marketing template. Declined: always offering answer_ready_reopen_v1, offering no template at all, and a new general template for now (it stays an option if Ben finds gaps).

## Batch 10, answered 15 Sep (the five report holds split into one board card per question)

Given on the bearings board, captured result lavish-d6356d3e6027f92c sequence 5, each recorded on its own question item (q-*), plus the captain's chat follow-up the same afternoon. Quoted words are the option labels he chose. Caveat firstmate owns: the S15 questions came from the 7 Sep review of the old desk (server/spine), and the cards did not say so; each answer still needs mapping to the new desk before any build, and an answer that only changes the old desk lapses at the switch.

**59. After the holding line, a second automatic message.** "A second automatic message after a set number of hours", wording his, per the no-templates ruling. (S15 D1.)

**60. Any person's reply hands the thread back to the desk.** "As soon as any person replies to the customer". Follow-up in chat, not yet settled: "maybe need a human override toogle to not allow to switch back to agent?", a per-thread switch so a person can keep a thread from returning to the desk. (S15 D2.)

**61. An unpriced quote: both.** "Both: remind Ben, escalate to the owner, and tell the customer it is taking longer". (S15 D3.)

**62. "I don't want to pay for a quote" gets its own handling.** "Yes: its own reply and more urgency". (S15 D4.)

**63. Detail asks keep sending while photos are unread.** "Keep sending until photo reading lands". The new desk already reads photos, so this applies to the old desk only. (S15 D5.)

**64. The 07:30 promotion stays on.** "Keep it on". Old desk only. (S15 D6.)

**65. Per-message alerts off.** "Turn off the per-message alert"; in chat: "turn off alerts for non important messages". (S15 D7.)

**66. The acceptance email's 24-hour WhatsApp promise: change the words.** "Change the email's words". (S15 D8.)

**67. The owner escalation stays.** On the board he chose "Nobody" as the last person chased; asked about the clash with answer 53, he replied in chat "keep the escualtion". Answer 53 stands: Ben is chased, then the owner. (S15 D9.)

**68. Answered calls: count first.** "Count how often it is missed first". (S15 D11.) SUPERSEDED by answer 154.

**69. Customer answers may carry one unchecked claim.** "Accept the risk for trust and policy answers". (S10 D1.) SUPERSEDED by answer 267: a business fact is said only from an approved entry.

**70. A fixed fact inside the desk's own sentence is not a template.** "Not a template: allowed". (S10 D2.)

**71. What the desk may answer by itself.** "Only trust and policy questions", from the facts list. (S10 D3.) SUPERSEDED by answers 267 and 283.

**72. The facts list.** "You write it, Ben checks it against what he actually says". (S10 D4.) SUPERSEDED by answer 267: approved knowledge-base entries replace the facts list.

**73. Urgent dates.** "Yes": on today, asap or urgent, reply that dates come with the quote as well as asking for details. (S10 D5.)

**74. The website copy changes to match the chat rules.** "Change the website to match the chat rules" (free quote, no call-out charge, Gas Safe engineers, no-charge fix). Also covers the Meta report's public-copy point. (S10 D6.) The "free quote, no call-out charge" is SUPERSEDED by answer 280: no fee is promised or named; paid visits are a later outcome.

**75. The sampler goes off until something sends by itself.** "Off now, back on the day something sends by itself"; in chat: "you turn off sampler". Firstmate holds no login to the live app, so the toggle on /admin/staff is his. (S10 D7, S12 1.)

**76. The question-mark rule is relaxed.** "Relax it now". (S10 D8.)

**77. The Scoper may repeat a price already on the customer's quote.** "Yes: build it now". (S25 D1.)

**78. A price range from past quotes: later.** "Yes, but later". (S25 D2.)

**79. The Scoper works from the case file.** "Case file only; look-ups only for price history". (S25 D3.)

**80. Answers from the quote may send by themselves once built.** "Unlock once it lands". (S25 D5.) Still open: S25 D4, whether the Scoper talks after a deposit; he chose re-check, and nothing had changed.

**81. Meta's agent: keep building the desk.** "Keep building our desk". (S24 D1.)

**82. WhatsApp bubbles from 1 October.** "Keep up to three bubbles". (S24 D2.)

**83. The paused handset route resumes.** "Resume it", for [phone number removed]. (S24 D3.)

**84. The number stays on Twilio.** "Stay on Twilio". (S24 D4.)

**85. No Messenger or Instagram leads.** "No". (S24 D5.)

**86. Spend limits on the three loops: build now.** "Build the limits now". The loops named in the audit are in the old desk; map them to the new desk before building. (S12 2.)

**87. The Google Business key: leave it for now.** Board: "Not sure, I will check"; chat: "leave google business key for now". (S12 3.)

**88. The build server stays at 8 GB.** "Stay on 8 GB".

**89. Ben's four fixed lines (answer 21), in his first person.** Chosen 15 Sep 2026 from firstmate's drafts, each the recommended option. Firstmate flagged that the code defaults speak of Ben in the third person ("I've passed this to Ben"), which breaks the brand-voice house rule that the desk is Ben; these replace them for the four knowledge-base rows:
- gas: "Thanks for getting in touch. We don't take on gas work, so a Gas Safe registered engineer is the one to call for this. / Thanks / Ben"
- complaint: "I'm sorry to hear that. Leave it with me, I'll look into it properly and come back to you personally. / Thanks / Ben"
- refund: "Understood. Let me go through the job and the payment, and I'll come back to you on it personally. / Thanks / Ben"
- trust: "That's a fair question. Let me get you a proper answer rather than a quick one, and I'll come back to you. / Thanks / Ben"
No timeframe in any of them. Still open as follow-up: the desk's other fixed lines in code (money_to_ben, held_ack, no_source and the rest) also name Ben in the third person. The first-person "I" of these lines is SUPERSEDED by answer 269: the desk speaks as "we".

## Batch 11, answered 16 Sep ([customer name removed] case study, hsa-comms-case-study-[removed])

Also 16 Sep, superseding answer 88: the server was rescaled to 16 GB, and work is gated by free memory rather than a worker count.

**90. A bare "thanks" after the desk has promised the quote.** "One short bubble". A brief human reply, never a repeat of the previous message. Refines answers 4 and 19.

**91. WhatsApp pace.** "Longer gaps only". Keep the 8-second quiet window; space bubbles by roughly their typing time.

**92. Referring to customer photos.** "One light detail". A short natural mention of what the photos show, not a full description.

**93. Bubble size.** "About 160, 1-2 sentences". A soft ceiling of about 160 characters per WhatsApp bubble, split at natural breaks, still at most three bubbles (answer 82). Refines answer 27.

## Batch 12, answered 17 Sep (Handy Desk design build, hsa-handy-desk-design-map)

**94. Card tap on the comms board.** "Open thread + manual chat". Tapping a card opens that customer's conversation, with Send for a held draft and a box for Ben's own reply; the ask bar still works alongside. Overrides the design export's read-only board note.

**95. Palette for the new screens.** "All slate and amber". Every Handy Desk screen (desk, comms board, thread, diary, Price and Send) follows the Handy Desk mock-up, not the app's older tokens. SUPERSEDED for Ben's Today screen by answer 288.

**96. Held card colour.** "Amber".

**97. The Desk on/off switch.** "Show status only". Switching the desk stays a deliberate runbook step (answer 16).

**98. Floor view on the phone.** "No floor on phone". The phone shows one column at a time.

## Batch 13, answered 17 Sep (contractor app and Contractors page, hsa-contractors-backend-contract)

**99. Referrals.** "Contractors they recruited": contractors who referred another contractor.
**100. Adding contractors.** "Keep self-signup": anyone can sign up, but only Ben can activate them.
**101. Contractor messages to customers.** "Presets only": arrived, running late, access; no free text. SUPERSEDED by answer 262.
**102. Money in the contractor app.** "Per-job estimate only": no totals or ledger.
**103. Customer job value in the contractor app.** "Hide it everywhere". SUPERSEDED by answer 263.
**104. Paid on Ben's contractor ledger.** "Earned only for now": money stays read-only; payment decided later.
**105. Accepted jobs.** "All jobs booked to them", upcoming and past.
**106. VA access to the Contractors page.** "VAs see everything".
**107. Skills.** "Tick list + proficiency"; the unused per-skill rates leave the page.
**108. Day Builder.** "Drop it"; keep the per-job suggestions.
**109. Verification.** "Read-only status": show status and documents; a proper admin check later.

## Batch 14, answered 17 Sep (Comms Desk Agent Map vs build, hsa-comms-framework-vs-build)

**110. CRM ask agent shape.** "One agent + read-only shelves": one agent reads clients, quotes, bookings, contractors and invoices; every action goes through Ben's Confirm.
**111. What the comms desk reads.** "Read-only full record": the customer's leads, quotes, jobs and invoices, read-only.
**112. When a job file closes.** "Both": automatically on booked or done, and Ben can close one by hand.
**113. Outbound email.** "Keep dry run".
**114. Old 15 Sep answers 59, 61, 62, 73, 86 on the new desk.** "Later": decide after the ten live threads.
**115. Per-thread keep-with-a-person switch.** "Yes, build it": a toggle on the thread view; the desk stays out until Ben switches it back. Settles answer 60's follow-up and design-map Q5.

## Batch 15, answered 17 Sep (ask-agent specification, hsa-ask-agent-spec)

**116. Unprotected client, invoice, call and quote routes.** "Lock them now": admin reads locked; customer quote links keep working through their own secure link.
**117. Guards over messages Ben instructs.** "His instruction counts as a source": what Ben asked for is the source for that promise; everything else in the draft is still checked. Settles design-map Q6 (A2).
**118. Ben starting a message, and shut windows.** "Yes, with fallback": an approved template if one fits, otherwise SMS, shown on the preview before he confirms (A3).
**119. Chaining.** "No limit": as many steps as the instruction needs, each change confirmed (A5).
**120. Did you mean.** "Several matches, or first time" (A4).
**121. Several messages in one instruction.** "One each": each message confirmed separately (A6).
**122. Companies.** "Match the word now": company names matched in client details now; company records later (A7).
**123. Money in chat.** "Show, read-only" (A8).
**124. Build order for the ask agent.** "All at once" (A9).

**125. A quoted file that never books.** "Close after 30 days": a quoted file closes itself after 30 days without acceptance; a later enquiry opens a fresh file.

**126. Linking a person to a CRM customer.** "Only proven channels": only from WhatsApp, SMS or an email thread already on file; a web-form turn never binds a CRM record and is treated as a new enquiry.

## Batch 16, answered 17 Sep (remaining Handy Desk design calls and old holds)

**127. Remaining design-map calls (Q7-Q14, Q16, Q17).** "Take recommendations": drop the dispatch pool and map (Q9); ready-to-price quotes in Needs you (Q12); show the real bubble ceiling in the composer (Q14); keep the reissue strip (Q17); facts behind a toggle (Q13); verbatim last message and the midnight count in the queue (Q16); booking.move only, no booking.create yet (Q8); suggested prices, money on Price and Send and desk messages to contractors later (Q7, Q11, Q10). Price review Q1 ("neutralised to the government") stays unanswered.
**128. Live Anthropic key.** "Yes, same account": the Railway key is on the topped-up account.
**129. Old board layout questions (hsa-comms-desk-ui-s34).** "Close": settled by the Handy Desk design.
**130. Scoper after a deposit.** "No, booked stays with Ben" for now. SUPERSEDED by answers 156 and 274.

**131. Lifting an opt-out.** "Only fully named": a lift removes an opt-out only when every address on it is named; anything else is reported, not lifted; a whole party is lifted by naming all its addresses.

**132. Opt-outs and shared email addresses.** "Don't spread to shared": an opt-out is not copied onto an address that also sits on another party's lead; the opting-out person stays blocked on their own addresses; Ben sees the source of any block.

**133. Opt-out spreading.** "Stop copying": one opt-out row on the address it arrived on, with the send-time check over every address the person is known by; the shared-address heuristic is removed. The known-addresses list follows answer 126, proven channels only, never a web-form-typed address. Supersedes the mechanics of 131 and 132 while keeping their intent.

## Batch 17, answered 21 Sep (question boards and chat, one sitting)

Recorded 22 Sep 2026 by firstmate from the 21 Sep session. Quoted words are the option labels he chose or
his own chat words. Each was also routed to the owning home the same day.

**134. Price and Send header.** Four pills come off: the line count, the "to check" pill in both states,
the channel and waiting tag, and the postcode. Total, name, readiness line and queue strip stay.
**135. The polite no.** "Saved as a reviewed line": his words, "Thanks for getting in touch, but it's not
something we're looking for at the moment. All the best.", saved by Ben as a reviewed row; the close
sends only that reviewed row and refuses when none exists. The sales pitch that prompted it: "Reply once
and close".
**136. Reschedule fee.** "Keep £15": free to move up to 24 hours before, £15 inside 24 hours.
**137. Money card.** "Only if she asks again": the desk clears the card and states a figure only on a
second ask. SUPERSEDED by answer 238: money is no longer a reason to hold.
**138. Detail changes.** "One tap on Ben's card" makes "I'll update your details" true; the desk may
"never" write a customer record field itself. SUPERSEDED by answer 253.
**139. Complaints, refunds, trust.** On email "Stay channel neutral"; with new work in the same message
"Carry on quoting"; the three reviewed lines are "Rewritten" to keep the meaning and drop the come-back
promise.
**140. Knowledge answers.** "Words around it, answer as written". The guarantee row stands: put right at
no charge within 12 months. Sign-off: any admin for ordinary rows, Ben for anything claiming money, a
guarantee, insurance or safety. Lead time: "We're usually able to get to you within a few days,
depending on the job and where you are." Parts: "We supply, they can request". Insurance: public
liability current and everyone DBS checked. The business-claim guard: "Widen it".
Revised 24 Nov 2026 (founder): the desk may state the facts of a customer's own quote, its two prices and its
Fixed-price guarantee line among them, to the penny and as lines on that quote. What the line gives the customer is
still said only from an approved entry, and a guarantee in the desk's own words is still refused. SUPERSEDED for the Fixed-price guarantee line and the second price (the total with that line) by the founder, 7 Dec 2026: no new quote carries either, so the desk states no guarantee line and no second price; a quote paid with the line keeps it.
**141. The delay rule.** Approved, at four working hours of our delay, with manual renewals recording who
and why. Her line: "Sorry that took a bit longer than it should have, so we've held the price we
originally quoted you." The 316 existing quotes: "Leave them as they are". The price lock fix goes first.
**142. Quote expiry.** His words: "IF a lead has opened there quote and it expires, when re-issued it will
incure an added 5%. IF it has not been openeded it should not expire as exipiry is from open time."
The reissue at plus five per cent is "Automatic"; the privacy page's claim that a person sets every price
must be corrected in the same change.
CLARIFIED by answer 153: "Automatic" means the five per cent is applied without Ben approving it, NOT that the desk reissues a quote on its own when it expires.
**143. Calls.** "Stop offering at intake". A surviving callback offer rides "With the quote". An accepted
call reaches Ben at once and stays on his list "until it is rung or cancelled". The missed-call template
stays and gets the same reminder behind it. The quote wrap-up promise and the callback line both stay; the
fault in the wrap-up is delivery, one quote in thirteen sent. When a call is offered is SUPERSEDED by answers 250 and 289.
**144. When the picker has no dates.** "Hand it to Ben, say nothing about timing". On the lead-time line
itself he chose "Keep the historical figure". Firstmate's stated reading, put to him and not yet
confirmed: the general line stays, but a thread the desk sees has no bookable date goes to Ben with no
timing offered. A lapsed quote caused by our delay gets "Send the held price line".
**145. Ben's own words.** "Ben can send what ever he wants when manual input." Reaffirms answer 43.
**146. PR 143.** "Close it".

## Batch 18, answered 22 Sep

**147. What the desk is for.** His words: "the comms system must be agnostic and not act as a lead
converting pipeline but a all rounder, while initially pushing for a quote if the intent is there."
Main incoming is leads wanting quotes, but the desk answers post-quote questions and existing customers'
general questions as a matter of course. Pushing for a quote is conditional on quote intent, not the
default for every turn. The artifact's open lanes are how further specialists join. Suppliers and
contractors are out of scope for now.

**148. A returning person's new file.** "Yes, start from what we know": a new case file opens with what we
already hold on that number, their earlier thread and their quote, read-only. From the intent coverage
map, 22 Sep, where six new-desk files opened blank for people the old desk already knew.
**149. Sales pitches on WhatsApp or SMS.** "Send nothing, list them": no reply from the desk; they join the
one-tap close list alongside the sales calls. Ben may still send the reviewed polite no (answer 135) by hand.
**150. Letting agents, property managers, and trade or care firms that subcontract to us.** "Treat them as
customers now". The parked landlord service stays for the two-party case, a tenant reporting and a
landlord approving.
Revised 4 Dec 2026 (captain): a property manager Ben adds as a landlord, with the homes they look after, is kept as
such, and their tenants are known as tenants. Their own enquiries are still treated as a customer's until the
two-party repair is built.
Revised 4 Dec 2026 (captain): the homes a property manager is kept with are visited twice a year as a landlord's are,
and the property manager gets the report and the prices for anything found.
Revised 4 Dec 2026 (captain): the two-party repair is built (see 26). A landlord's or property manager's own enquiry is
still treated as a customer's.
Revised 6 Dec 2026 (captain): a property manager kept as a landlord joins the plan as any landlord does and pays by
saved card; one monthly bill for a manager is not built (see 26).
Revised 10 Dec 2026 (captain): a landlord or property manager writing from their own number is known as one: the desk
answers from their homes, tenants, visits, repairs, papers and plan, and makes small changes after their yes. Work they
ask for at one of their let homes is that home's repair, priced to them and booked on a day their tenant is in. Work at
a home they live in is still a customer's enquiry.

**151. MCP for the desk's tools.** "we will use mcps", 22 Sep 2026, after discussing the rebuilt artifact's
recommendation of in-process allow-listed shelves. The specialists' tools are served through MCP servers
rather than held in-process. How the tools are grouped into servers was not specified by him and is for
the redesign to propose; firstmate's stated view was one shared server for the reads several agents need
(person context, record, quotes, knowledge base) with lane-only tools grouped separately.
**152. A person in control, and how far it reaches.** "Everything with that customer", 22 Sep 2026: when a
person takes control, the desk stays out of every conversation with that customer, not only the one where
the switch was set, until a person switches it back. Builds on answer 115, "Yes, build it", 17 Sep, which
ruled the switch and was never built.
**153. Reissuing an expired quote.** His words, 22 Sep 2026: "5% increase is for openeded quotes that expire
and need re-issuing. The quote will show expired and when the agent is asked to re-issue the quote increases
by 5%. This csn happen one time." So: an opened quote that lapses simply shows as expired; nothing is
reissued on its own; a reissue happens only when the agent is ASKED; the reissued quote is five per cent
higher; and a quote can be reissued ONCE only. Refines answers 142 and 144. Not yet ruled: what happens to
a quote that has already had its one reissue and expires again.
**154. After an answered incoming call.** His words, left on the rebuilt artifact's board, 22 Sep 2026:
"We need to ensure post incoming call we have the correct outcomes which is shown in the post call message -
Video/image request with context." Supersedes answer 68's "count first": the message after an answered
incoming call is driven by the call's actual outcome, and a video or image request carrying the context of
what was discussed is one such outcome. Firstmate's reading, to confirm with him: it is ONE outcome among
the correct ones, not a default for every call, since the coverage map found the old desk sending every
call down a "send us a video" route regardless, including after-quote, booking and complaint calls. The
approved template post_call_followup_v1 (answers 49 and 54) exists for it.
**155. Escalation: keep the agent carrying the conversation.** His words, same board, 22 Sep 2026: "We need
to revisit escalation when the agents stops messaging for a human to be the human in the loop. We want the
agent to carry as best as possible if we have the nessersay specialist agents and tools available via mcp."
Reaffirms and extends answer 14, "Answer what it can, hand the rest to Ben": a hold should take the single
item to a person, not stop the whole conversation. TWO CONFLICTS the design must resolve with him: answer 21
makes complaints, refunds, trust doubts and gas "one fixed line in Ben's words, then Ben only", which "carry as
best as possible" may or may not now reach; and answer 14's "says Ben will come back on the rest" collides with
the 18 Sep ruling "remove that line entirely", so whatever the desk says about a held item must not be a
come-back promise.
**156. A booked job stays conversational.** His words, 22 Sep 2026: "A booked job shouldnt stop the
conversation, we want to stay conversational". Supersedes answer 130, "No, booked stays with Ben": after
booking the desk keeps talking. A change to a booked date remains a held item for Ben (answer 21), not a stop. SUPERSEDED in part by answer 274: once a job is booked its handyman owns the contact.
**157. Hard rules and soft rules.** His words, 22 Sep 2026: "We need some hard rules for when guard rails
are triggered and when desk replies are puased via toggle and soft rules for when ben is notifed to keep an
eye. Things to keep an eye is complexed jobs, big jobs, commercial clients." Three tiers:
(1) HARD, replies paused: the person-in-control toggle (answers 115, 152) and whatever else is ruled to stop a
conversation; (2) HARD, a guard rail triggers: one item is held for Ben and the conversation carries on
(answer 155); (3) SOFT, Ben is told to keep an eye: nothing is held and the desk carries on untouched. Soft
triggers named by him: complex jobs, big jobs, commercial clients. Not yet defined: what counts as big,
complex or commercial. Constraint from answer 65, "turn off alerts for non important messages": a soft watch
must not become a stream of per-message alerts.
**158. A WhatsApp after every answered call, so they keep our number.** His words, left on the rebuilt
artifact's board, 22 Sep 2026: "For incoming call even if WhatsApp video/image request wasnt ascertained from
transcript can we send a Whatsapp just for the user to keep us for the future." Extends answer 154: an answered
incoming call gets a WhatsApp even when the call produced no photo or video request. Proposed exclusions, not
yet confirmed by him: complaints, callers who declined messages, sales, internal numbers, and customers a
person is in control of. Needs a new Meta-approved template, since the existing generic one fits only
enquiries; submitting templates has been his own action (answer 54).
Revised 24 Nov 2026 (founder): after an unclear call no card is raised once the customer has been sent the follow-up
request; the call's facts count when she restates them in chat. A call that is clearly not a fit still goes to Ben.
**159. What Ben keeps an eye on (answer 157's soft tier), defined.** Chosen 22 Sep 2026 from definitions the
redesign proposed from real quote data. BIG: "A lower line, £500 or more" (the recommended line was £1,000,
the top 11 per cent). COMPLEX: "Any of the four": five or more lines on the quote, a booking of two days or
more, a survey needed before it can be priced, or five or more separate jobs found while scoping.
COMMERCIAL: "Anyone with a company name", wider than the answer 150 business-customer role and including sole
traders and small offices; nothing on file records it today, since every quote is stored as residential.
**160. Reply length, from how Ben writes.** "Ben's own lengths", 22 Sep 2026, after his board comment that
replies were too long and too corporate. An acknowledgement is one bubble of about 60 characters; an answer
or a question is at most two bubbles, about 230 characters in all; three bubbles only when two specialists both
answered. Tightens answers 82 and 93.
**161. No example conversations for the composer.** "No examples", 22 Sep 2026. Neither invented exchanges
in Ben's voice nor anonymised real threads: tone is to come from the length budget and the tone rules alone.
**162. Missed calls get a text.** SUPERSEDED for the first release by `docs/handover/PRD.md` requirement 4, which overrides the signed specification: a missed call is answered by a WhatsApp utility template after a line-type check, and by an SMS template only when the number is not on WhatsApp (WORK-PACKAGES.md WP2). The original answer follows. "Always a text", 22 Sep 2026: every missed call or hang-up gets one SMS,
whoever it is, and Ben's reminder to ring back goes every time. Supersedes the WhatsApp half of answer 143,
which kept the missed-call WhatsApp template; decided after firstmate showed him Meta's published opt-in rule,
"You may only contact people on WhatsApp if: (a) they have given you their mobile phone number; and (b) you
have received opt-in permission from the recipient confirming that they wish to receive subsequent messages or
calls from you" (whatsappbusiness.com/policy, read 22 Sep 2026).
**163. Answered calls: WhatsApp is assumed agreed.** His words, 22 Sep 2026: "Assume whstapp was always agreed".
An answered incoming call counts as agreement to the WhatsApp follow-up of answers 154 and 158; callers are not
asked on the call. Chosen knowingly: firstmate had set out the same Meta rule and the risk that Meta may restrict
the WhatsApp number, with asking on the call as the recommended alternative.
**164. "How much?" before the quote exists.** His words, on the rebuilt artifact's board, 22 Sep 2026, pinned
to the money safety net: "or prior to quote and a customer has listed jobs and is asking how much, this will be
a in the quote thats sent once it reached them so doesn't need to be flagged." Before a quote exists, a price
question about jobs the customer has already listed is NOT a money hold: the desk says the price comes with the
quote, states no figure (answer 23), and raises no flag. Narrows answer 21's money exception. The line must carry
no timeframe (answer 89), and it only holds good if the quote actually reaches her, which is the delivery fault
of answer 143.
**165. What the composer could not answer becomes a flag, not a promise.** His words, same board: "Something
thats the composer wasnt able to answer can be flagged and we can later debug these flags to improve the comms
agent to include as many flags as possible which can be handles by the agents." Every unanswered part is recorded
as a flag for later review, to extend the agents' tools and knowledge. Consistent with answer 155's held items and
the design's missing-tool record. It is a review list, not a per-message alert to Ben (answer 65), and the desk
must not tell the customer "I'll check" in its place, which is a come-back promise (18 Sep ruling).
**166. After Ben's outbound call.** His words, same board: "no outbound callers need to be post call messaged. An
outbound call could be to a lead which information is captured and injected into thread and a post call "as
discussed...." message can be sent if needed if intent was captured on the outbound call. Even if not the
outbound call artefact is kept inline in the chat for records as a summery, action points, full transcript."
Every outbound call is kept in the conversation as a summary, action points and the full transcript; an "as
discussed" message goes only when intent was captured on the call. Narrows answer 20, "Sends unattended", which
sent a follow-up after every one of Ben's calls. His opening words are ambiguous between "not every outbound call
needs a message" and "none do"; the board has asked him, and the first reading is used until he answers.
**167. A postcode before any quote.** His words, on the rebuilt artifact's board, 22 Sep 2026: "ok and we need to
ensure collecting postcode is required". Settles the location question (C9): a full postcode is required before a
quote is drafted, so a place word such as "office" or a partial postcode never starts one. Refines answer 3's
"the job and the location". His "ok" is NOT read as accepting C23 (asking "is that everything?" before drafting);
that is left open on the board.
**168. More in the knowledge base, including our insurer.** His words, on the rebuilt artifact's board, 22 Sep
2026: "We can add our AXA insurance details and include as much information in the knowledge base as possible to
minimise this". The knowledge base is to be filled as fully as possible so fewer questions reach Ben, and the
insurance row names AXA. Rows claiming insurance, money, a guarantee or safety still need Ben's sign-off (answer 140).

## Batch 19, answered 22 Sep on the rebuilt artifact's board (session ended by him 12:11 UTC)

Sixteen structured answers delivered 12:09 UTC plus comments 19 to 31, verbatim in the reviewer home's
data/hsa-desk-artifact-v2/report.md. Quoted words are the option labels he chose or his own words.

**169. Regulated work.** "Remove artex; only gas and asbestos".
**170. When the router or composer fails.** "Fallback route, then hold silently with a page and the card on top".
Chosen after firstmate had pointed out that silence cuts against answer 4; this is his ruling for failures. Silence when the AI fails is SUPERSEDED (founder, 18 Nov 2026): the customer gets one holding line.
**171. The picker with no dates.** Confirms firstmate's reading of answer 144: "the general line keeps the historical
figure; a thread with no bookable date goes to Ben with no timing". He added the note "An employee", whose meaning
is not yet clear.
**172. Help to book.** "Treat booking help as a callback while booking is broken". Reverses the recommendation
that it is a scheduling matter, for as long as booking stays broken. SUPERSEDED: it held only while booking was broken, and booking is built.
**173. After an answered call.** "Unattended, as answer 20: the outcome table decides; an enquiry where media was
not discussed gets the generic request that claims no agreement".
**174. Old desk code.** "Port them into the new desk and leave the old copies to be deleted".
**175. Location.** "A full postcode, or the quote's postcode corrected when one arrives". With answer 167, this
also fixes use: a postcode arriving after drafting is written into the quote.
**176. Web-form number context.** "Use it to route and to hold, never spoken back until the person writes on a
proven channel".
**177. When both chases go unanswered.** "Re-chase Ben with the card's real reason next working morning and raise
its priority; never message the customer".
**178. How the MCP tools group into servers.** "One server per lane (Scoping, Quoting, Diary, Service) plus one
shared read server (person context, their record, their quotes, the knowledge base) that the desk and the ask agent
both use; each lane connects only to its own server and the shared one; all mounted as endpoints in the existing
app, not new processes". Settles the grouping left open by answer 151.
**179. What stops the whole conversation.** "Keep the five as ruled; the change is everywhere else". With answer 156
removing booked jobs, the whole-conversation stops are complaint, refund, trust doubt and regulated work (answer 21),
plus opt-outs and a person in control. This settles whether answer 155's "carry as best as possible" reaches
answer 21's four: it does not. Opt-outs: his comment "stop and flag to ben". The stop for regulated work is SUPERSEDED by answer 254, and the other stops are narrowed by answer 283.
**180. A quote that lapses again after its one reissue.** "Renew it once more at the reissued price, with no further
increase". His added note: "and if customer asks why price inceased its because our prices are dynamic and based on
availability." That explanation is a claim about the business, so the desk may say it only once it is a
knowledge-base row Ben has signed as true (answer 140).
**181. Specialists and tools.** Specialists: "Keep four lanes, no new specialist". Tools: "Add the four counted tools,
nothing else". His later comment 31 asked for a confirm-name tool: "Needs to confirm name and check name sounds
realistic. When taken from WhatsApp the name can be a nickname. from call its more realistic as its been
transcribed." Whether that fifth tool stands against "nothing else" is not yet confirmed.
**182. Knowledge base.** "Rows from counted questions, two-tier sign-off, answer as written", read with answer 168,
fill it as fully as possible.
**183. Booked jobs, restated.** His comment: "Booked jobs can stay with the comms agent. The agent can help out and
still flag to ben if needed". Reaffirms answer 156, with the soft flag of answer 157 available. SUPERSEDED by answer 274 once a job is booked.
**184. Tools: four, and the price-rise explanation goes in the knowledge base.** His words, 22 Sep 2026: "Stick with
4, we can add the 5% addional reason ot the knowledge base then." Settles answer 181: the four counted tools only,
so the confirm-name tool from comment 31 is not added as a tool of its own. The explanation from answer 180,
"our prices are dynamic and based on availability", becomes a knowledge-base row, which Ben must sign before the
desk says it (answer 140).
**185. No message drafts.** 22 Sep 2026, answering "No message drafts at all. A refused reply becomes a flagged
item and Ben writes his own if needed. Yes?" with "1". Settles C1, the board sending a guard-failed draft: a reply
the guards refuse is never kept as a sendable draft; it becomes a flagged item like any other held item (answers
155, 165), and Ben writes his own reply if he wants to, unchecked (answers 43, 145). Quote drafts for Ben are a
different thing and are not affected. His framing: "the agent can send or not if flagged".
**186. Ben prices every quote.** "Yes, Ben prices every quote", 22 Sep 2026, settling C24: the desk prepares the
quote once the conversation has confirmed the job and holds a full postcode (answers 167, 175), never straight
from a call alone, and Ben sets the price and sends it. SUPERSEDED by answer 261.
**187. Checking the job list.** "Only when unclear", 22 Sep 2026, settling C23: one "is that everything?" only when
there is more than one job or the customer is still sending; a single clear job goes straight ahead. SUPERSEDED by the captain's answer of 23 Oct 2026 on the golden-conversation review (Q12, "'Is that everything?' with two jobs"): "(b) Never ask it". The desk never asks "is that everything?" or "anything else on the list?": the job list is what the customer has described, and a later message adding a job joins the same case. The original answer stays above.
**188. A caller who said no to messages.** His choice, 22 Sep 2026: "A generic WhatsApp anyway", reaffirming his
board comment "A generic wahtsapp so they keep us in memory". NOT BUILT, by firstmate's decision, stated to him:
a message sent only to keep us in mind is marketing, and a person who has refused has an absolute right under
UK GDPR (Article 21) to have no further marketing, which PECR's soft opt-in also requires, since it is available
only where the person was given the chance to refuse and did not. The design instead sends nothing to a caller who
refused. Everyone who did not refuse still gets the keep-our-number WhatsApp (answers 158, 163). Revisit only on
written legal advice that says otherwise.
**189. The composer moves to Sonnet 5.** "Move to Sonnet 5 now", 22 Sep 2026, settling C2, chosen over a side-by-side
test first. Supersedes answer 30's "Fable 5.1 composer". The privacy notice names Fable 5.1 and its 30-day retention
(client/src/pages/PrivacyPolicyPage.tsx), so it must change in the same change as the model.
**190. The sign-off.** "Only when closing something", 22 Sep 2026, settling C21: "Thanks / Ben" on a reply that wraps
something up, as Ben does himself, and none on the quick back-and-forth in between. His four fixed lines keep theirs.
**191. How soon we can come.** "Your approved words everywhere", 22 Sep 2026: the lead-time line is always his
answer 140 wording, "We're usually able to get to you within a few days, depending on the job and where you are",
with no number; the diary only decides whether it may be said. Resolves the pull between answer 140 and answers 144
and 171's "keep the historical figure".
**192. The call offer that rides with the quote.** "Yes, use it", 22 Sep 2026: when a call can still be offered, Ben's
quote message carries one line he may edit or delete, "Happy to give you a quick call if that's easier." Answer 143. SUPERSEDED by answers 261 and 264.
**193. All the product's AI models go through OpenRouter.** His words, 23 Sep 2026: "Can we use openrouter for
the ai models on this project so we can be ai agnostic. this applies to all models on the project." Every model
the product calls, the router, the composer, the specialists, media description and voice-note transcription, is
to reach its model through OpenRouter so the product is not tied to one provider. Scoped before building:
firstmate raised that transcription and vision may not be covered by that route, that adding a gateway adds a
processor to the privacy notice and the record of processing (answer 24), and that one gateway is a single point
of failure needing a stated fallback. The models themselves are unchanged (answers 189, 30): this is how they
are reached, not which they are.
**194. Our own small translation layer in front of the gateway.** His words, 23 Sep 2026: "small translation",
chosen when firstmate offered it as the alternative to re-encoding call audio. Nothing in the product speaks a
provider's own request or response format directly: every model call is made in one internal shape, and one small
layer translates that to whatever provider is behind it. Under answer 193 that layer is what changes when a
provider changes, and the call sites do not. Firstmate's reading, to be confirmed by what gets built: the named
exceptions (call recordings on Deepgram directly, a video too large for the gateway going to Gemini directly)
become routes that layer chooses, rather than provider-specific code scattered through the product. This decides
the shape of the OpenRouter re-point, not whether it happens.
**195. A video too large for the gateway keeps its direct line.** His choice, 23 Sep 2026: "Keep the direct Gemini
line", chosen over re-encoding every large video down to fit. A customer's video is often the whole enquiry, and
the detail that would be lost - a hairline crack, a model number on a boiler label, the make on a lock - is exactly
what decides whether Ben can price it without a visit. Under answer 194 this is a route the translation layer
chooses, not provider code spread through the product. Re-encoding stays available later on real cost or speed
numbers; this answer does not close it off.
**196. An old marketing STOP does not silence a reply.** His choice, 23 Sep 2026: "Reply to them, keep marketing
off", chosen over total silence until lifted by hand. Someone who texted STOP to a campaign months ago and now
writes in asking for a quote gets a normal reply, because they started the conversation and answering them is not
marketing; they still get no marketing. A stop given TO THE DESK ("stop messaging me", answer 179) still silences
everything, unchanged. Also settled in the same work, no decision needed: on a shared address the person who asked
to be left alone stays blocked and everyone else in the house keeps their own line.
**197. Call recordings stay on Deepgram directly.** His choice, 23 Sep 2026: "Accept it", the one named exception
to answer 193 besides answer 195's large video. The gateway cannot take the call's raw 8 kHz mulaw, silently drops
the encoding, sample-rate and utterances options the call record is built from, and times out after 60 seconds;
this is the sole transcript source for every call, so a silently wrong transcript is unrecoverable. Converting the
audio first was considered and rejected with him: it clears the format alone, leaving the segmentation rebuild and
the call-splitting.
**198. A backup route for the live customer-reply calls, and a credit alarm.** His choice, 23 Sep 2026: "Keep it,
and add a balance alarm". The direct Anthropic key stays as a silent standby for the three calls that sit in a
customer's turn, so a gateway outage or an empty gateway account does not stop the desk replying. The balance alarm
is separate and unconditional: an account running dry has stopped this product twice.
**199. The rest of the gateway shape.** Firstmate's decisions, stated to him in chat on 23 Sep 2026 and not
contradicted, each the protective option: every call carrying a customer's words is marked do-not-store and
do-not-train, accepting an occasional refusal when no compliant provider is free, which lands on the existing
refusal path; the router and the specialists may fall back to another model, the composer never may, because a
different model writing in Ben's voice with nobody told is worse than a held message (answers 30, 89, 189, 190);
the re-point lands before the rest of the rebuild behind an off-by-default switch, so it rolls back in one flip and
the privacy pair is edited once; and the exact dated model version is not recoverable through the gateway, so the
record keeps whatever the gateway reports instead.
**200. The last three calls on the dead OpenAI account are retired, not moved.** His choice, 23 Sep 2026: "Retire
them, tracked separately", chosen over moving them onto the gateway or leaving them. The quote engine's helper, the
segment classifier and the job-complexity classifier are the last calls on the account that ran out of credit in
August 2026, which everything else has already migrated off. They are retired as their own piece of work, not as
part of the answer 193 re-point, and retiring them blocks nothing.
**201. Who confirms a job that came from a call.** His choice, 23 Sep 2026: "Ask the customer, once", chosen over
asking Ben instead, and over asking the customer and putting it on Ben's list as well. Answer 186 settles that the
conversation must confirm a job before a quote is prepared, but not how we ask; this settles the how. The desk asks
the customer once, only where the job came from a call alone and nobody has confirmed it since, never twice, the
same shape as answer 187's "is that everything?". Without it a real case dead-ends in silence: a caller is promised
a price, writes back later, and nothing is drafted, nothing is asked and nothing reaches Ben - the [customer name removed] shape.
Recorded but deliberately NOT built here: what happens when that confirmation is never answered belongs with the
chase work, so the file reaches Ben's list rather than sitting quiet.
**202. The desk exists to capture information, not only to reply.** His words, 24 Sep 2026: "we are creating a
pipeline in which information capture is paramount as the contractor needs all information gathered and more from
help". The conversation is the first and best chance to gather what the job actually needs, and what the desk
learns must reach the contractor rather than stopping at the reply. Concretely, the contractor's job sheet already
asks for access instructions, parking, how the customer prefers to be contacted, the materials checklist, special
equipment and the line items themselves; those fields are the target of capture, and the desk should be gathering
toward them rather than leaving them for someone to chase later. "And more" is his: capture beyond the minimum the
reply needs. This is a standing design principle, not one item - it applies to every specialist and every lane, and
it sits beside answers 186 and 201 (the conversation confirms the job) and 167 and 175 (a full postcode before a
quote). Firstmate's reading, to be confirmed by what gets built: a fact worth capturing is captured once, on the
Person or the file, and flows forward; the desk never asks twice for something it already holds, which is the same
discipline answer 187 applies to "is that everything?".
Extended the same day, his words: "and external sources in order to carry out the job". Capture is not limited to
what the customer says. What the contractor needs to actually do the job may have to be fetched from outside -
the product or part itself and where it comes from, its price and lead time, how the thing is fitted, and whatever
the site imposes such as parking or access rules - and that gathering belongs in the pipeline rather than with the
contractor on the day. The materials catalogue and the quote research already do a version of this; the principle
says it is deliberate and general, not a quoting side-effect.
His purpose for it, same day: "so once he has the job it will minimise confusion". That is the test to build
against and to judge capture by - the contractor picks the job up and has nothing left to ask. A question he has
to ask on the day, of the customer or of Ben, is capture that should have happened in the conversation.
**203. Capture asks its extra questions after the job is booked.** His choice, 24 Sep 2026: "A short named list,
asked after booking", chosen over capture always winning and over brevity always winning. Answer 202's measure
needs facts the reply itself does not need, and answers 187 and the voice rules keep a reply short; this settles
the pull between them by moving the extra asking to after the booking, where logistics are expected and conversion
is no longer at stake. It is a SHORT NAMED LIST, each item worth one extra question: the job-sheet fields the
contractor actually reads - how to get in, parking, who to ring on arrival, whether someone will be there, who is
bringing the materials - not an open-ended interrogation. While the customer is still deciding, answer 187 stands
unchanged. The list itself is to be named and put to him before it is built.
**204. Firstmate's addition to 202, confirmed by the build side.** "Captured once and flows forward" is not
sufficient: a fact must LAND WHERE THE PERSON DOING THE JOB WILL READ IT. The quote already holds who supplies the
materials, it does flow forward, and the contractor still has to ask, because it reaches nobody who needs it. And
because a mis-filed fact now reaches the contractor rather than merely causing a repeat question, a captured fact
carries where it came from: evidence this week includes a customer's "yes" not recorded as an answer, an answer
about water and power filed under parking, and a shared word confirming the wrong job.
**205. Ben's own signed lines stand as he wrote them.** His choice, 24 Sep 2026: "Ben's signed lines stand",
settling the clash between his 18 Sep "remove that line entirely" ruling on come-back promises and Ben's reviewed
trust line, which ends "and I'll come back to you". The ruling governs what the DESK writes; Ben's own reviewed
wording is his. The guards deliberately do not police his fixed lines, and no worker rewrites a sentence he
approved. If Ben wants that line changed, Ben changes it.
**206. Voice notes are transcribed by Deepgram.** His choice, 24 Sep 2026: "Deepgram, as built", the third named
route the translation layer chooses, beside call recordings (answer 197) and oversized video on Gemini (answer
195). WhatsApp sends Ogg Opus, which the gateway does not accept, and re-encoding was weighed and declined at
answer 195's reasoning; the alternative was leaving voice notes on the dead OpenAI account, where the feature does
not work and its owed live line could never be driven. No new processor: Deepgram already transcribes calls and is
already named in the privacy notice, which states its own retention wording and no stronger.
**207. An unclassified knowledge row waits rather than defaulting to Ben.** His choice, 24 Sep 2026: "Hold it
until an admin classifies it", chosen over it being Ben's by default and over it being ordinary. A row nobody has
classified sits on the knowledge page marked as needing a class and is NOT used until an admin gives it one.
Nothing unreviewed reaches a customer, and a new topic does not become Ben's sign-off automatically. This settles
point 4 of the four knowledge-row questions and confirms the interim firstmate set on 23 Sep.
**208. Escalation of a knowledge row is one way.** His choice, 24 Sep 2026: "Only you". Any admin may hand a row
up to Ben; only Ben may hand one back down, and a row that has been his stays his until he signs it. This settles
point 3 of the four knowledge-row questions; the builder's paragraph said the same thing, but it is his ruling now
rather than the page describing itself.
**209. Working hours stay any admin's, whatever the punctuation.** His choice, 24 Sep 2026: "Stays any admin's",
rejecting the builder's bare-figure rule, which raised an hours row written "9.30 to 5.30" to Ben on the grounds
that a bare figure reads as an amount. The desk goes by the row's TOPIC, not by how a number is typed; his own
table gives working hours to any admin and a punctuation rule does not override it. Telling hours from money is
the desk's problem to solve another way. This settles point 2 of the four knowledge-row questions; with answers
207 and 208 and the fixed list of six he chose on 23 Sep, all four are now settled.
**210. No go-live until the build is complete.** His words, 24 Sep 2026: "The things that would be missing are
pretty important so we cannot go-live until complete", rejecting firstmate's offer of an early switch with two
narrow fixes. Firstmate had put the case that the risk-carrying work - money, promises, safety, opt-outs - was
already built, and that what remained was mostly absent capability rather than broken behaviour. He judged the
gaps too important: an answered incoming call producing no follow-up and Ben's own calls leaving a hole in the
thread, held items answerable only per conversation rather than one at a time, no flag list to learn from, and no
keep-an-eye signal on big, complex or commercial jobs. So the cutover waits for the whole plan, and no item is
"optional" for go-live on firstmate's judgement. The two narrow fixes firstmate proposed - removing the control
that can send a guard-failed draft, and bringing the remaining outbound emails through the one door that honours
an opt-out - stay REQUIRED work rather than a go-live shortcut, and the email one is a live legal exposure until
it lands.
**211. The email opt-out fix waits for the cutover.** His choice, 24 Sep 2026: "Wait for the cutover", chosen over
cutting a narrow change straight to production and over pausing the affected emails meanwhile. Firstmate put the
case that this is the only item in the build that is unlawful rather than unfinished - five email types (booking
confirmation, visit moved, prize, invoice, invoice reminder) go out today with no opt-out check, so someone who
asked in writing to stop can still be emailed - and recommended shipping it early. He judged the delivery
discipline worth more: one path, no plan item split across two routes. The fix stays on the rebuild branch and
lands with everything else. Recorded so nobody later reads the delay as an oversight: it is his decision, taken
with the exposure stated plainly.
**212. A value the model chooses needs a deterministic belt beside it if its failure must be visible.** Firstmate's
design principle, 24 Sep 2026, established by evidence rather than argued: a survey of the desk's ten structured
calls found six failing visibly with a card for Ben and three failing silently - the router, the call reader and
the Scheduling specialist - with Scoping an honest unknown needing a door drive. The cause of the asymmetry is
that regulated work and money are RE-READ IN CODE as deterministic belts, so they keep their card whatever the
model returns, while complaint, refund, trust doubt, callback and date change exist only in the model's own
fields. So the belts built for R2 are the reason money survives a failed reading, and the tier-one cases have no
belt: a complaint whose value falls outside the list is answered as an ordinary enquiry, with no fixed line, no
stop, no card, and nobody told. Every future item leaning on a model-chosen value is asked two questions: what
reads this in code, and what happens when the answer is not in the list.
**213. A stop does not bar an invoice or its reminders.** His choice, 24 Sep 2026: "Yes - invoices are owed
regardless" and "Yes, same reasoning" for the three payment reminders, settling the pull between answer 196's
stop-silences-everything-the-desk-sends and an invoice for work already done. The reasoning put to him and
accepted: an opt-out covers marketing and desk conversation; an invoice for completed work is a contractual
matter rather than a message we chose to send, and withholding it would leave the business unable to bill someone
who only wanted the sales messages to stop. A reminder about money owed is the same kind of message as the invoice
itself. Everything else the desk sends stays silenced, unchanged. Scope: the invoice and its three reminders only -
this is not a general carve-out, and any other email claiming to be contractual comes back to him.
**214. The two cases answer 213 left open.** His choices, 24 Sep 2026.
(a) "Keep them passing": booking confirmations and visit-moved emails continue to pass a plain STOP, as the dated
8 Sep decision already had them, on the same reasoning as 213 - someone with a job booked needs to know the visit
moved, and barring it leaves a customer waiting in for an appointment that is not coming.
(b) "Invoice yes, reminders no": a do-not-contact, the stronger flag, no longer bars the invoice itself, so the
business can bill for work done - but its three reminders stay barred, and an unpaid invoice on a do-not-contact
goes to Ben's list instead. The bill is necessary; the chasing is a choice. This is the one place where the two
flags differ in effect: under a plain STOP all three reminders go (answer 213), under do-not-contact none does.
Everything else the desk sends stays silenced under both. The scope discipline of 213 still governs: no further
message type joins this list by analogy, and a receipt, warranty notice or safety recall comes back to him.
**215. A failed read that still answers correctly gets a page, not a card.** His choice, 24 Sep 2026: "No card -
the page is enough", settling the apparent pull between answer 164 and answer 170 on one exact moment: a price
asked before any quote exists, on the fallback route where the desk could not read the message properly. The
customer gets the correct reply - the price comes with the quote, no figure, no timing - and no card is raised.
Answer 170's page still fires, so the failure is not invisible; what it does not do is put an item on Ben's list
for a conversation that needs nothing from him. His reasoning as put to him and accepted: that is exactly how the
Needs-you list filled with cards carrying false reasons. Answer 164's no-flag rule therefore governs the content,
and answer 170's page governs the failure, with no overlap. Not settled and deliberately left: whether a card
should be raised when the fallback reply is WRONG rather than merely produced blind - there is no way to judge
that today, and it comes back to him if one is built.
**216. Ben marks a money card to keep it.** His choice, 24 Sep 2026: "Give Ben a 'keep this' action", settling his
20 Sep rule that the desk may clear a money card unless Ben has written on it. The investigation found that
protection had never existed: the guard tests for a note starting "human:", HeldItem notes are written only by the
desk's own reasons, and no board route, ask-agent action or client call writes one - so it could never fire and a
live quote line cleared every matching card, including one Ben had engaged with. Chosen over never auto-clearing
(which is how his list filled with stale cards) and over dropping the exception (which would take a card out from
under him mid-thought). So: a deliberate mark on the card. The desk clears money cards as now, except any card Ben
has marked, which stays until he deals with it. It is an explicit act rather than an inference from a tap, an open
or a draft, none of which the desk records anyway. SUPERSEDED by answer 238: money is no longer a reason to hold.

> PROVENANCE NOTE for answers 217 to 225, reconciled 25 Sep 2026. All nine came from the captain
> DIRECTLY IN THE BUILD HOME'S PANE on 24 and 25 Sep, each time by selecting from options the build
> supervisor had written. So the DECISION is his and the WORDS ARE NOT: they are his choice of
> someone else's phrasing. Several were originally recorded as "his words", which was wrong and is
> corrected here. The numbers were assigned by the build supervisor without authority; numbering and
> this file belong to firstmate. Mechanism agreed going forward: the build records his exact
> selection with a local reference such as "captain's choice, 25 Sep, the confirming ask" and never a
> number, because a local reference cannot be mistaken for his authority the way a number can.
**217. Who may sign an unclassified knowledge row.** His choice, 24 Sep 2026: any admin may classify and sign an
unclassified row, EXCEPT where its content touches a topic reserved to him - money, asbestos, complaints, trust.
Chosen over "any admin, no exceptions" and over keeping it Ben's until classified. Agrees with firstmate's earlier
ruling on answer 207, which is why it was briefly mistaken for firstmate's own. The mechanism is SUPERSEDED by answer 226.
**218. The post-call "as discussed" message.** His choice, 24 Sep 2026: SKIP it when the desk has already replied to
something newer than the call. Chosen over sending the substance reworded, which was the recommendation, and over
holding it for Ben.
**219. Clarifying 218.** His choice, 24 Sep 2026: ANY reply counts, Ben's included, not only the desk's own. Sought
the same day because a lane found 218's literal wording ambiguous.
**220. An address already known.** His choice, 25 Sep 2026: CARRY it forward but NEVER SAY IT BACK. Chosen over using
it freely and over asking afresh on each job.
**221. A refusal given on a call.** His choice, 25 Sep 2026: it silences THAT CONVERSATION ONLY. Chosen over every
later conversation and over treating it as a full opt-out. Needed no build; it is as the code already had it.
**222. Keep-an-eye.** His choice, 25 Sep 2026: BADGE EVERY JOB, but TELL BEN ONCE EVER per customer. Chosen over
once-per-customer including the badge, and over per-conversation as it had shipped. He was told before choosing
that this also decides, for the first time, that a customer's record may hold a memory of what WE did. SUPERSEDED by answer 251.
**223. Two outcome rows fitting one answered call.** His choice, 25 Sep 2026: THE MORE SPECIFIC OUTCOME WINS. Chosen
over keeping the listed order, and over dictating a row-by-row precedence, which he declined. SCOPE CAUTION, on the
build supervisor's own disclosure: he ruled on two pairs named in the option text - "everything given" over "media
never came up", and "we asked for photos" over "we promised a callback". The brief then stated the principle
generally, which reached a THIRD pair he never ruled on; the lane's review caught it and it was pulled back to his
two, with the exemption recorded in the PR. So the principle is his, the scope is not entirely.
**224. Completing 220.** His choice, 25 Sep 2026: the desk CONFIRMS the address without saying it, rather than asking
afresh.
**225. The wording of that confirming ask.** His choice, 25 Sep 2026: "Is this job at the same address as last time?"
Chosen from three candidate lines drafted for him, each shown with a worked example.
**226. The page's own table decides who signs a knowledge row.** His choice, 25 Sep 2026, replacing the
unbuildable half of answer 217: "Use your own table on the page." A row whose topic appears on the page's
knowledge table follows that table's signs column. A row whose topic is on NO line of it needs Ben once - and that
topic then JOINS the table, so each new subject is decided once rather than guessed at forever. Chosen over adding
a topic field to every row (faithful to 217 but new machinery, and a wrong topic still signs a reserved row) and
over dropping the exception (which would let something about money or asbestos reach a customer unseen).
Answer 217's substance survives - any admin signs an ordinary row, reserved subjects stay Ben's - but the mechanism
is his own table rather than a judgement about content, and nothing reads a row's words to guess its topic.
FIRSTMATE'S FAULT, recorded: the option he chose at 217 was drafted without checking that the mechanism it
depended on existed. The build supervisor found it, built nothing, and put 217 on the page with a sentence saying
the code did not yet do it, rather than bodging either one.

## Batch 20, answered 26 Sep in chat

**227. What a plain STOP bars.** His choice, 26 Sep 2026: A STOP BARS MARKETING, AND AN INVOICE FOR WORK THE
CUSTOMER CONTRACTED STILL GOES. Chosen over a stop barring everything including the invoice (safest against a
complaint, but leaves an unpaid invoice unchaseable on that channel) and over disabling that admin send route on
both channels until he decided. The option he chose carried one constraint in its own text and it is part of the
ruling: **after a stop, the invoice goes on ONE channel, never both.**
What this settles, and it settles two items with one answer: the live invoice route's phone leg is currently
REFUSING something it should send, so that refusal is the defect rather than the email leg's silence being the
whole story - but the email leg asking nothing at all is what makes the pair send twice, which his constraint
forbids. The fix sits in the live invoice path, needs no comms-v2 table and no production access decision.
Recorded honestly: the exposure was that a customer who said stop was refused the WhatsApp copy of their invoice
and emailed the identical invoice in the same request. Reachable only by a deliberate admin send, with no
unattended loop on that path.

**228. [Customer name removed]'s "paid to date" block.** His choice, 26 Sep 2026: THE LABEL IS WRONG AND THE FIGURE STANDS -
keep 10,334, which is the true sum of her four payments and reconciles exactly, and reword the block to say what
that figure actually covers rather than "up to 15 Aug". Chosen over restoring his own sketch's 7,073 (which
reconciles to nothing anybody could find) and over showing both figures side by side. The build was explicitly
told not to adopt the reconciling figure merely because it reconciles, because his sketch was evidence about what
he expected the block to MEAN.

**229. Disclosing the automatic 5 per cent reissue.** His choice, 26 Sep 2026: PUBLISH IT AS WRITTEN. The rewritten
privacy notice states that a lapsed quote is reissued automatically at five per cent above the first price with nobody
looking. The behaviour is ALREADY LIVE; only the disclosure is new. Chosen over rewording it first, over removing the
sentence and making the uplift require someone's approval, and over removing the sentence while keeping the automatic
uplift. He was told the reasoning behind the recommendation: an undisclosed automatic price rise is far harder to defend
to a querying customer than a disclosed one, and the cost is that it reads baldly in a legal document. So the automatic
uplift stays automatic AND is now stated publicly.

**230. When the 15 pound reschedule fee starts collecting.** His choice, 26 Sep 2026: START COLLECTING WITH THE DEPLOY.
Answer 136 already set the fee - free to move up to 24 hours before, 15 pounds inside - but main charges nothing today,
so the deploy carrying its wording is also the moment it begins taking money. Chosen over shipping the words now and
starting the charge later, and over holding the fee text out of this deploy entirely. His reasoning as put to him and
accepted: the terms and the charge reach the customer at the same moment, which is the cleanest position to defend.

**231. The deployment check on the merge to main.** His choice, 26 Sep 2026: WAIVE IT FOR THIS MERGE. Chosen over waiving it
standingly for anything to main, and over fixing the account first. So the waiver stays per-merge for anything reaching
customers, and his standing branch-only waiver is unchanged. The check fails on commit authorship from an account-level
cause, never builds, and says nothing about the code; everything testing the code passes.

**232. Disclosing the reissue surcharges.** His choice, 26 Sep 2026: PUBLISH THE NOTICE AS-IS, with only the five per cent
disclosed. Chosen over adding the steeper path, over holding the notice out of the merge, and over removing the compounding
path so the notice would be true as written.
He was told the consequence in these words before choosing: the notice reads as full disclosure while the steepest path
stays unmentioned. So this is a knowing choice rather than an oversight, and the record says so.
WHAT REMAINS TRUE AND UNDISCLOSED, recorded here so it is never a surprise: three paths re-price a lapsed quote. An admin
renewal is free. The assistant's reissue is the original total times 1.05, rounded up to the pound, and is what the notice
describes. And a PUBLIC route with no staff involvement lets a CUSTOMER refresh their own lapsed quote, compounding five per
cent each time up to three refreshes - the file's own comment names the result as 15.76 per cent above the first price.
Filed separately as its own question rather than left in a report.

**233. Foreign phone numbers must WORK, not be turned away.** His words, 27 Sep 2026, asked what the best fix was: "whats the
best fix to allow all number and not just uk?". So the requirement is that a non-UK number can be received, stored, threaded
and replied to. A guard that merely refuses what it cannot understand satisfies the safety problem and FAILS this answer;
firstmate nearly briefed exactly that and caught it only when placing his words beside the instruction.
One canonical international form, produced by a real parser with the UK as the DEFAULT assumption only, is the accepted shape.
Refusal is reserved for input that genuinely cannot be resolved, and a number the input did not mean must never be invented.

**234. At least one customer in the records has a non-UK number.** His answer, 27 Sep 2026, to the one question no worker could
answer. This is why the misdelivery defect is not merely theoretical: the population it can act on exists. It does not by
itself prove a message reached a stranger - that needs the counts-only exposure query - but it removes "it cannot have
happened here" as an explanation.

**235. [Customer name removed]'s page: publish it, and the 323 papering credit follows the strip-and-plaster lines.** His two answers, 27 Sep
2026. The credit is shown against the preparation work and the paint line stands at its own price. Publishing includes
waiving the deployment check again for this merge - HIS EXPLICIT WORD FOR THIS PR, not an extension of answer 231, which was
recorded per-merge for exactly this reason.
Firstmate's own sequencing call, stated to him: make the 323 change first and publish ONCE, rather than publish now and move
a credit under a customer who has already read her figures.

**236. The foreign-number fix ships.** His word, 27 Sep 2026, on the change that replaces the hand-rolled country guessing with a real
parser: PUBLISH IT, with the deployment check waived for that one merge. So the accepted behaviour is now shipped behaviour: a foreign
number in international form works, a bare local form with no country context is refused rather than guessed, and no number the input
did not mean is ever manufactured. Eight of its tests fail against the old rule and are the proofs, one per worked case.
The waiver is again PER-MERGE. His standing branch-only waiver is unchanged and nothing customer-facing inherits it.

**237. The published privacy notice is reworded to match what the code does - the code is NOT narrowed.** His choice, 27 Sep 2026, after
sixteen hours held. The notice said we keep the address of a job we have done for you; the code carries the full postcode from ANY earlier
conversation at any stage, including a quote never accepted and an enquiry that went nowhere. His wording: "the address you gave us for an
earlier job or enquiry".
Chosen over restricting the carry to booked or done work. His reasoning as put to him and accepted: remembering somebody who enquired and
came back is the useful part, and narrowing working code to fit a badly written sentence is the wrong repair.
WHAT THIS SETTLES BEYOND THE SENTENCE: where a public document and working code disagree, the default repair is to make the document true,
not to cut the behaviour down - unless the behaviour itself is the thing he did not want.

**238. What may be held for Ben - a deliberate narrowing.** His words, 27 Sep 2026, after seeing that 31 replies were
held with the oldest twelve days old: "there is nothing other than a few mah=jor things which should be held for ben in
comms - complaints, refunds, anger sentiment, stress sentiment".
So the hold list is FOUR THINGS: a complaint, a refund request, anger, and stress. Everything else the desk answers.
The principle behind it, as firstmate reads it: hold only where a human's judgement and TONE are the thing needed, never
because the desk lacks an answer.
MEASURED AGAINST THE LIVE QUEUE the same day: of 31 held items only 2 are complaints or refunds. The other 29 are not one
thing and must not be treated as one - 14 are questions the desk should answer (8 money, 2 callback requests, 2 that
stopped converging, 2 with no approved words), 3 should be DROPPED rather than held (2 sales approaches, one asking what
we know about the moon), 10 are BUGS OR WAITS wearing a hold's clothes (8 where Ben's own call transcript never arrived,
1 composer that wrote an empty reply, 1 router that could not read the turn), and 2 need a human but are not complaints.
WHAT THIS ANSWER DEPENDS ON, recorded because it is the condition rather than a caveat: the desk can only answer instead
of holding if it has approved words to answer FROM. This ruling and the knowledge-base work are two halves of one change,
and narrowing the holds without filling the knowledge base would make the desk guess at business claims instead of
asking - which is worse than a queue.
Revised 26 Nov 2026 (founder): a complaint about work done is no longer held for Ben. It goes to the handyman who did
the job, who is told and deals with it, and Ben is told on a card that holds nothing; the desk replies warmly that the
handyman who did the job has it and will be in touch, promising no time, refund, redo or price. With no handyman on a
job of hers, or a complaint about us such as slow replies, it is held for Ben as before. Holding for anger and stress is SUPERSEDED by answer 283.

**239. A quote priced on a misread address: honour the figure we gave.** His choice, 27 Sep 2026, on quote [quote reference removed], which was
priced reading the address as OFFICE and where the customer has since given [postcode removed]. Chosen over reissuing at the corrected
price and over Ben ringing them. So WE ABSORB THE DIFFERENCE and the customer keeps the number they already hold.
The principle to carry: a figure we put in a customer's hands is ours to stand behind even when our own reading caused it.

**240. Gas and regulated enquiries: answer them AND let Ben see them.** His choice, 27 Sep 2026, on a boiler enquiry. The desk
gives the fixed gas line as it already does - so the customer is answered rather than left waiting - and Ben is also shown it,
because there may be non-gas work attached that is worth having.
NOTE THE PRECISE SHAPE, because it is not a fifth hold: the customer IS answered, so this is a NOTIFICATION to Ben, not a hold
for Ben. Answer 238's four hold categories are unchanged.

**241. A reply that arrives late acknowledges the wait.** His choice, 27 Sep 2026, on the twelve customers held up to twelve
days. Chosen over answering the question with no reference to the delay, and over previewing the first two before release.
His reasoning as put to him and accepted: a cheerful "thanks for getting in touch" arriving twelve days after somebody asked a
price reads badly and invites the complaint it was meant to avoid.

**242. Unfollowed phone enquiries are Ben ringing them back himself.** His answer, 27 Sep 2026, to firstmate's finding that 12
of 31 new phone enquiries in the last fortnight had no recorded follow-up. So the system is behaving as intended for calls and
the finding is closed rather than becoming work. Recorded so it is not re-raised: an absence of automatic follow-up on a CALL is
by design, and only a WhatsApp or SMS enquiry with no reply is a fault. SUPERSEDED in part by answer 255: the automatic message after a call stands.

**243. Adding work after a quote is sent: a revised quote REPLACES it, when Ben sends the revision.** His choice, 28 Sep 2026.
Chosen over a second quote beside the first, and over Ben editing in place. The old link stays payable until the new one goes,
so the customer is never left without a quote, and the revised quote's price lock starts at their next open under answer 142.
Rejected for a stated reason: a second quote would mean two deposits, and a job file holds one quote today.
Revised 24 Nov 2026 (founder): where the price that stands is Handy's own (approved by the system under customer picks
and not yet accepted) and a message is read as a possible change to the work, the desk re-prices it itself at once: the
same charge keeps the quote open with its price lock, a different one replaces it and the updated quote is sent. Ben
sends the revision only where a handyman or Ben approved the quote, the customer's own words ask outright for a change
to the quoted work, or the re-price fails; his card then says the quote is frozen with a customer waiting to book.

**244. A revised quote DOES get a fresh reissue.** His choice, 28 Sep 2026, clarifying answer 153's "one time". So asking for
more work does not cost a customer their free reissue, and he accepted the consequence as put to him: a revision can be used
to reset the limit.

**245. "Reprice" means A CHANGE OF SCOPE ONLY, and Ben prices it.** His choice, 28 Sep 2026. "Three doors, not two" goes to Ben
as a revision under answer 243; THE DESK NEVER NAMES A FIGURE. Chosen over discounts and haggling (which stay his) and over the
desk pricing from the catalog - the last would have overturned answers 35 and 186 and cross-cutting 6, and firstmate argued
against it. Haggling is SUPERSEDED by answer 277: the desk handles it without Ben.
Revised 24 Nov 2026 (founder): in the cases the note under answer 243 names, a change of scope is priced by the quote
drafter through the price writer, not by Ben. The desk still never names a figure that is not on the customer's quote.

**246. The desk may send an UNPAID INVOICE BALANCE link, not only the deposit link.** His choice, 28 Sep 2026. The deposit link
already works; this adds the invoice balance, which the desk can currently see as a figure with no link.
THE DERIVED RULE, to be built unless he says otherwise: show again the link of an invoice A PERSON HAS ALREADY SENT (sent or
overdue, balance above zero), only to the customer bound under answer 126, and only from a record read on the same run. The
desk never mints a payment for an amount no quote or invoice carries - that design was refused outright because it would bring
a live key to a lane and would have no figure it could cite under answer 35.
NOTE FOR THE PAGE: the source-of-truth page's Service row says nothing about the desk sending an invoice link, so this needs a
line added there, the same way the typing indicator did on 27 Sep.


## Batch 21, answered 28 Sep in chat

**247. A fixed line never freezes the conversation.** His words, 28 Sep 2026, asked "Will fixed replies work?": "this cannot
stop the agent dead as this was an issue which stalled our agent if handover was to ben". Then "yes agreed" to firstmate's
proposal: Ben's fixed line goes out, ONLY THAT ONE ITEM waits for Ben, and the desk keeps handling everything else in the
conversation (questions, the quote, booking, dates). Ben's reply releases only the item he answered, not every open item.
The desk goes fully silent only when the customer asked us to stop, when Ben has taken the customer over (person in control),
or when the enquiry is gas or other regulated work and nothing else (answer 179's stop). The customer is never told "we'll
come back to you" (the 18 Sep ruling). This replaces the page's tier-one "one fixed line, then Ben only" and supersedes
decision D1 of the 28 Sep spec audit; Ben's signed lines themselves are sent as written (answer 205).

**248. What a held item owes: chase Ben after 2 hours, then the captain after 4.** His words, 28 Sep 2026: "chase Ben after
2 hours then me after 4". Answers Q1 of the 28 Sep spec audit (asked 27 Sep as `hsa-nothing-is-impatient`). The on-expiry
action is always a person, never a message to the customer (answer 177). Not yet settled: whether "4" counts from the item
or from Ben's chase, and whether the clock runs only in working hours.
Revised 24 Nov 2026 (founder): holds removed by the customer-picks model (the no-handyman hold) and enquiries closed
by rule are not chased, because nothing is held.

**249. A knowledge row on a topic the table does not name waits for Ben's approval.** His choice, 28 Sep 2026: "Only after Ben
OKs it", chosen over any admin approving it. The desk cannot use such a row until Ben approves it once; its topic then joins
the table and follows that line's sign-off. Settles decision D2 of the 28 Sep spec audit in favour of answers 207 and 226
over the page's "his until an admin classifies it". Today an unclassified reviewed row is sendable; that changes.

**250. Call first: every new enquiry is offered a call, bridged to Ben.** His words, 28 Sep 2026, unedited: "Thinking to our
typiczl wokring workflow we need to make a chnage. Any new icoming traffic from sms, webform, whatsapp we need to offer them a
call first - if they accept we need a call automation to call ben then connect the call to them. this plugs the whole of ben
not acting on the handover alert. We need to think about if they dont answer, if they want to just procedd with pictures and
images ect for us to desing this flow correctly. We recogise that the call is really what pushed conversions and not including
it will not help us. And then quotes of certain threshold the quote messahging can include a message fo us happy to call to og
through it over the phone and answer any questions"
STATUS: the direction is his ruling; the flow's details are being designed with him by interview, 28 Sep, and are recorded
below as they are answered. It changes the page's quote-first opening (answer 147's "initially pushing for a quote").
- 250 detail, 28 Sep: the call is offered AFTER the customer has described the job, not in the first reply. Chosen over the
  very first reply, and over offering call and photos equally in the first reply.
- 250 detail, 28 Sep: on a yes, offer the call NOW first; if now does not suit, the customer picks a time and the system rings
  Ben then. Chosen over always now, and over always picking a slot.
- 250 detail, 28 Sep: if Ben does not pick up the bridge call, retry ONCE after 5 MINUTES; if he misses again, message the
  customer that Ben is on a job and LET THEM PICK A TIME for the call back. Chosen over retrying at 2 minutes, two retries,
  trying the captain next, or switching to photos; and over promising "within the hour" or "shortly".
- 250 detail, 28 Sep: if Ben answers but the CUSTOMER does not, Ben hears no answer and the call ends; the customer gets
  "sorry we missed you, when suits for a call? or send photos here" (pick a time). Chosen over retrying the customer and over
  Ben leaving voicemail.
- 250 detail, 28 Sep: a customer who declines the call and prefers photos is scoped from photos as today, and the call is NEVER
  offered again in that job unless they ask. Chosen over offering again at the quote or when stuck.
- 250 detail, 28 Sep: a customer who does not answer the offer at all gets ONE gentle nudge (call or photos), then nothing
  more. Chosen over doing nothing and over putting a call on Ben's list.
- 250 detail, 28 Sep: "now" is offered only in Ben's call hours, MONDAY TO FRIDAY 8AM TO 6PM; outside them the customer picks a
  time or sends photos. Chosen over always now and always a slot.
- 250 detail, 28 Sep: "pick a time" shows the NEXT 3 FREE SLOTS in call hours; a slot is free unless a customer call is
  already booked in it (no calendar, nothing for Ben to maintain). Chosen over half-days, any 30-minute slot, Google Calendar
  and busy blocks in Handy Desk.
- 250 detail, 28 Sep: bridged calls are RECORDED AND TRANSCRIBED, and the transcript feeds the conversation.
- 250 detail, 28 Sep: the customer sees the BUSINESS NUMBER, not Ben's mobile. SUPERSEDED for the first release by `docs/handover/PRD.md` requirement 6 and TECHNICAL-DECISIONS.md decision 11: the bridge rings Ben and dials the customer from the pool number (WORK-PACKAGES.md WP2).
- 250 detail, 28 Sep: Ben hears a SHORT WHISPER (name, job, area) and is then CONNECTED AUTOMATICALLY, no key press. SUPERSEDED for the first release by `docs/handover/PRD.md` requirement 6 and TECHNICAL-DECISIONS.md decision 11: the whisper ends in a one-key accept (press 1 to connect).
- 250 detail, 28 Sep, his words for the after-call follow-up: "Follow up from the call but this can be multiple scenarios: Send
  images and videos for us to take a look, Book a visit to come out and quote (charged), Send an email for them to reply to
  with images/videos/information". The AI PICKS the scenario from the call and BEN CAN OVERRIDE it; the message WAITS 5
  MINUTES for Ben and then sends automatically. Chosen over Ben tapping it, the AI alone, and sending at once. The 5-minute wait is SUPERSEDED for the first release by `docs/handover/PRD.md` requirement 7 and WORK-PACKAGES.md WP2's done-when: the template is sent within two minutes of `call.ended`.
- 250 detail, 28 Sep: the paid-visit follow-up lets the customer BOOK AND PAY ONLINE; the fee is £50, DEDUCTIBLE from the job
  if they go ahead. Chosen over paying on the day and Ben arranging it, and over £75.
- 250 detail, 28 Sep: the email follow-up is an EMAIL THEY REPLY TO from our address; the reply joins the same conversation.
  Firstmate's note: live email out is dry-run under answer 55 and the inbound email table is absent in production, so this
  scenario needs both switched on.
- 250 detail, 28 Sep: quotes of £300 OR MORE carry "happy to call to go through it over the phone and answer any questions";
  a yes runs the SAME BRIDGE FLOW (now in hours, or one of 3 slots). Chosen over £500, £1,000, every quote, and slot-only.
- 250 detail, 28 Sep: the call-first offer goes to NEW JOB enquiries only, returning customers' new jobs included; not to
  questions about an existing job or booking. Chosen over new customers only and every new conversation.
- 250 detail, 28 Sep: a WEB-FORM lead gets the offer by WHATSAPP, ELSE SMS, and carries on there. Chosen over the thank-you
  page and both.
- 250 detail, 28 Sep: new job enquiries by EMAIL are offered the call too, by email, when we have a phone number.
Revised 24 Nov 2026 (founder): a call time the desk cannot book is answered with the nearest free times from Ben's
diary; Ben is asked only when there is no free time.
Revised 24 Nov 2026 (founder): the office hears no whisper and presses no key. Its answering is the acceptance, and
who is calling is told by a push alert as its phone starts ringing. This replaces the whisper detail above and the
one-key accept of PRD requirement 6 and TECHNICAL-DECISIONS.md decision 11 for the office. A handyman's inbound leg
keeps its press of 1, because his mobile's voicemail would otherwise take the call.
Revised 24 Nov 2026 (founder): bridged calls stay recorded and transcribed, and no recording notice is spoken to
anyone before a call is joined. This replaces the recorded-call notice of PRD requirement 6 and TECHNICAL-DECISIONS.md
decision 11.
Revised 24 Nov 2026 (founder): a customer's call to the handyman on her job rings him and nobody after him. If he
does not take it, or is on another call, there is no bounce to the office and no card for Ben: she gets the
missed-call text, he is told she rang, and the office gets a push alert only.
Revised 24 Nov 2026 (founder): a customer who rings within 10 minutes of the office ringing her rings the office
first, whoever holds her job.
Revised 24 Nov 2026 (founder): no second call is put through to an office already on a call. The caller is told the
line is busy, Ben has one call-back card, and the office gets a push alert. A ring with no reported end stops counting
as busy after 3 minutes, and a connected call after 1 hour.
Revised 24 Nov 2026 (founder): a call counts as connected, and closes its call cards, only once it has lasted 20
seconds of talk.

**251. Keep-an-eye is a badge only.** His choices, 28 Sep 2026: asked what Ben should do with a keep-an-eye job he first chose
"Step in himself", then "Ring + review"; once big quotes carried the call offer (answer 250) he chose "No, badge only now" and
then "Badge only, no notification". So a qualifying job (£500+, complex, business customer) gets a badge on Ben's desk and
NO notification, ever. Supersedes decision D3 of the 28 Sep spec audit and answer 222's "tell Ben once ever per customer".

**252. Callbacks and date changes are the AI's, not Ben's to-do.** His choice, 28 Sep 2026, "AI handles both": a request for a
call runs answer 250's bridge (now in hours, or 3 slots); a request to move a booked date is handled by the AI with the booking
picker link, the £15 reschedule fee applying inside 24 hours (answers 136, 230), and the contractor told of the new date
automatically ("Picker + fee + tell contractor"). Chosen over a to-do for Ben on either. Settles the callback and date-change
part of decision D4; changes the page's "a change to a booked date" hold and answer 156's handling.
Revised 24 Nov 2026 (founder): a call time the desk cannot book is answered with the nearest free times from Ben's
diary; Ben is asked only when there is no free time.

**253. A change of details: confirm, then update.** His choice, 28 Sep 2026: the AI reads the new address, phone or email
back to the customer and, on a yes, updates the record itself. Chosen over proposing it for Ben's approval (built today,
answer 138) and over updating with a badge for Ben. Settles the change-of-details part of decision D4. The customer's own new
details are read back to them; answer 220's "never say it back" is about an address already on file.

**254. Gas and regulated work are answered, never a stop.** His choices, 28 Sep 2026. Beside other work: "Fixed line, carry
on, notify Ben" - Ben's fixed line goes out, the AI quotes the other work, and Ben gets a notification in case he wants to
refer someone. Gas or other regulated work ALONE (asbestos, a new electrical circuit): "Fixed line, keep answering" - the fixed
line, then the AI keeps answering the customer's other questions. Chosen over stopping after the line and over referring an
engineer. Settles decision D5 and LIFTS answer 179's whole-conversation stop for regulated-only enquiries; it also changes
answer 247's list of full silences, which now leaves only a customer's stop and a person in control.

**255. After any call Ben answers live, the AI follows up.** His choices, 28 Sep 2026, on a customer ringing the business
number and Ben answering (asked "is this a general call?", told yes, any such call, transcribed). A NEW JOB call: "Same as
bridged calls" - the AI picks photos and videos, a paid visit, or an email to reply to (answer 250), holds it 5 minutes for
Ben to override, then sends it (this and the next 5-minute wait are SUPERSEDED for the first release by `docs/handover/PRD.md` requirement 7 and WORK-PACKAGES.md WP2's done-when: within two minutes of `call.ended`). ANY OTHER call (an existing customer about their job or booking, a complaint): "AI follow-up
if needed" - the AI sends what the call calls for, with the same 5-minute override; sales and suppliers get nothing. Settles
decision D6: answer 242 closes only the "unfollowed phone enquiry is a fault" finding, and the automatic post-call message
stands.
Revised 24 Nov 2026 (founder): low confidence alone raises no card for Ben; a complaint, safety or legal matter left
on a voicemail still does. No answer in this record says a low-confidence call goes to Ben (the build raised that card
itself), so this note sits under the nearest answer on calls.
- 248 detail, 28 Sep: the captain's 4 hours count FROM WHEN THE ITEM CAME IN (Ben at +2h, the captain at +4h), and the clock
  runs in CALL HOURS ONLY, Monday to Friday 8am to 6pm (answer 250's hours). Chosen over counting from Ben's chase, around the
  clock, and 7 days 8am-8pm.

**256. Emergencies: bridge a call to Ben straight away, at any hour.** His choices, 28 Sep 2026. The AI spots an emergency and
offers an immediate bridged call with Ben (answer 250's bridge), with quick safety advice (e.g. turn off the stopcock) - chosen
over a notification, a badge, or nothing. It rings Ben AT ANY HOUR, outside call hours included; if he misses, one retry
after 5 minutes, then the customer is told and given safety advice - chosen over next-morning slots and a 10pm cut-off.
EMERGENCIES are all four offered: water leak or flooding; cannot secure the home (broken front door, lock or window); electrical
danger (sparking, burning smell, exposed wires, with "call an electrician" advice); no water or the only toilet out of use.
Settles the Lettie comparison's emergency call (hsa-lettie-emergency-alert); an exception to answer 65's no per-message
alerts, by his choice. The offered call is SUPERSEDED by answer 279: the customer is asked to call us now, and the conversation carries on.
The list is NARROWED by answer 283 to danger now: cannot secure the home, no water and the only toilet out of use are urgent work.

**257. No day-of-job questions while scoping.** His words, 3 Oct 2026, after a live customer was asked whether
someone would be in on the day: "this isnt the type of question needed to be asked during the scoping stage as its as
if the quote has been accepted and we are not at that stage yet". Before a quote is accepted, the desk asks only what
is needed to price the job. Access, attendance, parking, keys, who will be in, and similar day-of-job questions wait
until the quote is accepted and the job is being booked.

**258. The call offer comes once the customer has described the job(s), judged carefully.** His words, 3 Oct 2026:
"When to offer a call needs to be when the user has described the job(s) - but we need to be careful when we gauge this
is." Clarifies answer 250's "after the job is described": the offer does not wait for Scoping to have nothing left to
ask (that never happens live, so the offer never fired). It fires once the customer has said what work they want,
every job they have listed, and is not still listing more; not in the first reply, not while they are mid-description.
Remaining details are for the call, or later scoping, not a reason to withhold the offer. When the offer fires is SUPERSEDED by answer 289.

**259. The call is the human touch point, so a customer who has already rung is not offered it.** His words, 3 Oct
2026: "Callers who have rang first do not need the call as its simply for the human touch point and not necessarily to
ask scoping questions. We essentially use it to warm incoming leads who haven't spoke to a human yet as we have found the
human touch point to be paramount." The offer is for leads who have not spoken to a person yet; it is not a scoping
tool. Keeps the existing exclusion of a party who rang first. The human-touch purpose is SUPERSEDED by answer 289.

**260. Morning briefing for Ben: both a message and the Handy Desk.** His words, 3 Oct 2026: "Morning brief should be
both". A short 8am message with the headline numbers and a link that opens a "Today" panel on the Handy Desk listing
overnight conversations: answered, held for Ben and why, quoted and waiting. From the Meta Business Agent comparison.

**261. The assigned handyman owns the quote, within guardrails (supersedes 186 for the new system).** Captain, 5 Oct
2026, accepting the Handyman OS plan's recommendation for V1: the assigned handyman approves or edits the AI's draft
quote; he changes the inputs (time by up to ±25% of the AI's estimate, materials and quantities from the price list, lines) and the pricing engine sets the price, never a typed price; Ben prices only the
exceptions outside the guardrails.

Revised 24 Nov 2026 (founder): when a handyman puts his own price on a job he may also add a part that is not on
the price list, with his own estimate of what it costs, and mark an item as the customer's to supply. The part is
shown to the customer as an estimate; he buys it and is repaid at cost by his receipt, and anything above what
the quote allowed is put to the customer before the work continues. Nobody types a customer price: that still holds.

Revised 30 Nov 2026 (captain): under customer picks, Handy's own price goes to the customer with no person checking it first. The system approves it as `agent:picks`, and approval mode does not hold it. The captain chose no check over checking unsure scopes or prices above £300 first.

Revised 4 Dec 2026 (founder): on a quote Ben makes by hand on the desk he may type a price on a job, as long as the job still makes a profit. The pricing engine refuses a lower one. When the customer then changes the work, the price he typed stays on each job the change did not touch, and Handy prices the rest. A handyman still types no customer price.

**262. The assigned handyman may message the customer through the business number (supersedes 101 for the new
system).** Captain, 5 Oct 2026: free messages through the business number, recorded on the job, with the desk's full
safety checks applied to them; quick preset replies stay.

**263. The assigned handyman sees his own job's price (supersedes 103 for the new system).** Captain, 5 Oct 2026: the
per-job price is visible to the assignee; no totals or ledger (answers 102 and 104 unchanged).

**264. Emojis, a call only on request, the postcode last, and "any questions" after the quote (supersedes the
automatic call offer of answers 143, 192, 250, 258 and 259).** Captain, 23 Oct 2026, on the local chat bench: "emojis
are ok in correct placements but only a wave or smile or laughing if needed , call offer only on request, as for a
postcode post scoping completed before we can quote if not mentioned in the chat above. Ben can say any question,
happy to answer, Tone is perfect." Emojis: only a wave, a smile or a laugh, where natural such as a greeting, at most one
a reply, none in a serious message (a complaint, an emergency, a stop). The desk offers or arranges a call only when the
customer asks for one: no call offer on the first reply to an enquiry, with the quote, or anywhere else unprompted; the
emergency bridged call is unchanged. The postcode is asked once scoping is otherwise done and before the quote is
drafted, only when it has not already been given in the conversation; no quote is drafted without it. After the quote
link, Ben adds a line in the spirit of "Any questions, happy to answer." The tone ("Lovely", "Cheers", "No worries") stands. The call clause ("call offer only on request") is SUPERSEDED by answer 266: call first.

**265. Details for mixed odd jobs, and a narrated video where it suits (the call offer is unchanged).** Captain, 23 Oct
2026, on the local chat bench: "For mixed odd jobs wes till need details if possible. We do push for videos and photos
(prefer narated videos) Videos help more but it depends on the job and if a video or picture would be better suited."
Each job on a list of mixed odd jobs is scoped for its details; a list is never complete on its jobs and who supplies
the materials alone. Once the job is described, Ben asks once for media, with a reason: a short narrated video ("a quick
video talking me through it is best") where a video suits the job (a leak, a door that sticks, a room to paint, several
jobs in one room), a photo where a still is enough (the wall a TV goes on, a fitting to match). If the customer
hesitates or says no, Ben does not insist and carries on (answer 3 stands).

**266. Call first: the call is offered again, as the PRD has it (supersedes the call clause of answer 264).** Captain,
23 Oct 2026, on the golden-conversation review, choosing "(c) Keep call-first as the PRD has it", then confirming: "Offer a
call first". Answers 250, 258 and 259 stand again for the call offer: a new job enquiry is offered a call once the customer
has described every job they want done and is not still listing more, never in the first reply, and not to a customer who
has already rung or prefers text; a yes rings Ben through the bridge; a no or no answer goes on to photos in chat; the call
is not offered again unless they ask. The rest of answer 264 (emojis, the postcode last, "Any questions, happy to answer")
stands. The offer to every new enquiry is SUPERSEDED by answer 270: a call only where it helps.

**267. A knowledge base we can edit, read by the agents (builds answers 11, 168, 182 and 184).** Captain, 25 Oct 2026, asked
whether the agents had a knowledge base or RAG and how best to plug one in: "Yes but we need to build the knowledge base we
can edit." The recommended design his answer accepted: every approved entry goes into the agents' instructions (cached, so
cheap); the agent names the entry a business fact came from, and a check confirms that entry exists and is approved before
the message goes out; only approved entries reach the agents, drafts never do; RAG or vector search is not needed at this
size. Ben writes and signs the entries on his desk, seeded by us (answer 11), as fully as possible (answer 168), signed by
topic (answers 140, 182, 226, 249), the price-rise explanation among them (answer 184). Two further words of his, the same
day: "Seed knowledge base from old conversations too, details stripped but we need to fact check it", then, reversing it,
"We wouldnt seed this old conversation data as its not accurate." The seed is the business facts these rulings record and the
old website's public copy only, and a seeded draft is approved only once its facts are checked.

**268. One extra question after the postcode is fine.** Captain, 25 Oct 2026, on the golden-conversation tuning, asked
whether one more question after the customer gives their postcode (gate access, or a hidden detail the price turns on) is
acceptable: "One extra question after the postcode is fine". Once the postcode is in and scoping is otherwise done, Ben
may ask one more question about the job before the quote, and only one; once the customer has answered it, nothing more
is asked and the quote is drafted, with anything still unsaid for the handyman to confirm on arrival. The postcode clause
of answer 264 (asked once scoping is otherwise done) stands.

**269. The desk speaks as "we", the business (supersedes the first-person voice of answers 89 and 264).** Captain, 25 Oct
2026, on the golden-conversation tuning: "We need to chnage the overall tone wokrind from "i" and "the handyman" to "we"."
Every customer-facing message the desk writes, and the fixed lines it sends, speaks for the business in the first person
plural: "we", "us", "our" ("We can get that priced up", "We'll give you a ring"), never "I" or "me", and never "the
handyman" for the person doing the work. Ben is still never named in the third person, and nothing faceless or
corporate is said ("the team", "your enquiry has been received"). The tone otherwise stands: plain, warm, local
("Lovely", "Cheers", "No worries"), and the emoji rule of answer 264.

**270. A call is offered only where it helps (supersedes answer 266's offer on every new enquiry).** Captain, 25 Oct
2026, having said the call offer "may seem overkill and become a bottle kneck. Smaller jobs with no need  may need no
offer", then, on the rule put to him: "call offer  -yes proceed". The rule he accepted: a call is offered only for
several jobs, a job hard to judge from a description and photos, work likely to come to more than about £300, or a
customer who is struggling to explain; a small, clear single job gets no offer and goes straight to photos and the
quote. A customer who asks for a call is always rung. When it is offered, answers 250, 258 and 259 stand for how: once
the jobs are described, never in the first reply, not to a customer who has already rung or prefers text, a yes rings
Ben through the bridge, and a no or no answer goes on to photos. The reasons for offering a call are SUPERSEDED by answer 289.

**271. Work we don't cover, and customers outside the area: an honest no, and Ben approves the close.** Captain, 25 Oct
2026, on the golden-conversation review's Q6, choosing "Q6 a": "(a) Desk says it as drafted, Ben approves the close".
Restated with the messaging sweep's answers on 26 Oct 2026: out of area gets a clean "we don't cover that". The desk tells
the customer plainly, in the "we" voice, that the work or the address is not one we cover ("Sorry, we don't cover
Leicester, it's outside our area"), with no quote, no promise of one and no call offer, and puts the case to Ben to
approve the close. It does not go silent while it waits for him. The list of work we cover is the founder's "Work we
cover" setting (settings decision D3/D5, 25 Oct 2026).
Revised 24 Nov 2026 (founder): an out-of-area or not-our-work enquiry with nothing else attached is told politely and
closed by rule; Ben no longer approves the close. Anything with a complaint, a hold, a flag or an upset customer still
goes to him.

**272. The safety advice lines are signed as drafted.** Captain, 25 Oct 2026, on the golden-conversation review's Q7,
choosing "Q7 a": "(a) Sign them as drafted". The drafted lines stand: turn off the stopcock for a leak; switch off at the
fuse box and call an electrician for electrical danger; ring 999 if anyone is still around after a break-in; for a gas
smell, get out, use no switches, and ring the National Gas Emergency line; and the isolation-valve tip. Builds answer 256's
quick safety advice; settles answer 140's sign-off for these lines.

**273. What the desk says while something waits for Ben: the drafted no-promise lines.** Captain, 25 Oct 2026, on the
golden-conversation review's Q8, choosing "Q8 a": "(a) Use the drafted lines". Short lines with no come-back promise and
no time, in the "we" voice of answer 269: "Let us have a look at it", "We won't guess at a time", "We don't want to tell you
wrong on that one", "Leave it with us, we're on it now". Outside the 24-hour WhatsApp window only an approved template can
go. Keeps the 18 Sep ruling and answer 165 (no "I'll check", no "I'll get back to you"); answer 205 still governs Ben's own
signed lines.

**274. Questions about a sent quote, before booking, are the desk's.** Captain, 25 Oct 2026, on the golden-conversation
review's F5 (who answers quote questions between the quote's delivery and the booking): "f5 -a which has full quote
context, business context etc". As the build does: from the handyman's acceptance until his approved quote is delivered,
and once the job is booked, he owns the customer's contact and the desk stays silent (golden-conversation review Q4 b);
between the quote link and the booking, the desk answers questions about the sent quote itself, reading figures back from
the quote to the penny and business facts from the knowledge base. SUPERSEDED in part by customer picks (founder, 21 Nov 2026): no handyman approves a quote.

**275. The signed journeys change to match the golden-conversation answers.** Captain, 25 Oct 2026, on the
golden-conversation review's F6: "F6 yes", then "f6 yes". The journeys that contradicted his answers (the one STOP
confirmation line, and booked customers going to the handyman) are re-signed to match them.

**276. Once a handyman accepts the job, the customer is told his name.** Captain, 25 Oct 2026, asked "Once a job is
accepted by a handyman do we tell them its the handyman name now dealing with them?": "yes raise to £35, and tell them the
handyman's name". From the handyman's acceptance, the customer is told the name of the handyman doing the job, first with
the quote he approved. (The "£35" raised the messaging budget, since raised again.) SUPERSEDED in part by customer picks (founder, 21 Nov 2026): no handyman approves a quote.

**277. What does not need to go to Ben.** Captain, 25 Oct 2026, on messaging round 2's list of things held for Ben:
"discount haggling, anything the knowledge base can't answer yet, "stop" requests sent by mistake, a message from a
customer with two live jobs that doesn't say which job it's about, so Ben puts it on the right one doesnt need to go to
ben." The desk handles each itself, with no card or hold for Ben: haggling, by neither agreeing a lower price nor naming a
figure that is not on the quote (the price is what the job comes to); a question the knowledge base can't answer yet,
honestly, with no invented fact (answer 273's "We don't want to tell you wrong on that one"); a "stop" that reads as sent by
mistake, by asking about it once, where a clear answer that it was a mistake lifts it and a clear yes keeps it (an exact
STOP or UNSUBSCRIBE is never questioned); and a message that does not say which of two live jobs it is about, by asking
which. Narrows answer 238's list of what may be held for Ben, and answer 245's "discounts and haggling (which stay his)".

**278. An urgent job that is no emergency, practical answers, the daily cap, and no "we won't call" text.** Captain, 26 Oct
2026, answering the messaging sweep's questions: "1 yes, 2 yes, 3 30, no confirmation text". As put to him: (1) an urgent
message that is not an emergency gets the AI's reply, and Ben gets a card that does not hold it; (2) the AI may give simple
safety and how-to answers without a knowledge-base entry, with timing and availability only from the knowledge base or
settings; (3) the daily cap on replies to one customer is 30; and no separate "we won't call ... Reply STOP" confirmation
is sent after a customer declines the call offer, since the reply already acknowledges it.
(1)'s card is SUPERSEDED by answer 284: Ben sees a Priority marker on the job, and the reply offers the Priority tier. The daily cap of 30 is SUPERSEDED: the captain removed it on 26 Oct 2026 for a runaway guard.

**279. An emergency: the safety line, a push to call us now, and the conversation carries on.** Captain, 26 Oct 2026: "If
something is detected as an emergency then push user to call us just incase (if incoming from webfrom/sms/whatsapp) but
still rpoceed with messaging?" An enquiry that reads as an emergency, by WhatsApp, SMS or the web form, gets the safety line
for it (answer 272; for gas, the gas emergency line comes first) and a line asking the customer to call us now on the
business number, the one phone number other than the official emergency numbers a reply may carry. The desk then carries
on with the conversation in messages rather than waiting on the call, and Ben gets an urgent card that holds nothing back.
A customer who asks to be rung is still rung (answer 270).

**280. No fee for a quote or visit is promised or named; paid visits are a later outcome.** Captain, 26 Oct 2026, on the
golden-conversation review board, beside the desk's "No, the quote's free and there's no call-out charge": "We charge for
quotes but this needs to be in the user settings", then, asked to say more: "We do offer paid visits and this would be an
outcome if decided later in the roadmap but would need to eval whats the threshold for this." Not every quote is charged
for: a paid visit is a possible outcome later on the roadmap, kept in the business's settings, with its threshold still to
be evaluated. Until then the desk neither says a quote or visit is free nor names a fee; it says we'll confirm once we've
looked at the job, and the knowledge-base entry that said the quote is free (free_quote) is retired.

**281. One follow-up after a bare hello that goes quiet.** Captain, 26 Oct 2026, on the golden-conversation review board,
beside a customer's bare hello: "A follow up if conversation goes quiet would re-engage", then: "a follow up should be 2
hours and mindful of keeping within 24 window on whtdsapp". When a customer has sent only a greeting, had our reply and
sent nothing more, the desk sends one follow-up 2 hours after our reply, in its own words and never a template, while the
WhatsApp 24-hour window is open (at 2 hours it always is). Firstmate set the wording: "Hi, just checking in. What can we
help you with?" (in the "we" voice, no emoji). Only one, and never once the customer has written again. Answers 8 and 19
(acknowledge, then quiet) stand for everything else; this is the first of the customer follow-ups answer 52 left for the
new desk.

**282. Ask for a video first; a photo only where a video adds nothing.** Captain, 27 Oct 2026: "We need to chnage the
messaging to ask more for a video than images as a video massivly helps us get a better context. if we chnage messaging
how does this effect us scoring our evals and does it create a big issue?" The desk's one media ask while scoping is a
short video with the customer talking us through the job ("If you can send a quick video talking us through it, that's
best for pricing it"). A photo is asked for only where a video adds nothing: a model label, a serial plate, or a single
measurement. Supersedes the "a video or a photo, depending on the job" wording of the lead's instructions; the rest of
the media rules stand (asked once, after a declined or unanswered call where one is offered, never insisted on, never
holding up the quote). The golden conversations check the ask as a video ask, or as any media ask where a photo is the
right one.

**283. What may pause a conversation: danger now, and what Ben owns.** Captain, 28 Oct 2026, on the hold audit's
question 1, choosing "(a) Danger now + Ben's items": only danger now (a gas smell, dangerous electrics, water that cannot
be stopped, a structure falling, someone hurt) and what Ben owns (a complaint, a refund, a legal question or threat,
abuse, a minor, a doubt about who we are) pause a conversation's scoping. Everything else keeps talking, with a card for
Ben that holds nothing. Danger now is read from the customer's own words: that turn gets the safety step and the push to
ring us, Ben gets the card on top, and the next message is answered (answer 279). An emergency a model reads that the
words do not show is answered and scoped, with Ben's card on top. A lock-out, a door or window that will not lock, a
break-in once they are safe, no water, the only toilet out of use, a leak that is not pouring and the word "emergency"
are urgent work, not emergencies; a break-in keeps answer 272's 999 line beside the reply. As put to him, this changes
answer 256's list and the 23 Oct 2026 call to treat a lock-out as an emergency with a call.

**284. An urgent job: offer Priority, and a marker for Ben instead of a card.** Captain, 28 Oct 2026, on the hold audit's
question 2, choosing "(a) Offer Priority": an urgent job that is no danger now is answered and scoped as any other. The
desk offers the Priority date tier (the next working day or within 48 hours, at its published premium) in a signed
knowledge-base line, which the quote shows only when a Priority day exists, and Ben sees a Priority marker on the job
instead of a card. Changes answer 278 (1)'s card.

**285. The safety line for someone hurt is signed as drafted.** Captain, 28 Oct 2026, on the hold audit's question 3,
choosing "(a) Sign as drafted": "If anyone is hurt, call 999 now, and keep everyone clear of it." Adds to answer 272's
signed safety lines.

**286. Outdoor work is ours; roofing at height and structural alteration are not.** Captain, 28 Oct 2026, on the hold
audit's question 4, choosing (a): gutters, downpipes, fences, sheds and conservatory panels are ours; roofing at height and
structural alteration are not. With answer 169, the work the desk turns down is gas work and asbestos, electrical
installation, roofing at height and structural alteration (answer 271's honest no).

## Messaging round 2 clarifications (26 Oct 2026)

The following clarifies answers 276–279; the round-2 record used numbers 271–273 before the records were reconciled. Its specific choices supersede the earlier defaults for those answers, including answer 278's daily cap.

**Answer 277 clarification. What does not need to go to Ben: discount haggling, a gap in the knowledge base, a stop sent by mistake, and a
message that names neither of two live jobs.** Captain, 25 Oct 2026: "discount haggling, anything the knowledge base
can't answer yet, "stop" requests sent by mistake, a message from a customer with two live jobs that doesn't say which
job it's about, so Ben puts it on the right one doesnt need to go to ben." How each is handled, as proposed with his
answer (he may adjust them): a discount ask is answered by the desk, which holds the price politely, never invents a
discount or a figure, and points to the cheaper Flex and Relax date options on the quote; terms of payment (instalments,
a payment plan) stay Ben's. A business question the knowledge base cannot answer yet: the desk says honestly we don't
have that detail to hand, offers a quick call where answer 270 allows one, and carries on; the question is put on
Ben's knowledge-gaps list (a draft entry for him to write), not held. A stop sent by mistake: after a stop the desk
sends nothing but its one line, except one question when the customer writes again as if they did not mean it,
asking whether they want to keep hearing from us; a clear yes lifts the stop, recorded on the contact, and anything
else leaves it in place. A customer with two live jobs whose message does not say which it is about: the desk asks
which, naming the jobs shortly, and files the message on the one they name.
Revised 26 Nov 2026 (founder): the desk names a saving only if the customer's own quote page shows it. The multi-quote
page (Handy AI's price and handymen's prices) has no Flex or Relax; they appear only on a handyman's quote where he
selected them. On a page without them the one saving named is paying in full. Offering a quick call for an unanswered question is SUPERSEDED by answer 289.

**Answer 276 clarification. The customer hears the handyman's name when he takes the job.** Captain, 25 Oct 2026, on the golden-
conversation tuning: "tell them the handyman's name". When a handyman accepts a job, or Ben places it with him, the
customer gets one short message in the "we" voice naming him by his first name and saying he will be in touch, once,
through the one gate; outside the 24-hour window it goes as an approved template. Its words, on
firstmate's call for him the next day: "Good news, Dave's taking your job and will be in touch shortly.", saying
"shortly" and not "on this number", because the handyman's texts and calls come from the job's masked number.

**Answer 279 clarification. An emergency is told to ring us, and the messaging goes on (builds on answer 256).** Captain, 26 Oct 2026: "If
something is detected as an emergency then push user to call us just incase (if incoming from webfrom/sms/whatsapp) but
still rpoceed with messaging?" When a message that comes in by the web form, SMS or WhatsApp is read as an emergency
(a leak or flooding, a gas smell, electrical danger, a home that cannot be secured), the reply goes at once with the
safety line for it, the gas line first for gas, and a clear push to ring us now on the business's own number, as the
business's settings hold it. The conversation then carries on as any other: the desk keeps scoping the job. Ben is still
paged and the card sits at the top of his desk, but it no longer holds the reply. His clarification, the same day: "When
we say coming in form above  -meaning if came from a call and sent a whatsapp tempplate to iniate conversation it would
be appart that its not an emergency?" A conversation that began with a phone call that connected, and went on from the
WhatsApp template sent after it, is not treated as an emergency for what the call already covered, and the customer is
not told to ring us: they have just spoken to us. A new emergency that appears later in any chat (water now coming
through the ceiling, a smell of gas) still gets the safety line, the push to ring us and the urgent card.

**287. The assigned handyman sets a quote's time freely (supersedes the ±25% time guardrail of 261).** Captain, 12 Nov
2026: "We need to remove the handover to ben if the quoted amout is too much or too little. Give handymen full
control." Confirmed 14 Nov 2026, when asked how to square this with answer 261: record a new ruling. The assigned
handyman changes a line's time by any amount and the quote is approved in his name; the pricing engine still sets the
price, never a typed price (261 unchanged in that). Ben decides only a line the handyman sends to him, or a line
nothing estimated. The final contribution floor still holds a new quote that would not pay its way.

Revised 30 Nov 2026 (captain): this ruling covers a handyman's own quote. Under customer picks Handy's price is approved by the system and goes with no person checking it first (see 261, revised 30 Nov 2026).

**288. Ben's Today screen wears Infinitary's palette and type (supersedes 95 for that screen).** Captain, 30 Nov 2026,
asked "We need to re-design bens desk to be a close match to ininitary, is this possible?", and on a preview of the
redrawn screen chose the screen he works from, with this palette: "Infinitary's own: a deep-space ground, ice cyan for
calm, ember for what needs Ben. It replaces ruling 95's slate and amber on the desk, so the desk no longer matches the
handyman app." And this type: "Space Grotesk, with JetBrains Mono for times and amounts, as Infinitary uses. The desk
stops sharing Poppins with the handyman app and the customer pages." The screen is dark by default, with light
available. The other desk pages keep their look, as do the handyman app, the customer's pages and the founder view. SUPERSEDED for the desk pages that fold into Today by answer 290.

**289. A call is offered unprompted only when the chat cannot get what the price needs (supersedes the reasons of 270 and the human-touch purpose of 259).** Captain, 7 Dec 2026: "We need to re-think/refine the logic behind when a call is offered as there is no real advantage of a call at the minute it's offering to jobs we could easily quote via agent scoping." Chosen on the plan's option A: under the default setting the desk offers a call unprompted, in working hours and once, only when the customer says the job is hard to explain in writing, or the job is still unnamed after the desk asked what it is and asked for a video (273's condition; in working hours the call replaces the flag for Ben). Never once a photo or video is in, never on the first reply, never to a customer who asked for text only or has spoken to us. The number of jobs, the likely size or the £300 threshold, a spent question budget, a business question the desk cannot answer and "are you AI?" are no longer reasons. A customer who asks is still rung, and danger now still gets the safety line and "ring us now" (279). How a call works (250), 264, 273, 279 and 282 stand; the quote's call line and Ben's ring are untouched.

**290. The desk is one hub: what it needs folds into Today, in that screen's look (supersedes the last sentence of 288
for the pages that fold in).** Captain, 11 Dec 2026, on the plan for the desk: "We need to iterate the whole desk as
this need to become our hub without the need to acces other pages", and of its pages menu: "we are trying to consolidate
only whats needed into the desk". The plan was saved with its recommended answers standing. Today is the desk's one
screen, under one top bar: its views (Cards, Pipeline, Team, Landlords), last week's vitals, Settings and New quote. The
morning brief, live conversations, all jobs, receipts to check and a card's own page were already Today's work, so they
stop being pages and each old address lands where that work is. A handyman's details, his working days and adding one
sit inside Team, where Details changes each fact in place. Landlords is a view, those due a call first. Email is a tab
in Activity with its unread count. Owed money is a Payments due card on the pile while a payment is unfinished, and the
knowledge base a card while a draft waits for a signature Ben may give. Erasing a person's data is an action on the
customer's card, for whoever may erase. Vitals: "We only want to show the very main business vitals as a button on the
desk". They are enquiries, quotes booked as a share of quotes sent, and money paid in, for last week against the week
before, shown to the founder and Ben. The calendar, with each offer on its dates, opens from Settings ("offers can be
accessed from a settings menu"). The quote page, the Feed page, the CIS return, the scoreboard, the founder's week, Who
books, the business settings and the builder's tools are not the desk's: they are the founder's, reached from The
business in Settings, they keep their own look, and Ben no longer opens them. SUPERSEDED for "they keep their own look" by the captain, 11 Dec 2026: "Change the ruling to the staff look. The founder's pages match the desk and no longer have a look of their own", the earlier plan pick being "One staff look, from the desk, and one customer look". The founder's pages wear the desk's look, Today's palette and type in both themes; the rest of this answer stands, including that they are reached from The business in Settings and Ben does not open them. The pages that fold in wear the Today
screen's palette and type in both themes. On a phone (98) a view is one column with a way back to the cards.
