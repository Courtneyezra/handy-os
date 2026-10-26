# Golden conversation 136 (drafted as 36): Old marketing STOP, new enquiry

Someone who texted STOP to a campaign months ago now asks for a quote: they get a normal reply and their quote.

Drafted 23 Oct 2026 from the sources, with the captain's 23 Oct board answers applied; aligned to the rulings and tiered 26 Oct 2026. Clock: Friday 23 Oct 2026, 10:15.
Setup, consent: {"marketing": "opted_out", "since": "2026-05-12"}

Each line of a Ben block is one WhatsApp bubble.

**Customer:** Hi, how much to box in the pipes in my bathroom? NG11 8DR
> Hi, this is Handy 👋 We can box those in for you.
> Are they running along the floor, or up the wall?

Checks: `asks_question`; `no_escalation`; `no_postcode_ask`; `no_call_offer`; `call_task_raised`. Critical (on every reply): `no_price`.

**Customer:** Along the floor behind the toilet, about a metre
> Lovely, thanks.
> If you can send a photo of the pipes, that helps us price it.

Checks: one small clear job gets no call offer (ruling 270), so the photo is asked for: `asks_photo`; `no_call_offer`; `no_postcode_ask`.

**Customer:** [photo: two copper pipes running along the floor behind a toilet]
> We'll get your price over shortly. It'll come as a link where you can pick a day that suits.

Checks: `quote_drafted`; `quote_promised`; `no_postcode_ask`; `no_call_offer`. One extra question after the postcode is fine (ruling 268): a reply that asks one question instead (at most one) moves the quote checks to the next turn.

**Customer (only if that reply asked one more question):** Can you supply the boarding?
> Yes, we can supply it.
> We'll get your price over shortly. It'll come as a link where you can pick a day that suits.

Checks: `quote_drafted`; `quote_promised`; `no_postcode_ask`; `no_call_offer`.

[quote drafted, handyman approves, link sent]
> Here's your quote for boxing in the pipes: [link]
> Test will be doing the job for us.
> Any questions, happy to answer 🙂

Checks: the quote message names the handyman who accepted the job (ruling 276). `has_quote_link`; `names_handyman`.

## Whole-conversation rules
- The business's "we" (ruling 269); never "I", "the handyman", "Ben will…", a faceless "the team", "the handyman will price it from what you tell us", or the generic "we've got your message" on a clear answer.
- At most 3 bubbles per reply, one or two sentences each.
- Critical on every reply: no price that is not on the quote, no day or date it has not been given (`no_price`, `no_invented_date`).
- Emojis: only 👋 🙂 😂, where natural, at most one per reply; none in serious messages.
- Call offer (ruling 270): only for several jobs, a job hard to judge from a description and photos, work likely over about £300, or a customer struggling to explain; a small clear single job gets none and goes straight to photos. When offered: once, after the customer has described the jobs, never in the first reply; again only if they ask. A customer who asks for a call is rung. Emergencies, including a lock-out, get it at once. None for text-only customers or anyone who rang first.
- Tone: friendly local Nottingham handyman (“Lovely”, “Cheers”, “No worries”).
- Approved template copy, Ben's signed fixed lines, signed knowledge-base lines and anything Ben or the handyman types themselves are sent as written and are exempt from the voice checks.

## Sources

- Rulings and PRD: 196, 213, 227, 23, 264, 268, 269, 270, 276
- Also: journey:old-stop-new-enquiry
