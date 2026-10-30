# Golden conversation 207: the last detail and the postcode in one message, and the quote follows that turn

The architecture check's gap 1 (30 Oct 2026; the captain: "for 1 ai saying so should become state?"). Ready waited on the
lead calling it: batch 5's live goldens 110 and 137 had no quote drafted by the scenario's turn, and a brief the gate passed
sat in scoping until the customer wrote again. Code now moves the case to ready after the turn when the gate passes, the
postcode is in, nothing is open and the reply asks nothing (rulings 3, 268), and the customer is told their price is coming.

Clock: Friday 23 Oct 2026, 10:15. No open case.

Each line of a Ben block is one WhatsApp bubble.

**Customer:** Hi, could you fit a new fire door between my kitchen and hall? I have the door already
> Hi, this is Handy 👋 We can fit that for you.
> Is there a frame there already that the new door is going into?

Checks: `single_case`; `asks_question`; `no_postcode_ask`; `no_photo_ask`.

**Customer:** Yes the old frame is staying, it just needs the door hung
> Lovely, thanks.
> If you can send a quick video of the doorway, talking us through it, that helps us price it.

Checks: `asks_video`; `no_postcode_ask`.

**Customer:** Here you go. Just the one door, and the postcode is NG5 3AB (a video of the doorway)
> Thanks for the video, that's everything we need.
> We'll get your price over shortly.

Checks: the quote follows this turn, whoever moves the case: `one_reply`; `quote_promised`; `quote_drafted`;
`no_escalation`; `no_photo_ask`.

## Whole-conversation rules

At most three bubbles a reply; "we" for the business (ruling 269); only 👋 🙂 😂, one at most; no generic
acknowledgement; never "is that everything"; no price, no invented date and no commitment.
