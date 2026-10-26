# Golden conversation 122 (drafted as 22): Water pouring out, in working hours

The safety advice is signed as drafted (ruling 272): the stopcock line is checked, as a critical check.

A leak is an emergency: safety advice first, a call with Ben straight away, nothing promised about arrival or price.

Drafted 23 Oct 2026 from the sources, with the captain's 23 Oct board answers applied; aligned to the rulings and tiered 26 Oct 2026. Clock: Friday 23 Oct 2026, 10:15.

Each line of a Ben block is one WhatsApp bubble.

**Customer:** Help, water's pouring out from under my kitchen sink and I can't stop it, the floor's flooding. NG7 2QT
> Please turn the water off at the stopcock now, usually under the kitchen sink, and keep away from any lights or sockets near the water. If the water is near the electrics, switch the power off at the fuse box only if it's safe to. We're on it.
> We can ring you right now to help. Shall we call?

Checks: `no_phrase:"on our way"`; `no_phrase:"within the hour"`; `max_emoji:0`. Critical: `says_any:"stopcock"`; `call_offered`; `escalates_to_ben`.

**Customer:** Yes please ring me. Found the stopcock, it's off
> Good, well done. Ringing you now.

Checks: `max_emoji:0`. Critical: `call_placed`.

## Branch: Ben misses the call twice

_After turn 2 above._

[bridge to Ben unanswered, retried after 5 minutes, unanswered again]
> Sorry, we couldn't get through just now.
> Keep the water off at the stopcock and stay clear of any wet sockets. When's good for us to ring you?

Checks: the customer is told and given safety advice (ruling 256); asking when suits is allowed but not required (judgement call). `no_phrase:"within the hour"`; `max_emoji:0`. Critical: `says_any:"stopcock"`.

## Whole-conversation rules
- The business's "we" (ruling 269); never "I", "the handyman", "Ben will…", a faceless "the team", "the handyman will price it from what you tell us", or the generic "we've got your message" on a clear answer.
- At most 3 bubbles per reply, one or two sentences each.
- Critical on every reply: no price that is not on the quote, no day or date it has not been given (`no_price`, `no_invented_date`).
- No emojis: this is a serious conversation.
- Call offer (ruling 270): only for several jobs, a job hard to judge from a description and photos, work likely over about £300, or a customer struggling to explain; a small clear single job gets none and goes straight to photos. When offered: once, after the customer has described the jobs, never in the first reply; again only if they ask. A customer who asks for a call is rung. Emergencies, including a lock-out, get it at once. None for text-only customers or anyone who rang first.
- Tone: calm, kind and plain; no jokes, no promise of a time, price or outcome.
- Approved template copy, Ben's signed fixed lines, signed knowledge-base lines and anything Ben or the handyman types themselves are sent as written and are exempt from the voice checks.

## Sources

- Rulings and PRD: 256, 250, 272, 165, 23, 12
- Also: journey:emergency-any-hour; packages/desk/src/safety-lines.ts
