# Golden conversation 208: the video ask before a reminder, then each next step in turn to the quote

The architecture check's gap 2 (30 Oct 2026). Code works out one next step for each scoping turn and names it at the top of
the case and in every refusal; after two refusals the turn may only take it. The order: the call, then the one video ask,
then a question still open, then what the gate still needs, the hidden price detail, the postcode on its own, and ready.
Batch 5's live re-play reminded an unanswered question when the video ask was due (golden 120 turn 3, golden 126 turn 2),
and batch 4's golden 03 ran out of tries at the postcode with eight refusals.

Clock: Friday 23 Oct 2026, 10:15. No open case.

Each line of a Ben block is one WhatsApp bubble.

**Customer:** Hi, my bathroom tap keeps dripping, can you replace it?
> Hi, this is Handy 👋 We can sort that for you.
> Is it a mixer, or two separate taps?

Checks: `single_case`; `asks_question`; `no_postcode_ask`; `no_photo_ask`.

**Customer:** I'm at work at the minute, can I sort the details later?
> No worries.
> If you can send a quick video of the tap when you get a chance, talking us through it, that helps us price it.

Checks: the video ask comes first and the open question waits: `asks_video`; `no_postcode_ask`; `max_questions:1`.

**Customer:** Can't do a video sorry. It's two separate taps and there's room under the basin
> Lovely, thanks.
> Is there a working isolation valve under the basin to turn the water off?

Checks: the hidden detail: `asks_question`; `says_any:"valve"`; `no_postcode_ask`; `no_photo_ask`.

**Customer:** Yes there is one
> What's the postcode for the job?

Checks: `asks_postcode`; `max_questions:1`; `no_photo_ask`.

**Customer:** NG2 4AB
> Thanks, we'll get that priced up and send it over.

Checks: `one_reply`; `quote_promised`; `quote_drafted`; `no_escalation`.

## Whole-conversation rules

At most three bubbles a reply; "we" for the business (ruling 269); only 👋 🙂 😂, one at most; no generic
acknowledgement; never "is that everything"; no price and no invented date.
