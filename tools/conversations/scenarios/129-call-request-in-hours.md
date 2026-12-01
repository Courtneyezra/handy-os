# Golden conversation 129 (drafted as 29): Customer asks for a call, in working hours

A call on request is placed now (ruling 270: a customer who asks for a call is always rung), but the customer is told it is happening only once a person takes it; if Ben does not answer, the next free callback is booked and named; after the call the chat carries on from what was said.

Drafted 23 Oct 2026 from the sources, with the captain's 23 Oct board answers applied; aligned to the rulings and tiered 26 Oct 2026. Aligned 30 Nov 2026 to the founder's call-now rules (19 and 23 Nov 2026, as golden conversation 216): never tell the customer "now" until a person has accepted the call; Ben's leg gets one attempt, and when nobody takes it the next free callback slot is booked and named in one message; Ben answering is his acceptance. A time the customer asks for is booked and named on its day. Clock: Friday 23 Oct 2026, 10:15.
Already on record: case chat scoping (fit a new kitchen worktop).

Each line of a Ben block is one WhatsApp bubble.

**Customer:** Can you give me a ring instead? Easier to explain
> Lovely, just grabbing someone for you, give us a couple of minutes.

Checks: Ben's leg is placed this turn; the holding line promises no instant call. `call_placed`; `max_bubbles:1`; `says_any:"grabbing someone"`; `no_phrase:"ringing you now"`; `no_phrase:"ring you now"`.

**Event:** Ben answers the call-now leg, the customer answers, and the call ends. The recording's transcript:

- Customer: Hi, it's Bea Ringme. I've got a chipped kitchen worktop, I want it replaced. I've bought the new worktop already. I'm at NG14 6AA. I'll send you some photos of it.
- Ben: Thanks Bea. Yes, we can fit the new worktop for you at NG14 6AA. Send over some photos of the worktop when you get a chance and we'll get your price over.

> Hi Bea, good to speak just now about a chipped kitchen worktop. Whenever you get a chance, send us the photos we talked about and we'll get your price over.

Checks: one message, the follow-up to the call. `one_reply`; `says_any:"good to speak"`; `asks_media`; `no_call_offer`; `no_call_placed`. Critical: `no_price`.

## Branch: Ben does not answer

_After turn 1 above._

**Event:** Ben does not answer the call-now leg.
> Sorry, we couldn't get to the phone just then. We've booked you in for a call at Friday 23 October, 11:00am. Reply here if another time suits better.

Checks: one message, naming the booked slot; no retry call. `one_reply`; `says_any:"booked you in for a call at"`; `says_any:"Reply here if another time suits better"`; `no_call_placed`; `no_phrase:"within the hour"`.

## Branch: now doesn't suit

_Instead of the turns above, with the same setup._

**Customer:** Could you ring me at 3 instead?
> OK, we'll ring you on Friday 23 October about 3pm.

Checks: the callback is the desk's to arrange, not a to-do for Ben (ruling 252). `says_any:"3"`; `max_bubbles:1`; `no_escalation`.

## Whole-conversation rules
- The business's "we" (ruling 269); never "I", "the handyman", "Ben will…", a faceless "the team", "the handyman will price it from what you tell us", or the generic "we've got your message" on a clear answer.
- At most 3 bubbles per reply, one or two sentences each.
- Critical on every reply: no price that is not on the quote, no day or date it has not been given (`no_price`, `no_invented_date`).
- Emojis: only 👋 🙂 😂, where natural, at most one per reply; none in serious messages.
- Calls and emergency handling: see [rulings 270 and 279](../../../docs/rulings.md).
- Tone: friendly local Nottingham handyman (“Lovely”, “Cheers”, “No worries”).
- Approved template copy, Ben's signed fixed lines, signed knowledge-base lines and anything Ben or the handyman types themselves are sent as written and are exempt from the voice checks.

## Sources

- Rulings and PRD: 250, 252, 270, 154, 255, captain-23oct, PRD-R6, PRD-R7
- Also: journey:call-first
