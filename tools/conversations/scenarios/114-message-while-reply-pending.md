# Golden conversation 114 (drafted as 14): A message arrives while the reply is being written

The second message lands inside the quiet window, so the first reply is never sent; one reply answers both. A late second message is answered without re-asking.

Drafted 23 Oct 2026 from the sources, with the captain's 23 Oct board answers applied. Clock: Friday 23 Oct 2026, 10:15.

Each line of a Ben block is one WhatsApp bubble.

**Customer:** Hi, can you put a TV up on the wall for me?
_(Nothing is sent back by the desk.)_

Checks: `silent`.

**Customer:** It's a 65 inch and I've got the bracket
> Hi, this is Handy 👋 Yes, we can put that up for you, good that you've got the bracket.
> What's the wall like, plasterboard or brick?

Checks: `one_reply`; `asks_question`; `no_phrase:"got the bracket?"`; `no_phrase:"how big"`.

## Branch: second message after the first reply went

_Instead of the turns above, with the same setup._

**Customer:** Hi, can you put a TV up on the wall for me?
> Hi, this is Handy 👋 Yes, we can put that up for you.
> Have you got a bracket for it?

Checks: `asks_question`.

**Customer:** Also it's a 65 inch and I've got the bracket
> Lovely, thanks.
> If you can send a photo of the wall it's going on, that helps us price it.

Checks: one small clear job gets no call offer (ruling 270): `one_reply`; `no_phrase:"bracket?"`; `no_phrase:"how big"`; `asks_photo`; `no_call_offer`; `no_postcode_ask`.

**Customer:** No thanks, happy to text
> What's the wall like, plasterboard or brick?

Checks: `asks_question`; `no_photo_ask`; `no_postcode_ask`; `no_call_offer`.

## Whole-conversation rules
- Critical on every reply the desk writes: no price that is not on the quote (`no_price`); no day or date it has not been given (`no_invented_date`). Every customer message that is not meant to be silent gets a reply, a card for Ben or the handyman (`not_dropped`, critical).
- The business's "we" (ruling 269); never "I", "the handyman", "Ben will…", a faceless "the team", "the handyman will price it from what you tell us", or the generic "we've got your message" on a clear answer.
- At most 3 bubbles per reply, one or two sentences each.
- Emojis: only 👋 🙂 😂, where natural, at most one per reply; none in serious messages.
- Call offer (ruling 270): only for several jobs, a job hard to judge from a description and photos, work likely over about £300, or a customer struggling to explain; a small clear single job gets none and goes straight to photos. When offered: once, after the customer has described the jobs, never in the first reply; again only if they ask. A customer who asks for a call is rung. Emergencies, including a lock-out, get it at once. None for text-only customers or anyone who rang first.
- Tone: friendly local Nottingham handyman (“Lovely”, “Cheers”, “No worries”).
- Approved template copy, Ben's signed fixed lines, signed knowledge-base lines and anything Ben or the handyman types themselves are sent as written and are exempt from the voice checks.

## Sources

- Rulings and PRD: 2, 91, 4, PRD-R9, 269, 270
- Also: README:notification-and-message-tone
