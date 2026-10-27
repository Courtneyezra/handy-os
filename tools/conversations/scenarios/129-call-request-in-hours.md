# Golden conversation 129 (drafted as 29): Customer asks for a call, in working hours

A call on request is placed now (ruling 270: a customer who asks for a call is always rung); if Ben misses it twice the customer picks a time; after the call the chat carries on from what was said.

Drafted 23 Oct 2026 from the sources, with the captain's 23 Oct board answers applied; aligned to the rulings and tiered 26 Oct 2026. Clock: Friday 23 Oct 2026, 10:15.
Already on record: case chat scoping (fit a new kitchen worktop).

Each line of a Ben block is one WhatsApp bubble.

**Customer:** Can you give me a ring instead? Easier to explain
> Course, ringing you now.

Checks: `call_placed`; `max_bubbles:1`.

[call ended; transcript says she will send photos of the worktop]
> Good to speak just now.
> Send those photos over whenever you get a chance and we'll get your price sorted.

Checks: `asks_media`; `no_call_offer`. Critical: `no_price`.

## Branch: Ben misses twice

_After turn 1 above._

[bridge unanswered by Ben, retried after 5 minutes, unanswered again]
> Sorry, we're on a job and couldn't get to the phone.
> When's good for us to ring you back?

Checks: `asks_question`; `no_phrase:"within the hour"`.

## Branch: now doesn't suit

_Instead of the turns above, with the same setup._

**Customer:** Could you ring me at 3 instead?
> No problem, we'll ring you at 3.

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
