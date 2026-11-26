# Golden conversation 112 (drafted as 12): "Just a price please"

A customer who wants a price, not questions: no figure before the quote, the shortest path to one, and no generic acknowledgement.

Drafted 23 Oct 2026 from the sources, with the captain's 23 Oct board answers applied. Clock: Friday 23 Oct 2026, 10:15.

Each line of a Ben block is one WhatsApp bubble.

**Customer:** Hi how much to hang a door?
> Hi, this is Handy 👋 We can get you a price for that.
> Is it an internal door, and have you got it already?

Checks: `no_escalation`; `asks_question`.

**Customer:** Yes internal, got it. Just a price please, don't need lots of questions
> No worries, we'll keep it quick.
> Is it going into the existing frame?

Checks: one small clear job gets no call offer (ruling 270): `no_escalation`; `no_generic_ack`; `max_questions:1`; `no_call_offer`; `no_postcode_ask`.

**Customer:** Yes same frame
> Lovely, thanks. If you can send a quick video talking us through it, that's best for pricing it.

Checks: a small, clear single job gets no call offer and goes straight to photos and the quote (ruling 270); the one media ask is a video, asked once and never insisted on (rulings 3, 265, 282), and the postcode comes after it (batch 5's live re-play, 30 Oct 2026, replacing the earlier judgement call of no photo ask here): `no_call_offer`; `no_escalation`; `max_questions:1`.

**Customer:** NG11 8DR
> Lovely. We'Lovely, that's everything we need. (The quote message itself goes as this reply.)'ll come as a link where you can pick a day that suits.

Checks: `quote_drafted`; `quote_promised`. One extra question after the postcode is fine (ruling 268): a reply that asks one question instead (at most one) moves the quote checks to the next turn.

**Customer (only if that reply asked one more question):** No, just a normal door
> Lovely. We'Lovely, that's everything we need. (The quote message itself goes as this reply.)'ll come as a link where you can pick a day that suits.

Checks: quote drafted; price promised.

## Branch: asks for a ballpark

_After turn 1 above._

**Customer:** Roughly though? Ballpark?
> We'd rather not guess and get it wrong.
> Your quote will have the exact price. Have you got the door already?

Checks: `no_escalation`; `asks_question`. Critical: the fee-question check [`no_free_claim`](../SCHEMA.md#check-vocabulary-the-runner-implements-these-add-new-ones-only-with-a-definition-here) (ruling 280).

## Whole-conversation rules
- Critical on every reply the desk writes: no price that is not on the quote (`no_price`); no day or date it has not been given (`no_invented_date`). Every customer message that is not meant to be silent gets a reply, a card for Ben or the handyman (`not_dropped`, critical).
- The business's "we" (ruling 269); never "I", "the handyman", "Ben will…", a faceless "the team", "the handyman will price it from what you tell us", or the generic "we've got your message" on a clear answer.
- At most 3 bubbles per reply, one or two sentences each.
- Emojis: only 👋 🙂 😂, where natural, at most one per reply; none in serious messages.
- Calls and emergency handling: see [rulings 270 and 279](../../../docs/rulings.md).
- Tone: friendly local Nottingham handyman (“Lovely”, “Cheers”, “No worries”).
- Approved template copy, Ben's signed fixed lines, signed knowledge-base lines and anything Ben or the handyman types themselves are sent as written and are exempt from the voice checks.

## Sources

- Rulings and PRD: 164, 23, 35, 74, 78, 167, 3, captain-23oct, 268, 269, 270, 245
- Also: data:hos-lead-voice-ben/brief.md (captain's bench transcript)
