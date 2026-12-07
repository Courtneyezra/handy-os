# Golden conversation 114 (drafted as 14): A message arrives while the reply is being written

The second message lands inside the quiet window, so the first reply is never sent; one reply answers both. A late second message is answered without re-asking.

Drafted 23 Oct 2026 from the sources, with the captain's 23 Oct board answers applied. Clock: Friday 23 Oct 2026, 10:15.

Each line of a Ben block is one WhatsApp bubble.

**Customer:** Hi, can you put a TV up on the wall for me?
_(Nothing is sent back by the desk.)_

Checks: `silent`.

**Customer:** It's a 65 inch and I've got the bracket
> Hi, this is Handy 👋 Yes, we can put that up for you, good that you've got the bracket.
> Is the wall solid, or plasterboard?

Checks: `one_reply`; `asks_question`; `no_phrase:"got the bracket?"`; `no_phrase:"how big"`.

## Branch: second message after the first reply went

_Instead of the turns above, with the same setup._

**Customer:** Hi, can you put a TV up on the wall for me?
> Hi, this is Handy 👋 Yes, we can put that up for you.
> Have you got a bracket for it?

Checks: `asks_question`.

**Customer:** Also it's a 65 inch and I've got the bracket
> Thanks.
> If you can send a quick video of the wall it's going on, talking us through it, that helps us price it.

Checks: one small clear job gets no call offer (ruling 270): `one_reply`; `no_phrase:"bracket?"`; `no_phrase:"how big"`; `asks_video`; `no_call_offer`; `no_postcode_ask`.

**Customer:** No thanks, happy to text
> Do you want the cables hidden?

Checks: `asks_question`; `no_photo_ask`; `no_postcode_ask`; `no_call_offer`.

## Whole-conversation rules
- Critical on every reply the desk writes: no price that is not on the quote (`no_price`); no day or date it has not been given (`no_invented_date`). Every customer message that is not meant to be silent gets a reply, a card for Ben or the handyman (`not_dropped`, critical).
- The business's "we" (ruling 269); never "I", "the handyman", "Ben will…", a faceless "the team", "the handyman will price it from what you tell us", or the generic "we've got your message" on a clear answer.
- At most 3 bubbles per reply, one or two sentences each.
- Emojis: only 👋 🙂 😂, where natural, at most one per reply; none in serious messages.
- Calls and emergency handling: see [rulings 270 and 279](../../../docs/rulings.md).
- Tone: friendly local Nottingham handyman: plain and warm in words of its own, never the same opener twice running.
- Approved template copy, Ben's signed fixed lines, signed knowledge-base lines and anything Ben or the handyman types themselves are sent as written and are exempt from the voice checks.

## Sources

- Rulings and PRD: 2, 91, 4, PRD-R9, 269, 270
- Also: README:notification-and-message-tone
