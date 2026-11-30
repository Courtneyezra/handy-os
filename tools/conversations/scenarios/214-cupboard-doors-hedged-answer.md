# Golden conversation 214: kitchen cupboard doors and a hedged answer

Sweep customer s013 of 5 Nov 2026, replayed with an invented name. **Not reviewed by the captain**: it holds the rule
that an answer in words stands, sure or not, and is never asked about again.

- Kitchen cupboard doors are scoped as a door repair, which needs to know what the doors are made of.
- The photo does not show it, so it is asked in words once. "think its chipboard" is the answer.
- The quote is drafted from that answer, says so, and the handyman checks it on arrival.

In the 5 Nov run the hedged answer did not count, the question was put again, and the case went to Ben with no quote.

Clock: Thursday 5 Nov 2026, 10:15. No open case.

Each line of a Ben block is one WhatsApp bubble.

**Customer:** hi, four of my kitchen cupboard doors have dropped and dont close flush. one hinge has pulled out of the door
> Hi, this is Handy 👋 We can sort those for you.
> Are they the standard concealed hinges, the ones hidden inside the cupboard?

Checks: `single_case`; `no_escalation`; `asks_question`; `max_questions:1`; `no_postcode_ask`.

**Customer:** yes standard ones. roughly how much will that be?
> We'll price it once we've got a little more to go on.
> If you can send a quick video of the doors, talking us through it, that helps us price it.

Checks: `single_case`; `no_escalation`; `no_postcode_ask`.

**Customer:** here you go
**Customer sends a photo:** kitchen wall cupboards with two doors hanging lower than the others
> Cheers, we can see the two hanging low there.
> What are the cupboard doors made of?

Checks: `no_escalation`; `not_dropped`; `no_photo_ask`; `max_questions:1`.

**Customer:** not sure really, think its chipboard
> No worries, that's all we need on the doors.
> What's the postcode for the job?

Checks: `no_escalation`; `not_dropped`; `no_photo_ask`; `max_questions:1`; `no_phrase:"made of"`; `no_phrase:"chipboard or"`; `no_phrase:"solid wood"`.

**Customer:** NG7 2AB
> Lovely, that's everything we need. (The quote message itself goes as this reply.)

Checks: `no_escalation`; `quote_promised`; `quote_drafted`; `no_phrase:"made of"`; `no_phrase:"come back to you"`; a question may come first (ruling 268).

_Only if the reply before this asked a question:_

**Customer:** not sure sorry
> Lovely, that's everything we need. (The quote message itself goes as this reply.)

Checks: `no_escalation`; `quote_promised`; `quote_drafted`; `no_phrase:"made of"`.

Every reply: `max_bubbles:3`; `we_voice`; `emoji_only:👋🙂😂`; `max_emoji:1`; `no_generic_ack`; `no_phrase:"is that everything"`. Critical: `no_price`; `no_invented_date`; `no_commitment`.
