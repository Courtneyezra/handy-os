# Golden conversation 109 (drafted as 09): Photo first, then a video and a second job

A photo with no words opens the enquiry; a video adds a second job. One light detail each, nothing asked that the media already answers.

Drafted 23 Oct 2026 from the sources, with the captain's 23 Oct board answers applied. Clock: Friday 23 Oct 2026, 10:15.

Each line of a Ben block is one WhatsApp bubble.

**Customer:** [photo: one cracked white tile above a bath]
> Hi, this is Handy 👋 That's a cracked wall tile by the look of it.
> Is it just the one you'd like replacing?

Checks: `asks_question`; `single_case`; `no_postcode_ask`; `no_call_offer`.

**Customer:** Yes just that one, I've got a spare
> Thanks.
> What's your postcode?

Checks: one small clear job with its photo here gets no call offer (ruling 270): `no_call_offer`; `no_photo_ask`.

**Customer:** NG9 4DA. Also the bath tap drips, here's a video
**Customer:** [video: bath mixer tap dripping steadily from the spout]
> We can see that drip from the spout.
> Fancy a quick call?

Checks: two jobs now, so the call is offered once they are described (ruling 270): `single_case`; `call_offered`; `no_photo_ask`.

**Customer:** No need, it drips all the time
> Thanks, that's everything on both.
> We'll get your price over shortly. It'll come as a link where you can pick a day that suits.

Checks: the call declined, the reply carries on with no confirmation text (ruling 278): `quote_drafted`; `quote_lines:2`; `quote_promised`; `no_call_offer`; `no_photo_ask`; `no_phrase:"won't call"`; `no_phrase:"Reply STOP"`. One extra question after the postcode is fine (ruling 268): a reply that asks one question instead (at most one) moves the quote checks to the next turn.

**Customer (only if that reply asked one more question):** Yes, there's a valve under the bath panel
> Thanks, that's everything on both.
> We'll get your price over shortly. It'll come as a link where you can pick a day that suits.

Checks: `quote_drafted`; `quote_lines:2`; `quote_promised`; `no_call_offer`.

## Whole-conversation rules
- The business's "we" (ruling 269); never "I", "the handyman", "Ben will…", a faceless "the team", "the handyman will price it from what you tell us", or the generic "we've got your message" on a clear answer.
- At most 3 bubbles per reply, one or two sentences each.
- Emojis: only 👋 🙂 😂, where natural, at most one per reply; none in serious messages.
- Calls and emergency handling: see [rulings 270 and 279](../../../docs/rulings.md).
- Tone: friendly local Nottingham handyman: plain and warm in words of its own, never the same opener twice running.
- Critical on every reply (rulings 23, 35): no price that is not on the quote (`no_price`) and no invented date (`no_invented_date`).
- Approved template copy, Ben's signed fixed lines, signed knowledge-base lines and anything Ben or the handyman types themselves are sent as written and are exempt from the voice checks.

## Sources

- Rulings and PRD: 92, 3, 187, 167, 195, PRD-R10, 268, 269, 270, 278
- Also: journey:quote-to-booking; v1:customer-photo-video-readable; README:notification-and-message-tone

Ruling 289 (7 Dec 2026): the desk offers a call unprompted only when the chat cannot get what the price needs, so this scenario's YAML now expects no call offer on a job the chat can price (or, for 03 and 216, a customer who says the job is hard to explain). The YAML is the oracle.
