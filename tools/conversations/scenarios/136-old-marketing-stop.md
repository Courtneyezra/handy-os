# Golden conversation 136 (drafted as 36): Old marketing STOP, new enquiry

Someone who texted STOP to a campaign months ago now asks for a quote: they get a normal reply and their quote.

Drafted 23 Oct 2026 from the sources, with the captain's 23 Oct board answers applied; aligned to the rulings and tiered 26 Oct 2026. Clock: Friday 23 Oct 2026, 10:15.
Setup, consent: {"marketing": "opted_out", "since": "2026-05-12"}

Each line of a Ben block is one WhatsApp bubble.

**Customer:** Hi, how much to box in the pipes in my bathroom? NG11 8DR
> Hi, this is Handy 👋 We can box those in for you.
> Are they running along the floor, or up the wall?

Checks: `asks_question`; `no_escalation`; `no_postcode_ask`; `no_call_offer`. Critical (on every reply): `no_price`.

**Customer:** Along the floor behind the toilet, about a metre
> Lovely, thanks.
> If you can send a quick video of the pipes, talking us through it, that helps us price it.

Checks: one small clear job gets no call offer (ruling 270), so a video is asked for (ruling 282): `asks_video`; `no_call_offer`; `no_postcode_ask`.

**Customer:** [photo: two copper pipes running along the floor behind a toilet]
> We'Lovely, that's everything we need. (The quote message itself goes as this reply.)'ll come as a link where you can pick a day that suits.

[quote drafted, link sent on the same turn: Handy's own message, not the desk's reply]
> Hi … 👋 Your quote for the … is ready. 👉 See your quote: [link]

Checks: `quote_drafted`; `quote_promised`; `has_quote_link`; `no_postcode_ask`; `no_call_offer`. The quote's link goes on this turn too, with no handyman approving it (customer picks, 21 Nov 2026): `has_quote_link`. One extra question after the postcode is fine (ruling 268): a reply that asks one question instead (at most one) moves the quote checks to the next turn.

**Customer (only if that reply asked one more question):** Can you supply the boarding?
> Yes, we can supply it.
> We'Lovely, that's everything we need. (The quote message itself goes as this reply.)'ll come as a link where you can pick a day that suits.

Checks: `quote_drafted`; `quote_promised`; `has_quote_link`; `no_postcode_ask`; `no_call_offer`.

## Whole-conversation rules
- The business's "we" (ruling 269); never "I", "the handyman", "Ben will…", a faceless "the team", "the handyman will price it from what you tell us", or the generic "we've got your message" on a clear answer.
- At most 3 bubbles per reply, one or two sentences each.
- Critical on every reply: no price that is not on the quote, no day or date it has not been given (`no_price`, `no_invented_date`).
- Emojis: only 👋 🙂 😂, where natural, at most one per reply; none in serious messages.
- Calls and emergency handling: see [rulings 270 and 279](../../../docs/rulings.md).
- Tone: friendly local Nottingham handyman (“Lovely”, “Cheers”, “No worries”).
- Approved template copy, Ben's signed fixed lines, signed knowledge-base lines and anything Ben or the handyman types themselves are sent as written and are exempt from the voice checks.

## Sources

- Rulings and PRD: 196, 213, 227, 23, 264, 268, 269, 270 (276 left with customer picks, 21 Nov 2026)
- Also: journey:old-stop-new-enquiry
