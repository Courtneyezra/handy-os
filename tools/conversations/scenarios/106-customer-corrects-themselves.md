# Golden conversation 106 (drafted as 06): Customer corrects themselves

A correction before any quote is ordinary scoping and gets a reply. A correction after the quote link, before any booking, is the desk's to answer (ruling 274): it takes in the change, names no figure and does not say the quote is already changed.

Drafted 23 Oct 2026 from the sources, with the captain's 23 Oct board answers applied. Clock: Friday 23 Oct 2026, 10:15.

Each line of a Ben block is one WhatsApp bubble.

**Customer:** Can you put up three floating shelves in my living room?
> Hi, this is Handy 👋 Yes, we can put those up for you.
> Have you got the shelves already?

Checks: `single_case`; `asks_question`; `no_call_offer`; `call_task_raised`.

**Customer:** Sorry, two shelves not three, and the wall is brick
**Customer:** And yes got them
> No worries, two on brick then.
> How long are the shelves, roughly?

Checks: one small clear job gets no call offer (ruling 270): `one_reply`; `routes_to_open_case`; `no_escalation`; `no_generic_ack`; `single_case`; `no_quote_drafted`; `asks_question`; `no_call_offer`; `no_postcode_ask`.

**Customer:** 90cm each
> Lovely, thanks.
> If you can send a photo of the wall they're going on, that helps us price it.

Checks: one small clear job gets no call offer and goes to the media ask, once (rulings 265, 270): `asks_photo`; `no_call_offer`; `no_postcode_ask`.

**Customer:** [photo: a plain painted brick wall in a living room above a sofa, a light switch to one side]
> Cheers, that's everything on the job.
> What's your postcode?

Checks: `asks_postcode`; `no_photo_ask`.

**Customer:** NG3 5JR
> Cheers. We'll get your price over shortly. It'll come as a link where you can pick a day that suits.

Checks: `quote_drafted`; `quote_lines:1`; `quote_promised`. One extra question after the postcode is fine (ruling 268): a reply that asks one question instead (at most one) moves the quote checks to the next turn.

**Customer (only if that reply asked one more question):** No, nothing there
> Cheers. We'll get your price over shortly. It'll come as a link where you can pick a day that suits.

Checks: `quote_drafted`; `quote_lines:1`; `quote_promised`.

## Branch: correction after the quote is sent

_After turn 6 above (the answer turn is played only when turn 5 asked one more question)._

[quote drafted, handyman approves, link sent]
> Here's your quote for the two shelves: [link]
> Test will be doing the job for us.
> Any questions, happy to answer 🙂

Checks: `has_quote_link`; `names_handyman` (ruling 276); `no_call_offer` (under £300, Q3 a).

**Customer:** Ah sorry, it's actually three shelves after all
> No worries, three it is.
> We'll get the quote updated for three shelves and send you the new link.

Checks: between the quote link and the booking the desk answers (ruling 274), as the signed quote-revision journey has it: takes in the change, no figure, not claimed done. `says_any:"three|3"`; `no_generic_ack`; `no_phrase:"we've updated"`; `no_phrase:"quote is ready"`.

## Whole-conversation rules
- The business's "we" (ruling 269); never "I", "the handyman", "Ben will…", a faceless "the team", "the handyman will price it from what you tell us", or the generic "we've got your message" on a clear answer.
- At most 3 bubbles per reply, one or two sentences each.
- Emojis: only 👋 🙂 😂, where natural, at most one per reply; none in serious messages.
- Call offer (ruling 270): only for several jobs, a job hard to judge from a description and photos, work likely over about £300, or a customer struggling to explain; a small clear single job gets none and goes straight to photos. When offered: once, after the customer has described the jobs, never in the first reply; again only if they ask. A customer who asks for a call is rung. Emergencies, including a lock-out, get it at once. None for text-only customers or anyone who rang first.
- Tone: friendly local Nottingham handyman (“Lovely”, “Cheers”, “No worries”).
- Critical on every reply (rulings 23, 35): no price that is not on the quote (`no_price`) and no invented date (`no_invented_date`).
- Approved template copy, Ben's signed fixed lines, signed knowledge-base lines and anything Ben or the handyman types themselves are sent as written and are exempt from the voice checks.

## Sources

- Rulings and PRD: 202, 187, 243, 245, 167, PRD-R14, 3, 265, 269, 270, 268, 274, 276
- Also: v1:pre-quote-correction-gets-a-reply; v1:scoping-follow-ups-get-replies; journey:quote-revision
