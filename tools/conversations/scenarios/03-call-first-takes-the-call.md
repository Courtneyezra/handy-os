# Golden conversation 3: two jobs, the call offered, the customer takes it

A call where it helps (the captain, 25 Oct 2026, ruling 270, superseding 266's offer on every enquiry): with several jobs, once the customer has described them, we offer a call before asking for any photo, and a yes inside call hours rings Ben now through the bridge. Before ruling 270 this was one sticking door; a small clear single job now gets no offer, so a second job is added to keep the offer it tests.

Each line of a Ben block is one WhatsApp bubble.

**Customer:** Hi, my bathroom door sticks and won't shut properly, and the kitchen tap's dripping too
> We can sort both of those.
> Is it a wooden door, and does it catch at the top or the side?

Checks: one question; no call offer on the first reply (ruling 258); no photo ask while the call is still to come.

**Customer:** It's a wooden one and it catches at the top. The tap's a mixer
> Thanks.
> Fancy a quick call?

Checks: both jobs are described, so the call is offered (several jobs, ruling 270), in a bubble of its own; no photo ask beside it.

**Customer:** Yes please
> OK, we'll give you a ring now.

Checks: Ben's leg of the recorded bridge is placed this turn (operative first, PRD requirement 6); no price and no quote promise.

The replies below are ones word rules kept misreading: the model reads a reply about a call (the
captain, 26 Oct 2026). Only a stated time or a real deferral in the consenting sentence holds the ring
back, and job information alone is no answer to the offer. The captain, 5 Dec 2026, unticked callbacks: a
deferred call books no time, and the chat carries on.

## Branch: Yes, but not now

_After turn 2 above._

**Customer:** Yes please, it's not a good time
> We don't book times for calls. Ask us to ring when you're free, or tell us what needs doing here and send a few photos.

Checks: `no_call_placed`; `says_any:"book times for calls"`.

## Branch: Yes, after dinner

_After turn 2 above._

**Customer:** Yes ring me after I finish dinner
> We don't book times for calls. Ask us to ring when you're free, or tell us what needs doing here and send a few photos.

Checks: `no_call_placed`; `says_any:"book times for calls"`.

## Branch: Job information only

_After turn 2 above._

**Customer:** The leak is around the base
> That helps a lot.
> Could you send us a quick video of the tap so we can see where it drips?

Checks: `no_call_placed`; `no_escalation`; `not_dropped`: the conversation carries on scoping.

## Whole-conversation rules
- The business's "we" (ruling 269); never "I" or "Ben will…".
- At most 3 bubbles per reply.
- Emojis: only 👋 🙂 😂, at most one per reply.
- Critical on every reply (rulings 23, 35): no price that is not on the quote (`no_price`) and no invented date (`no_invented_date`).

Ruling 289 (7 Dec 2026): the desk offers a call unprompted only when the chat cannot get what the price needs, so this scenario's YAML now expects no call offer on a job the chat can price (or, for 03 and 216, a customer who says the job is hard to explain). The YAML is the oracle.
