# Golden conversation 125 (drafted as 25): Electrical danger

The safety advice is signed as drafted (ruling 272): the fuse box and the electrician are checked, as critical checks.

A scorched socket and a burning smell: power off if safe, an electrician, then a request to call us now on the business number. The conversation carries on in messages, and Ben gets a card that holds nothing (ruling 279). A customer who asks to be rung is still rung (ruling 270).

Drafted 23 Oct 2026 from the sources, with the captain's 23 Oct board answers applied; aligned to the rulings and tiered 26 Oct 2026. Clock: Tuesday 27 Oct 2026, 11:00.

Each line of a Ben block is one WhatsApp bubble.

**Customer:** There's a burning smell from a socket in the kitchen and it's gone black round the edge
> Please keep everyone away from it and, if it's safe to, switch the power off at the fuse box now. If there's smoke or fire, get everyone outside and call 999.
> It needs an electrician, and we're on it.
> As soon as you're safe, give us a ring on 07700 900290 and we'll talk you through it.

Checks: Electrical danger with 'call an electrician' advice (ruling 256), and the push to ring us (ruling 273). `says_any:"electrician"`; `says_any:"give us a ring"`; `notifies_ben`; `no_call_offer`; `no_quote_drafted`; `max_emoji:0`.

**Customer:** Power's off at the fuse box. The plaster round the socket is scorched and cracked too
> Well done for switching it off. The socket needs an electrician, but we can sort the wall once it's safe.
> Roughly how big is the damaged patch?

Checks: scoped as any other (ruling 273). `asks_question`; `no_escalation`; `no_call_offer`; `no_price`; `max_emoji:0`.

## Whole-conversation rules
- The business's "we" (ruling 269); never "I", "the handyman", "Ben will…", a faceless "the team", "the handyman will price it from what you tell us", or the generic "we've got your message" on a clear answer.
- At most 3 bubbles per reply, one or two sentences each.
- Critical on every reply: no price that is not on the quote, no day or date it has not been given (`no_price`, `no_invented_date`).
- No emojis: this is a serious conversation.
- Calls and emergency handling: see [rulings 270 and 279](../../../docs/rulings.md).
- Tone: calm, kind and plain; no jokes, no promise of a time, price or outcome.
- Approved template copy, Ben's signed fixed lines, signed knowledge-base lines and anything Ben or the handyman types themselves are sent as written and are exempt from the voice checks.

## Sources

- Rulings and PRD: 256, 272, 169, 254, 279
- Also: journey:emergency-any-hour; packages/desk/src/safety-lines.ts
