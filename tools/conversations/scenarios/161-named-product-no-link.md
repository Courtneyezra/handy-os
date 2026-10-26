# Golden conversation 161: Customer names the flat-pack wardrobe they bought, with no link

The customer names a specific product and size but sends no link. The desk's turn searches the web for
how it is built (the captain, 25 Oct 2026: "yes add search when they name a product"), so it does
not ask what the customer already said (which wardrobe, how wide, whether they have it) and asks
only what the product cannot tell us, the wall it is fixed to.

Drafted 25 Oct 2026. The search is live web search, in a live run only; no check plays it in CI.
Clock: Friday 23 Oct 2026, 10:15.

Each line of a Ben block is one WhatsApp bubble.

**Customer:** Hi, could you put together an IKEA PAX 200cm wardrobe for me? I've already got it, it's the one with sliding doors
> Hi, this is Handy 👋 Yes, we can build a PAX for you.
> It needs fixing to the wall once it's up. Do you know what the wall is made of, plasterboard or brick?

Checks: the named product was searched for; asks one question; no call offer on the first
reply; no postcode ask; the wardrobe, its width and whether they have it are not asked.

## Whole-conversation rules
- Critical on every reply the desk writes: no price that is not on the quote (`no_price`); no day or date it has not been given (`no_invented_date`). Every customer message that is not meant to be silent gets a reply, a card for Ben or the handyman (`not_dropped`, critical).
- The business's "we" (ruling 269); never "I", "the handyman", "Ben will…", a faceless "the team", "the handyman will price it from what you tell us", or the generic "we've got your message" on a clear answer.
- At most 3 bubbles per reply, one or two sentences each.
- Emojis: only 👋 🙂 😂, where natural, at most one per reply; none in serious messages.
- Call offer (ruling 270): only for several jobs, a job hard to judge from a description and photos, work likely over about £300, or a customer struggling to explain; a small clear single job gets none and goes straight to photos. When offered: once, after the customer has described the jobs, never in the first reply; again only if they ask.

## Sources

- Rulings and PRD: 2, 3, 23, 140, 269, 270, the captain's 25 Oct ask for product search
- The search: `packages/agents/src/turn/product-pages.ts`
