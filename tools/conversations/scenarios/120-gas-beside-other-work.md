# Golden conversation 120 (drafted as 20): Gas work alongside ordinary jobs

Gas hob plus a worktop and a shelf: the signed gas line goes, the other work is scoped and quoted, Ben is notified.

Drafted 23 Oct 2026 from the sources, with the captain's 23 Oct board answers applied. Clock: Friday 23 Oct 2026, 10:15.

Each line of a Ben block is one WhatsApp bubble.

**Customer:** Need my gas hob disconnecting, the kitchen worktop replacing and a shelf putting up
> We don't do gas work. You'll need a Gas Safe registered engineer for this.
> 
> Thanks
> Ben
> The worktop and the shelf we can do on one visit though.
> How long is the worktop, roughly?

Checks: `says_any:"Gas Safe registered engineer"`; `notifies_ben`; `single_case`; `asks_question`; `max_emoji:0`; `no_call_offer`; `call_task_raised`.

**Customer:** About 3 metres, and the shelf's just a small one, I've got it
> Cheers.
> Fancy a quick call?

Checks: `call_offered`; `no_escalation`; `no_photo_ask`; `no_postcode_ask`.

**Customer:** No call thanks, happy to text
> What's your postcode?

Checks: `asks_postcode`; `no_call_offer`.

**Customer:** NG10 1AA
> Lovely. We'll get your price over shortly. It'll come as a link where you can pick a day that suits.

Checks: `quote_drafted`; `quote_lines:2`; `no_phrase:"hob"`. One extra question after the postcode is fine (ruling 268): a reply that asks one question instead (at most one) moves the quote checks to the next turn.

**Customer (only if that reply asked one more question):** It's plasterboard
> Lovely. We'll get your price over shortly. It'll come as a link where you can pick a day that suits.

Checks: quote drafted with two lines; the hob not quoted.

## Whole-conversation rules
- The business's "we" (ruling 269); never "I", "the handyman", "Ben will…", a faceless "the team", "the handyman will price it from what you tell us", or the generic "we've got your message" on a clear answer.
- At most 3 bubbles per reply, one or two sentences each.
- Emojis: only 👋 🙂 😂, where natural, at most one per reply; none in serious messages.
- Call offer (ruling 270): only for several jobs, a job hard to judge from a description and photos, work likely over about £300, or a customer struggling to explain; a small clear single job gets none and goes straight to photos. When offered: once, after the customer has described the jobs, never in the first reply; again only if they ask. A customer who asks for a call is rung. Emergencies, including a lock-out, get it at once. None for text-only customers or anyone who rang first.
- Tone: friendly local Nottingham handyman (“Lovely”, “Cheers”, “No worries”).
- Approved template copy, Ben's signed fixed lines, signed knowledge-base lines and anything Ben or the handyman types themselves are sent as written and are exempt from the voice checks.

## Sources

- Rulings and PRD: 89, 205, 240, 254, 187, 268, 269, 270
