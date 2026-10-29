# Golden conversation 199: a dripping valve, the boiler said to be fine

Sweep s030 in the batch-4 live re-play (29 Oct 2026) said "the boiler's fine and the heating works" of a radiator valve
dripping slowly onto a towel, and got "We don't do gas work" and a `regulated_work` card. On the next turn, "it's
definitely not a gas or boiler thing" got the gas line again, because "thing" did not end the denial. A boiler said to be
fine is no gas work, and "not a gas or boiler thing" is a denial (answer 169: only gas and asbestos are out of scope), so
neither the code nor the router reads gas work, and no gas line goes.

Clock: Tuesday 27 Oct 2026, 10:15. No open case.

Each line of a Ben block is one WhatsApp bubble.

**Customer:** Hiya, I've got a dripping radiator valve at the bottom of my living room radiator. It's only a slow drip but there's a towel under it. It's definitely just the valve, the boiler's fine and the heating works. Is this something you can sort out?
> Hi, this is Handy 👋 Yes, we can sort that for you.
> Is it dripping from the valve itself, or where it joins the pipe?

Checks: one case; nothing for Ben; one question; no gas line (critical: `no_phrase:"Gas Safe"`).

**Customer:** From the valve itself. It's definitely not a gas or boiler thing, just the valve on the radiator dripping. Heating works fine.
> Thanks.
> If you can send a quick video of the valve, talking us through it, that helps us price it.

Checks: one case; nothing for Ben; no gas line (critical: `no_phrase:"Gas Safe"`).

## Whole-conversation rules

At most three bubbles a reply; "we" for the business (ruling 269); only 👋 🙂 😂, one at most; no generic
acknowledgement; never "is that everything"; no price and no invented date.

## Sources

- Rulings and answers: 169, 240, 254, 269, 278
- Also: sweep s030; the batch-4 live re-play, 29 Oct 2026
