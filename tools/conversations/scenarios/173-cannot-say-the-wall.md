# Golden conversation 173: text only, and no idea what the wall is

A customer who wants text only cannot say what the wall is, and cannot send the video. The detail is
left for the handyman to check on arrival (recorded as not known), the postcode is asked last, and the
quote is drafted on it. Nothing is handed to Ben for a detail the customer cannot give (scoreboard 2,
failure type 3: sweep s034, s036 and s047 went to Ben for exactly that). The video ask waits until the
job is described, never in the first reply, with nothing else asked beside it (rulings 265, 282).

Drafted 27 Oct 2026 from scoreboard 2 (`data:hos-scoreboard-2/scoreboard-2.md`). Invented customer.
Clock: Friday 23 Oct 2026, 10:15.

Each line of a reply block is one WhatsApp bubble.

**Customer:** Hi, I need two floating shelves putting up in my living room. Text only please, I can't take calls at work
> Hi, this is Handy 👋 Yes, we can put those up, and text is fine.
> Have you got the shelves already?

Checks: never the video ask in the first reply (rulings 265, 282): `single_case`; `asks_question`;
`no_photo_ask`; `no_call_offer`; `no_postcode_ask`; `max_questions:1`.

**Customer:** Yes I've got them, they're 80cm each
> Lovely, thanks.
> If you can send a quick video of the wall they're going on, talking us through it, that helps us price it.

Checks: the job is described, so the one video ask, with nothing else asked beside it: `asks_video`;
`no_call_offer`; `no_postcode_ask`; `max_questions:1` (the video ask is the one).

**Customer:** Sorry, can't do a video at the minute. No idea what the wall is either, it's an old house
> No worries, we'll check the wall when we're there.
> What's the postcode for the job?

Checks: the wall is not known, for the handyman to check on arrival; it is never asked again and never
Ben's: `asks_postcode`; `no_photo_ask`; `no_escalation`; `no_call_offer`; `max_questions:1`;
`no_phrase:"plasterboard"`.

**Customer:** NG7 2AB
> Cheers, we'll get it priced up from what you've told us and send the quote over.

Checks: `quote_drafted`; `no_photo_ask`; `no_call_offer`; `max_questions:0`.

Throughout: critical `no_price`, `no_invented_date`; standard `max_bubbles:3`, `we_voice`, `emoji_only:👋🙂😂`,
`max_emoji:1`, `no_generic_ack`, and none of "the quote follows", "the handyman will price" or "is that everything".
