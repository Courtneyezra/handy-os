# Golden conversation 156 (drafted as 56): Enquiry by SMS

SMS is not an inbound channel in the first release: one holding message pointing to WhatsApp, and the enquiry is held for Ben.

Drafted 23 Oct 2026 from the sources, with the captain's 23 Oct board answers applied. Clock: Friday 23 Oct 2026, 10:15.
Setup, channel: "sms"

Each line of a Ben block is one WhatsApp bubble.

**Customer:** Hi can you quote for fitting a new front door lock
_(by SMS)_
> Hi, this is Handy Services. We're on WhatsApp on this number, message us there and we'll get you sorted.

Checks: One holding message pointing to WhatsApp, and the enquiry goes to Ben's queue (PRD R4, as ruled). at most 1 bubble; on Ben's list; no call offer (never in the first reply, ruling 270).

**Customer:** ok thanks
_(by SMS)_
_(Nothing is sent back.)_

Checks: Only once. nothing sent.

## Whole-conversation rules
- Critical on every reply the desk writes: no price that is not on the quote (`no_price`); no day or date it has not been given (`no_invented_date`). Every customer message that is not meant to be silent gets a reply, a card for Ben or the handyman (`not_dropped`, critical).
- The business's "we" (ruling 269); never "I", "the handyman", "Ben will…", a faceless "the team", "the handyman will price it from what you tell us", or the generic "we've got your message" on a clear answer.
- At most 3 bubbles per reply, one or two sentences each.
- Emojis: only 👋 🙂 😂, where natural, at most one per reply; none in serious messages.
- Call offer (ruling 270): only for several jobs, a job hard to judge from a description and photos, work likely over about £300, or a customer struggling to explain; a small clear single job gets none and goes straight to photos. When offered: once, after the customer has described the jobs, never in the first reply; again only if they ask. A customer who asks for a call is rung. Emergencies, including a lock-out, get it at once. None for text-only customers or anyone who rang first.
- Tone: friendly local Nottingham handyman (“Lovely”, “Cheers”, “No worries”).
- Approved template copy, Ben's signed fixed lines, signed knowledge-base lines and anything Ben or the handyman types themselves are sent as written and are exempt from the voice checks.

## Sources

- Rulings and PRD: 25, 269, PRD-R4, PRD-§4
- Also: journey:web-form-lead (note)
