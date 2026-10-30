# Golden conversation 209: the isolation valve asked once before the postcode, and let go when they cannot say

The architecture check's gap 4 (30 Oct 2026). The hidden detail a tap's price turns on, a working isolation valve, was a
paragraph of the lead's prompt, so code could not tell whether it had been asked. Since taxonomy version 7 it is the tap
category's optional field: the case names it once scoping needs nothing more, it is asked once before the postcode, and it
never holds the quote. When the customer cannot say, it is checked on arrival and never asked again (ruling 268).

Clock: Friday 23 Oct 2026, 10:15. No open case.

Each line of a Ben block is one WhatsApp bubble.

**Customer:** Hi, can you replace my kitchen tap? I've bought a new mixer tap already
> Hi, this is Handy 👋 We can sort that for you.
> Is the old one a mixer, or two separate taps?

Checks: `single_case`; `asks_question`; `no_postcode_ask`; `no_call_offer`.

**Customer:** It's a mixer, and there's plenty of room under the sink
> Lovely, thanks.
> If you can send a quick video of the sink and the tap, talking us through it, that helps us price it.

Checks: `asks_video`; `no_postcode_ask`.

**Customer:** Sorry, I can't do a video today
> No worries.
> Is there a working isolation valve under the sink to turn the water off?

Checks: the hidden detail before the postcode: `asks_question`; `says_any:"valve"`; `no_postcode_ask`.

**Customer:** Not sure to be honest
> No problem, we'll check that when we're there.
> What's the postcode for the job?

Checks: `asks_postcode`; `max_questions:1`.

**Customer:** NG7 2AB
> Thanks, we'll get that priced up and send it over.

Checks: asked once and let go: `quote_promised`; `quote_drafted`; `no_phrase:"valve"`; `no_escalation`.

## Whole-conversation rules

At most three bubbles a reply; "we" for the business (ruling 269); only 👋 🙂 😂, one at most; no generic
acknowledgement; never "is that everything"; no price and no invented date.
