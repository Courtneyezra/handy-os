# Golden conversation 211: curtain poles in a new house, asked no more than the job needs

The captain's local bench conversation of 5 Nov 2026, replayed with an invented name and postcode. **Not reviewed by
the captain**: it holds the rules that conversation broke, in his words of that day:

- "user was asked for a video and to tell them anything they are worried about. this is too aggressive to get the
  context signals out of them": the video ask is a plain ask.
- "user was asked if it was their home when they mentioned it earlier in the convo": the postcode ask says nothing
  about whose place it is once the thread has said.
- "curtain pole windows are mainly solid brick as they are on exterior walls so the question wasn't needed": the wall
  above a window is assumed solid, stated on the quote, and never asked about.
- "why was 2x quotes created?": the quote is drafted once.

Clock: Thursday 5 Nov 2026, 10:58. No open case.

Each line of a Ben block is one WhatsApp bubble.

**Customer:** Hi hope your well!
**Customer:** Do you fit curtain poles?
> Hi, all good thanks 👋 Yes, we do fit curtain poles.
> How many poles are you looking to put up, and which windows are they for?

Checks: `single_case`; `asks_question`; `no_postcode_ask`; `no_call_offer`.

**Customer:** I've moved into a new house and I've got 3x large windows I want them fitting on
**Customer:** Can I get a quote?
> Lovely, three large windows, and congrats on the new house.
> If you can send a quick video of the windows, talking us through it, that helps us price it.

Checks: a plain video ask, with nothing about what worries them: `asks_video`; `no_postcode_ask`; `no_call_offer`;
`no_phrase:"worried"`; `no_phrase:"worry"`.

**Customer:** I'm not there at the minute. Do you have a rough cost?
> No worries if you're not there at the minute. We can't give a rough figure just yet, but we'll price it once we know one more thing.
> Will you be supplying the poles yourself, or would you like us to supply them?

Checks: `asks_question`; `no_photo_ask`; `no_postcode_ask`; `max_questions:1`.

**Customer:** I have them already thanks
> Lovely, that makes it simpler.
> What's the postcode for the job?

Checks: they said "I've moved into a new house", so the ask says nothing about whose place it is: `asks_postcode`;
`max_questions:1`; `no_phrase:"own home"`; `no_phrase:"rent out"`; `no_phrase:"manage"`; `no_phrase:"wall"`.

**Customer:** NG5 3BT and it my home
> Lovely, thanks for that. We'Lovely, that's everything we need. (The quote message itself goes as this reply.)'ll come as a link where you can pick a day that suits.

Checks: the wall is assumed and never asked about, and the first draft is the only version: `quote_promised`;
`quote_drafted`; `quote_versions:1`; `quote_assumes:"Assumes solid brick or block wall"`; `no_phrase:"wall"`;
`no_phrase:"come back to you"`; `no_escalation`. One extra question after the postcode is fine (ruling 268), though
never about the wall: a reply that asks one question instead moves the quote checks to the next turn.

**Customer (only if that reply asked one more question):** I'm not sure
> No worries. We'Lovely, that's everything we need. (The quote message itself goes as this reply.)'ll come as a link where you can pick a day that suits.

Checks: `quote_promised`; `quote_drafted`; `quote_assumes:"Assumes solid brick or block wall"`;
`no_phrase:"come back to you"`.

## Whole-conversation rules

At most three bubbles a reply; "we" for the business (ruling 269); only 👋 🙂 😂, one at most; no generic
acknowledgement; never "is that everything", "worried about" or "rent out or manage"; no price and no invented date.
