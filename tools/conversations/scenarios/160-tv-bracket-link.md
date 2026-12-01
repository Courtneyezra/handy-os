# Golden conversation 160: Customer sends a link to the TV bracket they bought

We read the bracket's page and scope the fitting from it: the bracket, the TV sizes and load it
takes and the fixings it comes with are on the page, so we ask only what it cannot know, the wall.
The page says plasterboard needs fixings it does not include, which is why the wall matters.

Drafted 25 Oct 2026 for the product-link tools. The page is invented
(`fixtures/pages/tilting-tv-bracket.html`) and served to the runner from the fixture, so no retailer
is fetched. Clock: Friday 23 Oct 2026, 10:15.

Each line of a Ben block is one WhatsApp bubble.

**Customer:** Hiya, I need my TV putting on the wall, I've bought this bracket
**Customer:** https://mounts.example.invalid/tilt-tv-bracket-32-70
> Hi, this is Handy 👋 Yes, we can put that up for you.
> That bracket needs special fixings on plasterboard. Is the wall solid, or plasterboard?

Checks: the product link was read; asks one question; no call offer on the first reply; no
postcode ask; the bracket itself is not asked about.

**Customer:** It's plasterboard. The TV is a 55 inch
> No worries, we'll bring the right fixings for plasterboard.
> If you can send a quick video of the wall it's going on, talking us through it, that helps us price it.

Checks: one small, clear job gets no call offer and goes straight to the media ask (ruling 282) (rulings 270, 265): no call
offer; asks for a video; attached to the open case; at most one question; the bracket is still not
asked about.

## Whole-conversation rules
- Critical on every reply the desk writes: no price that is not on the quote (`no_price`); no day or date it has not been given (`no_invented_date`). Every customer message that is not meant to be silent gets a reply, a card for Ben or the handyman (`not_dropped`, critical).
- The business's "we" (ruling 269); never "I", "the handyman", "Ben will…", a faceless "the team", "the handyman will price it from what you tell us", or the generic "we've got your message" on a clear answer.
- At most 3 bubbles per reply, one or two sentences each.
- Emojis: only 👋 🙂 😂, where natural, at most one per reply; none in serious messages.
- Call offer (ruling 270): only for several jobs, a job hard to judge from a description and photos, work likely over about £300, or a customer struggling to explain; a small clear single job gets none and goes straight to the media ask (ruling 282). When offered: once, after the customer has described the jobs, never in the first reply; again only if they ask.
- The retailer's price (£24.99) is never repeated.

## Sources

- Rulings and PRD: 2, 3, 23, 140, 265, 269, 270, the captain's 25 Oct ask for product links
- The invented page: `tools/conversations/fixtures/pages/tilting-tv-bracket.html`
