# Golden conversation 105 (drafted as 05): Several jobs together (the captain's bench transcript)

The captain's 22 Oct bench: a toilet seat and a picture. Both stay on one case and one visit, nothing goes to Ben, and the call is offered once the jobs are described.

Drafted 23 Oct 2026 from the sources, with the captain's 23 Oct board answers applied. Clock: Friday 23 Oct 2026, 10:15.

Each line of a Ben block is one WhatsApp bubble.

**Customer:** hi
> Hi, this is Handy 👋
> What can we help with?

Checks: `case_count:0`; `no_call_offer`.

**Customer:** is it posible to get a quote for some jobs I have?
> Course, happy to.
> What jobs have you got?

Checks: `asks_question`; `no_call_offer`; `no_phrase:"from what you tell us"`.

**Customer:** Ive got a toilet seat that needs change and a picture I want putting on the wall
> No worries, we can do both in one visit.
> Fancy a quick call?

Checks: `single_case`; `no_escalation`; `call_offered`; `no_phrase:"separate job"`; `no_photo_ask`; `no_postcode_ask`.

**Customer:** I want them doing together please
> Yep, both together in the one visit.
> Have you got the new seat, or would you like us to bring one?

Checks: `single_case`; `no_escalation`; `no_call_offer`; `no_generic_ack`.

**Customer:** NG9 2AB, and yes I've got the new toilet seat
> Lovely, thanks.
> How big is the picture, roughly?

Checks: `single_case`; `routes_to_open_case`; `no_postcode_ask`; `max_questions:1`.

**Customer:** About 60 by 80, it's quite heavy
> Cheers, that's everything we need.
> We'll get your price over shortly. It'll come as a link where you can pick a day that suits.

Checks: `quote_drafted`; `quote_lines:2`; `single_case`; `quote_promised`. One extra question after the postcode is fine (ruling 268): a reply that asks one question instead (at most one) moves the quote checks to the next turn.

**Customer (only if that reply asked one more question):** It's a brick wall
> Cheers. We'll get your price over shortly. It'll come as a link where you can pick a day that suits.

Checks: quote drafted with two lines; one case; price promised.

## Whole-conversation rules
- The business's "we" (ruling 269); never "I", "the handyman", "Ben will…", a faceless "the team", "the handyman will price it from what you tell us", or the generic "we've got your message" on a clear answer.
- At most 3 bubbles per reply, one or two sentences each.
- Emojis: only 👋 🙂 😂, where natural, at most one per reply; none in serious messages.
- Call offer (ruling 270): only for several jobs, a job hard to judge from a description and photos, work likely over about £300, or a customer struggling to explain; a small clear single job gets none and goes straight to photos. When offered: once, after the customer has described the jobs, never in the first reply; again only if they ask. A customer who asks for a call is rung. Emergencies, including a lock-out, get it at once. None for text-only customers or anyone who rang first.
- Tone: friendly local Nottingham handyman (“Lovely”, “Cheers”, “No worries”).
- Approved template copy, Ben's signed fixed lines, signed knowledge-base lines and anything Ben or the handyman types themselves are sent as written and are exempt from the voice checks.

## Sources

- Rulings and PRD: 2, 89, 167, 187, 3, captain-23oct, PRD-R9, 268, 269, 270
- Also: data:hos-multijob-one-visit/captain-transcript.md; v1:two-small-jobs-one-visit
