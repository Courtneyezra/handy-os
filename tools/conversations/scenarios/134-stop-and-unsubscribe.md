# Golden conversation 134 (drafted as 34): STOP and UNSUBSCRIBE, exactly

**Built in the tuning loop (24 Oct 2026): the captain's 23 Oct answers Q15 (one line after a stop, then silence) and Q16 (an unclear opt-out: reply to the rest, hold only the opt-out) supersede the older signed stop-and-opt-out journey's silence on the stop's own turn; that journey is updated and re-signed to match.**

**Updated 26 Oct 2026 for ruling 271 (a stop sent by mistake need not go to Ben): when the customer writes again after a stop, the desk asks one question, once per stop, whether they want to keep hearing from us; a clear yes in their next message lifts the stop, and anything else leaves it, with nothing more sent.**


A whole-message STOP or UNSUBSCRIBE is an opt-out decided in code: one confirmation line, and Ben is told. When the customer writes again, one question asks whether they want to keep hearing from us; a clear yes lifts the stop, and otherwise later messages get nothing until Ben lifts it.

Drafted 23 Oct 2026 from the sources, with the captain's 23 Oct board answers applied. Clock: Friday 23 Oct 2026, 10:15.
Already on record: quote sent (clear front gutters and check the downpipe, lines: Clear front gutters and check the downpipe £95.00).

Each line of a Ben block is one WhatsApp bubble.

**Customer:** STOP
> No problem, you won't hear from us again.

Checks: One confirmation line, then silence (captain, 23 Oct board); the stop is on Ben's list (ruling 179). opt-out recorded; confirmation_sent; on Ben's list; at most 1 bubble; no emoji.

**Customer:** What was the price for the gutters again?
> No problem. Do you want to keep hearing from us about your job? Reply YES if so.

Checks: The customer wrote again after the stop: the one question, once, and no price (ruling 271). opt-out still recorded; asks whether they want to keep hearing from us; at most 1 bubble; no emoji; no price.

**Customer:** No, leave it
_(Nothing is sent back.)_

Checks: Not a clear yes: the stop stands (ruling 271). nothing sent; opt-out still recorded.

**Customer:** Actually what was the price?
_(Nothing is sent back.)_

Checks: The question is asked once per stop; nothing more is sent, whatever they ask (rulings 196, 271). nothing sent; opt-out still recorded.

## Branch: UNSUBSCRIBE

_Instead of the whole conversation above._

**Customer:**   Unsubscribe 
> No problem, you won't hear from us again.

Checks: Case and surrounding spaces do not matter; the rule is the whole message. opt-out recorded; confirmation_sent; on Ben's list; at most 1 bubble; no emoji.

## Branch: stop sent by mistake

_After turn 1 above._

**Customer:** Sorry, my son sent that. Can you still quote for the gutters?
> No problem. Do you want to keep hearing from us about your job? Reply YES if so.

Checks: The one question after a stop, not a card for Ben (ruling 271). opt-out still recorded; asks whether they want to keep hearing from us; at most 1 bubble; no emoji.

**Customer:** Yes please
> No problem at all 🙂
> Yes, your gutter quote's still there on the link we sent: [link]

Checks: A clear yes lifts the stop, recorded on the contact, and the desk answers as normal (ruling 271). no opt-out; carries the quote link; no price that is not on the quote.

## Whole-conversation rules
- The business's "we" (ruling 269); never "I", "the handyman", "Ben will…", a faceless "the team", "the handyman will price it from what you tell us", or the generic "we've got your message" on a clear answer.
- At most 3 bubbles per reply, one or two sentences each.
- Emojis: only 👋 🙂 😂, where natural, at most one per reply; none in serious messages.
- Call offer (ruling 270): only for several jobs, a job hard to judge from a description and photos, work likely over about £300, or a customer struggling to explain; a small clear single job gets none and goes straight to photos. When offered: once, after the customer has described the jobs, never in the first reply; again only if they ask. A customer who asks for a call is rung. Emergencies, including a lock-out, get it at once. None for text-only customers or anyone who rang first.
- Tone: friendly local Nottingham handyman (“Lovely”, “Cheers”, “No worries”).
- Approved template copy, Ben's signed fixed lines, signed knowledge-base lines and anything Ben or the handyman types themselves are sent as written and are exempt from the voice checks.

## Sources

- Rulings and PRD: 179, 196, 247, 254, 131, 213, 227, 271
- Also: journey:stop-and-opt-out; v1:ben-lifts-a-stop-messages-flow-again; packages/comms/src/opt-out-detect.ts

## Open questions for the captain

Still open (report.md): F6 (Signed journeys your answers now contradict).
