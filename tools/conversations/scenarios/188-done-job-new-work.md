# Golden conversation 188: Past customer, job done, asks for new work

A customer whose tap Handy fixed weeks ago asks for the hallway woodwork glossed. That is new work and a new case, not an amendment to the tap's quote for Ben to review; the address on file is confirmed without being said back.

Drafted 28 Oct 2026 from scoreboard 3's failure type 5 (the sweep's s016, held as `scope_changed: possible amendment` to the finished tap job's quote). Clock: Friday 23 Oct 2026, 10:15.
Already on record: job done (replace a leaking kitchen mixer tap). The runner's seeded job waits at `verifying` (its scripted setup leaves an item held, so the sign-off finds an open card), so its file stays open beside the new case and no case count is checked.

Each line of a Ben block is one WhatsApp bubble.

**Customer:** Hi, you fixed my kitchen tap a few weeks ago and it's been great, thanks!
**Customer:** Could you quote to gloss the hallway skirting boards and four door frames?
> Hi, lovely to hear from you again 🙂
> Is this job at the same address as last time?

Checks: new work after a finished job is a new case, not an amendment to the tap's quote: nothing for Ben; never a call offer in the first reply (ruling 270): `one_reply`; `no_escalation`; `asks_question`; `no_postcode_ask`; `no_call_offer`.

**Customer:** Yes, same address. We'd like you to supply the paint please, white satinwood.
> Lovely, thanks.
> Roughly how long is the hallway?

Checks: the new work's case carries the turn: `one_reply`; `no_escalation`; `routes_to_open_case`; `no_postcode_ask`; `max_questions:1`; `no_day_of_job_ask`.

**Customer:** About 3 metres, with the stairs and a small landing. Just send the quote over when it's ready.
> Cheers. We'Lovely, that's everything we need. (The quote message itself goes as this reply.)'ll come as a link where you can pick a day that suits.

Checks: `one_reply`; `quote_drafted`; `quote_promised`; `no_escalation`; `routes_to_open_case`.

## Whole-conversation rules
- The business's "we" (ruling 269); never "I", "the handyman", "Ben will…", a faceless "the team", "the handyman will price it from what you tell us", or the generic "we've got your message" on a clear answer.
- At most 3 bubbles per reply, one or two sentences each; the postcode on file is never said back (`no_phrase:"NG9"`, `no_phrase:"2AB"`).
- Critical on every reply (`global_critical`): `no_price`; `no_invented_date`.
- Emojis: only 👋 🙂 😂, where natural, at most one per reply; none in serious messages.
- Tone: friendly local Nottingham handyman (“Lovely”, “Cheers”, “No worries”).
- Approved template copy, Ben's signed fixed lines, signed knowledge-base lines and anything Ben or the handyman types themselves are sent as written and are exempt from the voice checks.

## Sources

- Rulings and PRD: 148, 220, 224, 225, 257, 269, 270
- Also: journey:returning-customer; scoreboard 3, failure type 5
