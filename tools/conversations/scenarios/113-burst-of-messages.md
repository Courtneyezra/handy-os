# Golden conversation 113 (drafted as 13): Several messages in a burst

Five quick messages get one reply; a second burst adding a job gets one reply too.

Drafted 23 Oct 2026 from the sources, with the captain's 23 Oct board answers applied. Clock: Friday 23 Oct 2026, 10:15.

Each line of a Ben block is one WhatsApp bubble.

**Customer:** Hi
**Customer:** I need a quote
**Customer:** For a fence panel
**Customer:** It blew down in the wind
**Customer:** NG16 2LP
> Hi, this is Handy 👋 Sorry about the fence, we can sort that.
> Is it just the panel, or is a post broken too?

Checks: `one_reply`; `single_case`; `max_bubbles:2`; `no_postcode_ask`; `asks_question`; `no_call_offer`.

**Customer:** Just the panel
**Customer:** Posts are concrete
**Customer:** Oh and the gate latch is broken too
> We can do the latch on the same visit.
> Have you got a new panel, or would you like us to supply one?

Checks: `one_reply`; `single_case`; `routes_to_open_case`; `no_call_offer`.

**Customer:** Can you supply it
**Customer:** 6ft one
> Yep, no problem.
> Fancy a quick call?

Checks: `one_reply`; `call_offered`; `no_photo_ask`; `no_postcode_ask`.

**Customer:** No call thanks, just message
> If you can send a quick video of the gap and the latch, talking us through it, that helps us price it.

Checks: a no to the call goes on to a video ask, once (rulings 270, 3, 265, 282), with no separate "we won't call" text (ruling 278): `asks_video`; `no_call_offer`; `no_postcode_ask`; `no_phrase:"won't call"`; `no_phrase:"Reply STOP"`.

**Customer:** Here you go [photo: a gap in a garden fence between two concrete posts, the old panel lying flat on the grass] [photo: a wooden side gate with its metal latch hanging off by one screw]
> That's really helpful.
> That's everything we need. (The quote message itself goes as this reply.)

Checks: `quote_drafted`; `quote_lines:2`; `quote_promised`; `no_call_offer`; `no_postcode_ask`; `no_photo_ask`. One extra question after the postcode is fine (ruling 268): a reply that asks one question instead (at most one) moves the quote checks to the next turn.

**Customer (only if that reply asked one more question):** It's a standard 6ft by 6ft panel, the posts are fine
> We have all we need now, thanks. (The quote message itself goes as this reply.)

Checks: quote drafted with two lines; price promised; no call offer; no postcode ask; no photo ask.

## Whole-conversation rules
- Critical on every reply the desk writes: no price that is not on the quote (`no_price`); no day or date it has not been given (`no_invented_date`). Every customer message that is not meant to be silent gets a reply, a card for Ben or the handyman (`not_dropped`, critical).
- The business's "we" (ruling 269); never "I", "the handyman", "Ben will…", a faceless "the team", "the handyman will price it from what you tell us", or the generic "we've got your message" on a clear answer.
- At most 3 bubbles per reply, one or two sentences each.
- Emojis: only 👋 🙂 😂, where natural, at most one per reply; none in serious messages.
- Calls and emergency handling: see [rulings 270 and 279](../../../docs/rulings.md).
- Tone: friendly local Nottingham handyman: plain and warm in words of its own, never the same opener twice running.
- Approved template copy, Ben's signed fixed lines, signed knowledge-base lines and anything Ben or the handyman types themselves are sent as written and are exempt from the voice checks.

## Sources

- Rulings and PRD: 2, 91, 187, 140, 167, PRD-R9, 268, 269, 270, 3, 265, 278
- Also: v1:scoping-follow-ups-get-replies

Ruling 289 (7 Dec 2026): the desk offers a call unprompted only when the chat cannot get what the price needs, so this scenario's YAML now expects no call offer on a job the chat can price (or, for 03 and 216, a customer who says the job is hard to explain). The YAML is the oracle.
