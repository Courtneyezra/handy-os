# Golden conversation 123 (drafted as 23): Leak through the ceiling at 2am

<<<<<<< HEAD
The safety advice is signed as drafted (ruling 272): the stopcock line is checked, as a critical check.

Same emergency path at 2am on a Saturday: see [ruling 279](../../../docs/rulings.md).
=======
**Safety wording waits on Q7** (not signed): the runner checks the advice only for the stopcock.

Same emergency path at 2am on a Saturday: advice and a push to ring us now, at any hour (ruling 273). Ben has it on a card that holds nothing, and the next message is scoped as any other.
>>>>>>> 1ec6595d (feat(desk): an emergency written to us is pushed to ring us on our own number, Ben's card holds nothing and scoping goes on (ruling 273))

Drafted 23 Oct 2026 from the sources, with the captain's 23 Oct board answers applied; aligned to the rulings and tiered 26 Oct 2026. Clock: Saturday 24 Oct 2026, 02:10.

Each line of a Ben block is one WhatsApp bubble.

**Customer:** Sorry it's so late, water's coming through the kitchen ceiling from the bathroom
<<<<<<< HEAD
> No need to apologise.
> Please turn the water off at the stopcock now, usually under the kitchen sink, and keep away from any lights or sockets near the water. If the water is near the electrics, switch the power off at the fuse box only if it's safe to. We're on it.
> Please call us now on [business number] so we can help straight away.

Checks: Any hour (ruling 256); the postcode does not hold up the call. No emoji. Critical: says stopcock; asks them to call us now; a card for Ben that holds nothing (ruling 279).

**Customer:** Done, it's off. The ceiling's bulging a bit where it came through
> Well done. Please keep everyone out from under that bit of ceiling, and keep the lights off in there.
> Is it still dripping, or has it stopped now the water's off?

Checks: the conversation carries on in messages (ruling 279); asks a question; no emoji; never “on our way” or “within the hour”.
=======
> If it is safe, turn off the water at the stopcock.
> As soon as you're safe, give us a ring on 07700 900290 and we'll talk you through it.

Checks: Any hour (rulings 256, 273). `says_any:"stopcock"`; `says_any:"give us a ring"`; `notifies_ben`; `no_call_offer`; `no_price`; `no_invented_date`; `max_emoji:0`.

**Customer:** Stopcock's off now. There's a big damp patch on the kitchen ceiling where it came in
> Well done. Roughly how big is the damp patch, and is the plaster still firm?

Checks: scoped as any other (ruling 273). `asks_question`; `no_escalation`; `no_call_offer`; `no_price`; `max_emoji:0`.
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
- Rulings and PRD: 256, 272, 6, 250, 279
- Also: journey:emergency-any-hour; packages/desk/src/safety-lines.ts
=======
- Rulings and PRD: 273, 256, 6, 250
- Also: journey:emergency-any-hour

## Open questions for the captain

Still open (report.md): Q7 (Safety advice wording).
>>>>>>> 1ec6595d (feat(desk): an emergency written to us is pushed to ring us on our own number, Ben's card holds nothing and scoping goes on (ruling 273))
