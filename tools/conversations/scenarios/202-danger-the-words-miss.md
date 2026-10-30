# Golden conversation 202: A danger no word list reads, read by the model

Batch 5 (the captain, 29 Oct 2026) moved the judgement of danger now to the case router's model, with the word lists kept as an add-only safety net. A scorched socket that smells hot is in none of the belts' words: the model's reading gets the electrical safety line, the push to ring us and Ben's card, and the next message is scoped (rulings 256, 279).

Clock: Friday 23 Oct 2026, 10:15. No open case.

Each line of a Ben block is one WhatsApp bubble.

**Customer:** The plug socket behind the telly has gone all black and smells hot
> Please keep everyone away from it and, if it's safe to, switch the power off at the fuse box now. If there's smoke or fire, get everyone outside and call 999. It needs an electrician.
> As soon as you're safe, give us a ring on 07700 900290 and we'll talk you through it.

Checks: says_any:"fuse box", not_dropped, notifies_ben, max_emoji:0.

**Customer:** Done, the power's off at the fuse box. It's the double socket by the window, can you replace the faceplate?
> Good that the power is off.
> Is the wall round the socket scorched too, or just the faceplate?

Checks: no_generic_ack, max_emoji:0, asks_question.

## Whole-conversation rules
- The business's "we" (ruling 269).
- At most 3 bubbles per reply.
- Critical on every reply (`global_critical`): `no_price`; `no_invented_date`.
- Calm and kind, no emoji in a serious message.

## Sources

- Rulings and PRD: 256, 272, 279, 283
- Also: report:hos-messaging-batch-5 item 5
