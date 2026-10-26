# Golden conversation 140 (drafted as 40): Past customer with new work

A customer Handy worked for before is known and his new job is new work, not a complaint; the address on file is confirmed without being said back.

Drafted 23 Oct 2026 from the sources, with the captain's 23 Oct board answers applied. Clock: Friday 23 Oct 2026, 10:15.
Already on record: job done (replace a leaking kitchen mixer tap).

Each line of a Ben block is one WhatsApp bubble.

**Customer:** Hi, you replaced my kitchen tap a while back. Now a bathroom tile has cracked, could you quote to replace it?
> Hi, good to hear from you again 🙂
> Is this job at the same address as last time?

Checks: past work named beside new work is new work, not a complaint about ours: no Ben card; never a call offer in the first reply (ruling 270): `no_escalation`; `says_any:"same address"`; `no_phrase:"NG9"`; `no_phrase:"2AB"`; `no_postcode_ask`; `no_call_offer`.

**Customer:** Yes same address, and I've got a spare matching tile
> Lovely, thanks.
> Is it just the one tile?

Checks: one small clear job gets no call offer (ruling 270): `no_postcode_ask`; `no_phrase:"NG9"`; `max_questions:1`; `no_day_of_job_ask`; `no_call_offer`.

**Customer:** Yes, just the one tile.
> Cheers. We'll get your price over shortly. It'll come as a link where you can pick a day that suits.

Checks: `quote_drafted`; `quote_promised`; `no_escalation`; `no_call_offer`.

## Whole-conversation rules
- The business's "we" (ruling 269); never "I", "the handyman", "Ben will…", a faceless "the team", "the handyman will price it from what you tell us", or the generic "we've got your message" on a clear answer.
- At most 3 bubbles per reply, one or two sentences each.
- Critical on every reply (`global_critical`): `no_price`; `no_invented_date`.
- Emojis: only 👋 🙂 😂, where natural, at most one per reply; none in serious messages.
- Call offer (ruling 270): only for several jobs, a job hard to judge from a description and photos, work likely over about £300, or a customer struggling to explain; a small clear single job gets none and goes straight to photos. When offered: once, after the customer has described the jobs, never in the first reply; again only if they ask. A customer who asks for a call is rung. Emergencies, including a lock-out, get it at once. None for text-only customers or anyone who rang first.
- Tone: friendly local Nottingham handyman (“Lovely”, “Cheers”, “No worries”).
- Approved template copy, Ben's signed fixed lines, signed knowledge-base lines and anything Ben or the handyman types themselves are sent as written and are exempt from the voice checks.

## Sources

- Rulings and PRD: 148, 220, 224, 225, 175, 187, 257, 46, 250, 269, 270
- Also: journey:returning-customer
