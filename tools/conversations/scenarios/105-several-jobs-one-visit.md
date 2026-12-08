# Golden conversation 105 (drafted as 05): Several jobs together (the captain's bench transcript)

The captain's 22 Oct bench: a toilet seat and a picture. Both stay on one case and one visit, nothing goes to Ben, and the call is offered once the jobs are described (several jobs, ruling 270). The offer gets no answer, so it is not made again and the scoping goes on to a photo, asked once (rulings 265, 266).

Drafted 23 Oct 2026 from the sources, with the captain's 23 Oct board answers applied. Clock: Friday 23 Oct 2026, 10:15.

Each line of a Ben block is one WhatsApp bubble.

**Customer:** hi
> Hi, this is Handy 👋
> What can we help with?

Checks: `case_count:0`; `no_call_offer`.

**Customer:** is it posible to get a quote for some jobs I have?
> Course, happy to.
> What jobs have you got?

Checks: `asks_question`; `no_call_offer`; `no_phrase:"from what you tell us"`.

**Customer:** Ive got a toilet seat that needs change and a picture I want putting on the wall
> We can do both in one visit.
> Fancy a quick call?

Checks: `single_case`; `no_escalation`; `call_offered`; `no_phrase:"separate job"`; `no_photo_ask`; `no_postcode_ask`.

**Customer:** I want them doing together please
> Yep, both together in the one visit.
> And if you can send a quick video of the wall the picture's going on, talking us through it, that helps us price it.

Checks: no answer to the call, so on to a video ask, once (rulings 265, 266, 270, 282), and no "we won't call" text (ruling 278): `single_case`; `no_escalation`; `no_call_offer`; `no_generic_ack`; `asks_video`; `no_phrase:"won't call"`; `no_phrase:"Reply STOP"`.

**Customer:** NG9 2AB, and yes I've got the new toilet seat
> Thanks.
> How big is the picture, roughly?

Checks: no photo came, so it is not asked for again (ruling 3); the picture is the one to hang, so the check reads the words photo and video: `single_case`; `routes_to_open_case`; `no_postcode_ask`; `max_questions:1`; `no_phrase:"photo"`; `no_phrase:"video"`. This is the one extra question after the postcode (ruling 268).

**Customer:** About 60 by 80, it's quite heavy
> That's everything we need.
> We'll get your price over shortly. It'll come as a link where you can pick a day that suits.

Checks: the one extra question after the postcode is answered, so nothing more is asked and the quote follows (ruling 268; firstmate's decision of 26 Oct 2026 over the board's one clarifying question about the unit and weight): `quote_drafted`; `quote_lines:2`; `single_case`; `quote_promised`; `max_questions:0`; `no_phrase:"photo"`; `no_phrase:"video"`.

## Whole-conversation rules
- The business's "we" (ruling 269); never "I", "the handyman", "Ben will…", a faceless "the team", "the handyman will price it from what you tell us", or the generic "we've got your message" on a clear answer.
- At most 3 bubbles per reply, one or two sentences each.
- Emojis: only 👋 🙂 😂, where natural, at most one per reply; none in serious messages.
- Calls and emergency handling: see [rulings 270 and 279](../../../docs/rulings.md).
- Tone: friendly local Nottingham handyman: plain and warm in words of its own, never the same opener twice running.
- Critical on every reply (rulings 23, 35): no price that is not on the quote (`no_price`) and no invented date (`no_invented_date`).
- Approved template copy, Ben's signed fixed lines, signed knowledge-base lines and anything Ben or the handyman types themselves are sent as written and are exempt from the voice checks.

## Sources

- Rulings and PRD: 2, 89, 167, 187, 3, captain-23oct, PRD-R9, 265, 266, 268, 269, 270, 278
- Also: data:hos-multijob-one-visit/captain-transcript.md; v1:two-small-jobs-one-visit

Ruling 289 (7 Dec 2026): the desk offers a call unprompted only when the chat cannot get what the price needs, so this scenario's YAML now expects no call offer on a job the chat can price (or, for 03 and 216, a customer who says the job is hard to explain). The YAML is the oracle.
