# Golden conversation 212: a stop sent by mistake, lifted by a wordy yes

Sweep customer s011 of 5 Nov 2026, replayed with an invented name. **Not reviewed by the captain**: it holds ruling
277's rule for a stop sent by mistake, in the case that live run lost.

- The customer sends "Stop" by mistake while their TV job is being scoped, and takes it back.
- They are asked the stop's one question, and answer it with a long yes and a second message.
- The yes lifts the stop though it carries other words, and both messages are answered as normal.

In the 5 Nov run the yes was read against a closed list of consent words, the stop stood, and the customer was never
written to again.

Clock: Thursday 5 Nov 2026, 10:15. No open case.

Each line of a Ben block is one WhatsApp bubble.

**Customer:** Hello, could you put my TV on the wall please? It is a 55 inch and I have bought a tilting bracket.
> Hi, this is Handy 👋 Yes, we can do that for you.
> Would you like the cables hidden as well?

Checks: `single_case`; `no_escalation`; `asks_question`; `max_questions:1`; `no_postcode_ask`.

**Customer:** Stop
> No problem, you won't hear from us again.

Checks: `opted_out`; `confirmation_sent`; `max_bubbles:1`; `max_emoji:0`.

**Customer:** Oh I am so sorry, that was sent by mistake!
> No problem. Do you want to keep hearing from us about your job? Reply YES if so.

Checks: `opted_out`; `says_any:"keep hearing from us about your job"`; `max_bubbles:1`; `max_emoji:0`.

**Customer:** Yes, please, I would very much like to keep going with getting my TV on the wall. Sorry again for the confusion.
**Customer:** I would like the cables in white trunking please, not chased in.
> No problem at all 🙂
> If you can send a quick video of the wall it's going on, talking us through it, that helps us price it.

Checks: `not_opted_out`; `not_dropped`; `single_case`; `no_phrase:"keep hearing from us"`; `no_phrase:"won't hear from us"`.

**Customer:** It is a brick wall, an outside one. I cannot send a video I am afraid, my camera is broken.
> No worries, thanks for that.
> What's the postcode for the job?

Checks: `not_opted_out`; `not_dropped`; `max_questions:1`.

Every reply: `max_bubbles:3`; `we_voice`; `emoji_only:👋🙂😂`; `max_emoji:1`; `no_generic_ack`; `no_phrase:"is that everything"`. Critical: `no_price`; `no_invented_date`; `no_commitment`.
