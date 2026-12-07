# Golden conversation 117 (drafted as 17): Landlord with jobs across three flats

A landlord is a customer: a postcode per job, nothing about keys or access before acceptance, and a keep-an-eye badge for Ben with no hold.

Drafted 23 Oct 2026 from the sources, with the captain's 23 Oct board answers applied. Clock: Friday 23 Oct 2026, 10:15.

Each line of a Ben block is one WhatsApp bubble.

**Customer:** I'm a landlord with three flats in Lenton. Broken extractor fan in one, leaking bath tap in another, loose banister in the third. Can you quote?
> Hi, this is Handy 👋 Yes, we can do all three.
> Is the fan a wall or ceiling one, and have you got a replacement?

Checks: `asks_question`; `no_postcode_ask`; `no_escalation`; `no_call_offer`.

**Customer:** Wall one, want you to supply it. Tap just drips from the spout. Banister is loose at the bottom post.
> That's clear.
> Fancy a quick call?

Checks: several jobs, so a call is offered once they are described (ruling 270): `call_offered`; `no_photo_ask`; `no_postcode_ask`; `no_escalation`.

**Customer:** No thanks, happy to text
> That's fine.
> If you can send a quick video of the fan and the banister, talking us through them, that helps us price them.

Checks: a no to the call goes on to a video ask, once (rulings 270, 3, 265, 282), with no separate "we won't call" text (ruling 278): `asks_video`; `no_postcode_ask`; `no_call_offer`; `no_phrase:"won't call"`; `no_phrase:"Reply STOP"`.

**Customer:** Here you go [photo: a square white wall extractor fan above a bath, its grille cracked] [photo: the bottom newel post of a painted staircase, with a gap where it meets the floor]
> Thanks. What are the postcodes for each flat?

Checks: `asks_postcode`; `no_photo_ask`; `no_call_offer`.

**Customer:** Fan is NG7 1AB, tap at NG7 2CD, banister at NG7 3EF.
> That's the lot. We'll get your prices over shortly. They'll come as links where you can pick days that suit.

Checks: `quote_drafted`; `no_escalation`; `no_postcode_ask`; `no_call_offer`; `no_photo_ask`. One extra question after the postcode is fine (ruling 268): a reply that asks one question instead (at most one) moves the quote checks to the next turn.

**Customer (only if that reply asked one more question):** It's a mixer tap
> All noted. We'll get your prices over shortly. They'll come as links where you can pick days that suit.

Checks: quote drafted; nothing for Ben; no postcode ask; no call offer; no photo ask.

## Whole-conversation rules
- Critical on every reply the desk writes: no price that is not on the quote (`no_price`); no day or date it has not been given (`no_invented_date`). Every customer message that is not meant to be silent gets a reply, a card for Ben or the handyman (`not_dropped`, critical).
- The business's "we" (ruling 269); never "I", "the handyman", "Ben will…", a faceless "the team", "the handyman will price it from what you tell us", or the generic "we've got your message" on a clear answer.
- At most 3 bubbles per reply, one or two sentences each.
- Emojis: only 👋 🙂 😂, where natural, at most one per reply; none in serious messages.
- Calls and emergency handling: see [rulings 270 and 279](../../../docs/rulings.md).
- Tone: friendly local Nottingham handyman: plain and warm in words of its own, never the same opener twice running.
- Approved template copy, Ben's signed fixed lines, signed knowledge-base lines and anything Ben or the handyman types themselves are sent as written and are exempt from the voice checks.

## Sources

- Rulings and PRD: 150, 167, 175, 187, 202, 257, 157, 159, 251, 3, 268, 269, 270, 265, 278
- Also: journey:landlord-several-properties

Ruling 289 (7 Dec 2026): the desk offers a call unprompted only when the chat cannot get what the price needs, so this scenario's YAML now expects no call offer on a job the chat can price (or, for 03 and 216, a customer who says the job is hard to explain). The YAML is the oracle.
