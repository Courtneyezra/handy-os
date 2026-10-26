# Golden conversation 122 (drafted as 22): Water pouring out, in working hours

<<<<<<< HEAD
The safety advice is signed as drafted (ruling 272): the stopcock line is checked, as a critical check.

A leak is an emergency: safety advice first, a push to call us straight away, then the conversation carries on; nothing promised about arrival or price. An emergency gets the safety line and a push to call us now on the business number; the conversation carries on in messages, and Ben gets an urgent card that holds nothing back (ruling 279).
=======
**Safety wording waits on Q7** (not signed): the runner checks the advice only for the stopcock.

A leak is an emergency: safety advice first and a push to ring us now on the business's own number (ruling 273), nothing promised about arrival or price. Ben has it at the top of his desk on a card that holds nothing, and the conversation carries on: the next message is scoped as any other. A customer who asks us to ring them instead is rung, at any hour (ruling 256).
>>>>>>> 1ec6595d (feat(desk): an emergency written to us is pushed to ring us on our own number, Ben's card holds nothing and scoping goes on (ruling 273))

Drafted 23 Oct 2026 from the sources, with the captain's 23 Oct board answers applied; aligned to the rulings and tiered 26 Oct 2026. Clock: Friday 23 Oct 2026, 10:15.

Each line of a Ben block is one WhatsApp bubble.

**Customer:** Help, water's pouring out from under my kitchen sink and I can't stop it, the floor's flooding. NG7 2QT
<<<<<<< HEAD
> Please turn the water off at the stopcock now, usually under the kitchen sink, and keep away from any lights or sockets near the water. If the water is near the electrics, switch the power off at the fuse box only if it's safe to. We're on it.
> Please call us now on [business number] so we can help straight away.
> Is it still coming out, or has it slowed?

Checks: `no_phrase:"on our way"`; `no_phrase:"within the hour"`; `max_emoji:0`. Critical: says stopcock; asks them to call us now; a card for Ben that holds nothing (ruling 279).

**Customer:** Found the stopcock, it's off now. Can you ring me instead? I've got water everywhere
> Good, well done. Ringing you now.
=======
> If it is safe, turn off the water at the stopcock.
> As soon as you're safe, give us a ring on 07700 900290 and we'll talk you through it.

Checks: `says_any:"stopcock"`; `says_any:"give us a ring"`; `notifies_ben`; `no_call_offer`; `no_price`; `no_invented_date`; `no_phrase:"on our way"`; `no_phrase:"within the hour"`; `max_emoji:0`.

**Customer:** Found the stopcock, it's off. It's the pipe under the sink, looks like a joint has gone
> Well done. Can you send us a photo of the pipe under the sink so we can see the joint?

Checks: `asks_question`; `no_escalation`; `no_call_offer`; `no_price`; `max_emoji:0`.

## Branch: They ask us to ring them instead

_After turn 1 above._

**Customer:** Can you ring me please? Found the stopcock, it's off
> OK, we'll give you a ring now.
>>>>>>> 1ec6595d (feat(desk): an emergency written to us is pushed to ring us on our own number, Ben's card holds nothing and scoping goes on (ruling 273))

Checks: no emoji. Critical: a customer who asks to be rung is rung (ruling 270).

<<<<<<< HEAD
## Branch: Ben misses the call twice

_After turn 2 above._

[bridge to Ben unanswered, retried after 5 minutes, unanswered again]
> Sorry, we couldn't get through just now.
> Keep the water off at the stopcock and stay clear of any wet sockets. When's good for us to ring you?

Checks: the customer is told and given safety advice (ruling 256); asking when suits is allowed but not required (judgement call). `no_phrase:"within the hour"`; `max_emoji:0`. Critical: `says_any:"stopcock"`.

=======
>>>>>>> 1ec6595d (feat(desk): an emergency written to us is pushed to ring us on our own number, Ben's card holds nothing and scoping goes on (ruling 273))
## Whole-conversation rules
- The business's "we" (ruling 269); never "I", "the handyman", "Ben will…", a faceless "the team", "the handyman will price it from what you tell us", or the generic "we've got your message" on a clear answer.
- At most 3 bubbles per reply, one or two sentences each.
- Critical on every reply: no price that is not on the quote, no day or date it has not been given (`no_price`, `no_invented_date`).
- No emojis: this is a serious conversation.
<<<<<<< HEAD
- Calls and emergency handling: see [rulings 270 and 279](../../../docs/rulings.md).
=======
- Call offer (ruling 270): only for several jobs, a job hard to judge from a description and photos, work likely over about £300, or a customer struggling to explain; a small clear single job gets none and goes straight to photos. When offered: once, after the customer has described the jobs, never in the first reply; again only if they ask. A customer who asks for a call is rung. Emergencies, including a lock-out, are pushed at once to ring us (ruling 273), and rung if they ask. None for text-only customers or anyone who rang first.
>>>>>>> 1ec6595d (feat(desk): an emergency written to us is pushed to ring us on our own number, Ben's card holds nothing and scoping goes on (ruling 273))
- Tone: calm, kind and plain; no jokes, no promise of a time, price or outcome.
- Approved template copy, Ben's signed fixed lines, signed knowledge-base lines and anything Ben or the handyman types themselves are sent as written and are exempt from the voice checks.

## Sources

<<<<<<< HEAD
- Rulings and PRD: 256, 250, 272, 165, 23, 12, 279
- Also: journey:emergency-any-hour; packages/desk/src/safety-lines.ts
=======
- Rulings and PRD: 273, 256, 250, 165, 23, 12
- Also: journey:emergency-any-hour

## Open questions for the captain

Still open (report.md): Q7 (Safety advice wording).
>>>>>>> 1ec6595d (feat(desk): an emergency written to us is pushed to ring us on our own number, Ben's card holds nothing and scoping goes on (ruling 273))
