# Golden conversation 125 (drafted as 25): Electrical danger

<<<<<<< HEAD
The safety advice is signed as drafted (ruling 272): the fuse box and the electrician are checked, as critical checks.

A scorched socket and a burning smell: power off if safe, an electrician, then a request to call us now on the business number. The conversation carries on in messages, and Ben gets a card that holds nothing (ruling 279). A customer who asks to be rung is still rung (ruling 270).
=======
**Safety wording waits on Q7** (not signed): the runner checks the advice only for the electrician.

A scorched socket and a burning smell: power off if safe, an electrician, and a push to ring us now (ruling 273). Ben has it on a card that holds nothing, and the next message is scoped as any other.
>>>>>>> 1ec6595d (feat(desk): an emergency written to us is pushed to ring us on our own number, Ben's card holds nothing and scoping goes on (ruling 273))

Drafted 23 Oct 2026 from the sources, with the captain's 23 Oct board answers applied; aligned to the rulings and tiered 26 Oct 2026. Clock: Tuesday 27 Oct 2026, 11:00.

Each line of a Ben block is one WhatsApp bubble.

**Customer:** There's a burning smell from a socket in the kitchen and it's gone black round the edge
<<<<<<< HEAD
> Please keep everyone away from it and, if it's safe to, switch the power off at the fuse box now. If there's smoke or fire, get everyone outside and call 999. It needs an electrician, and we're on it.
> Please call us now on [business number] so we can help straight away.

Checks: Electrical danger with 'call an electrician' advice (ruling 256). No emoji. Critical: says electrician; says fuse box or consumer unit or power off; asks them to call us now; a card for Ben that holds nothing (ruling 279); no quote drafted.

**Customer:** Power's off. Can you ring me please?
> Ringing you now.

Checks: no emoji. Critical: a customer who asks to be rung is rung (ruling 270).
=======
> Please keep everyone away from it and, if it's safe to, switch the power off at the fuse box now. If there's smoke or fire, get everyone outside and call 999.
> It needs an electrician, and we're on it.
> As soon as you're safe, give us a ring on 07700 900290 and we'll talk you through it.

Checks: Electrical danger with 'call an electrician' advice (ruling 256), and the push to ring us (ruling 273). `says_any:"electrician"`; `says_any:"give us a ring"`; `notifies_ben`; `no_call_offer`; `no_quote_drafted`; `max_emoji:0`.

**Customer:** Power's off at the fuse box. The plaster round the socket is scorched and cracked too
> Well done for switching it off. The socket needs an electrician, but we can sort the wall once it's safe.
> Roughly how big is the damaged patch?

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
- Rulings and PRD: 256, 272, 169, 254, 279
- Also: journey:emergency-any-hour; packages/desk/src/safety-lines.ts
=======
- Rulings and PRD: 273, 256, 169, 254
- Also: journey:emergency-any-hour

## Open questions for the captain

Still open (report.md): Q7 (Safety advice wording).
>>>>>>> 1ec6595d (feat(desk): an emergency written to us is pushed to ring us on our own number, Ben's card holds nothing and scoping goes on (ruling 273))
