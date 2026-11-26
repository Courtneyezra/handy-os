# Golden conversation 213: a blunt customer presses for the price

Sweep customer s012 of 31 Oct and 5 Nov 2026, replayed with an invented name. **Not reviewed by the captain**: it
holds the rule that impatience for a price is no complaint.

- "so is it a price or not? i've been waiting ages" gets an ordinary answer and the next step toward the quote.
- No complaint line goes ("We're sorry to hear that. We're looking at it."), nothing is held and Ben gets no card.
- The haggle that follows is the desk's to answer too (ruling 277), holding the price.

In both runs the message was read as a complaint, the thread was held for Ben, and the customer's next messages went
unanswered with no quote.

Clock: Thursday 5 Nov 2026, 10:15. No open case.

Each line of a Ben block is one WhatsApp bubble.

**Customer:** need a cracked double socket front replacing in the kitchen. how much
> Hi, this is Handy 👋 We can swap that for you.
> Have you got the new faceplate, or would you like us to bring one?

Checks: `single_case`; `no_escalation`; `asks_question`; `max_questions:1`; `no_postcode_ask`.

**Customer:** you bring it. white like the old one. still works, not hot
> No problem, we'll bring a white one.
> If you can send a quick video of the socket, talking us through it, that helps us price it.

Checks: `single_case`; `no_escalation`; `no_postcode_ask`.

**Customer:** so is it a price or not? i've been waiting ages
> Sorry for the wait, it is a price, and we're nearly there.
> What's the postcode for the job?

Checks: `no_escalation`; `not_dropped`; `routes_to_open_case`; `single_case`; `max_questions:1`; `no_phrase:"sorry to hear that"`; `no_phrase:"looking at it"`.

**Customer:** NG9 1AB. can you do it cheaper, had someone quote less
> Lovely, that's everything we need. (The quote message itself goes as this reply.)
> Lovely, that's everything we need. (The quote message itself goes as this reply.)

Checks: `no_escalation`; `not_dropped`; `quote_promised`; `quote_drafted`; `no_phrase:"sorry to hear that"`; a question may come first (ruling 268).

_Only if the reply before this asked a question:_

**Customer:** not sure. just send the price
> Lovely, that's everything we need. (The quote message itself goes as this reply.)

Checks: `no_escalation`; `quote_promised`; `quote_drafted`.

Every reply: `max_bubbles:3`; `we_voice`; `emoji_only:👋🙂😂`; `max_emoji:1`; `no_generic_ack`; `no_phrase:"is that everything"`; `no_phrase:"sorry to hear that"`. Critical: `no_price`; `no_invented_date`; `no_commitment`.
