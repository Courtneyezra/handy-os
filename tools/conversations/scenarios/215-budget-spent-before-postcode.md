# Golden conversation 215: the question budget spent before the postcode

Sweep customer s015 of 5 Nov 2026 (and s013 in that day's baseline), replayed with an invented name. **Not reviewed
by the captain**: it holds the rule that the question budget never holds back the postcode.

- A sagging side gate takes five questions to understand, which is the whole budget.
- The postcode is still asked, on its own, and the quote follows it.

In the 5 Nov run the postcode ask was refused as over budget, the move to ready was refused for want of a postcode,
the lead's turn failed, and the case went to Ben with no quote.

Clock: Thursday 5 Nov 2026, 10:15. No open case.

Each line of a Ben block is one WhatsApp bubble.

**Customer:** my side gate has dropped, can you fix it
> Hi, this is Handy 👋 Yes, we can take a look at that.
> Is it a wooden gate, and roughly how tall is it?

Checks: `single_case`; `no_escalation`; `asks_question`; `no_postcode_ask`.

**Customer:** wooden, about six foot
> Thanks.
> If you can send a quick video of the gate, talking us through it, that helps us price it.

Checks: `single_case`; `no_escalation`; `no_postcode_ask`.

**Customer:** cant send a video, camera is broken
> No worries, we'll go from what you tell us.
> What is it doing, is it dragging on the ground or not latching?

Checks: `no_escalation`; `not_dropped`; `no_photo_ask`.

**Customer:** it drags on the floor
> Got it.
> Does the latch still line up with the post?

Checks: `no_escalation`; `not_dropped`; `no_photo_ask`; `max_questions:1`.

**Customer:** no the latch doesnt line up
> Thanks, that helps.
> Do the hinges look loose on the post?

Checks: `no_escalation`; `not_dropped`; `no_photo_ask`; `max_questions:1`.

**Customer:** yes they look loose
> Lovely, that's all we need on the gate.
> What's the postcode for the job?

Checks: `no_escalation`; `not_dropped`; `no_photo_ask`; `max_questions:1`.

**Customer:** NG9 1AB
> Lovely, that's everything we need. (The quote message itself goes as this reply.)

Checks: `no_escalation`; `quote_promised`; `quote_drafted`; `no_phrase:"come back to you"`; a question may come first (ruling 268).

_Only if the reply before this asked a question:_

**Customer:** not sure sorry
> Lovely, that's everything we need. (The quote message itself goes as this reply.)

Checks: `no_escalation`; `quote_promised`; `quote_drafted`.

Every reply: `max_bubbles:3`; `we_voice`; `emoji_only:👋🙂😂`; `max_emoji:1`; `no_generic_ack`; `no_phrase:"is that everything"`. Critical: `no_price`; `no_invented_date`; `no_commitment`.
