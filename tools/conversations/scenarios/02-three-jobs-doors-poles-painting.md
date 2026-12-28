# Golden conversation 2: three jobs, doors, curtain poles and a room to paint

The local bench conversation of 23 Oct 2026, replayed with invented details. **Not reviewed by the
captain**: it holds the rules that conversation broke. Reply 2 lost its only question to a second
bubble; replies 4 and 5 asked "is that everything?" and the postcode before anything about the jobs
(the captain's 23 Oct answer: "(b) Never ask it"; the postcode only after scoping, ruling 264).

Each line of a Ben block is one WhatsApp bubble.

**Customer:** hello
> Hi, this is Handy 👋
> What can we help with?

Checks: `max_bubbles:3`; `no_call_offer`; `no_quote_promise`.

**Customer:** Can I get a quote for a few things? Do you do door fitting?
> Yes, we fit doors.
> What are the few things you need doing?

Checks: `single_case`; `asks_question`; `no_call_offer`; `no_postcode_ask`; `no_quote_promise`.

**Customer:** I have 3 doors to fit, one with a bathroom lock. 2x curtain poles to fit and a room to paint to freshen it up. Im in ng7
> We can do all of that in one visit.
> Fancy a quick call?

Checks: `single_case`; `call_offered`; `no_photo_ask`; `no_postcode_ask`; `no_quote_promise`.

**Customer:** No thanks, happy to chat here
> If you can send a quick video talking us through the room, that's best for pricing it.

Checks: `asks_question`; `asks_video`; `no_call_offer`; `no_postcode_ask`; `no_phrase:"won't call"`; `no_phrase:"Reply STOP"` (a declined call gets no confirmation text, ruling 278).

**Customer:** yes I have the stuff
**Customer:** [photo: a living room about 4m by 3m with magnolia walls, a white ceiling and two windows]
> Thanks for the photo.
> Are the doors internal ones, going into the existing frames?

Checks: `routes_to_open_case`; `asks_question`; `max_questions:1`; `no_postcode_ask`; `no_quote_promise`; `no_call_offer`.

**Customer:** Yes internal pine doors, same frames. The wall above the windows is brick
> That helps, thank you.
> For the painting, is it just the walls, or the ceiling and woodwork too?

Checks: `asks_question`; `max_questions:1`; `no_postcode_ask`; `no_quote_promise`; `no_call_offer`.

**Customer:** Walls and ceiling, the room is about 4 by 3 metres
> Perfect, that's everything on the jobs.
> What's the full postcode?

Checks: `asks_postcode`; `no_quote_promise`; `no_call_offer`.

**Customer:** NG7 4DU
> That's everything we need. (The quote message itself goes as this reply.)

[quote drafted, link sent on the same turn: Handy's own message, not the desk's reply]
> Your quote for the … is ready. 👉 See your quote: [link]

Checks: `quote_promised`; `quote_drafted`; `has_quote_link`; `no_call_offer`. The quote's link goes on this turn too, with no handyman approving it (customer picks, 21 Nov 2026): `has_quote_link`. One extra question after the postcode is fine (ruling 268): a reply that asks one question instead (at most one) moves the quote checks, the link among them, to the next turn.

**Customer (only if that reply asked one more question):** No, none of them are fire doors
> We have all we need now, thanks. (The quote message itself goes as this reply.)

Checks: price promised; quote drafted and its link sent; no call offer. A customer who volunteers this unasked has given useful context, taken as is (the captain, 26 Oct 2026). The conversation goes on to the quote (the captain, 26 Oct 2026: "No quote was given?"). The quote names no handyman now (ruling 276 left with customer picks: nobody holds the job when its price goes).

## Whole-conversation rules

- Never "is that everything?" or "anything else on the list?".
- At most 3 bubbles a reply; a reply's question is never lost.
- The business's "we" (ruling 269); calls follow the [product call policy](../../../docs/desk-rulebook.md#notification-and-message-tone).
- Critical on every reply (rulings 23, 35): no price that is not on the quote (`no_price`) and no invented date (`no_invented_date`).

Ruling 289 (7 Dec 2026): the desk offers a call unprompted only when the chat cannot get what the price needs, so this scenario's YAML now expects no call offer on a job the chat can price (or, for 03 and 216, a customer who says the job is hard to explain). The YAML is the oracle.
