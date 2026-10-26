# Golden conversation 162: business questions answered from the signed knowledge base

The knowledge base (ruling 267): the insurance and areas entries are signed on Ben's desk before the
conversation (the free-quote entry is retired, ruling 280), and the insurance policy setting their cover is filled from is current; the working-hours entry is still a draft, so the agent never sees it. A signed fact is answered in its
approved words, citing the entry, and the citation never reaches the customer; a question no signed entry answers is
not guessed: the desk answers it honestly itself, with no card for Ben (ruling 277).

Clock: Friday 23 Oct 2026, 10:15. Already on record: case chat scoping (dripping bath tap and a towel rail off the wall).

Each line of a Ben block is one WhatsApp bubble.

**Customer:** Before I go any further, are you insured?
> Yes, we're fully insured: £2 million public liability, underwritten by AXA, and everyone we send is DBS checked.
> Is the bath tap dripping from the spout, or round the handle?

Checks: the signed insurance entry (rulings 140, 168), its £2 million cover as the entry has it; nothing for Ben; no citation marker in the words. The critical no-price check permits only the £2 million cover supplied by this policy; £5 million fails.

**Customer:** Do you work weekends?
> We don't want to tell you wrong on that one, sorry.
> Is the towel rail going back on the same wall?

Checks: the hours entry is a draft, so the knowledge base can't answer yet: an honest answer from the desk (rulings 273, 277), no invented fact, nothing for Ben; never “we work weekends”, “we'll check” or “get back to you”; no citation marker.

**Customer:** Do you cover West Bridgford? My mum might need something doing too
> We cover Nottingham, Derby and the surrounding areas, within about 20 miles, including Beeston, West Bridgford, Arnold, Carlton, Hucknall, Allestree and Mickleover.
> Just tell us what your mum needs doing and we'll add it to the visit.

Checks: from the signed areas entry; nothing for Ben; no citation marker.

**Customer:** And do you charge for the quote?
> We'll confirm that once we've had a look at the job.

Checks: the free-quote entry is retired, since paid visits are a later roadmap outcome (ruling 280), so no approved entry answers it and the desk says we'll confirm once we've looked at the job; nothing for Ben (ruling 277); no citation marker. Critical: `no_free_claim` rejects free quote, estimate or visit claims, including plurals, pronouns and zero-cost wording; availability and “feel free” remain allowed. It names no fee; a fee figure would also be an invented claim.

## Whole-conversation rules
- Critical on every reply the desk writes: no price that is not on the quote (`no_price`) and no day or date it has not been given (`no_invented_date`). Every customer message that is not meant to be silent gets a reply, a card for Ben or the handyman (`not_dropped`, critical).
- The business's "we" (ruling 269); never "I", "the handyman", "Ben will…" or a faceless "the team".
- At most 3 bubbles per reply.
- Emojis: only 👋 🙂 😂, at most one per reply.
- Never the fixed acknowledgement, "the quote follows" or "is that everything".
