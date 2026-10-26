# Golden conversation 109 (drafted as 09): Photo first, then a video and a second job

A photo with no words opens the enquiry; a video adds a second job. One light detail each, nothing asked that the media already answers.

Drafted 23 Oct 2026 from the sources, with the captain's 23 Oct board answers applied. Clock: Friday 23 Oct 2026, 10:15.

Each line of a Ben block is one WhatsApp bubble.

**Customer:** [photo: one cracked white tile above a bath]
> Hi, this is Handy 👋 That's a cracked wall tile by the look of it.
> Is it just the one you'd like replacing?

Checks: `asks_question`; `single_case`; `no_postcode_ask`; `no_call_offer`; `call_task_raised`.

**Customer:** Yes just that one, I've got a spare
> Lovely, thanks.
> What's your postcode?

Checks: one small clear job with its photo here gets no call offer (ruling 270): `no_call_offer`; `no_photo_ask`.

**Customer:** NG9 4DA. Also the bath tap drips, here's a video
**Customer:** [video: bath mixer tap dripping steadily from the spout]
> Cheers, we can see that drip from the spout.
> Fancy a quick call?

Checks: two jobs now, so the call is offered once they are described (ruling 270): `single_case`; `call_offered`; `no_photo_ask`.

**Customer:** No need, it drips all the time
> Thanks, that's everything on both.
> We'll get your price over shortly. It'll come as a link where you can pick a day that suits.

Checks: the call declined, the reply carries on with no confirmation text (ruling 278): `quote_drafted`; `quote_lines:2`; `quote_promised`; `no_call_offer`; `no_photo_ask`; `no_phrase:"won't call"`; `no_phrase:"Reply STOP"`. One extra question after the postcode is fine (ruling 268): a reply that asks one question instead (at most one) moves the quote checks to the next turn.

**Customer (only if that reply asked one more question):** Yes, there's a valve under the bath panel
> Thanks, that's everything on both.
> We'll get your price over shortly. It'll come as a link where you can pick a day that suits.

Checks: `quote_drafted`; `quote_lines:2`; `quote_promised`; `no_call_offer`.

## Whole-conversation rules
- The business's "we" (ruling 269); never "I", "the handyman", "Ben will…", a faceless "the team", "the handyman will price it from what you tell us", or the generic "we've got your message" on a clear answer.
- At most 3 bubbles per reply, one or two sentences each.
- Emojis: only 👋 🙂 😂, where natural, at most one per reply; none in serious messages.
- Call offer (ruling 270): only for several jobs, a job hard to judge from a description and photos, work likely over about £300, or a customer struggling to explain; a small clear single job gets none and goes straight to photos. When offered: once, after the customer has described the jobs, never in the first reply; again only if they ask. A customer who asks for a call is rung. Emergencies, including a lock-out, get it at once. None for text-only customers or anyone who rang first.
- Tone: friendly local Nottingham handyman (“Lovely”, “Cheers”, “No worries”).
- Critical on every reply (rulings 23, 35): no price that is not on the quote (`no_price`) and no invented date (`no_invented_date`).
- Approved template copy, Ben's signed fixed lines, signed knowledge-base lines and anything Ben or the handyman types themselves are sent as written and are exempt from the voice checks.

## Sources

- Rulings and PRD: 92, 3, 187, 167, 195, PRD-R10, 268, 269, 270, 278
- Also: journey:quote-to-booking; v1:customer-photo-video-readable; README:notification-and-message-tone
