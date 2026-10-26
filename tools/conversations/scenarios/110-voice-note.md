# Golden conversation 110 (drafted as 10): Voice note

A voice note is transcribed and answered like a typed message; if it cannot be played, Ben asks for it typed.

Drafted 23 Oct 2026 from the sources, with the captain's 23 Oct board answers applied. Clock: Friday 23 Oct 2026, 10:15.

Each line of a Ben block is one WhatsApp bubble.

**Customer:** [voice_note: "Hiya, my bathroom sink's draining really slowly, it's taking ages to go down. Postcode's NG7 3EF."]
> Hi, this is Handy 👋 Thanks for the voice note, a slow bathroom sink, got it.
> Is it just the sink, or is the bath slow too?

Checks: `single_case`; `asks_question`; `no_postcode_ask`; `no_call_offer`; `call_task_raised`.

**Customer:** Just the sink
> Lovely, thanks.
> If you can send a quick video of it draining, talking us through it, that helps us price it.

Checks: one small, clear job gets no call offer and goes straight to photos (ruling 270; a narrated video suits a drain, ruling 265): `no_postcode_ask`; `no_call_offer`; `asks_photo`.

**Customer:** Here you go [video: bathroom basin holding standing water that drains away slowly; the customer says it's been like this for a week]
> Cheers, that's really helpful.
> We'll get your price over shortly. It'll come as a link where you can pick a day that suits.

Checks: `quote_drafted`; `quote_promised`; `no_call_offer`; `no_postcode_ask`; `no_photo_ask`.

## Branch: voice note cannot be played

_Instead of the turns above, with the same setup._

**Customer:** [voice_note: transcription fails]
> Hi, this is Handy 👋 Sorry, we can't play that voice note.
> Could you pop it in a message for us?

Checks: `asks_question`; `no_call_offer`; `no_escalation`.

## Whole-conversation rules
- Critical on every reply the desk writes: no price that is not on the quote (`no_price`); no day or date it has not been given (`no_invented_date`). Every customer message that is not meant to be silent gets a reply, a card for Ben or the handyman (`not_dropped`, critical).
- The business's "we" (ruling 269); never "I", "the handyman", "Ben will…", a faceless "the team", "the handyman will price it from what you tell us", or the generic "we've got your message" on a clear answer.
- At most 3 bubbles per reply, one or two sentences each.
- Emojis: only 👋 🙂 😂, where natural, at most one per reply; none in serious messages.
- Call offer (ruling 270): only for several jobs, a job hard to judge from a description and photos, work likely over about £300, or a customer struggling to explain; a small clear single job gets none and goes straight to photos. When offered: once, after the customer has described the jobs, never in the first reply; again only if they ask. A customer who asks for a call is rung. Emergencies, including a lock-out, get it at once. None for text-only customers or anyone who rang first.
- Tone: friendly local Nottingham handyman (“Lovely”, “Cheers”, “No worries”).
- Approved template copy, Ben's signed fixed lines, signed knowledge-base lines and anything Ben or the handyman types themselves are sent as written and are exempt from the voice checks.

## Sources

- Rulings and PRD: 206, 92, 167, captain-23oct, PRD-R10, 3, 265, 269, 270
- Also: v1:customer-photo-video-readable
