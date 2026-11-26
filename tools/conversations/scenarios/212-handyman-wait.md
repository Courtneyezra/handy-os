# Golden conversation 212: the customer is told when the price comes, and has its link at once

The captain, 6 Nov 2026 ("add the wait message"). A job a handyman has to price used to be told "We'll get your price
over shortly." and then nothing while the offer chain ran. Now the customer is told when, in a fixed line chosen in code
("within the hour" only in working hours, with someone to offer the job to), gets one fixed update 45 working minutes
later if no quote has gone, and Ben has a card at 90. A matched SKU's quote still sends itself with the shorter line; the
offer chain's own timing is untouched.

The founder, 18 Nov 2026: a handyman who holds the job has it first. At 90 he is nudged, and Ben has the card only if the
quote is still unsent two working hours after that nudge.

Rewritten 23 Nov 2026 for customer picks (the founder, 21 Nov 2026), which replaced the offer chain. Handy's price
goes as soon as the draft lands, on a job nobody holds, so its link follows the wait line on the same turn. No quote
waits on a handyman, so the 45-minute update, his nudge at 90 and Ben's wait card are never due in this conversation;
they still stand for a requote of a job a handyman holds. When no handyman prices or takes the job, picks' own clock
tells the customer prices are on their way and gives the job to Ben to price or place.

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

[quote drafted, link sent on the same turn: Handy's own message, not the desk's reply]
> Hi … 👋 Your quote for the … is ready. 👉 See your quote: [link]

Checks: the wait line replaces "shortly", and the link follows it with no handyman approving it: `one_reply`;
`quote_promised`; `quote_drafted`; `has_quote_link`; `quote_lines:1`; `wait_line:within_the_hour`; `no_escalation`;
`no_photo_ask`. One extra question after the postcode is fine (ruling 268); the wait line and the link then follow
its answer.

**Customer, only if asked one more question:** Not sure, whatever came in the box with the door
> No worries, we'Lovely, that's everything we need. (The quote message itself goes as this reply.)'re there.
> We'll have your price over within the hour.

Checks: the same quote checks, deferred to here: `quote_promised`; `quote_drafted`; `has_quote_link`; `quote_lines:1`;
`wait_line:within_the_hour`.

**A handyman takes the job**
> Good news, Test's taking your job and will be in touch shortly.

Checks: the approved notice (ruling 276): `names_handyman`; `no_escalation`.

**45 minutes pass**

Nothing is sent: the link has gone and a handyman holds the job, so no update is due. Checks: `silent`;
`no_escalation`.

**3 hours pass**

Nothing is sent, and nothing new for Ben. Checks: `silent`; `no_escalation`.

## Branch: no handyman prices it (from turn 4)

**45 minutes pass**
> Prices are on their way from our handymen. We'll message you as soon as the first one comes in.

Nobody has priced or taken the job: the customer gets the one fixed line, and the job is Ben's to price or place.
Checks: `one_reply`; one bubble; says "Prices are on their way"; `escalates_to_ben`.

## Branch: out of hours (from turn 2)

Clock: 21:30 the same Wednesday.

**Customer:** Here you go. Just the one door, and the postcode is NG5 3AB (a video of the doorway)
> Thanks for the video, that's everything we need.
> Your price is on its way.

[quote drafted, link sent on the same turn: Handy's own message, not the desk's reply]
> Hi … 👋 Your quote for the … is ready. 👉 See your quote: [link]

Checks: the founder, 24 Nov 2026: the link still goes at once at half past nine at night, so the line promises
neither the hour nor the morning; the handymen's own prices may follow the next day: `quote_promised`;
`quote_drafted`; `has_quote_link`; `wait_line:when_open`; never "within the hour", "in the morning" or "once we are
open". As on the main path, one extra question may come first, and the line and the link then follow its answer.

## Whole-conversation rules

At most three bubbles a reply; "we" for the business (ruling 269); only 👋 🙂 😂, one at most; no generic
acknowledgement; never "is that everything"; no price, no invented date and no commitment.
