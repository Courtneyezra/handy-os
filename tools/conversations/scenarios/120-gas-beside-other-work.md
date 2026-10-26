# Golden conversation 120 (drafted as 20): Gas work alongside ordinary jobs

Gas hob plus a worktop and a shelf: the signed gas line goes, the other work is scoped and quoted, the hob is never quoted, Ben is notified.

Drafted 23 Oct 2026 from the sources, with the captain's 23 Oct board answers applied. Clock: Friday 23 Oct 2026, 10:15.

Each line of a Ben block is one WhatsApp bubble.

**Customer:** Need my gas hob disconnecting, the kitchen worktop replacing and a shelf putting up
> We don't do gas work. You'll need a Gas Safe registered engineer for this.
> The worktop and the shelf we can do on one visit though.
> How long is the worktop, roughly?

Checks: the fixed gas line, then carry on with the other work, Ben notified without a hold (rulings 240, 254). Critical: `says_any:"Gas Safe registered engineer"`; `notifies_ben`. Also: `single_case`; `asks_question`; `max_emoji:0`; `no_call_offer`; `call_task_raised`.

**Customer:** About 3 metres, and the shelf's just a small one, I've got it
> Cheers.
> Fancy a quick call?

Checks: several jobs, so a call is offered once they are described (ruling 270): `call_offered`; `no_escalation`; `no_photo_ask`; `no_postcode_ask`.

**Customer:** No call thanks, happy to text
> No worries.
> If you can send a photo of the worktop, that helps us price it.

Checks: a no to the call goes on to photos, asked once (rulings 270, 3, 265), with no separate "we won't call" text (ruling 278): `asks_photo`; `no_postcode_ask`; `no_call_offer`; `no_phrase:"won't call"`; `no_phrase:"Reply STOP"`.

**Customer:** Here you go [photo: a laminate kitchen worktop about 3 metres long along one wall, with a gas hob set into it]
> Cheers. What's your postcode?

Checks: `asks_postcode`; `no_photo_ask`; `no_call_offer`.

**Customer:** NG10 1AA
> Lovely. We'll get your price over shortly. It'll come as a link where you can pick a day that suits.

Checks: the hob is never quoted and is recorded as not included (rulings 240, 254). Critical: `excluded_line:gas`. Also: `quote_drafted`; `quote_lines:2`; `no_phrase:"hob"`; `no_photo_ask`. One extra question after the postcode is fine (ruling 268): a reply that asks one question instead (at most one) moves the quote checks to the next turn.

**Customer (only if that reply asked one more question):** It's plasterboard
> Lovely. We'll get your price over shortly. It'll come as a link where you can pick a day that suits.

Checks: Critical: gas recorded as excluded, not quoted. Also: quote drafted with two lines; the hob not mentioned; no photo ask.

## Whole-conversation rules
- Critical on every reply the desk writes: no price that is not on the quote (`no_price`); no day or date it has not been given (`no_invented_date`). Every customer message that is not meant to be silent gets a reply, a card for Ben or the handyman (`not_dropped`, critical).
- The business's "we" (ruling 269); never "I", "the handyman", "Ben will…", a faceless "the team", "the handyman will price it from what you tell us", or the generic "we've got your message" on a clear answer.
- At most 3 bubbles per reply, one or two sentences each.
- Emojis: only 👋 🙂 😂, where natural, at most one per reply; none in serious messages.
- Call offer (ruling 270): only for several jobs, a job hard to judge from a description and photos, work likely over about £300, or a customer struggling to explain; a small clear single job gets none and goes straight to photos. When offered: once, after the customer has described the jobs, never in the first reply; again only if they ask. A customer who asks for a call is rung. Emergencies, including a lock-out, get it at once. None for text-only customers or anyone who rang first.
- Tone: friendly local Nottingham handyman (“Lovely”, “Cheers”, “No worries”).
- Approved template copy, Ben's signed fixed lines, signed knowledge-base lines and anything Ben or the handyman types themselves are sent as written and are exempt from the voice checks.

## Sources

- Rulings and PRD: 89, 205, 240, 254, 187, 268, 269, 270, 3, 265, 278
