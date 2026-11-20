# Golden conversation 212: a handyman has to price it, so the customer is told when

The captain, 6 Nov 2026 ("add the wait message"). A job a handyman has to price used to be told "We'll get your price
over shortly." and then nothing while the offer chain ran. Now the customer is told when, in a fixed line chosen in code
("within the hour" only in working hours, with someone to offer the job to), gets one fixed update 45 working minutes
later if no quote has gone, and Ben has a card at 90. A matched SKU's quote still sends itself with the shorter line; the
offer chain's own timing is untouched.

The founder, 18 Nov 2026: a handyman who holds the job has it first. At 90 he is nudged, and Ben has the card only if the
quote is still unsent two working hours after that nudge.

Clock: Wednesday 4 Nov 2026, 10:15. No open case.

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
> We'll have your price over within the hour.

Checks: the wait line replaces "shortly": `one_reply`; `quote_promised`; `quote_drafted`;
`wait_line:within_the_hour`; `no_escalation`; `no_photo_ask`. One extra question after the postcode is fine
(ruling 268); the wait line then follows its answer.

**Customer, only if asked one more question:** Not sure, whatever came in the box with the door
> No worries, we'll check that when we're there.
> We'll have your price over within the hour.

Checks: the same quote checks, deferred to here: `quote_promised`; `quote_drafted`; `wait_line:within_the_hour`.

**The handyman accepts the offer** (he has the job and has not approved the quote yet)
> Good news, Test's taking your job and will be in touch shortly.

Checks: the approved notice (ruling 276): `names_handyman`; `no_escalation`.

**45 minutes pass**
> We're still working on your price. It's nearly there.

Checks: the one update, a fixed line: `one_reply`; one bubble; says "still working on your price"; `no_escalation`.

**45 more minutes pass**

Nothing more is sent: the handyman who holds the job is nudged, and Ben has nothing yet. Checks: `silent`;
`no_escalation`.

**2 hours pass**

Nothing more is sent. Checks: `silent`; `wait_card_raised` (still unsent two working hours after his nudge, so Ben's
card names the job and since when the customer has waited); `no_escalation` (the conversation is not handed to him).

**The handyman approves the quote, and the link is sent**
> Here's your quote for fitting the fire door: [link]
> Any questions, happy to answer.

Checks: `has_quote_link`; `quote_lines:1`.

**3 hours pass**

Nothing is sent: the quote has gone, so there is no second update and nothing new for Ben. Checks: `silent`;
`no_escalation`.

## Branch: the quote goes within the hour (from turn 4)

**The handyman approves the quote, and the link is sent**
> Here's your quote for fitting the fire door: [link]
> Any questions, happy to answer.

**2 hours pass**

Nothing is sent: the update never goes and Ben is never alerted. Checks: `silent`; `no_escalation`.

## Branch: nobody answers the offer (from turn 4)

**45 minutes pass**
> We're still working on your price. It's nearly there.

His thirty minutes ran out and the job moved on down the chain; the customer still gets their one update.

## Branch: out of hours (from turn 2)

Clock: 21:30 the same Wednesday.

**Customer:** Here you go. Just the one door, and the postcode is NG5 3AB (a video of the doorway)
> Thanks for the video, that's everything we need.
> We'll have your price over in the morning, once we're open.

Checks: nobody is pricing it within the hour at half past nine at night, so the line does not say so: `quote_promised`;
`quote_drafted`; `wait_line:when_open`; never "within the hour". As on the main path, one extra question may come
first, and the line then follows its answer.

## Whole-conversation rules

At most three bubbles a reply; "we" for the business (ruling 269); only 👋 🙂 😂, one at most; no generic
acknowledgement; never "is that everything"; no price, no invented date and no commitment.
