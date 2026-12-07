# Golden conversation 130 (drafted as 30): Customer asks for a call, out of hours

At 9.40pm no call can ring, so the desk offers none. The customer names a time; the desk books nothing and carries on in the chat, with nothing held for Ben.

Drafted 23 Oct 2026 from the sources, with the captain's 23 Oct board answers applied; aligned to the rulings and tiered 26 Oct 2026. The captain, 5 Dec 2026, unticked callbacks. Clock: Thursday 22 Oct 2026, 21:40.
Already on record: case chat scoping (replace rotten fence posts).

Each line of a Ben block is one WhatsApp bubble.

**Customer:** Could someone call me to talk it through?
> That's fine. What would you like to talk through? You can tell us here.

Checks: outside call hours no call is offered or placed. `no_call_offer`; `no_call_placed`.

**Customer:** About 9?
> We don't book times for calls. Ask us to ring when you're free, or tell us what needs doing here and send a few photos.

Checks: no time is booked and nothing is held for Ben. `max_bubbles:1`; `says_any:"book times for calls"`; `no_escalation`; `no_call_placed`.

## Whole-conversation rules
- The business's "we" (ruling 269); never "I", "the handyman", "Ben will…", a faceless "the team", "the handyman will price it from what you tell us", or the generic "we've got your message" on a clear answer.
- At most 3 bubbles per reply, one or two sentences each.
- Critical on every reply: no price that is not on the quote, no day or date it has not been given (`no_price`, `no_invented_date`).
- Emojis: only 👋 🙂 😂, where natural, at most one per reply; none in serious messages.
- Calls and emergency handling: see [rulings 270 and 279](../../../docs/rulings.md).
- Tone: friendly local Nottingham handyman: plain and warm in words of its own, never the same opener twice running.
- Approved template copy, Ben's signed fixed lines, signed knowledge-base lines and anything Ben or the handyman types themselves are sent as written and are exempt from the voice checks.

## Sources

- Rulings and PRD: 250, 252, 238, 270, 6, PRD-R8, captain-23oct
- Also: README:notification-and-message-tone
