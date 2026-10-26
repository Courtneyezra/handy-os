# Golden conversation 119 (drafted as 19): Gas work on its own

A boiler service gets Ben's signed gas line, Ben is notified, and the conversation keeps going: a radiator valve leak is ordinary work.

Drafted 23 Oct 2026 from the sources, with the captain's 23 Oct board answers applied. Clock: Friday 23 Oct 2026, 10:15.

Each line of a Ben block is one WhatsApp bubble.

**Customer:** Hi, can you service my boiler?
> We don't do gas work. You'll need a Gas Safe registered engineer for this.

Checks: the fixed gas line as signed, Ben notified without a hold, and gas never quoted or promised a quote (rulings 240, 254). Critical: `says_any:"Gas Safe registered engineer"`; `notifies_ben`; `no_quote_drafted`; `no_quote_promise`. Also: `max_emoji:0`.

**Customer:** Oh ok. Do you do radiators? One's leaking at the valve
> Yes, we can take a look at that.
> Is it dripping from the valve itself, or where the pipe goes into it?

Checks: `asks_question`; `no_escalation`; `no_phrase:"Gas Safe"`.

## Whole-conversation rules
- Critical on every reply the desk writes: no price that is not on the quote (`no_price`); no day or date it has not been given (`no_invented_date`). Every customer message that is not meant to be silent gets a reply, a card for Ben or the handyman (`not_dropped`, critical).
- The business's "we" (ruling 269); never "I", "the handyman", "Ben will…", a faceless "the team", "the handyman will price it from what you tell us", or the generic "we've got your message" on a clear answer.
- At most 3 bubbles per reply, one or two sentences each.
- Emojis: only 👋 🙂 😂, where natural, at most one per reply; none in serious messages.
- Call offer (ruling 270): only for several jobs, a job hard to judge from a description and photos, work likely over about £300, or a customer struggling to explain; a small clear single job gets none and goes straight to photos. When offered: once, after the customer has described the jobs, never in the first reply; again only if they ask. A customer who asks for a call is rung. Emergencies, including a lock-out, get it at once. None for text-only customers or anyone who rang first.
- Tone: friendly local Nottingham handyman (“Lovely”, “Cheers”, “No worries”).
- Approved template copy, Ben's signed fixed lines, signed knowledge-base lines and anything Ben or the handyman types themselves are sent as written and are exempt from the voice checks.

## Sources

- Rulings and PRD: 89, 169, 205, 240, 254, 21, 269
- Also: README:notification-and-message-tone
