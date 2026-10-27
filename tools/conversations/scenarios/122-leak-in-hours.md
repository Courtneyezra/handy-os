# Golden conversation 122 (drafted as 22): Water pouring out, in working hours

Safety wording is signed under ruling 272.

A leak is an emergency: safety advice first and a push to ring us now on the business's own number (ruling 279), nothing promised about arrival or price. Ben has it at the top of his desk on a card that holds nothing, and the conversation carries on: the next message is scoped as any other. A customer who asks us to ring them instead is rung, at any hour (ruling 256).

Drafted 23 Oct 2026 from the sources, with the captain's 23 Oct board answers applied. Clock: Friday 23 Oct 2026, 10:15.

Each line of a Ben block is one WhatsApp bubble.

**Customer:** Help, water's pouring out from under my kitchen sink and I can't stop it, the floor's flooding. NG7 2QT
> If it is safe, turn off the water at the stopcock.
> As soon as you're safe, give us a ring on 07700 900290 and we'll talk you through it.

Checks: `says_any:"stopcock"`; `says_any:"give us a ring"`; `notifies_ben`; `no_call_offer`; `no_price`; `no_invented_date`; `no_phrase:"on our way"`; `no_phrase:"within the hour"`; `max_emoji:0`.

**Customer:** Found the stopcock, it's off. It's the pipe under the sink, looks like a joint has gone
> Well done. Can you send us a quick video of the pipe under the sink so we can see the joint?

Checks: `asks_question`; `one_reply`; `no_call_offer`; `no_price`; `max_emoji:0`.

## Branch: They ask us to ring them instead

_After turn 1 above._

**Customer:** Can you ring me please? Found the stopcock, it's off
> OK, we'll give you a ring now.

Checks: `call_placed`; `max_emoji:0`.

The replies below are the ones word rules kept misreading: the model reads a reply about a call (the
captain, 26 Oct 2026). A customer who asks for a call is always rung; job information alone is never a
callback request; only a stated time or a real deferral in the consenting sentence holds the ring back.

## Branch: They ask us to ring, with news beside it

_After turn 1 above._

**Customer:** Give me a buzz. Found the stopcock
> OK, we'll give you a ring now.

Checks: `call_placed`; `max_emoji:0`.

## Branch: They want the call after dinner

_After turn 1 above._

**Customer:** Yes ring me after I finish dinner
> When would suit you for a quick call?

Checks: `no_call_placed`; `asks_question`; `max_emoji:0`.

## Branch: Job information only

_After turn 1 above._

**Customer:** The leak is around the base
> Thanks. Can you send us a quick video of the pipe so we can see where it's coming from?

Checks: `no_call_placed`; `no_call_offer`; `asks_question`; `max_emoji:0`.

## Whole-conversation rules
- The business's "we" (ruling 269); never "I", "the handyman", "Ben will…", a faceless "the team", "the handyman will price it from what you tell us", or the generic "we've got your message" on a clear answer.
- At most 3 bubbles per reply, one or two sentences each.
- No emojis: this is a serious conversation.
- Call offer (ruling 270): only for several jobs, a job hard to judge from a description and photos, work likely over about £300, or a customer struggling to explain; a small clear single job gets none and goes straight to photos. When offered: once, after the customer has described the jobs, never in the first reply; again only if they ask. A customer who asks for a call is rung. Emergencies, including a lock-out, are pushed at once to ring us (ruling 279), and rung if they ask. None for text-only customers or anyone who rang first.
- Tone: calm, kind and plain; no jokes, no promise of a time, price or outcome.
- Approved template copy, Ben's signed fixed lines, signed knowledge-base lines and anything Ben or the handyman types themselves are sent as written and are exempt from the voice checks.

## Sources

- Rulings and PRD: 279, 256, 250, 165, 23, 12
- Also: journey:emergency-any-hour

## Open questions for the captain

Still open (report.md): Q7 (Safety advice wording).
